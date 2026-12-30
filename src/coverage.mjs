import { navigationFact } from './editorial-state.mjs';
import { paintedDrag } from './animation-architecture.mjs';
import { openingSequence } from './opening-sequence.mjs';
import { traversalGap } from './scroll-journey.mjs';
import { documentFailure, orderedGap } from './capture-scope.mjs';
import { motionGap, narrativeGap } from './video-evidence.mjs';
import { journeyRunStats } from './journey-video.mjs';
import { classifyWheelReveal, portableReveal } from './wheel-reveal.mjs';
import { fixedSceneGap } from './fixed-scene.mjs';
import { classifyPointer, portablePointer } from './pointer-follow.mjs';

const measurements = {
  opening: 'Capture visible content at the top after entry settles.',
  viewport: 'Sample visible elements at the requested viewport size.',
  orderedScroll: 'Record an ordered traversal with distinct scroll positions.',
  motionVideo: 'Record motion video with timed frames and scroll telemetry.',
  narrativeVideo: 'Record a complete forward traversal with timed geometry.',
  paintedDrag: 'Compare pressed forward motion, hold and reversal at fixed scroll.',
  gestureFrames: 'Save frames before and after a trusted gesture.',
  scroll: 'Sample the page at two different scroll positions.',
  motion: 'Take early and late readings at a checkpoint.',
  heroMotion: 'Record timed opening frames.',
  reducedMotion: 'Sample arrival and settled states with reduced motion.',
  wheel: 'Sample the page before and after a wheel input.',
  wheelReveal: 'Match an idle opening with two independent downward wheel trials on desktop.',
  pointerFollow: 'Compare parked and moving pointer trials over desktop artwork at fixed scroll.',
  touch: 'Sample the page before and after a touch swipe.',
  hover: 'Compare a visible control before and after hover.',
  focus: 'Compare a visible control before and after focus.',
  menu: 'Observe a safe menu disclosure before and after activation.',
};

const list = value => Array.isArray(value) ? value : [];
const matches = (pair, expected) => list(pair).length === 2 && pair.every((n, i) => n === expected?.[i]);
const increasing = (a, b) => Number.isFinite(a) && Number.isFinite(b) && b > a;
const paired = (rows, read) => list(rows).some((row, i, all) => i > 0 && increasing(read(all[i - 1]), read(row)));

export function motionPair(early, late) {
  return increasing(early?.time, late?.time) && [early, late].every(frame =>
    Number.isFinite(frame.scrollY) && Array.isArray(frame.animations));
}

function profileViewportGap(run, size) {
  if (run?.status !== 'captured') return 'No successful capture for this profile.';
  if (list(size).length !== 2 || !size.every(n => Number.isFinite(n) && n > 0) || !matches(run.viewport, size))
    return 'The recorded viewport does not match the requested size.';
  return list(run.samples).some(s => s?.inViewport === true) ? null : 'No visible sample in this viewport.';
}

export function generationGap(run, size, evidence) {
  const failure = documentFailure(run.documentNavigation);
  if (failure) return failure;
  if (run.entryAvailability !== undefined || run.fixedScene) return openingGap(run, size, undefined, evidence);
  return profileViewportGap(run, size) ?? (run.scrollOffset === undefined ? null : openingPositionGap(run));
}

function openingPositionGap(run) {
  return matches(run.scrollOffset, [0, 0]) ? null : 'The opening position is not confirmed at the top.';
}

export function openingGap(run, size, viewportGap = profileViewportGap(run, size), evidence) {
  const entry = run?.entryAvailability;
  if (run?.fixedScene && !viewportGap) return fixedSceneGap(run, size, evidence);
  if (entry?.status === 'unresolved' && (entry.sawCover || list(entry.samples).some(s => s?.phase === 'loading-candidate')))
    return 'A loading cover was observed without a confirmed content opening.';
  if (viewportGap) return viewportGap;
  const sample = list(entry?.samples)[entry?.selected];
  const positionGap = openingPositionGap(run);
  if (positionGap) return positionGap;
  if (entry?.status !== 'available-candidate' || !Number.isInteger(entry.selected) ||
      sample?.id !== entry.selected || sample.phase !== 'content-candidate' || sample.comparable !== true)
    return 'No comparable content sample was selected.';
  if (![sample.before, sample.after].every(frame => matches(frame?.viewport, size) && matches(frame.scroll, [0, 0])))
    return 'The selected sample does not confirm the opening viewport and position.';
  if ([sample.before, sample.after].some(frame => frame.blockingModal || frame.cover !== 0 || frame.paintedCover !== 0 || frame.paintTransition !== 0) ||
      !['interactive', 'complete'].includes(sample.after.ready) || !Number.isFinite(sample.delta) || sample.delta >= 0.15)
    return 'The selected sample does not confirm stable, uncovered content.';
  return null;
}

export function mobileOpeningGap(run) {
  return openingSequence(run, 'mobile')?.status === 'sampled' ? null : 'Mobile opening timing is unverified. No complete entry sample.';
}

function gesture(probe, kind) {
  return probe?.status === 'sampled' && probe.input?.kind === kind && probe.event?.trusted === true &&
    probe.samples?.[0]?.ms === 0 && list(probe.samples).some(s => increasing(0, s?.ms) && Number.isFinite(s.scrollY)) &&
    Number.isFinite(probe.samples[0].scrollY);
}

function control(probe, field) {
  return probe?.status === 'sampled' && [probe.before, probe.after].every(s => typeof s?.[field] === 'boolean');
}

function videoTiming(recording) {
  const unknown = { status: 'unverified' };
  const timing = recording?.videoTiming;
  const valid = n => Number.isFinite(n) && n >= 0;
  if (!valid(timing?.elapsedMs)) return unknown;
  const { encoder, bytes, elapsedMs, firstPageMs, uncertaintyMs, samples, overwritten } = timing;
  if (encoder === 'failed') return { ...unknown, encoder, bytes: 0, elapsedMs };
  const stats = journeyRunStats(samples);
  if (encoder !== 'saved' || !Number.isSafeInteger(bytes) || bytes <= 0 ||
      !Number.isSafeInteger(overwritten) || overwritten < 0 ||
      !stats || samples.at(-1).receivedMs > elapsedMs ||
      Object.entries(stats).some(([key, value]) => timing[key] !== value)) return unknown;
  const anchor = valid(firstPageMs) && valid(uncertaintyMs) && firstPageMs >= uncertaintyMs
    ? { status: 'sampled', firstPageMs, uncertaintyMs, initialBlindMs: firstPageMs - uncertaintyMs } : unknown;
  return { ...anchor, encoder, bytes, elapsedMs, independentSamples: samples.length,
    overwritten, ...stats,
    limitations: 'First screenshot on the page clock, not first paint. Gaps between samples and repeated frames cannot verify intervening content.' };
}

function openingNavigation(run) {
  const { outcome, scheme, status } = run?.documentNavigation ?? {};
  const subresourceFailures = run?.subresourceFailures;
  if (!['http', 'https'].includes(scheme) || !Number.isSafeInteger(subresourceFailures) || subresourceFailures < 0) return;
  if (outcome === 'response' && Number.isInteger(status) && status >= 100 && status <= 599)
    return { outcome, scheme, status, subresourceFailures };
  if (['certificate', 'timeout', 'other'].includes(outcome)) return { outcome, scheme, subresourceFailures };
}

function assessProfile(name, evidence, reveal, pointer) {
  const run = evidence?.runs?.[name], settings = evidence?.settings ?? {};
  const desktop = name === 'desktop', mobile = name === 'mobile';
  const size = settings.profiles?.[name];
  const scheduled = Object.hasOwn(settings.profiles ?? {}, name);
  const ordered = (settings.fullScroll === true || settings.motionVideo === true) && (desktop || mobile);
  const viewportGap = profileViewportGap(run, size);
  const documentNavigation = scheduled && openingNavigation(run);
  const navigationGap = run?.status === 'failed' && documentFailure(documentNavigation);
  function state(inScope, reason, gap) {
    if (!scheduled || !inScope) return { status: 'not-applicable', reason: 'Outside the capture schedule.' };
    if (gap) return { status: 'unverified', reason: gap };
    return { status: 'measured', reason };
  }
  function phase(inScope, observed, reason, gap) {
    return state(inScope, reason, viewportGap || (!observed && gap));
  }

  const checkpoints = list(run?.checkpoints);
  const traversal = run?.orderedScroll;
  const drag = paintedDrag(traversal, name);
  const action = mobile ? 'Touch drag' : 'Mouse drag';
  const video = ordered && settings.motionVideo === true;
  const narrative = desktop && video;
  const completeTraversal = ordered && !(video ? orderedGap(name, run, size) : traversalGap(traversal, { requestedViewport: size })) &&
    matches(traversal.expectedViewport, size) && paired(traversal.frames, f => f?.y);
  const wheel = gesture(run?.wheel, 'wheel'), touch = mobile && gesture(run?.touch, 'touch-swipe');
  const probe = mobile ? run?.touch : run?.wheel;
  const controls = run?.interactions;
  const fixed = desktop && settings.wheelReveal === true && run?.fixedScene;
  const opening = navigationGap || openingGap(run, size, viewportGap, evidence);
  const hover = !mobile && control(controls?.hover, 'hovered');
  const focus = control(controls?.focus, 'focused');
  const menu = navigationFact(run?.navigation) || control(controls?.menu, 'expanded') || control(controls?.menu, 'controlledVisible');
  const phases = {
    opening: state(true, fixed ? 'The confirmation visit measured the matching fixed opening before input.'
      : 'Comparable content selected at the top.', opening),
    viewport: state(true, 'Visible samples match the requested viewport.', viewportGap),
    scroll: phase(true, paired(checkpoints, c => c?.late?.scrollY),
      'Checkpoints show scroll displacement.', 'No confirmed displacement between checkpoints.'),
    orderedScroll: phase(ordered, completeTraversal,
      'Ordered frames show scroll displacement.', 'No complete traversal with observed displacement.'),
    motion: phase(true, checkpoints.some(c => motionPair(c?.early, c?.late)),
      'Early and late readings share a checkpoint.', 'No timed checkpoint pair.'),
    heroMotion: mobile && settings.mobileOpening === true
      ? state(true, 'Timed mobile opening frames recorded.', viewportGap || mobileOpeningGap(run))
      : phase(desktop, run?.heroVisual?.status === 'sampled' &&
        paired(run.heroVisual.frames, f => f?.phase === 'entry' && f.screenshot && f.before?.ms),
        'Timed hero frames recorded.', 'No complete timed hero frame pair.'),
    reducedMotion: phase(name === (settings.reducedMotionProfile ?? 'desktop'), motionPair(run?.reduced?.initial, run?.reduced?.settled),
      'Reduced-motion arrival and settled readings recorded.', 'No timed reduced-motion pair.'),
    motionVideo: phase(video, video && completeTraversal && !motionGap(name, traversal, size),
      'Video has timed frames and telemetry.', 'Missing complete video, timed frames or telemetry.'),
    narrativeVideo: phase(narrative, narrative && !narrativeGap(run, size),
      'Forward recording has timed geometry.', 'No complete forward recording with timed geometry.'),
    paintedDrag: phase(ordered, drag.status !== 'unverified',
      `${action} response: ${drag.status}.`, `${action} missing comparable ${drag.missing}.`),
    interaction: phase(true, wheel || touch || hover || focus || menu,
      'At least one input has paired observations.', 'No input has paired observations.'),
    wheel: phase(true, wheel, 'Trusted wheel input sampled.', 'No paired readings around a trusted wheel input.'),
    pointerFollow: {
      ...phase(desktop && settings.pointerFollow, portablePointer(pointer),
        'The artwork followed both pointer paths beyond idle movement. Touch remains unverified.',
        'No repeatable response attributable to the pointer.'),
      ...(desktop && pointer),
    },
    wheelReveal: fixed ? {
      ...state(true, 'Both wheel visits changed the same local scene beyond idle motion. Only the first transition was verified.',
        fixed.status === 'refused' ? fixed.reason || opening : opening),
      ...(!opening ? { trigger: 'wheel-down', response: 'fixed-scene-changed', documentTravelPx: 0,
        change: fixed.change, before: fixed.trials[2].before.image, after: fixed.trials[2].after.image } : reveal),
      cost: fixed.cost,
    } : {
      ...phase(desktop && settings.wheelReveal, portableReveal(reveal),
        'Both wheel trials replaced the panel without document travel. The idle control did not. Journey completion is unverified.',
        'No repeatable fixed panel replacement attributable to wheel input.'),
      ...(desktop && settings.wheelReveal && reveal),
    },
    touch: phase(mobile, touch, 'Trusted touch swipe sampled.', 'No paired readings around a trusted touch swipe.'),
    hover: phase(!mobile, hover, 'Hover states sampled.', 'No paired hover states.'),
    focus: phase(true, focus, 'Focus states sampled.', 'No paired focus states.'),
    menu: phase(true, menu, 'Menu states sampled.', 'No paired disclosure states.'),
    gestureFrames: phase(settings.gestureFrames === true && (desktop || mobile),
      (mobile ? touch : wheel) && probe.beforeScreenshot && probe.screenshot && probe.beforeScreenshot !== probe.screenshot,
      'Gesture has before and after frames.', 'Missing paired frames for a trusted gesture.'),
  };
  if (documentNavigation) phases.opening.documentNavigation = documentNavigation;
  if (scheduled && video) phases.motionVideo.videoTiming = videoTiming(traversal?.motionVideo);
  if (scheduled && narrative) phases.narrativeVideo.videoTiming = videoTiming(run?.narrativeVideo);
  return phases;
}

export function assessCoverage(evidence, reviews = {}) {
  const profiles = {};
  const reveal = classifyWheelReveal(evidence ?? {});
  const pointer = classifyPointer(evidence ?? {});
  for (const name of ['desktop', 'tablet', 'mobile']) {
    profiles[name] = assessProfile(name, evidence, reveal, pointer);
    const run = evidence?.runs?.[name];
    if (reviews[name] && run?.status === 'failed' && run.entryAvailability?.status === 'unresolved')
      profiles[name].opening.privateReview = reviews[name];
  }
  for (const [phase, measurement] of Object.entries(measurements)) {
    for (const [profile, states] of Object.entries(profiles)) {
      if (phase === 'opening' && evidence.runs?.[profile]?.status === 'captured' && states.viewport.status === 'unverified') continue;
      if (states[phase].status === 'unverified')
        return { version: 1, profiles, next: { profile, phase, measurement, why: states[phase].reason } };
    }
  }
  return { version: 1, profiles, next: null };
}
