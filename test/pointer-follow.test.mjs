import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyPointer, commonPointer, comparePointer, pointerInstructions, portablePointer } from '../src/pointer-follow.mjs';

function capture() {
  const viewport = [600, 400];
  const phases = ['center', 'edge', 'hold', 'return', 'settle', 'leave', 'end'];
  const trials = ['idle', 'path', 'path'].map(stimulus => ({
    stimulus, box: [150, 100, 300, 200],
    samples: phases.map((phase, i) => {
      const dx = stimulus === 'idle' ? 0 : [0, 3, 22, 18, 0, 0, 0][i];
      return { phase, ms: [0, 50, 450, 500, 900, 950, 1350][i], x: 300 + dx, paint: dx / 100,
        ...(phase === 'hold' && { direction: 'right', sinceEdge: 0.19 }) };
    }),
  }));
  return { settings: { pointerFollow: true, profiles: { desktop: viewport } }, runs: { desktop: {
    captureId: 'one', status: 'captured', consent: { status: 'not-observed' },
    entryAvailability: { status: 'available-candidate' }, pointerFollow: { version: 1, captureId: 'one', viewport, trials },
  } } };
}

test('unobserved return and exit stay out of instructions and verification', () => {
  const input = capture();
  for (const path of input.runs.desktop.pointerFollow.trials.slice(1)) {
    for (const s of path.samples.slice(3)) Object.assign(s, { x: 322, paint: 0.22 });
  }
  const effect = portablePointer(classifyPointer(input));
  assert.equal(effect.lag, 'delayed');
  assert.doesNotMatch(pointerInstructions({ desktop: { pointerFollow: effect } }).join(' '), /restore|leaves/);
  assert.deepEqual(comparePointer(effect, input).map(row => row.property), ['trigger', 'region', 'direction', 'lag']);
});

test('uncertain recovery preserves the independent observations within and across captures', () => {
  const input = capture();
  const reference = classifyPointer(input);
  for (const path of input.runs.desktop.pointerFollow.trials.slice(1)) {
    Object.assign(path.samples[3], { x: 300, paint: 0 });
    const effect = portablePointer(classifyPointer(input));
    assert.equal(effect.direction, 'right');
    assert.deepEqual(commonPointer(reference, effect), { ...reference, recovery: null, exit: null });
  }
});

test('a container that jumps while its artwork settles retains both visible delays', () => {
  const input = capture();
  for (const path of input.runs.desktop.pointerFollow.trials.slice(1)) {
    path.samples[1].x = 322;
    path.samples[3].x = 300;
  }
  const effect = classifyPointer(input);
  assert.equal(effect.lag, 'delayed');
  assert.equal(effect.recovery, 'delayed');
});

test('an immediate candidate misses only the two measured delays', () => {
  const input = capture();
  const expected = classifyPointer(input);
  for (const path of input.runs.desktop.pointerFollow.trials.slice(1)) {
    Object.assign(path.samples[1], { x: 322, paint: 0.22 });
    path.samples[2].sinceEdge = 0;
    Object.assign(path.samples[3], { x: 300, paint: 0 });
  }
  assert.deepEqual(comparePointer(expected, input).filter(row => row.status === 'failed').map(row => row.property),
    ['lag', 'recovery']);
});

test('a small start offset does not hide a loop that follows the same trajectory at rest', () => {
  const input = capture();
  const expected = classifyPointer(input);
  const [idle, a] = input.runs.desktop.pointerFollow.trials;
  idle.samples = structuredClone(a.samples);
  a.box[0] += 5;
  for (const s of a.samples) s.x += 5;
  assert.equal(comparePointer(expected, input).find(row => row.property === 'trigger').status, 'failed');
});

test('stale, unmatched, invisible and unrepeatable trials cannot impose a pointer requirement', () => {
  for (const change of [
    t => { t.captureId = 'another'; },
    t => { t.trials[2].box[0] += 50; },
    t => { t.trials[1].samples[2].paint = 0; },
    t => { t.trials[1].samples[2].ms += 350; },
    t => { t.trials[2].samples[2].x = 278; },
    t => { t.trials[0].samples[2].x = 322; },
    t => { t.trials.pop(); },
  ]) {
    const input = capture();
    change(input.runs.desktop.pointerFollow);
    assert.equal(portablePointer(classifyPointer(input)), undefined);
  }
});
