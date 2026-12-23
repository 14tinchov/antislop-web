import { isDeepStrictEqual } from 'node:util';
import { assessCoverage } from './coverage.mjs';
import { analyzeNarrativeWindows } from './narrative-windows.mjs';

function observations(trace) {
  return trace.motionVideo.events.filter(event => event.kind === 'ordered-sample')
    .map(({ frame, phase, timeMs, y, max }) => ({ frame, phase, timeMs, progress: y / max }));
}

export function compareTimedObservations(reference, candidate) {
  const unavailable = { status: 'unverified', reason: 'No complete compatible timed journey.' };
  if (reference.motionVideo?.status !== 'captured' || candidate.motionVideo?.status !== 'captured' ||
      reference.inputMethod !== candidate.inputMethod || reference.ownership.root !== candidate.ownership.root ||
      !isDeepStrictEqual(reference.expectedViewport, candidate.expectedViewport)) return unavailable;
  const left = observations(reference), right = observations(candidate);
  const matches = [];
  let next = 0;
  for (const a of left) {
    const index = right.findIndex((b, i) => i >= next && b.phase === a.phase && b.progress === a.progress);
    if (index < 0) continue;
    const b = right[index];
    matches.push({ phase: a.phase, progress: a.progress, referenceFrame: a.frame, candidateFrame: b.frame,
      referenceMs: a.timeMs, candidateMs: b.timeMs, deltaMs: b.timeMs - a.timeMs });
    next = index + 1;
  }
  if (matches[0]?.phase !== 'opening' || matches.at(-1)?.phase !== 'end' ||
      !matches.some(row => row.phase === 'forward')) return unavailable;
  return { status: 'measured', matches, unmatched: { reference: left.length - matches.length, candidate: right.length - matches.length },
    limitation: 'Elapsed time at matching ordered phases and scroll fractions includes capture overhead. It is not animation timing or video PTS.' };
}

export async function compareVideo(reference, candidate, referenceDirectory, candidateDirectory) {
  const left = assessCoverage(reference).profiles, right = assessCoverage(candidate).profiles;
  const measured = (name, phase) => left[name][phase].status === 'measured' && right[name][phase].status === 'measured';
  const motionVideo = Object.fromEntries(['desktop', 'mobile'].map(name => [name, measured(name, 'motionVideo')
    ? compareTimedObservations(reference.runs[name].orderedScroll, candidate.runs[name].orderedScroll)
    : { status: 'unverified', reason: 'Both recordings need timed frames and telemetry.' }]));
  const a = reference.runs.desktop?.narrativeVideo, b = candidate.runs.desktop?.narrativeVideo;
  if (!measured('desktop', 'narrativeVideo') || !isDeepStrictEqual(a.viewport, b.viewport) ||
      a.coverage.coordinate !== b.coverage.coordinate || a.ownership.root !== b.ownership.root) {
    return { motionVideo, narrativeVideo: { status: 'unverified', reason: 'Missing or incompatible desktop traversal.' } };
  }
  const source = await analyzeNarrativeWindows(a, referenceDirectory);
  const result = await analyzeNarrativeWindows(b, candidateDirectory);
  return { motionVideo, narrativeVideo: {
    status: source.status === 'sampled' && result.status === 'sampled' ? 'measured' : 'unverified',
    reference: source, candidate: result,
  } };
}
