import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { automaticSelection } from './scene-ownership.mjs';
import { validFrame } from './scroll-checks.mjs';
import { scrollJourney, traversalGap } from './scroll-journey.mjs';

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

function orderedGap(name, run, viewport) {
  const trace = run?.orderedScroll;
  if (!trace || trace.status !== 'captured') return 'incomplete';
  if (trace.ownership?.binding !== 'automatic' || trace.inputMethod !== inputs[name] ||
      !viewport || !isDeepStrictEqual(run.viewport, viewport)) return 'unverified-target';
  if (!Array.isArray(trace.frames) || trace.frames.length > 256 || !trace.frames.every(validFrame)) return 'incomplete';
  if (trace.frames.some(frame => !Number.isFinite(frame.documentY))) return 'unverified-target';
  const gap = traversalGap(trace, { requestedViewport: viewport });
  if (gap) return gap;
  let command = 0;
  for (const [i, frame] of trace.frames.entries()) {
    const previous = trace.frames[i - 1];
    const action = frame.input ? trace.ownership.inputs[command++] : null;
    if (frame.phase === 'reverse') {
      if (previous?.phase !== 'hold' || previous.y === 0 || action.before.y !== previous.y ||
          trace.frames[i + 1]?.phase !== 'return') return 'unverified-reversal';
    }
    if (frame.phase === 'return' && previous?.phase === 'reverse') {
      if (frame.input !== -previous.input || action.before.y !== previous.y) return 'unverified-return';
    } else if (frame.phase === 'return' && frame.input !== 0) return 'unverified-return';
  }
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

export function scrollChecksum(name, viewport, scroll) {
  return createHash('sha256').update(JSON.stringify([automaticSelection, name, viewport, scroll])).digest('hex');
}

export function validateProjection(artifact) {
  rejectVideo(artifact);
  for (const [name, profile] of Object.entries(artifact?.journeys?.profiles ?? artifact?.profiles ?? {})) {
    if (!profile?.scroll && !profile?.scrollReceipt) continue;
    const viewport = profile.scroll?.viewport ?? profile.viewport?.value;
    if (!inputs[name] || !profile.scroll || !viewport || profile.scrollReceipt !== scrollChecksum(name, viewport, profile.scroll)) unverified(name);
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
    return [name, { status: 'captured', coverage: 'complete-sampled', termination: trace.termination,
      root: frames[0].root, positions: frames.length, scrollScreens: frames.at(-1).max / trace.expectedViewport[1],
      architecture: { scrollJourney: journey } }];
  }));
}
