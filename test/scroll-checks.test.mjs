import assert from 'node:assert/strict';
import test from 'node:test';
import { compareScroll, scrollPlan } from '../src/scroll-checks.mjs';
import { scrollJourney } from '../src/scroll-journey.mjs';
import { documentTravel } from '../scripts/journey-matrix/evidence.mjs';

function run(inputMethod = 'wheel', node = 1) {
  const viewport = inputMethod === 'touch' ? [390, 844] : [800, 600];
  const path = [
    ['opening', 0, 0], ['forward', 240, 240], ['settled', 240, 0], ['hold', 240, 0],
    ['reverse', 80, -160], ['return', 240, 160], ['forward', 480, 240], ['end', 480, 0],
  ];
  const frames = path.map(([phase, y, input], id) => ({
    id, phase, input, y, max: 480, root: 'document', viewport, image: 'private-image.png',
    rows: [{ id: node, parent: 0, kind: 'media', position: 'static', text: 'private-text',
      box: [y / 2, 400 - y * .75, 100, 80], opacity: y / 480, transform: `matrix(1,0,0,1,0,${y / 4})` }],
  }));
  return { viewport, orderedScroll: { status: 'captured', termination: 'bottom', consent: { status: 'not-observed' },
    inputMethod, frames, ...documentTravel(frames) } };
}

const plan = (capture, profile = 'desktop') => JSON.parse(JSON.stringify(scrollPlan(capture, profile)));

test('a matched journey passes across independent node IDs and stores only anonymous measurements', () => {
  const expected = plan(run());
  const result = compareScroll(expected, plan(run('wheel', 9)), 'desktop');
  assert.doesNotMatch(JSON.stringify([expected, result]), /private-/);
  assert.ok(result.every(c => c.phase === 'scroll' && c.role === 'media' && c.status === 'passed'));
  for (const step of ['hold', 'reverse', 'motion', 'return']) {
    assert.ok(result.some(c => c.property.includes(step)));
  }
  assert.equal(result.find(c => c.property.endsWith('motion.residual')).expected, 40);
});

test('a sampled defect fails at its own step despite an identical last frame', () => {
  const reference = run();
  for (const [property, change] of [
    ['hold.dx', f => f[3].rows[0].box[0] += 20],
    ['reverse.residual', f => f[4].rows[0].box[1] = 400 - f[4].y],
    ['reverse.opacity', f => f[4].rows[0].opacity = f[3].rows[0].opacity],
    ['motion.dx', f => f[4].rows[0].box[0] = f[3].rows[0].box[0]],
    ['return.dx', f => f[5].rows[0].box[0] += 20],
    ['return.scrollDy', f => f[5].y -= 20],
  ]) {
    const candidate = run();
    const { frames } = candidate.orderedScroll;
    change(frames);
    Object.assign(candidate.orderedScroll, documentTravel(frames));
    assert.deepEqual(frames.at(-1), reference.orderedScroll.frames.at(-1));
    if (property.startsWith('return')) assert.equal(scrollJourney(candidate.orderedScroll, frames).status, 'unverified');
    const result = compareScroll(plan(reference), plan(candidate), 'desktop');
    assert.ok(result.some(c => c.property.endsWith(property) && c.status === 'failed'), property);
  }
});

test('ordinary document displacement cannot stand in for a measured effect', () => {
  const reference = run();
  const candidate = run();
  const { frames } = candidate.orderedScroll;
  for (const f of frames) {
    const row = f.rows[0];
    row.box = [240, 520 - f.y, 100, 80];
    row.opacity = 1;
    row.transform = 'none';
  }
  assert.deepEqual(frames.at(-1).rows[0].box, reference.orderedScroll.frames.at(-1).rows[0].box);
  const result = compareScroll(plan(reference), plan(candidate), 'desktop');
  const motion = result.find(c => c.property.endsWith('motion.residual'));
  assert.equal(motion.status, 'failed');
  assert.equal(motion.actual, 0);
  assert.equal(compareScroll(plan(candidate), plan(candidate), 'desktop')[0].status, 'unverified');
});

test('matching final motion cannot hide a hold excursion, zoom or forward displacement', () => {
  const reference = run();
  for (const frame of reference.orderedScroll.frames) {
    frame.rows.push({ id: 2, parent: 0, kind: 'text', box: [50, 300 - frame.y, 90, 40], opacity: 1 });
  }
  for (const [frame, index, axis, delta, property] of [
    [4, 1, 0, 80, 'reverse.dx'], [3, 1, 0, 80, 'hold.dx'], [4, 1, 2, 90, 'reverse.width'],
    [1, 0, 0, 120, 'forward.dx'],
  ]) {
    const candidate = structuredClone(reference);
    const row = candidate.orderedScroll.frames[frame].rows[index];
    row.box[axis] += delta;
    const checks = compareScroll(plan(reference), plan(candidate), 'desktop');
    assert.ok(checks.some(c => c.role === row.kind && c.property.endsWith(property) && c.status === 'failed'));
  }
});

test('wheel and touch comparisons apply their own pixel tolerance', () => {
  for (const [input, profile, status] of [['wheel', 'desktop', 'failed'], ['touch', 'mobile', 'passed']]) {
    const candidate = run(input);
    candidate.orderedScroll.frames[5].rows[0].box[0] += 3;
    const checks = compareScroll(plan(run(input), profile), plan(candidate, profile), profile);
    assert.equal(checks.find(c => c.property.endsWith('return.dx')).status, status);
  }
});

test('different swipe distances leave the effect unverified even when the endpoint matches', () => {
  const candidate = run('touch');
  const trace = candidate.orderedScroll;
  const frame = trace.frames[1];
  frame.y += 24;
  frame.rows[0].box[0] += 12;
  Object.assign(trace, documentTravel(trace.frames));
  const checks = compareScroll(plan(run('touch'), 'mobile'), plan(candidate, 'mobile'), 'mobile');
  assert.equal(checks.find(row => row.property === 'travel').status, 'passed');
  assert.equal(checks.find(row => row.property === 'frame1.forward').status, 'unverified');
  assert.deepEqual(checks.filter(row => row.status === 'failed'), []);
});

test('the transition into a hold and the final settle cannot hide an excursion', () => {
  const candidate = run();
  for (const frame of candidate.orderedScroll.frames.slice(2, -1)) frame.rows[0].box[0] += 100;
  const failures = compareScroll(plan(run()), plan(candidate), 'desktop').filter(row => row.status === 'failed');
  assert.deepEqual(failures.map(row => row.property), ['frame2.settled.dx', 'frame7.end.dx']);
});

test('missing, interrupted, unmatched or ambiguous journeys cannot establish a verdict', () => {
  const expected = plan(run());
  for (const change of [
    t => t.frames.splice(5, 1),
    t => t.frames[5].rows.pop(),
    t => t.frames[4].rows[0].parent++,
    t => t.frames[3].rows.push({ ...t.frames[3].rows[0], id: 9 }),
    t => t.frames[4].input++,
    t => t.frames[4].input = 160,
    t => delete t.frames[4].input,
    t => t.inputMethod = 'touch',
    t => t.consent.status = 'changed-or-inconclusive',
    t => t.consent.status = 'dismissed-comparable',
    t => delete t.consent,
    t => t.termination = 'limit',
    t => t.frames[4].truncated = true,
    t => t.frames[4].viewport = [],
    t => t.frames[5].rows = [null],
    t => t.frames = [],
  ]) {
    const candidate = run();
    change(candidate.orderedScroll);
    const result = compareScroll(expected, plan(candidate), 'desktop');
    const cycle = result.filter(c => !c.property.includes('.forward.'));
    assert.ok(cycle.length && cycle.every(c => c.status === 'unverified' && c.reason), String(change));
    assert.ok(result.every(c => c.status !== 'failed'), String(change));
  }
  assert.equal(scrollPlan({}, 'desktop'), null);
  assert.equal(compareScroll(null, null, 'desktop')[0].status, 'unverified');
});
