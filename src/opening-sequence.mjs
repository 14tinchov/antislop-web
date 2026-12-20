import { mobileJitterMs as jitter, openingCadence, openingOffsets } from './hero-motion.mjs';

const maxFrames = 34;
const maxTargets = 144;
const maxTracks = 32;

function channels(target) {
  const { box, opacity, clip } = target;
  if (!Array.isArray(box) || box.length !== 4 || !Number.isFinite(opacity) ||
    opacity < 0 || opacity > 1) return;
  const [x, y, width, height] = box;
  if (![x, y, width, height].every(Number.isFinite) || width < 0 || height < 0) return;
  const values = { opacity, x, y, width, height };
  if (!clip) return { values, supported: true };
  if (clip.kind !== 'inset' || clip.simpleInset !== true || !Array.isArray(clip.values) ||
    !clip.values.length || clip.values.length > 4) return { values, supported: false };
  const [top, right = top, bottom = top, left = right] = clip.values;
  for (const [side, pair] of Object.entries({ top, right, bottom, left })) {
    if (!Array.isArray(pair) || !Number.isFinite(pair[0]) || !['%', 'px'].includes(pair[1])) {
      return { values, supported: false };
    }
    values[`inset-${side}-${pair[1]}`] = pair[0];
  }
  return { values, supported: true };
}

function easing(samples) {
  if (samples.length < 5) return;
  const [start, from] = samples[0];
  const [end, to] = samples.at(-1);
  if (from === to) return;
  const errors = [];
  for (let i = 1; i < samples.length; i++) {
    const [ms, value] = samples[i];
    const [previousMs, previous] = samples[i - 1];
    if (ms - previousMs > (end - start) / 3 || (value - previous) / (to - from) <= 0) return;
    errors.push((value - from) / (to - from) - (ms - start) / (end - start));
  }
  const min = Math.min(...errors);
  const max = Math.max(...errors);
  if (min >= -.05 && max <= .05) return 'linear-like';
  if (min < -.1 && max <= .05) return 'ease-in-like';
  if (max > .1 && min >= -.05) return 'ease-out-like';
}

function elapsed(end, start) {
  return Math.round((end - start) * 100) / 100;
}

function timing(samples, first) {
  if (first < 2) return {};
  const lo = samples[first - 1][0];
  const hi = samples[first][0];
  const result = { onsetMs: [lo, hi] };
  let last = samples.length - 1;
  while (samples[last - 1][1] === samples[last][1]) last--;
  if (last === samples.length - 1) return result;
  for (let i = first + 1; i <= last; i++) {
    if (samples[i][1] === samples[i - 1][1]) return result;
  }
  result.durationMs = [Math.max(0, elapsed(samples[last - 1][0], hi)), elapsed(samples[last][0], lo)];
  const shape = easing(samples.slice(first, last));
  if (shape) result.easing = shape;
  return result;
}

function supportedMobileEntry({ frames, dom }, times, tracks, w, h) {
  const { earlyMs, lateMs, switchMs, windowMs } = openingCadence;
  if (times.length !== dom.openingCount || times[0] > earlyMs + jitter ||
    times.at(-1) < windowMs - lateMs - jitter ||
    times.some((ms, i) => i && ms - times[i - 1] > (ms < switchMs ? earlyMs : lateMs) + jitter)) return false;
  const stable = sample => sample?.y === 0 && sample.clear === true &&
    sample.viewport?.[0] === w && sample.viewport[1] === h && Number.isFinite(sample.ms);
  if (!Array.isArray(frames) || frames.length !== openingOffsets.length ||
    !frames.every((frame, i) => frame?.phase === 'entry' && frame.requestedY === null &&
      frame.screenshot === `mobile-hero-entry-${i}.png` && stable(frame.before) && stable(frame.after) &&
      frame.before.ms >= (i ? frames[i - 1].after.ms : 0) && frame.after.ms > frame.before.ms &&
      Math.abs(frame.before.ms - openingOffsets[i]) <= lateMs + jitter)) return false;
  return tracks.every(({ id, onsetMs, durationMs }) => {
    const end = onsetMs[0] + durationMs[1];
    return frames[0].after.ms <= onsetMs[0] && frames.at(-1).before.ms >= end &&
      frames.some(({ before, after, painted, probe }) => before.ms >= onsetMs[0] && probe?.id === id &&
        probe.endMs >= after.ms && probe.endMs <= end &&
        Array.isArray(painted) && painted.includes(id));
  });
}

export function openingSequence(run, profile) {
  if (!run?.heroVisual) return;
  const mobile = profile === 'mobile' || run.heroVisual.entryOnly === true;
  const opening = run.heroVisual.dom?.opening;
  const unavailable = { status: 'unavailable', tracks: [] };
  if (!Array.isArray(opening) || !Array.isArray(run.viewport)) return unavailable;
  const [w, h] = run.viewport;
  if (![w, h].every(n => Number.isFinite(n) && n > 0)) return unavailable;
  const inView = ({ opacity, x, y, width, height }) => opacity > 0 &&
    width > 0 && height > 0 && x < w && y < h && x + width > 0 && y + height > 0;

  const times = [];
  const groups = new Map();
  let partial = run.heroVisual.status !== 'sampled' || opening.length > maxFrames;
  for (const frame of opening.slice(0, maxFrames)) {
    const viewport = frame?.viewport;
    if (viewport && (viewport[0] !== w || viewport[1] !== h) ||
      frame?.y !== 0 || (frame.x ?? 0) !== 0 || !Number.isFinite(frame.ms) || frame.ms < 0 ||
      frame.ms <= times.at(-1) || !Array.isArray(frame.targets)) {
      partial = true;
      break;
    }
    if (!viewport || frame.x === undefined || (mobile && frame.ambiguousPaint)) partial = true;
    const index = times.length;
    times.push(frame.ms);
    if (frame.targets.length > maxTargets) partial = true;
    for (const target of frame.targets.slice(0, maxTargets)) {
      const { id, role, visible } = target ?? {};
      if (!Number.isSafeInteger(id) || id < 1 || !['text', 'visual'].includes(role)) {
        partial = true;
        continue;
      }
      if (visible === false) continue;
      const sample = visible === true && channels(target);
      if (!sample) {
        partial = true;
        continue;
      }
      if (!sample.supported) partial = true;
      if (mobile && inView(sample.values) && !target.transparent && target.exposed !== true) partial = true;
      if (!groups.has(id)) groups.set(id, { role, start: index, rows: [] });
      const group = groups.get(id);
      if (target.exposed) group.exposed = true;
      if (group.role !== role || group.start + group.rows.length !== index) {
        partial = true;
        continue;
      }
      group.rows.push(sample.values);
    }
  }
  if (!times.length) return unavailable;

  const changes = [];
  let observed = false;
  for (const [id, { role, start, rows, exposed }] of groups) {
    if (!rows.some(inView)) continue;
    if (mobile && !exposed) partial = true;
    observed = true;
    if (rows.length !== times.length) partial = true;
    const properties = new Set(rows.flatMap(row => Object.keys(row)));
    for (const property of properties) {
      if (!rows.every(row => property in row)) {
        partial = true;
        continue;
      }
      const first = rows.findIndex(row => row[property] !== rows[0][property]);
      if (first < 0) continue;
      const samples = rows.map((row, i) => [times[start + i], row[property]]);
      const track = { role, id, property, samples, ...timing(samples, first) };
      if (!track.durationMs) partial = true;
      changes.push({ ms: samples[first][0], track });
    }
  }
  changes.sort((a, b) => a.ms - b.ms);
  const tracks = changes.slice(0, maxTracks).map(change => change.track);
  const anchor = tracks.find(track => track.onsetMs)?.onsetMs;
  for (const track of tracks) {
    if (track.onsetMs && track.onsetMs[0] > anchor[1]) {
      track.staggerMs = [elapsed(track.onsetMs[0], anchor[1]), elapsed(track.onsetMs[1], anchor[0])];
    }
  }
  if (!observed || times.length < 2 || changes.length > maxTracks) partial = true;
  if (mobile && (partial || !supportedMobileEntry(run.heroVisual, times, tracks, w, h))) {
    return { status: 'partial', tracks: [] };
  }
  return { status: partial ? 'partial' : 'sampled', windowMs: [times[0], times.at(-1)], tracks };
}
