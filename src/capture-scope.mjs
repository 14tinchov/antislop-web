import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { automaticSelection } from './scene-ownership.mjs';
import { validFrame } from './scroll-checks.mjs';
import { projectLayerPaths } from './layer-paths.mjs';
import { journeyTiming, scrollJourney, traversalGap } from './scroll-journey.mjs';

const inputs = { desktop: 'wheel', mobile: 'touch' };
const videoFields = new Set(['motionVideo', 'narrativeVideo', 'recordMotion', 'recordVideo']);
const videoFile = /-(?:motion-frame-\d+\.png|(?:motion|narrative)\.webm)$/;

export function rejectVideo(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if ((videoFields.has(key) && item) || videoFile.test(key)) {
      throw new Error('Motion video is not supported. Start a new extraction without --motion-video.');
    }
    rejectVideo(item);
  }
}

function unverified(name) {
  throw new Error(`Unverified ordered scroll for ${name}. Capture again with --full-scroll.`);
}

export function validateResume(manifest, requested) {
  rejectVideo(manifest);
  const ordered = manifest?.options?.fullScroll;
  if (ordered && !requested.fullScroll) throw new Error('Repeat --full-scroll to resume an ordered extraction.');
  if (!ordered && manifest?.derived?.['motion-grammar.json']) unverified('manifest');
  for (const [name, row] of Object.entries(manifest?.profiles ?? {})) {
    if ((!ordered || !inputs[name]) && Object.keys(row?.artifacts ?? {}).some(file => file.includes('-ordered-'))) unverified(name);
  }
}

export function compatibleCheckpoint(name, snapshot, settings) {
  rejectVideo(snapshot);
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

export function filterUnverifiedJourneys(evidence) {
  rejectVideo(evidence);
  const { settings, runs } = evidence;
  for (const [name, run] of Object.entries(runs)) {
    const trace = run?.orderedScroll;
    if (!trace) {
      if (settings?.fullScroll && inputs[name] && run?.status === 'captured') unverified(name);
      continue;
    }
    if (!inputs[name] || settings?.fullScroll !== true || run.status !== 'captured') unverified(name);
    if (trace.status === 'captured') {
      if (orderedGap(name, run, settings.profiles?.[name])) unverified(name);
    } else {
      if (!['partial', 'unavailable'].includes(trace.status) ||
          (trace.targetSelection !== automaticSelection && trace.termination !== 'error')) unverified(name);
      delete run.orderedScroll;
    }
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
