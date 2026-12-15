import { openingSequence } from './opening-sequence.mjs';
import { openingCadence } from './hero-motion.mjs';

const tolerances = {
  desktop: { ms: 60, px: 4 },
  tablet: { ms: 75, px: 3 },
  mobile: { ms: 90, px: 2 },
};

function observation({ role, property, onsetMs, durationMs, samples }) {
  const start = onsetMs[0];
  let end = samples.length - 1;
  const final = samples[end][1];
  while (samples[end - 1][1] === final) end--;
  const endMs = samples[end][0];
  const path = samples.slice(0, end + 1).filter(([ms]) => ms >= start)
    .map(([ms, value]) => [(ms - start) / (endMs - start), value - final]);
  return { role, property, onsetMs, durationMs, endMs, path };
}

export function entryPlan(run, profile) {
  const sequence = openingSequence(run);
  if (sequence?.status !== 'sampled' || !Object.hasOwn(tolerances, profile)) return null;
  const frames = run.heroVisual.dom.opening;
  const times = frames.map(frame => frame.ms);
  if (times.length < 5) return null;
  const [w, h] = run.viewport;
  const roles = new Set();
  for (const { targets } of frames) {
    for (const { visible, role, opacity, box } of targets) {
      if (!visible || !opacity) continue;
      const [x, y, width, height] = box;
      if (width > 0 && height > 0 && x < w && y < h && x + width > 0 && y + height > 0) roles.add(role);
    }
  }
  return { times, roles: [...roles], tracks: sequence.tracks.map(observation) };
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

function valueAt(path, t) {
  if (!t) return path[0][1];
  const i = path.findIndex(([progress]) => progress >= t);
  const [start, a] = path[i - 1];
  const [end, b] = path[i];
  return a + (b - a) * (t - start) / (end - start);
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
  function compare(role, property, expected, actual, tolerance, difference) {
    check(role, property, difference <= tolerance ? 'passed' : 'failed', { expected, actual, tolerance });
  }
  if (!expected?.tracks.length || !actual || !Object.hasOwn(tolerances, profile)) {
    check('sequence', 'motion', 'unverified', { reason: 'Missing or incomplete opening evidence' });
    return checks;
  }
  const { ms, px } = tolerances[profile];
  const pairs = [];
  const channels = new Map([...expected.tracks, ...actual.tracks].map(t => [`${t.role}.${t.property}`, t]));
  for (const { role, property } of channels.values()) {
    const matches = other => other.role === role && other.property === property;
    const references = expected.tracks.filter(matches);
    const candidates = actual.tracks.filter(matches);
    const track = references[0];
    const candidate = candidates[0];
    if (references.length > 1 || candidates.length > 1) {
      check(role, property, 'unverified', { reason: 'Ambiguous opening tracks' });
    } else if (!expected.roles.includes(role) || !actual.roles.includes(role) ||
      !covers(expected.times, track ?? candidate, ms) ||
      !covers(actual.times, candidate ?? track, ms)) {
      check(role, property, 'unverified', { reason: 'Missing role or sparse opening samples' });
    } else if (!track || !candidate) {
      check(role, property, 'failed', { reason: track ? 'Expected movement was absent' : 'Unexpected movement' });
    } else {
      pairs.push([track, candidate]);
      for (const key of ['onsetMs', 'durationMs']) {
        compare(role, `${property}.${key}`, track[key], candidate[key], ms, intervalGap(track[key], candidate[key]));
      }
      const tolerance = property === 'opacity' ? .08 : property.endsWith('%') ? 2 : px;
      const errors = [...track.path, ...candidate.path].map(([t]) =>
        Math.abs(valueAt(track.path, t) - valueAt(candidate.path, t)));
      compare(role, `${property}.trajectory`, track.path, candidate.path, tolerance, Math.max(...errors));
    }
  }
  for (const [a, x] of pairs) {
    for (const [b, y] of pairs) {
      if (a.role === b.role || a.onsetMs[1] > b.onsetMs[0]) continue;
      const role = `${a.role}.${a.property}/${b.role}.${b.property}`;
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
