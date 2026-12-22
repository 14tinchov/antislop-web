import { isDeepStrictEqual } from 'node:util';
import { scrollJourney } from './scroll-journey.mjs';
import { compareLayerPaths, projectLayerPaths } from './layer-paths.mjs';

const cycle = ['settled', 'hold', 'reverse', 'return'];
const roles = ['text', 'media', 'layer'];
const profiles = {
  desktop: { input: 'wheel', px: 2, opacity: .02 },
  mobile: { input: 'touch', px: 4, opacity: .04 },
};

export function validFrame(frame) {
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
      !['not-observed', 'dismissed-comparable'].includes(trace.consent?.status) ||
      !Array.isArray(frames) || !frames.length || frames.length > 256 || !frames.every(validFrame)) return null;
  const { viewport, root } = frames[0];
  if (!['document', 'nested'].includes(root) || !viewport.every(v => v > 0) ||
      (run.viewport && !isDeepStrictEqual(run.viewport, viewport)) ||
      (trace.expectedViewport && !isDeepStrictEqual(trace.expectedViewport, viewport))) return null;

  const journey = scrollJourney(trace, frames, trace.viewportDrift);
  if (journey.interruption) return null;
  const segments = [];
  let cycles = 0;
  function addSegment(group, prefix, step, index) {
    const raw = Object.fromEntries(roles.map(role => [role, samples(group, role)]));
    const segment = { prefix, step, max: group[0].max, offsets: group.map(f => f.y), raw };
    segment.movingRoles = roles.filter(role => {
      if (!step && journey.tracks.some(track => track.role === role &&
          track.intervals.some(interval => interval.holdFrames[0] === index))) return true;
      return raw[role]?.some((_, j) => {
        if (!j) return false;
        const { dx, residual, width, height, opacity } = displacement(segment, role, j - 1, j);
        return [dx, residual, width, height].some(delta => Math.abs(delta) > profiles[profile].px) ||
          Math.abs(opacity) > profiles[profile].opacity;
      });
    });
    segments.push(segment);
  }
  for (let i = 1; i < frames.length; i++) {
    const frame = frames[i];
    if (frame.max !== frames[i - 1].max || frame.y < 0 || frame.y > frame.max) return null;
    addSegment([frames[i - 1], frame], `frame${i}`, frame.phase, i);
    if (frame.phase !== 'settled') continue;
    if (!cycle.every((phase, j) => frames[i + j]?.phase === phase) || !frames[i + 3].input) return null;
    const group = frames.slice(i, i + cycle.length);
    if (group.some(f => f.max !== frame.max || f.y < 0 || f.y > f.max)) return null;
    cycles++;
    addSegment(group, `cycle${cycles}`, null, i);
    i += cycle.length - 1;
  }
  const layers = projectLayerPaths(trace, journey);
  return { input: journey.inputMethod, consent: trace.consent.status, root, viewport: [...viewport],
    ...(layers && { layerPaths: layers.layerPaths, ...(!layers.verified && { unverifiedLayers: true }) }),
    path: frames.map(f => [f.phase, f.input]), travel: frames.at(-1).y, segments: cycles ? segments : [] };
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
  const layered = expected?.layerPaths !== undefined;
  const unmatched = reason => layered ? compareLayerPaths(expected, null, limits?.px) : [unverified(reason)];
  if (!expected || !actual || !limits || expected.input !== limits.input || actual.input !== limits.input ||
      expected.consent !== actual.consent || expected.root !== actual.root || !isDeepStrictEqual(expected.viewport, actual.viewport)) {
    return unmatched('Missing traversal or different scroll inputs');
  }
  const checks = [];
  if (expected.input === 'touch' || !expected.segments.length) {
    checks.push({ phase: 'scroll', role: 'viewport', property: 'travel', expected: expected.travel, actual: actual.travel,
      tolerance: limits.px, status: Math.abs(expected.travel - actual.travel) <= limits.px ? 'passed' : 'failed' });
  }
  if (!isDeepStrictEqual(expected.path, actual.path)) return [...checks, ...unmatched('Different scroll inputs')];
  if (!expected.segments.length) return [...checks, ...unmatched('No reversal cycle to establish an effect')];
  if (layered) checks.push(...compareLayerPaths(expected, actual, limits.px));
  for (const [i, source] of expected.segments.entries()) {
    const target = actual.segments[i];
    const { prefix } = source;
    const moving = new Set([...source.movingRoles, ...target.movingRoles]);
    if (!source.step && !moving.size && !layered) checks.push(unverified('No measured effect in this cycle', 'viewport', prefix));
    for (const role of moving) {
      if (layered && role === 'layer' && !source.raw.layer && !target.raw.layer) continue;
      if (!source.raw[role] || !target.raw[role]) {
        checks.push(unverified('Missing or ambiguous role across the segment', role, prefix));
        continue;
      }
      if (Math.abs(source.max - target.max) > limits.px || Math.abs(source.offsets[0] - target.offsets[0]) > limits.px) {
        checks.push(unverified('Different starting scroll progress', role, prefix));
        continue;
      }
      const steps = source.step ? [[source.step, 0, 1]] :
        [['hold', 0, 1], ['reverse', 1, 2], ['motion', 2, 3], ['return', 1, 3]];
      for (const [step, from, to] of steps) {
        const before = displacement(source, role, from, to);
        const after = displacement(target, role, from, to);
        if (expected.input === 'touch' && (Math.abs(before.scrollDy - after.scrollDy) > limits.px ||
            [from, to].some(i => Math.abs(source.offsets[i] - target.offsets[i]) > limits.px))) {
          checks.push(unverified('Different touch travel', role, `${prefix}.${step}`));
          continue;
        }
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
