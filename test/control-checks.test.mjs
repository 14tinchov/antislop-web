import assert from 'node:assert/strict';
import test from 'node:test';
import { compareControls, controlPlan } from '../src/control-checks.mjs';

function fixture() {
  const idle = { focused: false, paint: 'baseline', styles: { outlineWidth: '0px' } };
  const active = { focused: true, paint: 'changed', styles: { outlineWidth: '3px' } };
  const focus = {
    status: 'sampled', method: 'locator-focus', role: 'button', trigger: 'programmatic-focus', release: 'blur',
    before: idle, samples: [{ phase: 'early', ...active }, { phase: 'held', ...active }], returned: { ...idle },
  };
  const hover = {
    status: 'sampled', method: 'hover', role: 'link', trigger: 'pointer-enter', release: 'pointer-leave',
    before: { hovered: false, paint: 'baseline', cursor: 'auto' },
    samples: [
      { phase: 'early', hovered: true, paint: 'baseline', cursor: 'pointer' },
      { phase: 'held', hovered: true, paint: 'changed', cursor: 'pointer' },
    ],
    returned: { hovered: false, paint: 'baseline', cursor: 'auto' },
  };
  const navigation = {
    status: 'observed-reversible', controls: { open: 'keyboard', close: 'escape', focusReturned: true },
    before: { controls: 1, scroll: [0, 0] }, returned: { controls: 1, scroll: [0, 0] }, paintRestored: true,
    samples: [
      { phase: 'early', controls: 1, choiceRegion: 'closed' },
      { phase: 'intermediate', controls: 3, choiceRegion: 'distinct' },
      { phase: 'settled', controls: 3, choiceRegion: 'open' },
    ],
  };
  return { interactions: { focus, hover }, navigation };
}

function compare(candidate, reference = fixture(), profile = 'desktop') {
  const plan = run => JSON.parse(JSON.stringify(controlPlan(run, profile)));
  return compareControls(plan(reference), plan(candidate), profile);
}

test('equivalent journeys pass both dimensions without carrying source labels, selectors or files', () => {
  const run = fixture();
  run.interactions.focus.screenshot = 'private.png';
  run.interactions.focus.before.label = 'private label';
  run.interactions.hover.samples[0].styles = { cursor: 'url(private.png)' };
  run.navigation.samples[0].selector = '#private';
  assert.doesNotMatch(JSON.stringify(controlPlan(run, 'desktop')), /private/);
  const checks = compare(run);
  assert.deepEqual(new Set(checks.map(c => `${c.phase}.${c.dimension}`)), new Set([
    'focus.functional', 'focus.visual', 'controls.functional', 'controls.visual',
  ]));
  assert.ok(checks.every(c => c.status === 'passed'));
});

test('focus can work without its painted treatment even when the released frame matches', () => {
  const run = fixture();
  for (const sample of run.interactions.focus.samples) sample.paint = 'baseline';
  const checks = compare(run).filter(c => c.phase === 'focus');
  assert.ok(checks.filter(c => c.dimension === 'functional').every(c => c.status === 'passed'));
  assert.ok(checks.some(c => c.dimension === 'visual' && c.property === 'focus.held.paint' && c.status === 'failed'));
});

test('detects a skipped opening transition and a broken hover return', () => {
  const run = fixture();
  run.navigation.samples[1].choiceRegion = 'open';
  run.interactions.hover.returned.paint = 'changed';
  run.interactions.hover.returned.cursor = 'pointer';
  assert.deepEqual(compare(run).filter(c => c.status === 'failed').map(c => c.property), [
    'hover.returned.paint', 'hover.returned.cursor', 'navigation.intermediate.choiceRegion',
  ]);
});

test('observed failure to close a menu survives an inconclusive probe verdict', () => {
  const run = fixture();
  run.navigation.status = 'inconclusive';
  run.navigation.returned.controls = 3;
  run.navigation.returned.scroll = [0, 37];
  run.navigation.paintRestored = false;
  const checks = compare(run).filter(c => c.property.startsWith('navigation.'));
  assert.deepEqual(checks.filter(c => c.status === 'failed').map(c => c.property), [
    'navigation.returned.controlsRestored', 'navigation.returned.scrollPx', 'navigation.returned.paintRestored',
  ]);
  assert.ok(checks.every(c => c.status !== 'passed'));
});

test('missing evidence, ambiguous phases and unstable paint stay unverified', () => {
  assert.equal(controlPlan({}, 'desktop'), null);
  assert.ok(compare({}).every(c => c.status === 'unverified'));
  const run = fixture();
  run.interactions.focus.before.paint = 'unstable';
  run.interactions.hover.samples[0].phase = 'held';
  delete run.navigation.returned;
  const checks = compare(run);
  for (const property of ['focus.held.paint', 'hover.held.hovered', 'navigation.returned.paintRestored']) {
    assert.equal(checks.find(c => c.property === property)?.status, 'unverified');
  }
});

test('mobile uses tap, skips hover and permits one CSS pixel of focus outline drift', () => {
  const reference = fixture();
  reference.navigation.controls = { open: 'tap', close: 'tap', focusReturned: false };
  const run = structuredClone(reference);
  run.interactions.focus.samples[1].styles.outlineWidth = '4px';
  const desktop = compare(run, reference);
  assert.equal(desktop.find(c => c.property === 'focus.held.outlineWidth').status, 'failed');
  run.navigation.controls.open = 'click';
  run.navigation.controls.close = 'click';
  const checks = compare(run, reference, 'mobile');
  assert.ok(!checks.some(c => c.property.startsWith('hover.')));
  assert.equal(checks.find(c => c.property === 'focus.held.outlineWidth').status, 'passed');
  assert.deepEqual(checks.filter(c => c.status === 'failed').map(c => c.property), [
    'navigation.trigger', 'navigation.release',
  ]);
});
