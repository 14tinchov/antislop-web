import { openingSequence } from './opening-sequence.mjs';
import { mobileJitterMs, openingCadence } from './hero-motion.mjs';

const tolerances = {
  desktop: { ms: 60, px: 4 },
  tablet: { ms: 75, px: 3 },
  mobile: { ms: mobileJitterMs, px: 2 },
};

function observation({ role, property, onsetMs, durationMs, samples }) {
  const start = onsetMs[0];
  let end = samples.length - 1;
  const final = samples[end][1];
  while (samples[end - 1][1] === final) end--;
  const endMs = samples[end][0];
  const path = samples.slice(0, end + 1).filter(([ms]) => ms >= start)
    .map(([ms, value]) => [ms, value - final]);
  return { role, property, onsetMs, durationMs, endMs, path };
}

export function entryPlan(run, profile) {
  const sequence = openingSequence(run, profile);
  if (sequence?.status !== 'sampled' || !Object.hasOwn(tolerances, profile)) return null;
  const frames = run.heroVisual.dom.opening;
  const times = frames.map(frame => frame.ms);
  if (times.length < 5) return null;
  const [w, h] = run.viewport;
  const observed = new Set();
  for (const { targets } of frames) {
    for (const { visible, id, opacity, box } of targets) {
      if (!visible || !opacity) continue;
      const [x, y, width, height] = box;
      if (width > 0 && height > 0 && x < w && y < h && x + width > 0 && y + height > 0) observed.add(id);
    }
  }
  const final = frames.at(-1).targets.filter(t => t.visible && observed.has(t.id));
  const targets = final.map(({ role, box, graphic }) => ({
    role, box: [...box], graphic: typeof graphic === 'boolean' ? graphic : null,
  }));
  const tracks = sequence.tracks.map(track => ({
    ...observation(track), target: final.findIndex(t => t.id === track.id),
  }));
  return { times, targets, tracks };
}

function matchingTarget(from, to, { role, target }, px) {
  const sources = from.targets.filter(t => t.role === role);
  const candidates = to.targets.filter(t => t.role === role);
  if (sources.length === 1 && candidates.length === 1) return to.targets.indexOf(candidates[0]);
  const near = a => b => (a.graphic == null || b.graphic == null || a.graphic === b.graphic) &&
    a.box.every((value, i) => Math.abs(value - b.box[i]) <= px);
  const matches = candidates.filter(near(from.targets[target]));
  if (matches.length === 1 && sources.filter(near(matches[0])).length === 1) {
    return to.targets.indexOf(matches[0]);
  }
}

function* channels(expected, actual, px) {
  const remaining = new Set(actual.tracks);
  for (const track of expected.tracks) {
    const target = matchingTarget(expected, actual, track, px);
    const candidate = actual.tracks.find(t => t.target === target && t.property === track.property);
    remaining.delete(candidate);
    yield { track, candidate, target };
  }
  for (const candidate of remaining) {
    yield { candidate, target: matchingTarget(actual, expected, candidate, px) };
  }
}

function covers(times, track, jitter) {
  const { earlyMs, lateMs, switchMs } = openingCadence;
  const start = track.onsetMs[0];
  const end = track.endMs;
  return times[0] <= start && times.at(-1) >= end &&
    times.some(ms => ms > start && ms < end) &&
    times.every((ms, i) => !i || ms <= start || times[i - 1] >= end ||
      ms - times[i - 1] <= (ms < switchMs ? earlyMs : lateMs) + jitter);
}

function sampleError(path, t, value) {
  if (t <= path[0][0]) return Math.abs(path[0][1] - value);
  if (t >= path.at(-1)[0]) return Math.abs(path.at(-1)[1] - value);
  const i = path.findIndex(([ms]) => ms >= t);
  const a = path[i - 1][1];
  const [end, b] = path[i];
  if (t === end) return Math.abs(b - value);
  return Math.max(0, Math.min(a, b) - value, value - Math.max(a, b));
}

function intervalGap([a, b], [c, d]) {
  return Math.max(0, a - d, c - b);
}

function stagger(a, b) {
  return [b.onsetMs[0] - a.onsetMs[1], b.onsetMs[1] - a.onsetMs[0]];
}

export function compareEntry(expected, actual, profile) {
  const checks = [];
  function check(role, property, status, details) {
    checks.push({ phase: 'entry', role, property, status, ...details });
  }
  function compare(role, property, expected, actual, tolerance, difference, target) {
    check(role, property, difference <= tolerance ? 'passed' : 'failed', { expected, actual, tolerance, target });
  }
  if (!expected?.tracks.length || !expected.targets || !actual?.targets || !Object.hasOwn(tolerances, profile)) {
    check('sequence', 'motion', 'unverified', { reason: 'Missing or incomplete opening evidence' });
    return checks;
  }
  const { ms, px } = tolerances[profile];
  const pairs = [];
  for (const { track, candidate, target } of channels(expected, actual, px)) {
    const { role, property } = track ?? candidate;
    if (target === undefined) {
      check(role, property, 'unverified', { reason: 'Missing or ambiguous opening target' });
    } else if (!covers(expected.times, track ?? candidate, ms) ||
      !covers(actual.times, candidate ?? track, ms)) {
      check(role, property, 'unverified', { reason: 'Sparse opening samples' });
    } else if (!track || !candidate) {
      check(role, property, 'failed', { target: track?.target ?? target,
        ...(!track && { window: { onsetMs: candidate.onsetMs, endMs: candidate.endMs } }),
        reason: track ? 'Expected movement was absent' : 'Unexpected movement' });
    } else {
      pairs.push([track, candidate]);
      for (const key of ['onsetMs', 'durationMs']) {
        compare(role, `${property}.${key}`, track[key], candidate[key], ms,
          intervalGap(track[key], candidate[key]), track.target);
      }
      const tolerance = property === 'opacity' ? .08 : property.endsWith('%') ? 2 : px;
      const midpoint = ([a, b]) => (a + b) / 2;
      const shift = intervalGap(track.onsetMs, candidate.onsetMs) > 0
        ? midpoint(candidate.onsetMs) - midpoint(track.onsetMs) : 0;
      const errors = [
        ...track.path.map(([t, v]) => sampleError(candidate.path, t + shift, v)),
        ...candidate.path.map(([t, v]) => sampleError(track.path, t - shift, v)),
      ];
      compare(role, `${property}.trajectory`, track.path, candidate.path, tolerance, Math.max(...errors), track.target);
    }
  }
  for (const channel of expected.presence ?? []) {
    const { role, property, target } = channel;
    if (checks.some(row => row.property === property && row.target === target)) continue;
    const matched = matchingTarget(expected, actual, channel, px);
    const source = expected.tracks.find(track => track.target === target && track.property === property);
    const observed = actual.tracks.find(track => track.target === matched && track.property === property);
    if (matched === undefined || Boolean(source) !== Boolean(observed)) continue;
    const measurements = checks.filter(row => row.target === target && row.property.startsWith(`${property}.`));
    if (source && !measurements.length) continue;
    if (!source && (!channel.windows.length || !channel.windows.every(window => covers(actual.times, window, ms)))) continue;
    check(role, property, measurements.every(row => row.status === 'passed') ? 'passed' : 'failed', { target });
  }
  for (const [a, x] of pairs) {
    for (const [b, y] of pairs) {
      if (a.onsetMs[1] > b.onsetMs[0]) continue;
      const role = `${a.role}[${a.target}].${a.property}/${b.role}[${b.target}].${b.property}`;
      if (a.onsetMs[1] === b.onsetMs[0]) {
        check(role, 'order', 'unverified', { reason: 'Reference onset intervals touch' });
      } else if (x.onsetMs[1] < y.onsetMs[0]) {
        check(role, 'order', 'passed');
        const before = stagger(a, b), after = stagger(x, y);
        compare(role, 'staggerMs', before, after, ms, intervalGap(before, after));
      } else if (y.onsetMs[1] < x.onsetMs[0]) {
        check(role, 'order', 'failed', { reason: 'Opening order reversed' });
      } else {
        check(role, 'order', 'unverified', { reason: 'Opening onset intervals overlap' });
      }
    }
  }
  return checks;
}
