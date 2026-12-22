import assert from 'node:assert/strict';
import test from 'node:test';
import { compareScroll, scrollPlan } from '../src/scroll-checks.mjs';
import { scrollJourney } from '../src/scroll-journey.mjs';
import { documentTravel } from '../scripts/journey-matrix/evidence.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';
import { scrollChecksum, validateProjection } from '../src/capture-scope.mjs';
import { summarizeOrderedScroll } from '../src/ordered-scroll-analysis.mjs';
import { reusePrompt } from '../src/compose.mjs';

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

function layers(input = 'wheel', node = 1) {
  const capture = run(input, node);
  const trace = capture.orderedScroll;
  const { frames } = trace;
  frames.splice(1, 0, { ...structuredClone(frames[1]), input: 120, y: 120 });
  frames[2].input = 120;
  for (const [i, frame] of frames.entries()) {
    frame.id = i;
    const x = Math.max(0, frame.y - 120) / 3, scale = 1 + x / 200;
    const background = { id: node + 3, box: [-frame.y / 4, 0, 600, 450], opacity: 1 };
    const crop = { parent: node + 2, box: [120, 120, 140, 100], background, opacity: 1 };
    frame.rows = [
      { ...frame.rows[0], tag: 'img', parent: node + 1, crop, transform: `matrix(${scale},0,0,${scale},${x},0)`,
        box: [90 + x - (scale - 1) * 100, 170 - scale * 80, 200 * scale, 160 * scale] },
      { id: node + 1, parent: node + 2, kind: 'layer', box: crop.box },
      { id: node + 3, parent: node + 2, kind: 'layer', box: background.box },
    ];
  }
  Object.assign(trace, documentTravel(frames));
  return capture;
}

function specFor(capture, name) {
  const measured = summarizeOrderedScroll(capture.orderedScroll);
  return buildSpec({ version: 1, profiles: { [name]: { viewport: capture.viewport } }, orderedScroll: { [name]: measured } });
}

test('portable paths keep an anonymous image scale, static aperture and earlier signed background motion', () => {
  for (const [input, name] of [['wheel', 'desktop'], ['touch', 'mobile']]) {
    const capture = layers(input);
    const expected = plan(capture, name);
    const spec = specFor(capture, name);
    validateProjection(spec);
    const { layerPaths } = spec.profiles[name];
    assert.deepEqual(layerPaths, expected.layerPaths);
    assert.deepEqual(layerPaths.onset, { background: 1, foreground: 2, crop: null });
    assert.equal(layerPaths.samples[2].foreground.scaleX, 1.2);
    assert.equal(layerPaths.samples[2].crop.width, layerPaths.samples[0].crop.width);
    assert.equal(layerPaths.samples[2].background.dx, Math.round(-60 / capture.viewport[0] * 1e6) / 1e6);
    assert.deepEqual(layerPaths.samples.slice(3, 7).map(s => s.phase), ['settled', 'hold', 'reverse', 'return']);
    const prompt = reusePrompt(spec, 'New work');
    assert.match(prompt, /independent.*scaleX.*crop.*background/);
    assert.doesNotMatch(prompt, /private-|"(node|id|parent|transform|classes|tag)"|\.png/);
    const checks = compareScroll(expected, plan(layers(input, 31), name), name);
    assert.ok(checks.every(row => row.status === 'passed'));
    for (const role of ['foreground', 'crop', 'background']) {
      assert.ok(checks.some(row => row.role === role && row.property.startsWith('layerPaths.')));
    }
    layerPaths.samples[1].background.dx *= -1;
    assert.throws(() => validateProjection(spec));
    assert.throws(() => validateSpec(spec));
    const profile = spec.profiles[name];
    layerPaths.samples[1].foreground.selector = 'private-name';
    profile.scrollReceipt = scrollChecksum(name, capture.viewport, profile.scroll, layerPaths);
    assert.throws(() => validateSpec(spec));
  }
});

test('identical endpoints cannot mask a reversed path, swapped onset, shared zoom, hold drift or false reverse', () => {
  const reference = layers();
  const expected = plan(reference);
  const faded = layers();
  faded.orderedScroll.frames[4].rows[0].opacity = 0;
  assert.ok(compareScroll(expected, plan(faded), 'desktop').some(row =>
    row.role === 'media' && row.property.endsWith('hold.opacity') && row.status === 'failed'));
  for (const [role, property, mutate] of [
    ['background', 'forward.dx', rows => rows[1].crop.background.box[0] *= -1],
    ['foreground', 'onset', rows => { rows[1].box[0] += 20; rows[1].crop.background.box[0] = 0; }],
    ['crop', 'forward.width', rows => rows[2].crop.box[2] *= 1.2],
    ['foreground', 'forward.scaleX', rows => rows[2].transform = 'none'],
    ['foreground', 'hold.dy', rows => rows[4].box[1] += 40],
    ['background', 'reverse.dx', rows => rows[5].crop.background.box[0] = -60],
    ['background', 'reverse.opacity', rows => rows[5].crop.background.opacity = .1],
    ['background', 'return.stable', rows => {
      rows[4].crop.background.box[0] += 2;
      rows[6].crop.background.box[0] -= 2;
    }],
    ['foreground', 'return.dx', rows => rows[6].box[0] += 30],
  ]) {
    const candidate = layers();
    const { frames } = candidate.orderedScroll;
    mutate(frames.map(frame => frame.rows[0]));
    assert.deepEqual(frames[0], reference.orderedScroll.frames[0]);
    assert.deepEqual(frames.at(-1), reference.orderedScroll.frames.at(-1));
    const checks = compareScroll(expected, plan(candidate), 'desktop');
    assert.ok(checks.some(row => row.role === role && row.property.startsWith('layerPaths.') &&
      row.property.endsWith(property) && row.status === 'failed'), `${role}.${property}`);
  }
  const still = layers();
  for (const frame of still.orderedScroll.frames) {
    const { background } = frame.rows[0].crop;
    background.box[0] = 0;
  }
  assert.equal(specFor(still, 'desktop').profiles.desktop.layerPaths, undefined);
  assert.ok(compareScroll(expected, plan(still), 'desktop').some(row => row.role === 'background' && row.status === 'failed'));
  for (const frame of still.orderedScroll.frames) {
    const { background } = frame.rows[0].crop;
    background.box[1] = -frame.y;
  }
  assert.equal(specFor(still, 'desktop').profiles.desktop.layerPaths, undefined);
});

test('delayed background movement survives export and fails in the opposite direction', () => {
  function delayed(offset) {
    const capture = layers();
    for (const frame of capture.orderedScroll.frames) {
      frame.rows[0].crop.background.box[0] = ['settled', 'hold', 'return'].includes(frame.phase) ? offset : 0;
    }
    return capture;
  }
  const reference = delayed(60);
  const spec = specFor(reference, 'desktop');
  assert.equal(spec.profiles.desktop.layerPaths.onset.background, 3);
  assert.match(reusePrompt(spec, 'New work'), /forward or settled/);
  const checks = compareScroll(plan(reference), plan(delayed(-60)), 'desktop');
  assert.ok(checks.some(row => row.role === 'background' && row.property.endsWith('settled.dx') && row.status === 'failed'));
});

test('the opening crop offset survives export and controls intermediate overlap', () => {
  const reference = layers(), shifted = layers();
  for (const frame of shifted.orderedScroll.frames) frame.rows[0].crop.box[0] -= 95;
  const source = specFor(reference, 'desktop').profiles.desktop.layerPaths;
  const target = specFor(shifted, 'desktop').profiles.desktop.layerPaths;
  assert.notDeepEqual(source.origin.foreground, target.origin.foreground);
  assert.ok(compareScroll(plan(reference), plan(shifted), 'desktop').some(row =>
    row.role === 'foreground' && row.property.includes('hold') && row.status === 'failed'));
});

test('a shared mobile zoom cannot approximate two distinct projected scales', () => {
  function zoom(image, backdrop) {
    const capture = layers('touch');
    for (const [i, frame] of capture.orderedScroll.frames.entries()) {
      const active = [2, 3, 4, 6].includes(i);
      const [row] = frame.rows;
      const scale = active ? image : 1;
      row.transform = `matrix(${scale},0,0,${scale},0,0)`;
      const box = factor => [200 - factor * 100, 200 - factor * 100, factor * 200, factor * 200];
      row.box = box(scale);
      row.crop.background.box = box(active ? backdrop : 1);
    }
    return plan(capture, 'mobile');
  }
  const checks = compareScroll(zoom(1.041, 1.068), zoom(1.05, 1.05), 'mobile');
  assert.ok(checks.some(row => row.property.includes('forward') && row.status === 'failed'), 'shared zoom passed');
});

test('shared motion cannot erase a relative reversal within individual mobile tolerances', () => {
  function scene(independent) {
    const capture = layers('touch');
    for (const [i, frame] of capture.orderedScroll.frames.entries()) {
      const [image] = frame.rows;
      const direction = independent && i >= 2 && i <= 6 ? (i === 5 ? -1 : 1) : 0;
      const size = 180 + frame.y / 10;
      const center = 140 + frame.y / 5;
      const bounds = sign => {
        const width = size + sign * direction * .72;
        return [center + sign * direction * 1.9 - width / 2, 80, width, 160];
      };
      image.box = bounds(1);
      image.crop.background.box = bounds(-1);
    }
    return plan(capture, 'mobile');
  }
  const checks = compareScroll(scene(true), scene(false), 'mobile');
  for (const key of ['dx', 'width']) {
    const prefix = `.reverse.relativeTo.foreground.${key}`;
    assert.equal(checks.find(row => row.property.endsWith(prefix))?.status, 'passed');
    assert.equal(checks.find(row => row.property.endsWith(`${prefix}.delta`))?.status, 'failed');
  }
});

test('nearby positions cannot hide a missing or opposite reversal', () => {
  for (const [input, profile, reverse, candidateReverse, margin] of [
    ['touch', 'mobile', 52, 56, 4],
    ['wheel', 'desktop', 57, 59, 2],
  ]) {
    const path = (hold, back) => {
      const capture = layers(input);
      for (const [i, x] of [hold, hold, hold, back, hold].entries()) {
        capture.orderedScroll.frames[i + 2].rows[0].crop.background.box[0] = x;
      }
      return plan(capture, profile);
    };
    const checks = compareScroll(path(60, reverse), path(60 - margin, candidateReverse), profile);
    for (const step of ['reverse', 'return']) {
      const status = suffix => checks.find(row => row.role === 'background' && row.property.endsWith(`.${step}.${suffix}`))?.status;
      assert.equal(status('dx'), 'passed');
      assert.equal(status('dx.delta'), 'failed');
    }
  }
});

test('layer binding abstains on ambiguity, gaps, changed identity, incomparable travel and missing return', () => {
  const expected = plan(layers());
  for (const change of [
    frames => frames[2].rows.push({ ...frames[2].rows[0], id: 90 }),
    frames => delete frames[1].rows[0].crop,
    frames => delete frames[2].rows[0].crop.background,
    frames => delete frames[5].rows[0].crop.background.box,
    frames => frames[2].rows[0].crop.background.id++,
    frames => frames[2].id++,
    frames => frames[4].root = 'nested',
    frames => frames[6].y -= 24,
    frames => frames.splice(6, 1),
  ]) {
    const candidate = layers();
    change(candidate.orderedScroll.frames);
    Object.assign(candidate.orderedScroll, documentTravel(candidate.orderedScroll.frames));
    const checks = compareScroll(expected, plan(candidate), 'desktop');
    assert.ok(checks.some(row => row.property === 'layerPaths' && row.status === 'unverified'), String(change));
    assert.equal(specFor(candidate, 'desktop').profiles.desktop.layerPaths, undefined, String(change));
  }
});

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
