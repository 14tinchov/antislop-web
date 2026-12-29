import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { automaticSelection } from './scene-ownership.mjs';
import { validFrame } from './scroll-checks.mjs';
import { projectLayerPaths } from './layer-paths.mjs';
import { journeyTiming, scrollJourney, traversalGap } from './scroll-journey.mjs';
import { motionGap, narrativeGap, readRegular, validRecordingFile, videoFile, videoFiles } from './video-evidence.mjs';

const inputs = { desktop: 'wheel', mobile: 'touch' };
const videoFields = new Set(['motionVideo', 'narrativeVideo', 'recordMotion', 'recordVideo']);

export function documentFailure(navigation) {
  switch (navigation?.outcome) {
    case 'certificate':
      return 'Document certificate validation failed. Fix the certificate or trust configuration, then explicitly retry with strict validation.';
    case 'timeout':
      return 'Document navigation timed out.';
    case 'other':
      return 'Document navigation failed.';
    case 'response':
      if (navigation.status < 200 || navigation.status >= 300) return `Document navigation returned HTTP ${navigation.status}.`;
  }
  return null;
}

export function rejectVideo(value, allowed = new Map()) {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (((videoFields.has(key) && item) || videoFile.test(key)) && !allowed.get(value)?.includes(key)) {
      throw new Error('Unexpected video data. Capture again with --motion-video.');
    }
    rejectVideo(item, allowed);
  }
}

function unverified(name) {
  throw new Error(`Unverified ordered scroll for ${name}. Capture again with --full-scroll.`);
}

export function validateResume(manifest, requested) {
  const allowed = new Map();
  if (manifest?.options?.motionVideo === true) {
    if (!requested.motionVideo) throw new Error('Repeat --motion-video to resume a video extraction.');
    allowed.set(manifest.options, ['motionVideo']);
    for (const name of Object.keys(inputs)) {
      const files = manifest.profiles?.[name]?.artifacts;
      if (files) allowed.set(files, Object.keys(files).filter(file => videoFile.test(file)));
    }
  }
  rejectVideo(manifest, allowed);
  const ordered = manifest?.options?.fullScroll;
  if (ordered && !requested.fullScroll) throw new Error('Repeat --full-scroll to resume an ordered extraction.');
  if (!ordered && manifest?.derived?.['motion-grammar.json']) unverified('manifest');
  for (const [name, row] of Object.entries(manifest?.profiles ?? {})) {
    if ((!ordered || !inputs[name]) && Object.keys(row?.artifacts ?? {}).some(file => file.includes('-ordered-'))) unverified(name);
  }
}

export function compatibleCheckpoint(name, snapshot, settings) {
  if (settings.motionVideo) {
    const allowed = new Map([[snapshot.settings, ['motionVideo']]]);
    allowRecording(allowed, name, snapshot.run);
    rejectVideo(snapshot, allowed);
    return !videoGap(name, snapshot.run, settings.viewport);
  } else rejectVideo(snapshot);
  if (settings.fullScroll) return !orderedGap(name, snapshot.run, settings.viewport);
  if (snapshot.run?.orderedScroll || snapshot.settings?.fullScroll) unverified(name);
  return true;
}

const nextPhases = {
  opening: ['forward'],
  forward: ['forward', 'settled', 'return', 'end'],
  settled: ['hold'],
  hold: ['reverse'],
  reverse: ['return'],
  return: ['forward', 'settled', 'end'],
  end: [],
};

const clockToleranceMs = 2;

function minimumDelay(frame) {
  if (frame.input) return journeyTiming.gestureMs;
  if (frame.phase === 'hold') return journeyTiming.holdMs;
  if (frame.phase === 'settled') return journeyTiming.settleMs * journeyTiming.stableSamples;
  return 0;
}

function replayGap({ frames, ownership, paintedInteractions }) {
  let command = 0;
  let clock = -1;
  for (const [i, frame] of frames.entries()) {
    const previous = frames[i - 1];
    if (previous && !nextPhases[previous.phase].includes(frame.phase)) return 'invalid-phase';
    if (!Number.isFinite(frame.clock) || frame.clock < 0 || frame.clock <= clock) return 'invalid-clock';
    if (frame.clock - clock + clockToleranceMs < minimumDelay(frame)) return 'invalid-duration';
    clock = frame.clock;
    if (frame.phase === 'end' && frame.afterY !== frame.max) return 'unverified-terminal';
    if (!frame.image && frame.phase !== 'forward' && !(frame.phase === 'return' && frame.input)) return 'missing-sample';
    if (frame.image || frame.afterClock !== undefined || frame.afterY !== undefined) {
      if (!Number.isFinite(frame.afterClock) || frame.afterClock < clock || !Number.isFinite(frame.afterY) ||
          frame.afterY < 0 || frame.afterY > frame.max) return 'invalid-sample';
      clock = frame.afterClock;
    }
    if (frame.phase === 'return') {
      if (previous.phase === 'reverse') {
        if (frame.input !== -previous.input) return 'unverified-return';
      } else if (frame.input !== 0 || !Array.isArray(paintedInteractions) ||
          !paintedInteractions.some(probe => probe?.atFrame === previous.id)) return 'unverified-return';
    }
    if (!frame.input) continue;
    const { before } = ownership.inputs[command++];
    if (before.y !== (previous.afterY ?? previous.y) || (frame.input < 0 && !before.y)) return 'discontinuity';
  }
}

export function orderedGap(name, run, viewport) {
  const trace = run?.orderedScroll;
  if (!trace || trace.status !== 'captured') return 'incomplete';
  if (trace.ownership?.binding !== 'automatic' || trace.inputMethod !== inputs[name] ||
      !viewport || !isDeepStrictEqual(run.viewport, viewport)) return 'unverified-target';
  if (!Array.isArray(trace.frames) || trace.frames.length > 256 || !trace.frames.every(validFrame)) return 'incomplete';
  if (trace.frames.some(frame => !Number.isFinite(frame.documentY))) return 'unverified-target';
  return traversalGap(trace, { requestedViewport: viewport }) ?? replayGap(trace);
}

function allowRecording(allowed, name, run) {
  if (name === 'desktop') allowed.set(run, ['narrativeVideo']);
  if (Object.hasOwn(inputs, name)) allowed.set(run?.orderedScroll, ['motionVideo']);
}

export function videoGap(name, run, viewport) {
  const motion = orderedGap(name, run, viewport) ?? motionGap(name, run.orderedScroll, viewport);
  if (motion) return `motion video ${motion}`;
  if (name === 'desktop') {
    const narrative = narrativeGap(run, viewport);
    if (narrative) return `narrative video ${narrative}`;
  }
}

async function verifyFiles(name, run, directory, manifest) {
  for (const file of videoFiles(name, run)) {
    if (!directory) throw new Error('Missing video extraction directory.');
    const bytes = await readRegular(directory, file);
    if (!validRecordingFile(file, bytes) || (manifest &&
        createHash('sha256').update(bytes).digest('hex') !== manifest.profiles?.[name]?.artifacts?.[file]?.sha256)) {
      throw new Error(`Unverified video file for ${name}. Capture again with --motion-video.`);
    }
  }
}

export async function filterUnverifiedJourneys(evidence, directory, { motionVideo, coverageOnly } = {}) {
  const { settings, runs } = evidence;
  const allowed = new Map();
  const recorded = settings?.motionVideo === true && settings.narrativeVideo === true && settings.fullScroll === true;
  if (recorded) {
    if (motionVideo === false) throw new Error('Repeat --motion-video to compare a video extraction.');
    allowed.set(settings, ['motionVideo', 'narrativeVideo']);
    for (const [name, run] of Object.entries(runs)) allowRecording(allowed, name, run);
  }
  rejectVideo(evidence, allowed);
  let manifest;
  if (recorded && directory) {
    try {
      manifest = JSON.parse(await readRegular(directory, 'manifest.json'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  for (const [name, run] of Object.entries(runs)) {
    const trace = run?.orderedScroll;
    const viewport = settings?.profiles?.[name];
    if (recorded && run?.narrativeVideo?.status === 'captured' &&
        (!trace || run.status !== 'captured' || narrativeGap(run, viewport))) unverified(name);
    if (!trace) {
      if (settings?.fullScroll && inputs[name] && run?.status === 'captured') unverified(name);
      continue;
    }
    if (!inputs[name] || settings?.fullScroll !== true || run.status !== 'captured') unverified(name);
    if (trace.status === 'captured') {
      if (orderedGap(name, run, viewport)) unverified(name);
      if (recorded && trace.motionVideo?.status === 'captured' && motionGap(name, trace, viewport)) unverified(name);
      if (recorded && trace.motionVideo?.status !== 'captured' && !coverageOnly) delete trace.motionVideo;
    } else {
      if (!['partial', 'unavailable'].includes(trace.status) ||
          (trace.targetSelection !== automaticSelection && trace.termination !== 'error')) unverified(name);
      if (recorded && coverageOnly && trace.motionVideo?.videoTiming) {
        run.orderedScroll = { status: trace.status, motionVideo: { videoTiming: trace.motionVideo.videoTiming } };
      } else delete run.orderedScroll;
    }
    if (recorded) await verifyFiles(name, run, directory, manifest);
  }
  if (settings?.fullScroll && !Object.keys(inputs).some(name => runs[name])) unverified('capture');
  return evidence;
}

export function scrollChecksum(name, viewport, scroll, layerPaths) {
  const fields = [automaticSelection, name, viewport, scroll];
  if (layerPaths !== undefined) fields.push(layerPaths);
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export function validateProjection(artifact) {
  rejectVideo(artifact);
  for (const [name, profile] of Object.entries(artifact?.journeys?.profiles ?? artifact?.profiles ?? {})) {
    if (!profile?.scroll && !profile?.scrollReceipt && !profile?.layerPaths) continue;
    if (artifact.journeys && !Number.isFinite(profile.scroll?.travel)) {
      throw new Error(`Missing ordered scroll distance for ${name}. Regenerate the visual plan.`);
    }
    const viewport = profile.scroll?.viewport ?? profile.viewport?.value;
    if (!inputs[name] || (!profile.scroll && !profile.layerPaths) || !viewport ||
        profile.scrollReceipt !== scrollChecksum(name, viewport, profile.scroll, profile.layerPaths)) unverified(name);
  }
}

export function measuredJourneys(evidence) {
  return Object.fromEntries(Object.keys(inputs).map(name => {
    const run = evidence.runs[name];
    const gap = orderedGap(name, run, evidence.settings.profiles?.[name]);
    if (gap) return [name, { status: 'unavailable', coverage: 'partial', reason: gap }];
    const trace = run.orderedScroll;
    const { frames } = trace;
    const journey = scrollJourney(trace, frames, trace.viewportDrift);
    const layers = projectLayerPaths(trace, journey);
    return [name, { status: 'captured', coverage: 'complete-sampled', termination: trace.termination,
      root: frames[0].root, positions: frames.length, scrollScreens: frames.at(-1).max / trace.expectedViewport[1],
      architecture: { scrollJourney: journey, ...(layers?.verified && { layerPaths: layers.layerPaths }) } }];
  }));
}
