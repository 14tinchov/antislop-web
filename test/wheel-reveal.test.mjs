import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startAttempt } from '../src/attempt.mjs';
import { assessCoverage } from '../src/coverage.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';
import { compareVisual, visualPlan } from '../src/visual-checks.mjs';
import { openingProbeBudget } from '../src/wheel-reveal-probe.mjs';
import { classifyWheelReveal, portableReveal } from '../src/wheel-reveal.mjs';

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
