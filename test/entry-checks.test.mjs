import assert from 'node:assert/strict';
import test from 'node:test';
import { compareEntry, entryPlan } from '../src/entry-checks.mjs';

function capture({ text = 100, visual = 400, distance = 40, duration = 200, id = 1, curve = t => t } = {}) {
  const viewport = [900, 600];
  const opening = [];
  for (let ms = 0; ms <= 900; ms += 50) {
    const progress = start => start === null ? 1 : Math.max(0, Math.min(1, (ms - start) / duration));
    opening.push({ ms, viewport, x: 0, y: 0, targets: [
      { id, role: 'text', visible: true, box: [10, 40, 100, 20], opacity: progress(text) },
      { id: id + 1, role: 'visual', visible: true, opacity: 1,
        box: [100 + distance * (1 - curve(progress(visual))), 120, 200, 100] },
    ] });
  }
  return { viewport, heroVisual: { status: 'sampled', dom: { opening } } };
}

function compare(candidate, profile = 'desktop', reference = capture()) {
  const expected = JSON.parse(JSON.stringify(entryPlan(reference, profile)));
  const checks = compareEntry(expected, entryPlan(candidate, profile), profile);
  assert.ok(checks.length && checks.every(check => check.phase === 'entry'));
  return checks;
}

test('matching entry survives renumbered targets and carries only measured data', () => {
  const run = capture({ id: 731 });
  for (const frame of run.heroVisual.dom.opening) {
    frame.targets[0].text = 'PRIVATE';
    frame.screenshot = 'PRIVATE.png';
  }
  assert.doesNotMatch(JSON.stringify(entryPlan(run, 'desktop')), /PRIVATE|"id"|731/);
  assert.ok(compare(run).every(check => check.status === 'passed'));
});

test('reversing entry order fails even though the final frame is identical', () => {
  const reversed = capture({ text: 400, visual: 100 });
  assert.deepEqual(reversed.heroVisual.dom.opening.at(-1), capture().heroVisual.dom.opening.at(-1));
  assert.ok(compare(reversed).some(check => check.property === 'order' && check.status === 'failed'));
});

test('late entry uses the slower recording cadence but a lost intermediate sample is unverified', () => {
  const run = capture();
  for (const frame of run.heroVisual.dom.opening) frame.ms = 1300 + frame.ms * 4;
  assert.ok(compare(run, 'desktop', run).every(check => check.status === 'passed'));
  const sparse = structuredClone(run);
  sparse.heroVisual.dom.opening.splice(4, 1);
  assert.ok(compare(sparse, 'desktop', run).some(check => check.role === 'text' && check.status === 'unverified'));
});

test('delays, duration, travel direction and intermediate motion fail independently', () => {
  for (const [changes, property] of [
    [{ text: 300 }, 'opacity.onsetMs'],
    [{ duration: 400 }, 'x.durationMs'],
    [{ visual: 600 }, 'staggerMs'],
    [{ distance: -40 }, 'x.trajectory'],
    [{ curve: t => t ** 3 }, 'x.trajectory'],
  ]) {
    const run = capture(changes);
    assert.deepEqual(run.heroVisual.dom.opening.at(-1), capture().heroVisual.dom.opening.at(-1));
    assert.ok(compare(run).some(check => check.property === property && check.status === 'failed'), property);
  }
});

test('an additional off-axis excursion fails even when the expected movement is correct', () => {
  const run = capture();
  for (const frame of run.heroVisual.dom.opening) {
    if (frame.ms === 450 || frame.ms === 550) frame.targets[1].box[1] += 10;
    if (frame.ms === 500) frame.targets[1].box[1] += 20;
  }
  assert.ok(compare(run).some(check => check.property === 'y' && check.status === 'failed'));
});

test('trajectory tolerances use CSS pixels per profile', () => {
  const run = capture({ distance: 43 });
  assert.ok(compare(run, 'desktop').every(check => check.status === 'passed'));
  assert.ok(compare(run, 'mobile').some(check => check.property === 'x.trajectory' && check.status === 'failed'));
});

test('observed static roles fail but missing samples cannot establish absence', () => {
  const run = capture({ text: null, visual: null });
  assert.deepEqual(run.heroVisual.dom.opening.at(-1), capture().heroVisual.dom.opening.at(-1));
  assert.ok(compare(run).every(check => check.status === 'failed'));
  const frames = run.heroVisual.dom.opening;
  for (const opening of [[], frames.slice(-1), [frames[0], frames.at(-1)],
    frames.filter(frame => frame.ms <= 100 || frame.ms >= 600)]) {
    run.heroVisual.dom.opening = opening;
    assert.ok(compare(run).every(check => check.status === 'unverified'));
  }
  assert.ok(compare({}).every(check => check.status === 'unverified'));
});

test('a missing role, duplicate moving tracks and unresolved order stay unverified', () => {
  for (const duplicate of [false, true]) {
    const run = capture();
    for (const { targets } of run.heroVisual.dom.opening) {
      if (duplicate) targets.push({ ...targets[0], id: 3 });
      else targets.shift();
    }
    const checks = compare(run);
    assert.ok(checks.some(check => check.role === 'text' && check.status === 'unverified'));
    assert.ok(checks.every(check => check.status !== 'failed'));
  }
  assert.ok(compare(capture({ visual: 100 })).some(check =>
    check.property === 'order' && check.status === 'unverified'));
});
