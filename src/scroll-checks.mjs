import { isDeepStrictEqual } from 'node:util';
import { scrollJourney } from './scroll-journey.mjs';

const cycle = ['settled', 'hold', 'reverse', 'return'];
const roles = ['text', 'media', 'layer'];
const profiles = {
  desktop: { input: 'wheel', px: 2, opacity: .02 },
  mobile: { input: 'touch', px: 4, opacity: .04 },
};

function validFrame(frame) {
  if (!Number.isFinite(frame?.input) || !Number.isFinite(frame.y) || !Number.isFinite(frame.max) ||
      !Array.isArray(frame.viewport) || frame.viewport.length !== 2 || !frame.viewport.every(Number.isFinite) ||
      !Array.isArray(frame.rows) || frame.rows.some(row => !Number.isSafeInteger(row?.id) ||
        (row.box != null && !Array.isArray(row.box)))) return false;
  if (frame.phase === 'forward') return frame.input > 0;
  if (frame.phase === 'reverse') return frame.input < 0;
  if (frame.phase === 'return') return frame.input >= 0;
  return ['opening', 'settled', 'hold', 'end'].includes(frame.phase) && frame.input === 0;
}

function samples(frames, role) {
  const rows = frames.map(frame => frame.rows.filter(row => row.kind === role));
  if (rows.some(matches => matches.length !== 1)) return null;
  const [first] = rows[0];
  if (rows.some(([row]) => row.id !== first.id || row.parent !== first.parent ||
      !Array.isArray(row.box) || row.box.length !== 4 || !row.box.every(Number.isFinite))) return null;
  return rows.map(([row]) => [...row.box, Number.isFinite(row.opacity) ? row.opacity : null]);
}

export function scrollPlan(run, profile) {
  const trace = run?.orderedScroll;
  const frames = trace?.frames;
  if (!Object.hasOwn(profiles, profile) || trace?.inputMethod !== profiles[profile].input ||
      !Array.isArray(frames) || !frames.length || frames.length > 256 || !frames.every(validFrame)) return null;
  const { viewport, root } = frames[0];
  if (!['document', 'nested'].includes(root) || !viewport.every(v => v > 0) ||
      (run.viewport && !isDeepStrictEqual(run.viewport, viewport)) ||
      (trace.expectedViewport && !isDeepStrictEqual(trace.expectedViewport, viewport))) return null;

  const journey = scrollJourney(trace, frames, trace.viewportDrift);
  if (journey.interruption) return null;
  const cycles = [];
  for (const [i, settled] of frames.entries()) {
    if (settled.phase !== 'settled') continue;
    if (!cycle.every((phase, j) => frames[i + j]?.phase === phase)) return null;
    const group = frames.slice(i, i + cycle.length);
    const scrollReturn = group[3].input > 0;
    if (!scrollReturn || group.some(f => f.max !== settled.max || f.y < 0 || f.y > f.max)) return null;
    const confirmedRoles = roles.filter(role => journey.tracks.some(track => track.role === role &&
      track.intervals.some(interval => interval.holdFrames[0] === i)));
    const raw = Object.fromEntries(roles.map(role => [role, samples(group, role)]));
    cycles.push({ max: settled.max, offsets: group.map(f => f.y), confirmedRoles, raw });
  }
  if (!cycles.length) return null;
  return { input: journey.inputMethod, root, viewport: [...viewport],
    path: frames.map(f => [f.phase, f.input]), cycles };
}

function unverified(reason, role = 'viewport', property = 'journey') {
  return { phase: 'scroll', role, property, status: 'unverified', reason };
}

function displacement({ offsets, raw }, role, from, to) {
  const a = raw[role][from], b = raw[role][to];
  const scrollDy = offsets[to] - offsets[from];
  return {
    scrollDy, dx: b[0] - a[0], residual: b[1] - a[1] + scrollDy,
    width: b[2] - a[2], height: b[3] - a[3],
    opacity: a[4] === null || b[4] === null ? null : b[4] - a[4],
  };
}

export function compareScroll(expected, actual, profile) {
  const limits = profiles[profile];
  if (!expected || !actual || !limits || expected.input !== limits.input || actual.input !== limits.input ||
      expected.root !== actual.root || !isDeepStrictEqual(expected.viewport, actual.viewport) ||
      !isDeepStrictEqual(expected.path, actual.path)) {
    return [unverified('Missing traversal or different scroll inputs')];
  }
  const checks = [];
  for (const [i, source] of expected.cycles.entries()) {
    const target = actual.cycles[i];
    for (const role of new Set([...source.confirmedRoles, ...target.confirmedRoles])) {
      const prefix = `cycle${i + 1}`;
      if (!source.raw[role] || !target?.raw[role]) {
        checks.push(unverified('Missing or ambiguous role across the cycle', role, prefix));
        continue;
      }
      if (Math.abs(source.max - target.max) > limits.px || Math.abs(source.offsets[0] - target.offsets[0]) > limits.px) {
        checks.push(unverified('Different starting scroll progress', role, prefix));
        continue;
      }
      for (const [step, from, to] of [['hold', 0, 1], ['reverse', 1, 2], ['motion', 2, 3], ['return', 1, 3]]) {
        const before = displacement(source, role, from, to);
        const after = displacement(target, role, from, to);
        for (const [key, value] of Object.entries(before)) {
          const property = `${prefix}.${step}.${key}`;
          if (value === null || after[key] === null) {
            checks.push(unverified('Missing measurement', role, property));
            continue;
          }
          const tolerance = key === 'opacity' ? limits.opacity : limits.px;
          const passed = Math.abs(value - after[key]) <= tolerance;
          checks.push({ phase: 'scroll', role, property, expected: value, actual: after[key], tolerance,
            status: passed ? 'passed' : 'failed' });
        }
      }
    }
  }
  return checks.length ? checks : [unverified('No confirmed reference scroll effect')];
}
