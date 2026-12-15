import assert from 'node:assert/strict';
import test from 'node:test';
import { compareControls, controlPlan } from '../src/control-checks.mjs';

function fixture(viewport = [1280, 720]) {
  const position = [...viewport, 0, 0];
  const focusState = focused => ({
    position, focused, paint: focused ? 'changed' : 'baseline',
    styles: { outlineWidth: focused ? '3px' : '0px', transform: 'none' },
  });
  const focus = {
    box: { x: 50, y: 10, width: 80, height: 40 },
    status: 'sampled', method: 'locator-focus', role: 'button', trigger: 'programmatic-focus', release: 'blur',
    before: focusState(false), samples: [{ phase: 'early', ...focusState(true) }, { phase: 'held', ...focusState(true) }],
    returned: focusState(false),
  };
  const hover = {
    box: { x: 200, y: 10, width: 100, height: 40 },
    status: 'sampled', method: 'hover', role: 'link', trigger: 'pointer-enter', release: 'pointer-leave',
    before: { position, hovered: false, paint: 'baseline', cursor: 'auto' },
    samples: [
      { position, phase: 'early', hovered: true, paint: 'baseline', cursor: 'pointer' },
      { position, phase: 'held', hovered: true, paint: 'changed', cursor: 'pointer' },
    ],
    returned: { position, hovered: false, paint: 'baseline', cursor: 'auto' },
  };
  const navigation = {
    status: 'observed-reversible', controls: { open: 'keyboard', close: 'escape', focusReturned: true },
    before: { viewport, controls: 1, scroll: [0, 0] }, returned: { viewport, controls: 1, scroll: [0, 0] }, paintRestored: true,
    samples: [
      { viewport, scroll: [0, 0], phase: 'early', controls: 1, choiceRegion: 'closed' },
      { viewport, scroll: [0, 0], phase: 'intermediate', controls: 3, choiceRegion: 'distinct' },
      { viewport, scroll: [0, 0], phase: 'settled', controls: 3, choiceRegion: 'open' },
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

test('focus, hover and menu comparisons require matching measured viewports and scroll positions', () => {
  const run = fixture();
  const { focus, hover } = run.interactions;
  for (const state of [focus.before, ...focus.samples, focus.returned]) state.position = [1280, 720, 0, 500];
  for (const state of [hover.before, ...hover.samples, hover.returned]) state.position = [900, 720, 0, 0];
  for (const state of [run.navigation.before, ...run.navigation.samples, run.navigation.returned]) state.scroll = [20, 0];
  assert.deepEqual([...new Set(compare(run).map(c => c.status))], ['unverified']);
});

test('missing or inconsistent conditions cannot verify a control journey', () => {
  const run = fixture();
  delete run.interactions.focus.samples[0].position;
  run.interactions.hover.returned.position = [1280, 720, 15, 0];
  delete run.navigation.before.viewport;
  assert.deepEqual([...new Set(compare(run).map(c => c.status))], ['unverified']);
  assert.deepEqual([...new Set(compare(run, run).map(c => c.status))], ['unverified']);
});

test('an unrelated button with the same treatment is not a matched focus target', () => {
  const run = fixture();
  run.interactions.focus.box.x = 990;
  delete run.interactions.hover.box;
  const rows = compare(run).filter(row => !row.property.startsWith('navigation.'));
  assert.ok(rows.length && rows.every(row => row.status === 'unverified'));
});

test('popup expansion is functional evidence and does not prove visible disclosure', () => {
  const reference = fixture();
  const hover = reference.interactions.hover;
  for (const state of [hover.before, ...hover.samples, hover.returned]) {
    state.popup = true;
    state.expanded = state.hovered;
  }
  const candidate = structuredClone(reference);
  for (const sample of candidate.interactions.hover.samples) sample.expanded = false;
  const checks = compare(candidate, reference);
  assert.deepEqual(checks.filter(row => row.status === 'failed').map(row => row.property),
    ['hover.early.expanded', 'hover.held.expanded']);
  const equivalent = compare(reference, reference);
  assert.ok(equivalent.some(row => row.property === 'hover.held.expanded' && row.dimension === 'functional' &&
    row.status === 'passed'));
  assert.ok(equivalent.some(row => row.property === 'hover.held.disclosure' && row.dimension === 'visual' &&
    row.status === 'unverified'));
});

test('an extra focus zoom fails even with matching paint, outline and return', () => {
  const run = fixture();
  run.interactions.focus.samples[1].styles.transform = 'matrix(2, 0, 0, 2, 0, 0)';
  for (const checks of [compare(run), compare(fixture(), run)]) {
    assert.deepEqual(checks.filter(c => c.status !== 'passed').map(c => [c.property, c.status]), [
      ['focus.held.transform', 'failed'],
    ]);
  }
});

test('missing or unsafe style measurements are not evidence of an unchanged treatment', () => {
  const run = fixture();
  run.interactions.focus.samples[1].styles.transform = 'matrix(2, 0, 0, 2, 0, 0)';
  const reference = fixture();
  reference.interactions.focus.samples[1].styles.transform = 'url(private.png)';
  delete run.interactions.focus.before.styles.outlineWidth;
  const checks = compare(run, reference);
  assert.doesNotMatch(JSON.stringify(checks), /private/);
  for (const property of ['focus.held.transform', 'focus.held.outlineWidth']) {
    assert.equal(checks.find(c => c.property === property)?.status, 'unverified');
  }
  const focus = reference.interactions.focus;
  for (const state of [focus.before, ...focus.samples, focus.returned]) delete state.styles.transform;
  assert.equal(compare(run, reference).find(c => c.property === 'focus.held.transform')?.status, 'unverified');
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

test('a restored appearance cannot hide focus or hover retained after release', () => {
  const reference = fixture();
  for (const [kind, flag] of [['hover', 'focused'], ['focus', 'hovered']]) {
    const action = reference.interactions[kind];
    for (const state of [action.before, ...action.samples, action.returned]) state[flag] = false;
    const candidate = structuredClone(reference);
    candidate.interactions[kind].returned[flag] = true;
    const failed = compare(candidate, reference).filter(row => row.status === 'failed');
    assert.deepEqual(failed.map(row => [row.dimension, row.property]), [['functional', `${kind}.returned.${flag}`]]);
  }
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
  const reference = fixture([390, 844]);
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
