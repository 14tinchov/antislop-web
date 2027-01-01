import { constants, open } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { narrativeCoverage } from './narrative-recording.mjs';
import { unverifiedTarget } from './scene-ownership.mjs';
import { journeyTiming } from './scroll-journey.mjs';

export async function readRegular(directory, filename) {
  const handle = await open(join(directory, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`Invalid extraction file: ${filename}`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export const videoFile = /-(?:motion-frame-\d+\.png|(?:motion|narrative|opening-(?:wheel|repeat))\.webm)$/;
const frameFile = (name, id) => `${name}-motion-frame-${String(id).padStart(3, '0')}.png`;

export function videoFiles(name, run) {
  const recording = run?.orderedScroll?.motionVideo;
  const files = [];
  if (name === 'desktop' && run?.fixedScene?.recordings) {
    for (const role of ['wheel', 'repeat'])
      if (run.fixedScene.recordings[role] === 'saved') files.push(`desktop-opening-${role}.webm`);
  }
  if (recording?.status === 'captured') {
    files.push(`${name}-motion.webm`);
    for (const frame of recording.frames) files.push(frameFile(name, frame.id));
  }
  if (name === 'desktop' && run?.narrativeVideo?.status === 'captured') files.push('desktop-narrative.webm');
  return files;
}

export function validRecordingFile(file, bytes) {
  return file.endsWith('.webm')
    ? bytes.length > 4 && bytes.readUInt32BE() === 0x1a45dfa3
    : bytes.length > 8 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
}

function timed(rows, key, duration, minimum = 2, strict = true) {
  return Array.isArray(rows) && rows.length >= minimum && Number.isFinite(duration) && duration > 0 &&
    rows.every((row, i) => Number.isFinite(row?.[key]) && row[key] >= 0 && row[key] <= duration &&
      (!i || (strict ? row[key] > rows[i - 1][key] : row[key] >= rows[i - 1][key])));
}

function matchesEvents(trace, events) {
  let i = 0;
  const next = kind => events[i]?.kind === kind ? events[i++] : undefined;
  let previous = -1;
  if (!next('recording-start')) return false;
  for (const frame of trace.frames) {
    let earliest = 0;
    if (frame.input) {
      const command = next('input');
      if (command?.delta !== frame.input || command.method !== trace.inputMethod) return false;
      earliest = command.timeMs + journeyTiming.gestureMs;
    }
    if (frame.phase === 'settled' && !next('settle-start')) return false;
    if (frame.phase === 'hold') {
      const hold = next('hold-start');
      if (hold?.durationMs !== journeyTiming.holdMs) return false;
      earliest = hold.timeMs + hold.durationMs;
    }
    const sample = next('ordered-sample');
    if (sample?.frame !== frame.id || sample.phase !== frame.phase || sample.y !== frame.y || sample.max !== frame.max) return false;
    if (sample.timeMs <= previous || sample.timeMs + 2 < earliest) return false;
    previous = sample.timeMs;
  }
  return next('traversal-end')?.termination === 'bottom' && i === events.length;
}

export function motionGap(name, trace, viewport) {
  const recording = trace?.motionVideo;
  if (recording?.status !== 'captured') return 'incomplete';
  const { durationMs, events, frames, telemetry } = recording;
  if (recording.version !== 1 || recording.video !== `${name}-motion.webm` || recording.capped !== false ||
      !timed(frames, 'timeMs', durationMs) || frames.length > 240 ||
      frames.some((frame, i) => frame.id !== i || frame.image !== frameFile(name, i) || frame.unavailable))
    return 'invalid-frames';
  if (!timed(events, 'timeMs', durationMs, 2, false) || events.length > 1000 || !matchesEvents(trace, events)) return 'invalid-events';
  const first = trace.frames[0];
  if (!timed(telemetry, 'timeMs', durationMs) || telemetry.length > 1800 ||
      telemetry[0].y !== 0 || telemetry.at(-1).y !== first.max ||
      telemetry[0].timeMs < events[0].timeMs || telemetry[0].timeMs > events[1].timeMs ||
      telemetry.at(-1).timeMs < events.at(-2).timeMs || telemetry.at(-1).timeMs > events.at(-1).timeMs ||
      telemetry[0].timeMs !== frames[0].timeMs || telemetry.at(-1).timeMs !== frames.at(-1).timeMs ||
      frames.some(frame => !telemetry.some(row => row.timeMs === frame.timeMs)) ||
      telemetry.some((row, i) => row.root !== first.root || row.max !== first.max ||
        row.connected !== true || row.mixed !== false || row.documentY !== (row.root === 'document' ? row.y : 0) ||
        !isDeepStrictEqual(row.viewport, viewport) || !Number.isFinite(row.y) || row.y < 0 || row.y > first.max ||
        !Number.isFinite(row.pageClock) || row.pageClock < 0 || (i && row.pageClock <= telemetry[i - 1].pageClock)))
    return 'invalid-telemetry';
}

export function narrativeGap(run, viewport) {
  const video = run?.narrativeVideo;
  if (video?.status !== 'captured' || video.termination !== 'bottom') return 'incomplete';
  const { samples, inputs, durationMs, ownership } = video;
  if (video.version !== 1 || video.video !== 'desktop-narrative.webm' ||
      !Array.isArray(video.errors) || video.errors.length || ownership?.binding !== 'automatic' ||
      !isDeepStrictEqual(run.viewport, viewport) || !isDeepStrictEqual(video.viewport, viewport) ||
      unverifiedTarget(video, viewport)) return 'unverified-target';
  if (!timed(samples, 'ms', durationMs) || !timed(inputs, 'ms', durationMs, 1) ||
      samples.some(row => row.ms < inputs[0].ms && row.y !== 0) ||
      ownership.inputs.some((input, i) => i ? input.before.y < ownership.inputs[i - 1].before.y : input.before.y !== 0))
    return 'invalid-clock';
  const ordered = run.orderedScroll?.ownership;
  if (run.orderedScroll?.status !== 'captured' || ordered?.root !== ownership.root ||
      ordered.selection?.selected !== ownership.selection.selected ||
      ordered.selection?.terminal !== ownership.selection.terminal ||
      !isDeepStrictEqual(ordered.selection.candidates[ordered.selection.selected],
        ownership.selection.candidates[ownership.selection.selected]) ||
      run.orderedScroll.frames?.[0]?.max !== samples[0].max) return 'inconsistent-target';
  if (samples.some(sample => !Number.isFinite(sample.documentY) || !Array.isArray(sample.regions) || sample.regions.some(region =>
    !Number.isInteger(region?.id) || !Array.isArray(region.box) || region.box.length !== 4 ||
    !region.box.every(Number.isFinite) || typeof region.visible !== 'boolean'))) return 'invalid-geometry';
  const coverage = narrativeCoverage(samples, inputs, viewport, video.termination);
  if (!coverage.complete || coverage.coordinate !== 'native' || !isDeepStrictEqual(video.coverage, coverage))
    return 'invalid-coverage';
}
