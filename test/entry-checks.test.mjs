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
  const expected = JSON.parse(JSON.stringify(entryPlan(reference, 'desktop')));
  const checks = compareEntry(expected, entryPlan(candidate, 'desktop'), profile);
  assert.ok(checks.length && checks.every(check => check.phase === 'entry'));
  return checks;
}

function twoTexts(first, second, slide = false) {
  const run = capture({ text: first, visual: second });
  const fade = capture({ text: second });
  for (const [i, { targets }] of run.heroVisual.dom.opening.entries()) {
    targets[1].role = 'text';
    if (!slide) {
      targets[1].box = [10, 120, 100, 20];
      targets[1].opacity = fade.heroVisual.dom.opening[i].targets[0].opacity;
    }
  }
  return run;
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

test('moving a fade to a static text with the same role fails on both targets', () => {
  const reference = twoTexts(100, null);
  const moved = twoTexts(null, 100);
  assert.deepEqual(moved.heroVisual.dom.opening.at(-1), reference.heroVisual.dom.opening.at(-1));
  const checks = compare(moved, 'mobile', reference);
  assert.equal(checks.filter(check => check.property === 'opacity' && check.status === 'failed').length, 2);
});

test('mobile order distinguishes two text entrances within the timing tolerance', () => {
  for (const slide of [true, false]) {
    const reference = twoTexts(100, 200, slide);
    const reversed = twoTexts(200, 100, slide);
    assert.deepEqual(reversed.heroVisual.dom.opening.at(-1), reference.heroVisual.dom.opening.at(-1));
    const checks = compare(reversed, 'mobile', reference);
    assert.deepEqual(checks.filter(check => check.status !== 'passed').map(check => [check.property, check.status]),
      [['order', 'failed']]);
  }
});

test('a fade and a slide on the same title must retain their order', () => {
  function title(text, visual) {
    const run = capture({ text, visual });
    for (const { targets } of run.heroVisual.dom.opening) {
      targets[0].box[1] = targets.pop().box[0];
    }
    return run;
  }
  const rows = compare(title(200, 100), 'mobile', title(100, 200));
  assert.ok(rows.some(row => row.property === 'order' && row.status === 'failed'));
});

test('same-role fades match by final geometry despite renumbering, reordering and pixel drift', () => {
  const run = twoTexts(100, 200);
  for (const { targets } of run.heroVisual.dom.opening) {
    targets.reverse();
    targets[0].id = 731;
    targets[1].id = 732;
    targets[0].box[1] += 2;
  }
  assert.doesNotMatch(JSON.stringify(entryPlan(run, 'desktop')), /"id"|731|732/);
  const checks = compare(run, 'mobile', twoTexts(100, 200));
  assert.ok(checks.every(check => check.status === 'passed'));
  assert.ok(checks.some(check => check.property === 'staggerMs'));
});

test('a nearby static text makes correspondence ambiguous in either direction', () => {
  const single = capture({ visual: null });
  const ambiguous = structuredClone(single);
  for (const { targets } of ambiguous.heroVisual.dom.opening) {
    targets.push({ ...targets[0], id: 3, opacity: 1, box: [10, 42, 100, 20] });
  }
  for (const [a, b] of [[single, ambiguous], [ambiguous, single]]) {
    assert.ok(compare(a, 'mobile', b).every(check => check.status === 'unverified'));
  }
});

test('an SVG and its equal-sized child remain distinct when only the graphic moves', () => {
  const reference = capture();
  for (const { targets } of reference.heroVisual.dom.opening) {
    targets[1].graphic = true;
    targets.push({ ...targets[1], graphic: false, id: 3, box: [100, 120, 200, 100] });
  }
  assert.ok(compare(reference, 'desktop', reference).every(row => row.status === 'passed'));
});

test('late entry uses the slower recording cadence but a lost intermediate sample is unverified', () => {
  const run = capture();
  for (const frame of run.heroVisual.dom.opening) frame.ms = 1300 + frame.ms * 4;
  assert.ok(compare(run, 'desktop', run).every(check => check.status === 'passed'));
  const sparse = structuredClone(run);
  sparse.heroVisual.dom.opening.splice(4, 1);
  assert.ok(compare(sparse, 'desktop', run).some(check => check.role === 'text' && check.status === 'unverified'));
});

test('sampling the same fade on different frame boundaries preserves its trajectory', () => {
  const fade = offset => {
    const run = capture({ visual: null });
    for (const frame of run.heroVisual.dom.opening) {
      frame.ms = 1300 + frame.ms * 4 + offset;
      frame.targets[0].opacity = Math.min(1, Math.max(0, (frame.ms - 2200) / 900));
    }
    return run;
  };
  assert.ok(compare(fade(90), 'desktop', fade(0)).every(row => row.status === 'passed'));
  const fast = (offset, curve) => {
    const run = capture();
    for (const [i, frame] of run.heroVisual.dom.opening.entries()) {
      frame.ms = offset + i * 67;
      const progress = curve(Math.min(1, Math.max(0, (frame.ms - 200) / 200)));
      frame.targets[0].opacity = progress;
      frame.targets[1].box[0] = 200 - 100 * progress;
    }
    return run;
  };
  const ease = t => {
    const bezier = (s, a, b) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3;
    if (t === 0 || t === 1) return t;
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (bezier(mid, .25, .25) < t) lo = mid;
      else hi = mid;
    }
    return bezier(hi, .1, 1);
  };
  for (const curve of [t => t, ease]) {
    assert.ok(compare(fast(33, curve), 'desktop', fast(0, curve)).every(row => row.status === 'passed'));
  }
  assert.ok(compare(fast(33, ease), 'desktop', fast(0, t => t)).some(row =>
    row.property === 'x.trajectory' && row.status === 'failed'));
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
