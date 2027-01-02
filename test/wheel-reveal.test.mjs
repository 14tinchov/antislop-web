import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { captureGaps, startAttempt } from '../src/attempt.mjs';
import { capture } from '../src/capture.mjs';
import { assessCoverage } from '../src/coverage.mjs';
import { openingClock } from '../src/entry-availability.mjs';
import { fixedResponse, fixedSchedule, matchesPaint, openingPaint, sceneChange, verifyFixedFrames } from '../src/fixed-scene.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';
import { generationInput, portableBrief } from '../src/style.mjs';
import { loadFixedStory } from '../src/fixed-story.mjs';
import { prepareSpecialists } from '../src/specialists.mjs';
import { assessResponses, reusePrompt } from '../src/compose.mjs';
import { worksheet } from '../src/human-review.mjs';
import { compareVisual, visualPlan } from '../src/visual-checks.mjs';
import { openingProbeBudget } from '../src/wheel-reveal-probe.mjs';
import { classifyWheelReveal, portableReveal } from '../src/wheel-reveal.mjs';
import { serveOpenings } from '../test-support/interactive-opening.mjs';

function evidence(captureId = 'run') {
  const viewport = [600, 400];
  const before = { ms: 1800, endMs: 1840, viewport, stable: true, y: 0, peakY: 0,
    panel: 0, signature: 'a'.repeat(64), paint: 'b'.repeat(64) };
  const after = { ...before, ms: 3300, endMs: 3340, panel: 1, signature: 'c'.repeat(64), paint: 'd'.repeat(64),
    changedFraction: 1, panelFraction: .9 };
  const probe = {
    status: 'sampled', event: { trusted: true }, input: { kind: 'wheel', deltaY: 600, point: [300, 200] },
    context: { nestedMaxScrollY: null, visibleScrollRegion: false },
    samples: [0, 45, 150, 500].map(ms => ({ ms, scrollY: 0, nestedY: null })),
  };
  const trials = ['idle', 'wheel', 'wheel'].map((stimulus, i) => structuredClone({
    id: `${captureId}-visit-${i}`, profile: 'desktop', captureId, stimulus,
    reset: { status: 'available-candidate', timeOrigin: 120 + i, readyMs: 20, loadMs: 30, viewport, scroll: [0, 0] },
    before, after: i ? after : { ...before, ms: 3300, endMs: 3340, changedFraction: 0 },
    changedBeforeInput: false, events: i ? [{ trusted: true, deltaY: 600, ms: 1900, panel: 0 }] : [], probe: i ? probe : null,
  }));
  const wheelReveal = { version: 1, profile: 'desktop', browser: 'test', url: 'test', channel: 'chromium',
    captureId, viewport, cost: { contexts: 3, forward: 2, reverse: 0, elapsedMs: 3600 }, trials };
  const state = { viewport, scroll: [0, 0], cover: 0, paintedCover: 0, paintTransition: 0, ready: 'complete' };
  const desktop = { status: 'captured', captureId, viewport, finalUrl: 'test', scrollOffset: [0, 0],
    capped: false, fontsReady: true, samples: [{ inViewport: true, tag: 'section' }],
    checkpoints: [{ action: 'initial', early: { scrollY: 0 }, late: { scrollY: 0 } }],
    entryAvailability: { status: 'available-candidate', selected: 0, samples: [
      { id: 0, phase: 'content-candidate', comparable: true, before: state, after: state, delta: 0 },
    ] }, consent: { status: 'not-observed' }, wheelReveal };
  return { version: 1, target: 'test', browser: 'test', runs: { desktop }, settings: {
    wheelReveal: true, channel: 'chromium', deviceScaleFactor: 1, profiles: { desktop: viewport },
    firstViewWaitMs: 0, checkScrollDelayMs: [160, 440],
  } };
}

test('an identical painted replacement without input contradicts only the wheel attribution', () => {
  const input = evidence();
  const [idle, a] = input.runs.desktop.wheelReveal.trials;
  const original = structuredClone(input);
  const effect = classifyWheelReveal(input);
  assert.deepEqual(input, original);
  assert.deepEqual(effect, { trigger: 'wheel-down', response: 'panel-replaced', documentTravelPx: 0 });
  idle.after = structuredClone(a.after);
  assert.deepEqual(classifyWheelReveal(input), { ...effect, trigger: 'without-input' });
  assert.equal(portableReveal(classifyWheelReveal(input)), undefined);
});

test('incomplete, unmatched and stale trials never support a wheel reveal', () => {
  for (const corrupt of [
    trace => trace.version++,
    trace => trace.captureId = 'stale',
    trace => trace.cost.elapsedMs = 15001,
    trace => trace.cost.forward = 5,
    trace => trace.trials.pop(),
    trace => trace.trials[2] = structuredClone(trace.trials[1]),
    trace => delete trace.trials[1].reset,
    trace => trace.trials[0].reset.readyMs += 180,
    trace => trace.trials[0].reset.loadMs += 650,
    trace => trace.trials[0].reset.loadMs = 0,
    trace => trace.trials.slice(1).forEach(t => { t.after.signature = t.before.signature; }),
    trace => trace.trials[2].before.paint = 'e'.repeat(64),
    trace => trace.trials[2].after.viewport[0]++,
    trace => trace.trials[2].after.ms += 400,
    trace => Object.assign(trace.trials[0].after, { ms: 3450, endMs: 3490 }),
    trace => trace.trials[1].profile = 'mobile',
    trace => trace.trials[1].probe.context.nestedMaxScrollY = 200,
    trace => trace.trials[0].events.push({ trusted: true }),
    trace => trace.trials[0].changedBeforeInput = true,
    trace => trace.trials[1].changedBeforeInput = true,
    trace => trace.trials[1].events[0].panel = 1,
    trace => trace.trials[2].events[0].trusted = false,
    trace => trace.trials[1].after.panel = 0,
    trace => trace.trials[2].after.changedFraction = 0,
    trace => delete trace.trials[2].after.panelFraction,
    trace => trace.trials[2].after.panelFraction = 0,
    trace => trace.trials[1].after.paint = 'e'.repeat(64),
  ]) {
    const input = evidence();
    corrupt(input.runs.desktop.wheelReveal);
    const result = classifyWheelReveal(input);
    assert.equal(result.trigger, 'unverified', String(corrupt));
    assert.equal(portableReveal(result), undefined);
  }
});

test('travel, a panel change and its cause are independent findings', () => {
  const input = evidence();
  for (const t of input.runs.desktop.wheelReveal.trials.slice(1)) t.probe.samples[2].scrollY = 350;
  const result = classifyWheelReveal(input);
  assert.deepEqual(result, { trigger: 'unverified', response: 'panel-replaced', documentTravelPx: 350 });
  assert.equal(portableReveal(result), undefined);
});

test('desktop check requires an independent holdout, fresh trials and compatible capture conditions', () => {
  const source = evidence('source'), holdout = evidence('holdout'), candidate = evidence('candidate');
  const plan = visualPlan(source, holdout);
  const check = input => compareVisual(plan, input).journeys.filter(row => row.phase === 'wheelReveal').map(row => row.status);
  const unverified = Array(3).fill('unverified');
  assert.deepEqual(check(candidate), ['passed', 'passed', 'passed']);
  assert.deepEqual(check(holdout), unverified);
  assert.deepEqual(check({ ...candidate, browser: 'incompatible' }), unverified);
  const [idle, active] = candidate.runs.desktop.wheelReveal.trials;
  idle.after = structuredClone(active.after);
  assert.deepEqual(check(candidate), ['failed', 'passed', 'passed']);
  idle.id = source.runs.desktop.wheelReveal.trials[0].id;
  assert.deepEqual(check(candidate), unverified);
  delete holdout.runs.desktop.wheelReveal.trials[2].reset;
  const missing = compareVisual(visualPlan(source, holdout), evidence('fresh'));
  assert.deepEqual(missing.journeys.filter(row => row.phase === 'wheelReveal').map(row => row.status), unverified);
});

test('only the closed measured role crosses the portable boundary', () => {
  const input = evidence();
  const coverage = assessCoverage(input).profiles;
  assert.equal(coverage.desktop.wheelReveal.status, 'measured');
  assert.equal(coverage.desktop.scroll.status, 'unverified');
  assert.equal(coverage.mobile.wheelReveal.status, 'not-applicable');
  const effect = classifyWheelReveal(input);
  const profile = { viewport: [600, 400], wheelReveal: { ...effect, selector: '#private', frames: [1, 2] } };
  const spec = buildSpec({ version: 1, profiles: { desktop: profile, mobile: profile } });
  assert.deepEqual(spec.profiles.desktop.wheelReveal, { version: 1, role: 'opening-panel', ...effect });
  assert.equal(spec.profiles.mobile.wheelReveal, undefined);
  for (const extra of [{ version: 2 }, { selector: '#secret' }, { path: [[0, 0]] }, { trigger: 'timer' }]) {
    const unsafe = structuredClone(spec);
    Object.assign(unsafe.profiles.desktop.wheelReveal, extra);
    assert.throws(() => validateSpec(unsafe), /Invalid portable spec/);
  }
});

test('discovery and confirmation cannot each spend a new probe budget', () => {
  const budget = openingProbeBudget();
  for (const [item, limit] of [['contexts', 3], ['forward', 4], ['reverse', 1]]) {
    for (let i = 0; i < limit; i++) budget.take(item);
    assert.throws(() => budget.take(item), /budget exhausted/);
    assert.equal(budget.cost()[item], limit);
  }
});

test('equal amounts of paint in different places or different colors do not repeat the same change', () => {
  const frame = (left, channel = 0) => {
    const data = Buffer.alloc(40 * 20 * 4);
    for (let y = 0; y < 20; y++) for (let x = left; x < left + 10; x++) data[(y * 40 + x) * 4 + channel] = 255;
    return { width: 40, height: 20, data };
  };
  const base = frame(0), action = frame(10);
  const compare = (repeat, idle = base) => sceneChange([[base, idle], [base, action], [base, repeat]]);
  assert.equal(compare(action).repeated, .5);
  assert.equal(compare(action, action).repeated, 0);
  assert.equal(compare(frame(20)).repeated, 0);
  assert.equal(compare(frame(10, 1)).repeated, 0);
});

test('a fixed opening needs its own repeated wheel evidence, not a panel replacement or an idle frame', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fixed-reveal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { origin, inputs, visits } = await serveOpenings(t, { recordInputs: true });
  let elapsed = 0;
  t.mock.method(openingClock, 'now', () => elapsed);
  t.mock.method(openingClock, 'wait', () => { elapsed += 6000; });
  const options = { profiles: { desktop: [960, 600] }, settleMs: 0, wheelReveal: true };
  for (const route of ['/opaque-tile', '/scaled-tile']) {
    const blocked = await capture(new URL(route, origin), root, options);
    assert.equal(assessCoverage(blocked).profiles.desktop.wheelReveal.status, 'unverified');
    assert.equal(fixedResponse(blocked), null);
    assert.deepEqual(inputs, []);
    assert.deepEqual(visits.splice(0), [route]);
  }
  const dialog = await capture(new URL(`${origin}/visible-dialog-child`), root, options);
  assert.equal(assessCoverage(dialog).profiles.desktop.wheelReveal.status, 'unverified');
  assert.deepEqual(inputs, []);
  visits.length = 0;
  const active = await capture(new URL(`${origin}/particles`), root, options);
  const { desktop } = assessCoverage(active).profiles;
  assert.equal(desktop.wheelReveal.status, 'measured', desktop.wheelReveal.reason);
  assert.equal(desktop.opening.status, 'measured');
  assert.equal(desktop.wheelReveal.response, 'fixed-scene-changed');
  assert.equal(fixedResponse(active), 'responded');
  const offCenter = structuredClone(active);
  offCenter.runs.desktop.fixedScene.trials[1].events[0].point = [0, 0];
  assert.equal(fixedResponse(offCenter), null);
  assert.equal(desktop.wheelReveal.documentTravelPx, 0);
  assert.equal(desktop.scroll.status, 'unverified');
  assert.equal(classifyWheelReveal(active).trigger, 'unverified');
  assert.equal(generationInput(active).measured.profiles.desktop.status, 'observed');
  assert.equal(active.runs.desktop.samples.find(s => s.tag === 'h1').text, 'Morning');
  assert.deepEqual(visits, Array(4).fill('/particles'));
  assert.equal(inputs.length, 2);
  assert.ok(inputs.every(input => input.endsWith('/960/wheel/true')));
  const saved = JSON.parse(JSON.stringify(active));
  await verifyFixedFrames(saved, root);
  assert.deepEqual(assessCoverage(saved), assessCoverage(active));
  const canvas = structuredClone(saved);
  const run = canvas.runs.desktop;
  run.samples = [{ tag: 'canvas', kind: 'media', inViewport: true, viewportBox: [0, 0, 960, 600], state: {}, paint: {} }];
  run.fixedScene.measurement = createHash('sha256').update(JSON.stringify(run.samples)).digest('hex');
  const canvasReport = compareVisual(visualPlan(canvas), canvas);
  assert.equal(canvasReport.checks.find(row => row.property === 'subjectPresence').status, 'unverified');
  run.samples[0].tag = 'img';
  run.fixedScene.measurement = createHash('sha256').update(JSON.stringify(run.samples)).digest('hex');
  const imagePlan = visualPlan(canvas, active);
  const imageReport = compareVisual(imagePlan, canvas);
  assert.equal(imageReport.checks.find(row => row.property === 'visibleSubject').status, 'unverified');
  const criteria = worksheet(imagePlan, {}).rows.map(row => row.criterion);
  for (const name of ['visible-subject', 'title-overlap', 'focal-color', 'control-roles']) assert.ok(criteria.includes(name));
  const ungranted = structuredClone(saved);
  delete ungranted.settings.wheelReveal;
  assert.equal(assessCoverage(ungranted).profiles.desktop.opening.status, 'unverified');
  assert.ok(generationInput(ungranted).diagnosis);
  for (const corrupt of [
    run => run.fixedScene.captureId = 'stale',
    run => run.wheel.beforeScreenshot = run.fixedScene.trials[1].before.image,
    run => run.wheel.screenshot = run.fixedScene.trials[1].after.image,
    run => run.wheel.event.trusted = false,
    run => run.samples[0].tag = 'other',
    run => run.fixedScene.source.sampleId++,
    run => run.fixedScene.trials[2].before.signature = 'e'.repeat(64),
    run => run.fixedScene.trials[1].events[0].trusted = false,
    run => run.fixedScene.trials[1].probe.samples[2].scrollY = 1,
    run => run.fixedScene.trials[0].events.push({ trusted: true }),
    run => run.fixedScene.trials.pop(),
    run => run.fixedScene.change.repeated = 0,
    run => run.fixedScene.change.idle = 1,
    run => run.fixedScene.cost.contexts++,
    run => run.fixedScene.cost.elapsedMs = 15001,
    run => run.fixedScene.version = 2,
  ]) {
    const stale = structuredClone(saved);
    corrupt(stale.runs.desktop);
    const phases = assessCoverage(stale).profiles.desktop;
    assert.equal(phases.opening.status, 'unverified', String(corrupt));
    assert.equal(phases.wheelReveal.status, 'unverified', String(corrupt));
    assert.ok(generationInput(stale).diagnosis, String(corrupt));
  }
  await writeFile(join(root, desktop.wheelReveal.after), await readFile(join(root, desktop.wheelReveal.before)));
  const inconsistent = structuredClone(saved);
  const confirmation = inconsistent.runs.desktop.fixedScene.trials[2];
  confirmation.after.paint = confirmation.before.paint;
  await verifyFixedFrames(inconsistent, root);
  assert.equal(fixedResponse(inconsistent), null);
  await verifyFixedFrames(saved, root);
  assert.equal(assessCoverage(saved).profiles.desktop.wheelReveal.status, 'unverified');
  assert.equal(fixedResponse(saved), null);
  assert.ok(generationInput(saved).diagnosis);
  assert.equal(visits.length, 4);
});

test('a missing fixed response requires matched trusted input and unchanged paint against idle', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fixed-negative-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { origin, inputs } = await serveOpenings(t, { recordInputs: true });
  let elapsed = 0;
  t.mock.method(openingClock, 'now', () => elapsed);
  t.mock.method(openingClock, 'wait', () => { elapsed += 6000; });
  const options = { profiles: { desktop: [960, 600] }, settleMs: 0, wheelReveal: true };
  for (const route of ['inert', 'ambient']) {
    const result = await capture(new URL(`/${route}`, origin), root, options);
    assert.equal(inputs.splice(0).length, 2);
    const replay = JSON.parse(JSON.stringify(result));
    await verifyFixedFrames(replay, root);
    assert.equal(fixedResponse(replay), 'no-response', route);
    assert.equal(replay.runs.desktop.status, 'failed');
    assert.equal(assessCoverage(replay).profiles.desktop.wheelReveal.status, 'unverified');
    assert.ok(generationInput(replay).diagnosis);
    for (const corrupt of [
      trace => trace.captureId = 'other',
      trace => trace.trials.pop(),
      trace => trace.trials[1].events = [],
      trace => trace.trials[2].events[0].trusted = false,
      trace => trace.trials[2].events[0].point = [0, 0],
      trace => trace.trials[2].before.ms += 500,
      trace => trace.trials[1].after.signature = 'a'.repeat(64),
      trace => trace.change.wheel = .5,
      trace => trace.change.repeated = .001,
      trace => trace.change.idle = .5,
    ]) {
      const stale = structuredClone(replay);
      corrupt(stale.runs.desktop.fixedScene);
      assert.equal(fixedResponse(stale), null, String(corrupt));
    }
    const ungranted = structuredClone(replay);
    delete ungranted.settings.wheelReveal;
    assert.equal(fixedResponse(ungranted), null);
    const mismatched = structuredClone(replay);
    mismatched.runs.desktop.fixedScene.change.region[0]++;
    await verifyFixedFrames(mismatched, root);
    assert.equal(fixedResponse(mismatched), null);
    await writeFile(join(root, replay.runs.desktop.fixedScene.trials[2].after.image), 'stale');
    await verifyFixedFrames(replay, root);
    assert.equal(fixedResponse(replay), null);
    assert.equal(replay.runs.desktop.status, 'failed');
  }
});

test('late paint comparison distinguishes scattered detail from an equal-area replacement', () => {
  const source = { width: 100, height: 100, data: Buffer.alloc(40000) };
  const scattered = structuredClone(source);
  const replaced = structuredClone(source);
  for (let i = 0; i < 180; i++) {
    scattered.data[4 * (i * 55)] = 255;
    replaced.data[4 * (Math.floor(i / 12) * 100 + i % 12)] = 255;
  }
  const detail = openingPaint(source, scattered, 4);
  const block = openingPaint(source, replaced, 4);
  assert.equal(detail.difference, block.difference);
  assert.equal(matchesPaint(detail, 4), true);
  assert.equal(matchesPaint(block, 4), false);
  assert.equal(matchesPaint(openingPaint(source, scattered, 3), 3), false);
});

async function lateOpening(t, lag, motionVideo = false) {
  const root = await mkdtemp(join(tmpdir(), 'late-reveal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let settledAt;
  const { origin, inputs, visits } = await serveOpenings(t, {
    recordInputs: true, stageDelay: visit => visit === 2 ? settledAt + lag : 2400,
  });
  let elapsed = 0;
  t.mock.method(openingClock, 'now', () => elapsed);
  t.mock.method(openingClock, 'wait', async page => {
    settledAt = await page.evaluate(() => performance.now());
    await page.waitForTimeout(900);
    elapsed += 3600;
  });
  const result = await capture(new URL(`${origin}/delayed-stage`), root,
    { profiles: { desktop: [960, 600] }, settleMs: 0, wheelReveal: true, motionVideo });
  return { root, inputs, visits, result };
}

test('full capture records the continuation but stops at a stationary scene', async t => {
  const { root, inputs, visits, result } = await lateOpening(t, 0, true);
  const desktop = result.runs.desktop;
  assert.equal(assessCoverage(result).profiles.desktop.wheelReveal.status, 'measured');
  assert.equal(desktop.orderedScroll.status, 'unavailable');
  assert.equal(desktop.fixedScene.cost.forward, 2);
  assert.equal(desktop.fixedScene.continuation.reason, 'no-visible-progress');
  assert.equal(desktop.fixedScene.recordings.repeat, 'saved');
  assert.equal(inputs.length, 4);
  assert.equal(visits.length, 4);
  const story = await loadFixedStory(result, root);
  assert.equal(story.fixedOpening.steps, 1, 'two stationary frames must not invent two more scenes');
  assert.ok(story.fixedOpening.palette.includes('#87ceeb'));
  const { capture, measured } = generationInput(result);
  const packets = join(root, 'packets'), responses = join(root, 'responses');
  await mkdir(packets);
  await mkdir(responses);
  const prepared = await prepareSpecialists({ capture, measured, directory: root, out: packets,
    policy: { roles: ['art', 'motion'], maxCalls: 2 } });
  await writeFile(join(packets, 'packets.json'), JSON.stringify(prepared.packets));
  const motion = prepared.packets.roles.motion;
  assert.equal(prepared.packets.plan.roles.motion.status, 'selected');
  assert.deepEqual(motion.scenes.map(s => s.id), ['desktop-initial', 'desktop-step-1']);
  const finding = { field: 'scene', profile: 'desktop', confidence: 'observed',
    evidence: ['desktop-initial', 'desktop-step-1'], storySource: motion.storySource };
  const project = async next => {
    await writeFile(join(responses, 'motion.json'), JSON.stringify({ version: 2, role: 'motion', findings: [next] }));
    const { interpretations } = await assessResponses(root, capture, measured, { packets, responses });
    return buildSpec(portableBrief(measured), interpretations, story.fixedOpening);
  };
  const valid = { ...finding, detail: ['subject-changes', 'title-center'] };
  const projected = await project(valid);
  assert.deepEqual(projected.profiles.desktop.fixedOpening.scenes, [{ ordinal: 1, traits: valid.detail }]);
  const prompt = reusePrompt(projected, 'Example');
  assert.match(prompt, /Beat 1: subject changes; title center/);
  assert.doesNotMatch(prompt, /desktop-fixed-|desktop-step-|storySource|Morning|Evening/);
  for (const bad of [{ ...valid, storySource: 'another' }, { ...valid, evidence: [...finding.evidence].reverse() }]) {
    assert.equal((await project(bad)).profiles.desktop.fixedOpening.scenes, undefined);
  }
  const unsafe = await project({ ...finding, detail: ['https://private.example/'] });
  assert.doesNotMatch(reusePrompt(unsafe, 'Example'), /private\.example|desktop-fixed-|Morning|Evening/);
  await writeFile(join(root, 'desktop-fixed-step-1.png'), 'changed');
  await assert.rejects(loadFixedStory(result, root), /image changed/);
});

test('a continuation deadline closes the recording without losing the verified opening', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => timeout(ms === 60000 ? 250 : ms));
  const { result, visits } = await lateOpening(t, 0, true);
  const fixed = result.runs.desktop.fixedScene;
  assert.equal(fixed.continuation.reason, 'limit');
  assert.equal(fixed.continuation.steps.length, 0);
  assert.equal(fixed.recordings.repeat, 'saved');
  assert.equal(assessCoverage(result).profiles.desktop.wheelReveal.status, 'measured');
  assert.equal(visits.length, 4);
});

test('a persistently different late opening stops both wheel visits', async t => {
  const { inputs, visits, result } = await lateOpening(t, 10000);
  assert.equal(visits.length, 4);
  assert.equal(inputs.length, 0);
  assert.equal(assessCoverage(result).profiles.desktop.wheelReveal.status, 'unverified');
});

test('a late fixed opening uses the same settled scene on each visit and on replay', async t => {
  const { root, inputs, visits, result } = await lateOpening(t, 300);
  const proof = assessCoverage(result).profiles.desktop.wheelReveal;
  assert.equal(proof.status, 'measured', proof.reason);
  assert.equal(inputs.length, 2);
  assert.equal(visits.length, 4);
  const replay = structuredClone(result);
  await verifyFixedFrames(replay, root);
  assert.deepEqual(assessCoverage(replay), assessCoverage(result));
  const entry = structuredClone(result.runs.desktop.entryAvailability);
  const boundary = entry.samples.find(s => s.id > 0 && s.delta >= .15).id;
  entry.recovery.maxAttempts = 2;
  entry.recovery.attempts[0].sampleCount = boundary;
  entry.recovery.attempts.push({ status: 'unresolved', selected: null, firstSample: boundary, sampleCount: entry.samples.length - boundary });
  assert.equal(fixedSchedule(entry).limit, 15000);
  for (const corrupt of [
    trace => trace.trials.forEach(t => Object.assign(t.before, { difference: .018, largestComponent: .001 })),
    trace => trace.trials[0].openingFrames[1].difference = .1,
    trace => trace.trials[1].openingFrames[0].ms += 500,
    trace => trace.trials[2].openingFrames.pop(),
    trace => trace.trials[1].before.ms = 1800,
    trace => trace.trials[1].events[0].ms = trace.trials[1].before.endMs,
    trace => trace.cost.elapsedMs = 30001,
    trace => trace.version = 1,
  ]) {
    const stale = structuredClone(replay);
    corrupt(stale.runs.desktop.fixedScene);
    assert.equal(assessCoverage(stale).profiles.desktop.wheelReveal.status, 'unverified');
  }
  const first = replay.runs.desktop.fixedScene.trials[1].openingFrames[0];
  assert.ok(first.difference > .01);
  await writeFile(join(root, first.image), 'changed');
  await verifyFixedFrames(replay, root);
  assert.equal(assessCoverage(replay).profiles.desktop.wheelReveal.status, 'unverified');
});

async function fixedCheckpoint(directory, target, options) {
  const first = await startAttempt(target, directory, options, undefined, 'desktop=600x400');
  const { wheelReveal, ...run } = evidence().runs.desktop;
  const { viewport, captureId, samples } = run;
  const identity = { attemptId: first.attemptId, profile: 'desktop', viewport, openingUrl: target, timeOrigin: 110 };
  const frame = { url: target, timeOrigin: 110, viewport, scroll: [0, 0], ready: 'complete', paintTransition: 0,
    blockingModal: false, cover: 1, paintedCover: 0, exposed: 1 };
  run.finalUrl = target;
  run.entryAvailability = { identity, status: 'unresolved', sawCover: true, selected: null,
    samples: [0, 1].map(id => ({ id, image: `desktop-availability-${id}.png`, comparable: true, delta: 0,
      phase: 'loading-candidate', before: { ...frame, clock: 100 + id }, after: { ...frame, clock: 100 + id } })),
    recovery: { termination: 'exhausted', maxAttempts: 1,
      attempts: [{ firstSample: 0, sampleCount: 2, status: 'unresolved', selected: null }] } };
  const digest = data => createHash('sha256').update(data).digest('hex');
  const trials = wheelReveal.trials.map(({ id, reset, before, after, events, probe }, i) => {
    const role = ['idle', 'wheel', 'repeat'][i];
    return { id, role, ...reset, before: { ...before, difference: 0, image: `desktop-fixed-${role}-before.png` },
      after: { ...after, image: `desktop-fixed-${role}-after.png` }, events, probe, documentTravelPx: 0 };
  });
  const source = { sampleId: 1, image: 'desktop-availability-1.png', signature: trials[0].before.signature };
  for (const item of [source, ...trials.flatMap(t => [t.before, t.after])]) {
    item.paint = digest(item.image);
    await writeFile(join(directory, item.image), item.image);
  }
  run.fixedScene = { version: 1, status: 'verified', profile: 'desktop', browser: 'test', channel: first.options.channel,
    identity, viewport, captureId, target, trials, source, measurement: digest(JSON.stringify(samples)),
    cost: wheelReveal.cost, change: { idle: 0, wheel: .5, repeat: .5, repeated: .5 } };
  const { before, after, probe } = trials[2];
  run.checkpoints = [{ action: 'initial', screenshot: before.image }];
  run.wheel = { ...probe, beforeScreenshot: before.image, screenshot: after.image };
  if (first.options.fullScroll) run.orderedScroll = { status: 'unavailable', termination: 'error', reason: 'Opening only' };
  await first.checkpoint('desktop', run, 'test');
  return first;
}

test('resume carries only the verified fixed opening across interrupted checkpoints without another trial', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fixed-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = 'https://test.invalid/';
  for (const [mode, flags] of [['limited', {}], ['ordered', { fullScroll: true }], ['video', { motionVideo: true }]]) {
    const options = { wheelReveal: true, ...flags };
    let source = join(root, mode);
    const first = await fixedCheckpoint(source, target, options);
    if (mode !== 'ordered') {
      const file = join(source, 'manifest.json');
      const legacy = JSON.parse(await readFile(file));
      delete legacy.profiles.desktop.fixedOpeningAttemptId;
      legacy.profiles.desktop.provenance = 'reused';
      await writeFile(file, JSON.stringify(legacy));
      const ambiguous = await startAttempt(target, join(root, `ambiguous-${mode}`), options, source);
      assert.equal(await ambiguous.restore('desktop'), null);
      legacy.profiles.desktop.provenance = 'captured';
      await writeFile(file, JSON.stringify(legacy));
    }
    for (const pass of [1, 2]) {
      const out = join(root, `${mode}-${pass}`);
      const next = await startAttempt(target, out, options, source);
      const run = await next.restore('desktop');
      assert.equal(run?.entryAvailability.identity.attemptId, first.attemptId, mode);
      assert.equal(next.allowFixedTrial, false);
      const row = JSON.parse(await readFile(join(out, 'manifest.json'))).profiles.desktop;
      assert.equal(row.provenance, 'reused');
      assert.equal(row.eligible, mode === 'limited');
      const gaps = captureGaps('desktop', run, next.options);
      assert.equal(gaps.some(gap => gap.includes('full scroll')), mode !== 'limited');
      assert.equal(gaps.some(gap => gap.includes('video')), mode === 'video');
      source = out;
    }
  }
});

test('fixed resume refuses incompatible scope and cannot replay stale frames or another visit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fixed-stale-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = 'https://test.invalid/', options = { wheelReveal: true };
  const source = join(root, 'source');
  await fixedCheckpoint(source, target, options);
  await assert.rejects(startAttempt(target, join(root, 'missing-grant'), {}, source), /wheel-reveal/);
  await assert.rejects(startAttempt(target, join(root, 'viewport'), options, source, 'desktop=610x400'), /desktop/);
  const manifest = JSON.parse(await readFile(join(source, 'manifest.json')));
  const snapshot = JSON.parse(await readFile(join(source, 'desktop-run.json')));
  for (const [key, change] of [
    ['visit', run => { run.fixedScene.identity.attemptId = run.entryAvailability.identity.attemptId = 'other'; }],
    ['target', run => { run.fixedScene.target = 'https://other.invalid/'; }],
    ['unexpected-journey', run => { run.orderedScroll = { status: 'captured' }; }],
    ['frame', null],
  ]) {
    const copy = structuredClone(snapshot);
    change?.(copy.run);
    const files = { 'desktop-run.json': JSON.stringify(copy) };
    if (!change) files['desktop-fixed-repeat-before.png'] = 'replaced';
    for (const [file, bytes] of Object.entries(files)) {
      await writeFile(join(source, file), bytes);
      manifest.profiles.desktop.artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
    }
    await writeFile(join(source, 'manifest.json'), JSON.stringify(manifest));
    const next = await startAttempt(target, join(root, key), options, source);
    assert.equal(await next.restore('desktop'), null, key);
    assert.equal(next.allowFixedTrial, false, key);
  }
});

test('a stale but correctly hashed sidecar does not discard or upgrade compatible core evidence', async t => {
  const root = await mkdtemp(join(tmpdir(), 'reveal-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = 'https://test.invalid/';
  const options = { gestureFrames: false, wheelReveal: true };
  const original = join(root, 'original');
  const first = await startAttempt(target, original, options, undefined, 'desktop=600x400');
  const { desktop } = evidence().runs;
  desktop.wheelReveal.channel = first.options.channel;
  await first.checkpoint('desktop', desktop, 'test');
  const resume = async (dir, requested = options) => {
    const next = await startAttempt(target, join(root, dir), requested, original);
    return next.restore('desktop');
  };
  assert.deepEqual((await resume('fresh')).wheelReveal, desktop.wheelReveal);
  assert.equal((await resume('without', { gestureFrames: false })).wheelReveal, undefined);
  const file = 'desktop-wheel-reveal.json';
  const manifestFile = join(original, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestFile));
  const stale = JSON.stringify({ ...desktop.wheelReveal, version: 2 });
  await writeFile(join(original, file), stale);
  manifest.profiles.desktop.artifacts[file].sha256 = createHash('sha256').update(stale).digest('hex');
  await writeFile(manifestFile, JSON.stringify(manifest));
  const restored = await resume('stale');
  assert.equal(restored.captureId, desktop.captureId);
  assert.equal(restored.wheelReveal, undefined);
  await assert.rejects(readFile(join(root, 'stale', file)), { code: 'ENOENT' });
});
