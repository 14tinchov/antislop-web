import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { registry } from 'playwright-core/lib/server/registry/index';
import { PNG } from 'pngjs';
import { startJourneyVideo } from '../src/journey-video.mjs';
import { compareVisual, visualPlan } from '../src/visual-checks.mjs';
import { reconcile, worksheet } from '../src/human-review.mjs';
import { compositionSources, firstViewComposition, renderedFrame } from '../src/visual.mjs';

test('a delayed encoder can drain a small queue but cannot publish an overfull pipe',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'pipe-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const executable = join(directory, 'delayed-encoder');
    await writeFile(executable, `#!/usr/bin/env node
      const output = process.argv.at(-1);
      setTimeout(() => process.stdin.resume(), 500);
      process.stdin.on('end', () => require('node:fs').writeFileSync(output, 'drained'));
    `, { mode: 0o700 });
    t.mock.method(registry.findExecutable('ffmpeg'), 'executablePath', () => executable);
    const session = new EventEmitter();
    session.send = session.detach = async () => {};
    async function encode(size, filename) {
      const buffer = Buffer.alloc(size);
      const video = await startJourneyVideo({
        context: () => ({ newCDPSession: async () => session }),
        evaluate: async () => 1000,
        screenshot: async () => buffer,
      }, join(directory, filename));
      return video.stop();
    }
    assert.equal((await encode(1024, 'small.webm')).encoder, 'saved');
    const blocked = await encode(9 * 1024 * 1024, 'blocked.webm');
    assert.equal(blocked.encoder, 'failed');
    assert.equal(blocked.bytes, 0);
    assert.deepEqual(blocked.samples, []);
    assert.deepEqual((await readdir(directory)).sort(), ['delayed-encoder', 'small.webm']);
  });

test('journey video reports encoded runs, not overwritten arrivals or repeated observations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'journey-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 160, height: 120 } });
  const session = new EventEmitter();
  session.send = session.detach = async () => {};
  const recordingPage = {
    context: () => ({ newCDPSession: async () => session }),
    evaluate: callback => page.evaluate(callback),
    screenshot: options => page.screenshot(options),
  };
  const data = (await page.screenshot({ type: 'jpeg' })).toString('base64');
  const file = join(directory, 'desktop-motion.webm');
  const before = await page.evaluate(() => performance.now());
  const recording = await startJourneyVideo(recordingPage, file);
  const after = await page.evaluate(() => performance.now());
  await delay(130);
  for (let sessionId = 0; sessionId < 10; sessionId++) session.emit('Page.screencastFrame', { data, sessionId });
  await delay(90);
  const timing = await recording.stop();
  assert.equal(timing.encoder, 'saved');
  assert.equal(timing.bytes, (await stat(file)).size);
  assert.ok(timing.firstPageMs + timing.uncertaintyMs >= before);
  assert.ok(timing.firstPageMs - timing.uncertaintyMs <= after);
  assert.ok(timing.overwritten > 0);
  assert.equal(timing.samples.length + timing.overwritten, 12);
  assert.equal(timing.samples[0].source, 'initial');
  assert.equal(timing.samples.at(-1).source, 'final');
  assert.equal(timing.finalPaddingMs, 80);
  assert.ok(timing.maxGapMs >= 120);
  let frames = 0;
  for (const sample of timing.samples) {
    assert.equal(sample.ptsMs, frames * 40);
    frames += sample.frames;
  }
  assert.equal(timing.repeatedFrames, frames - timing.samples.length);

  const failed = await startJourneyVideo(recordingPage, join(directory, 'missing', 'output.webm'));
  const failure = await failed.stop();
  assert.equal(failure.encoder, 'failed');
  assert.equal(failure.bytes, 0);
  assert.deepEqual(failure.samples, []);
  assert.deepEqual(await readdir(directory), ['desktop-motion.webm']);

  const evidence = capture();
  Object.assign(evidence.settings, { fullScroll: true, motionVideo: true, narrativeVideo: true });
  const run = evidence.runs.desktop;
  run.orderedScroll = { status: 'partial', termination: 'error',
    motionVideo: { status: 'partial', videoTiming: { ...timing, secret: 'private-value' } } };
  run.narrativeVideo = { status: 'unavailable', videoTiming: failure };
  async function coverage() {
    await writeFile(join(directory, 'evidence.json.gz'), gzipSync(JSON.stringify(evidence)));
    const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'coverage', directory]);
    assert.doesNotMatch(stdout, /private-value|"samples"/);
    return JSON.parse(stdout).profiles.desktop;
  }
  const report = await coverage();
  assert.equal(report.motionVideo.status, 'unverified');
  assert.equal(report.motionVideo.videoTiming.independentSamples, timing.samples.length);
  assert.equal(report.narrativeVideo.videoTiming.encoder, 'failed');
  run.orderedScroll.motionVideo.videoTiming = failure;
  delete run.narrativeVideo.videoTiming;
  const legacy = await coverage();
  assert.equal(legacy.motionVideo.videoTiming.encoder, 'failed');
  assert.deepEqual(legacy.narrativeVideo.videoTiming, { status: 'unverified' });
  run.narrativeVideo.videoTiming = { ...timing, maxGapMs: 'private-value' };
  assert.deepEqual((await coverage()).narrativeVideo.videoTiming, { status: 'unverified' });
  const impossible = structuredClone(timing);
  impossible.samples.at(-1).receivedMs = impossible.samples.at(-1).ptsMs + 1000;
  impossible.elapsedMs = impossible.samples.at(-1).receivedMs + 5;
  run.narrativeVideo.videoTiming = impossible;
  assert.equal((await coverage()).narrativeVideo.videoTiming.status, 'unverified');
});

function capture(tag = 'video', profile = 'desktop') {
  const viewport = [800, 600];
  const box = [0, 0, 800, 400];
  const sample = { tag, kind: 'media', box, viewportBox: box, inViewport: true, state: {}, paint: { objectFit: 'cover' } };
  if (tag === 'video') {
    sample.replacedMedia = { source: 'decoded-video', intrinsic: [320, 180] };
    sample.video = { readiness: 'decoded-frame', pauseState: 'not-paused', hasPoster: true,
      presentations: [{ presentedFrames: 10, mediaTime: 0.5 }, { presentedFrames: 11, mediaTime: 0.55 }] };
  }
  const run = {
    viewport, status: 'captured', capped: false, fontsReady: true,
    entryAvailability: { status: 'available-candidate' }, consent: { status: 'not-observed' },
    scrollOffset: [0, 0], checkpoints: [{ action: 'initial', early: { scrollY: 0 }, late: { scrollY: 0 } }],
    samples: [sample], reduced: { fallback: { kind: 'decoded-image', viewportBox: [...box] } },
  };
  run.visual = { initial: { composition: firstViewComposition(run) } };
  return { version: 1, browser: 'chromium', runs: { [profile]: run }, settings: {
    profiles: { [profile]: viewport }, channel: 'chromium', deviceScaleFactor: 1,
    firstViewWaitMs: 0, checkScrollDelayMs: [160, 440], reducedMotionProfile: 'desktop',
  } };
}

function image(position, intrinsic = [1600, 800]) {
  const evidence = capture('img', 'mobile');
  const run = evidence.runs.mobile;
  run.viewport = evidence.settings.profiles.mobile = [390, 844];
  const sample = run.samples[0];
  sample.box = sample.viewportBox = [8, 8, 350, 240];
  sample.paint.backgroundColor = 'rgb(255, 255, 255)';
  sample.paint.objectPosition = position;
  sample.replacedMedia = { source: 'image', intrinsic, contentSize: [350, 240] };
  run.visual.initial.composition = firstViewComposition(run);
  return evidence;
}

function canvas(variant = 'same') {
  const evidence = capture('canvas');
  const run = evidence.runs.desktop;
  run.viewport = evidence.settings.profiles.desktop = [160, 120];
  run.samples[0].box = run.samples[0].viewportBox = [40, 20, 80, 80];
  const png = new PNG({ width: 160, height: 120 });
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const inside = x >= 40 && x < 120 && y >= 20 && y < 100;
      const stripe = variant === 'rotated' ? y < 60 : x < 80;
      let rgb = x < 80 ? [255, 255, 255] : [0, 0, 0];
      if (inside) {
        rgb = [30, 30, 30];
        if (variant === 'checker') rgb = (x + y) % 2 ? [20, 20, 20] : [40, 40, 40];
        else if (stripe && variant !== 'empty') rgb = variant === 'gray' ? [143, 143, 143] : [0, 200, 0];
      } else if (variant === 'gray') rgb = [30, 30, 30];
      png.data.set([...rgb, 255], (y * png.width + x) * 4);
    }
  }
  const sources = compositionSources(run);
  const { rendered, canvasSubject } = renderedFrame(PNG.sync.write(png), run.viewport, sources);
  run.visual.initial = { composition: firstViewComposition(run, sources), rendered };
  run.canvasSubject = canvasSubject;
  return evidence;
}

test('opening canvas checks compare spatial structure independently of color, surroundings and box size', () => {
  const plan = JSON.parse(JSON.stringify(visualPlan(canvas())));
  for (const [variant, status] of [['same', 'passed'], ['gray', 'passed'], ['empty', 'failed'],
    ['rotated', 'unverified'], ['checker', 'unverified']]) {
    const rows = compareVisual(plan, canvas(variant)).checks.filter(row => row.role === 'dominantMediaBox');
    const subject = rows.find(row => row.property === 'subjectPresence');
    assert.equal(subject.state, 'initial');
    assert.equal(subject.status, status, variant);
    assert.ok(rows.filter(row => row !== subject).every(row => row.status === 'passed'));
    if (variant === 'empty') assert.deepEqual([subject.expected, subject.actual], ['structured', 'flat']);
  }
});

test('an independent illustration finding preserves the automated abstention', () => {
  const plan = visualPlan(canvas());
  const sheet = worksheet(plan, {});
  const desktop = sheet.rows.filter(row => row.profile === 'desktop');
  for (const row of desktop) Object.assign(row, { status: 'unverified', note: 'No comparable view.' });
  const review = () => reconcile(plan, canvas('rotated'), {}, sheet);
  assert.equal(review().blocking, true);
  for (const criterion of ['visible-subject', 'title-overlap', 'focal-color', 'control-roles']) {
    const note = `Desktop ${criterion}: compare the center of frames A and B.`;
    Object.assign(desktop.find(row => row.criterion === criterion), { status: 'failed', note });
    const row = review().rows.find(row => row.profile === 'desktop' && row.criterion === criterion);
    assert.equal(row.human.note, note);
    assert.equal(row.machine.status, criterion === 'visible-subject' ? 'unverified' : 'unsupported');
    assert.equal(row.result, 'human-failed');
    assert.equal(row.blocking, true);
  }
});

test('canvas presence needs a structured reference, comparable state and evidence for one media role', () => {
  const reference = canvas();
  const verdict = (left, right) => compareVisual(visualPlan(left), right).checks
    .find(row => row.property === 'subjectPresence')?.status;
  assert.equal(verdict(canvas('empty'), canvas('empty')), 'unverified');
  const substitute = canvas();
  substitute.runs.desktop.samples[0].tag = 'img';
  assert.equal(verdict(reference, substitute), 'unverified');
  assert.equal(verdict(substitute, reference), undefined);
  for (const change of [
    run => { delete run.canvasSubject; },
    run => { delete run.visual.initial.rendered; },
    run => { run.canvasSubject.luma.pop(); },
    run => { run.samples.push(structuredClone(run.samples[0])); },
    run => { run.samples[0].role = 'button'; },
    run => { run.samples[0].state.disabled = ''; },
    run => { run.samples[0].viewportBox[0]++; },
    run => { run.fontsReady = false; },
  ]) {
    const other = canvas();
    change(other.runs.desktop);
    assert.equal(verdict(reference, other), 'unverified');
    assert.equal(verdict(other, reference), 'unverified');
  }
});

test('cover checks only the axis that crops the decoded image', () => {
  for (const [size, same, reversed, property] of [
    [[1600, 800], '0% 100%', '100% 0%', 'cropXPercent'],
    [[800, 1600], '100% 0%', '0% 100%', 'cropYPercent'],
  ]) {
    const plan = visualPlan(image('0% 0%', size));
    const checks = position => compareVisual(plan, image(position, size)).checks;
    assert.deepEqual(checks(reversed).filter(c => c.status === 'failed').map(c => c.property), [property]);
    assert.equal(checks(same).find(c => c.property === property).status, 'passed');
    const sheet = worksheet(plan, {});
    const mobile = rows => Object.fromEntries(rows.filter(row => row.profile === 'mobile')
      .map(row => [row.criterion, row]));
    const review = () => mobile(reconcile(plan, image(reversed, size), {}, sheet).rows);
    Object.assign(mobile(sheet.rows).initial, { status: 'passed', note: 'Layout matches.' });
    const blind = review();
    assert.equal(blind.initial.machine.counts.failed, 0);
    assert.equal(blind['art-direction'].machine, undefined);
    Object.assign(mobile(sheet.rows)['art-direction'], { status: 'failed', note: 'The crop moved.' });
    assert.equal(review()['art-direction'].machine.findings[0].property, property);
  }
});

test('incompatible axes and uncertain image evidence cannot confirm a crop', () => {
  const reference = image('50% 50%');
  const plan = visualPlan(reference);
  const ambiguous = image('50% 50%');
  ambiguous.runs.mobile.samples.push(capture('canvas').runs.desktop.samples[0]);
  const legacy = image('50% 50%');
  delete legacy.runs.mobile.samples[0].replacedMedia.contentSize;
  for (const candidate of [legacy, ambiguous, image('50% 50%', [800, 1600]), image('50% 50%', [350, 240]),
    image('50% 50%', null), image('10px 50%'), image('120% 50%')]) {
    const row = compareVisual(plan, candidate).checks.find(c => c.property === 'cropXPercent');
    assert.equal(row.status, 'unverified');
    assert.equal(row.actual, null);
  }
  plan.checks = plan.checks.filter(c => c.property !== 'cropXPercent');
  assert.deepEqual(compareVisual(plan, image('100% 50%')), compareVisual(plan, reference));
});

test('video kind, decoding, playback, poster and reduced motion have independent verdicts', () => {
  const plan = visualPlan(capture());
  const candidate = capture();
  const result = () => compareVisual(plan, candidate).media.desktop;
  assert.deepEqual(result(), { requested: 'video', delivered: 'video', medium: 'matched',
    availability: 'decoded', playback: 'advancing', poster: 'present', reducedMotion: 'decoded-image' });
  const run = candidate.runs.desktop;
  const sample = run.samples[0];
  sample.video.pauseState = 'paused';
  sample.video.hasPoster = false;
  run.reduced.fallback.viewportBox[2] = 30;
  assert.deepEqual(result(), { requested: 'video', delivered: 'video', medium: 'matched',
    availability: 'decoded', playback: 'unverified', poster: 'absent', reducedMotion: 'unverified' });
  delete sample.replacedMedia;
  assert.equal(result().availability, 'unverified');
  const mobile = capture('video', 'mobile');
  assert.equal(compareVisual(visualPlan(mobile), mobile).media.mobile.reducedMotion, 'not-applicable');
});

test('a same-size canvas is a substitution even when allowed', () => {
  const plan = visualPlan(capture());
  plan.media.desktop.allowed = ['canvas'];
  const report = compareVisual(plan, capture('canvas'));
  assert.deepEqual(report.media.desktop, { requested: 'video', delivered: 'canvas', medium: 'substituted',
    availability: 'unverified', playback: 'not-applicable', poster: 'not-applicable', reducedMotion: 'not-applicable' });
  const width = report.checks.find(row => row.role === 'dominantMediaBox' && row.property === 'widthPct');
  assert.equal(width.actual, width.expected);
  assert.equal(width.status, 'unverified');
});

test('ambiguous media and mismatched conditions do not identify the delivered kind', () => {
  const plan = visualPlan(capture());
  const candidate = capture();
  candidate.runs.desktop.samples.push(capture('canvas').runs.desktop.samples[0]);
  for (const report of [compareVisual(plan, candidate), compareVisual(visualPlan(candidate), capture())]) {
    assert.equal(report.media.desktop.delivered, null);
    assert.equal(report.media.desktop.medium, 'unverified');
  }
  const shared = capture('canvas');
  shared.runs.desktop.samples[0].role = 'button link';
  assert.equal(compareVisual(plan, shared).media.desktop.medium, 'unverified');
  assert.equal(compareVisual(plan, capture('div')).media.desktop.delivered, null);
  const other = capture();
  other.settings.firstViewWaitMs++;
  assert.equal(compareVisual(plan, other).media.desktop.playback, 'unverified');
});

test('missing, frozen or conflicting presented frames cannot prove playback', () => {
  const plan = visualPlan(capture());
  for (const second of [null, { presentedFrames: 10, mediaTime: 0.55 }, { presentedFrames: 11, mediaTime: 0.5 },
    { presentedFrames: 11, mediaTime: null }]) {
    const candidate = capture();
    const frames = candidate.runs.desktop.samples[0].video.presentations;
    frames.pop();
    if (second) frames.push(second);
    assert.equal(compareVisual(plan, candidate).media.desktop.playback, 'unverified');
  }
});
