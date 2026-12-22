import { isDeepStrictEqual } from 'node:util';
import { matrixMotion } from './animation-architecture.mjs';

const roles = ['foreground', 'crop', 'background'];
const anchors = { foreground: ['crop'], crop: [], background: ['crop', 'foreground'] };
const dimensions = ['dx', 'dy', 'width', 'height', 'opacity'];
const channels = { foreground: [...dimensions, 'scaleX', 'scaleY'], crop: dimensions, background: dimensions };
const round = n => Math.round(n * 1e6) / 1e6;
const box = b => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[2] > 0 && b[3] > 0;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
function tolerance(key, viewport, px) {
  if (key === 'opacity') return px / 100;
  if (key.startsWith('scale')) return .01;
  return px / viewport[key === 'dx' || key === 'width' ? 0 : 1] + 1e-6;
}

function validChannel(key, value) {
  if (!Number.isFinite(value) || Math.abs(value) > 256) return false;
  if (key === 'opacity') return value >= 0 && value <= 1;
  return key === 'dx' || key === 'dy' || value > 0;
}

function changed(a, b, role, viewport, px) {
  return channels[role].some(key => Math.abs(a[role][key] - b[role][key]) > tolerance(key, viewport, px));
}

function onsets(samples, extent, viewport, px) {
  return Object.fromEntries(roles.map(role => {
    const index = samples.findIndex(s => ['forward', 'settled'].includes(s.phase) && channels[role].some(key => {
      const limit = tolerance(key, viewport, px);
      const delta = s[role][key] - samples[0][role][key];
      return key !== 'opacity' && Math.abs(delta) > limit && (key !== 'dy' || Math.abs(delta + s.progress * extent) > limit);
    }));
    return [role, index < 0 ? null : index];
  }));
}

function comparable(samples, travel) {
  if (samples[0].phase !== 'opening' || samples[0].progress !== 0 || samples.at(-1).phase !== 'end' ||
      Math.abs(1 - samples.at(-1).progress) * travel > 4 ||
      Math.abs(samples.at(-1).progress - samples.at(-2).progress) * travel > 2.01) return false;
  let cycles = 0;
  for (let i = 1; i < samples.length - 1; i++) {
    const { phase, progress } = samples[i];
    const previous = samples[i - 1].progress;
    if (phase === 'forward' && progress > previous) continue;
    const hold = samples[i + 1], reverse = samples[i + 2], returned = samples[i + 3];
    if (phase !== 'settled' || samples[i - 1].phase !== 'forward' || hold?.phase !== 'hold' ||
        reverse?.phase !== 'reverse' || returned?.phase !== 'return' ||
        Math.abs(progress - previous) * travel > 2.01 || Math.abs(hold.progress - progress) * travel > 2.01 ||
        (hold.progress - reverse.progress) * travel <= 4 || Math.abs(returned.progress - hold.progress) * travel > 2.01) return false;
    cycles++;
    i += 3;
  }
  return cycles > 0;
}

export function validLayerPaths(paths, viewport, name) {
  if (!exact(paths, ['input', 'extent', 'samples', 'onset', 'origin']) || !['desktop', 'mobile'].includes(name) ||
      !exact(paths.origin, roles) || !roles.every(role => exact(paths.origin[role], ['dx', 'dy']) &&
        ['dx', 'dy'].every(key => validChannel(key, paths.origin[role][key]))) ||
      paths.origin.crop.dx !== 0 || paths.origin.crop.dy !== 0 ||
      paths.input !== (name === 'desktop' ? 'wheel' : 'touch') ||
      !Number.isFinite(paths.extent) || paths.extent <= 0 || paths.extent > 256) return false;
  const { samples, onset } = paths;
  if (!Array.isArray(samples) || !samples.length || samples.length > 256 ||
      !samples.every(s => exact(s, ['phase', 'progress', ...roles]) && Number.isFinite(s.progress) &&
        s.progress >= 0 && s.progress <= 1 && roles.every(role => exact(s[role], channels[role]) &&
          channels[role].every(key => validChannel(key, s[role][key]))))) return false;
  const px = name === 'desktop' ? 2 : 4;
  if (!comparable(samples, paths.extent * viewport[1]) || !isDeepStrictEqual(onset, onsets(samples, paths.extent, viewport, px)) ||
      onset.foreground === null || onset.background === null) return false;
  return roles.every(role => samples[0][role].dx === 0 && samples[0][role].dy === 0 &&
    samples.every((s, i) => s.phase !== 'hold' ||
      (!changed(s, samples[i - 1], role, viewport, px) && !changed(s, samples[i + 2], role, viewport, px))));
}

export function projectLayerPaths(trace, journey) {
  const { frames, inputMethod } = trace;
  if (journey.interruption || !frames.some(f => f.rows.some(row => row.crop))) return;
  const unverified = { layerPaths: null };
  if (frames.length > 256 || !['not-observed', 'dismissed-comparable'].includes(trace.consent?.status)) return unverified;
  const { viewport, max } = frames[0];
  const [w, h] = viewport;
  const samples = [];
  let binding, first;
  for (const [i, frame] of frames.entries()) {
    if ((frame.phase === 'return' && (frame.input <= 0 || frame.input !== -frames[i - 1]?.input)) ||
        (frame.phase === 'forward' && !(frame.input > 0))) return unverified;
    const images = frame.rows.filter(row => row.kind === 'media' && row.tag === 'img' && row.crop);
    if (images.length !== 1 || !isDeepStrictEqual(frame.viewport, viewport)) return unverified;
    const [image] = images, { crop } = image, { background } = crop;
    const ids = [image.id, image.parent, crop.parent, background?.id];
    if (!ids.every(Number.isSafeInteger) || new Set(ids).size !== ids.length ||
        (binding && !isDeepStrictEqual(ids, binding))) return unverified;
    const siblings = frame.rows.filter(row => row.id === background.id);
    if (siblings.length > 1 || (siblings.length && siblings[0].parent !== crop.parent)) return unverified;
    const elements = { foreground: image, crop, background };
    if (roles.some(role => !box(elements[role].box) || !Number.isFinite(elements[role].opacity))) return unverified;
    binding = ids;
    first ??= elements;
    const sample = { phase: frame.phase, progress: round(frame.y / max) };
    for (const role of roles) {
      const [x, y, width, height] = elements[role].box, [left, top, initialWidth, initialHeight] = first[role].box;
      sample[role] = { opacity: elements[role].opacity, dx: round((x - left + (width - initialWidth) / 2) / w),
        dy: round((y - top + (height - initialHeight) / 2) / h), width: round(width / w), height: round(height / h) };
    }
    const motion = matrixMotion(image);
    sample.foreground.scaleX = motion.scale;
    sample.foreground.scaleY = motion.scaleY;
    samples.push(sample);
  }
  if (!comparable(samples, max)) return unverified;
  const name = inputMethod === 'wheel' ? 'desktop' : 'mobile';
  const extent = round(max / h);
  const onset = onsets(samples, extent, viewport, name === 'desktop' ? 2 : 4);
  const [left, top, width, height] = first.crop.box;
  const origin = Object.fromEntries(roles.map(role => {
    const [x, y, rw, rh] = first[role].box;
    return [role, { dx: round((x - left + (rw - width) / 2) / w), dy: round((y - top + (rh - height) / 2) / h) }];
  }));
  const layerPaths = { input: inputMethod, extent, samples, onset, origin };
  return { layerPaths, verified: validLayerPaths(layerPaths, viewport, name) };
}

function relative(paths, index, role, anchor, key) {
  const sample = paths.samples[index], opening = paths.samples[0];
  if (key === 'dx' || key === 'dy') {
    return paths.origin[role][key] - paths.origin[anchor][key] + sample[role][key] - sample[anchor][key];
  }
  return sample[role][key] / opening[role][key] - sample[anchor][key] / opening[anchor][key];
}

export function compareLayerPaths(expected, actual, px) {
  const { layerPaths: reference, viewport } = expected;
  const candidate = actual?.layerPaths;
  const rows = [];
  if (!reference || expected.unverifiedLayers || !candidate || reference.samples.length !== candidate.samples.length ||
      Math.abs(reference.extent - candidate.extent) * viewport[1] > px + .01 ||
      reference.samples.some(({ phase, progress }, i) => phase !== candidate.samples[i].phase ||
        Math.abs(progress - candidate.samples[i].progress) * reference.extent * viewport[1] > px + .01)) {
    return roles.map(role => ({ phase: 'scroll', role, property: 'layerPaths', status: 'unverified',
      reason: 'Missing or ambiguous layers, or different scroll landmarks' }));
  }
  for (const role of roles) {
    const add = (property, before, after, limit) => rows.push({ phase: 'scroll', role,
      property: `layerPaths.${property}`, expected: before, actual: after, tolerance: limit,
      status: before === after || (Number.isFinite(before) && Number.isFinite(after) && Math.abs(before - after) <= limit) ? 'passed' : 'failed' });
    add('onset', reference.onset[role], candidate.onset[role], 0);
    for (const [i, sample] of reference.samples.entries()) {
      function compareChannel(key, limit, read) {
        const property = `${i}.${sample.phase}.${key}`;
        const before = read(reference, i), after = read(candidate, i);
        add(property, before, after, limit);
        if (i > 0) {
          add(`${property}.delta`, before - read(reference, i - 1), after - read(candidate, i - 1), limit);
        }
        if (sample.phase === 'return') {
          add(`${property}.fromHold`, before - read(reference, i - 2), after - read(candidate, i - 2), limit);
        }
      }
      for (const anchor of anchors[role]) {
        for (const key of ['dx', 'dy', 'width', 'height']) {
          const scale = key === 'width' || key === 'height';
          compareChannel(`relativeTo.${anchor}.${key}`, scale ? .01 : tolerance(key, viewport, px),
            (paths, index) => relative(paths, index, role, anchor, key));
        }
      }
      if (sample.phase === 'hold') {
        const hold = candidate.samples[i];
        add(`${i}.hold.stable`, true, !changed(hold, candidate.samples[i - 1], role, viewport, px), 0);
        add(`${i + 2}.return.stable`, true, !changed(hold, candidate.samples[i + 2], role, viewport, px), 0);
      }
      for (const key of channels[role]) {
        compareChannel(key, tolerance(key, viewport, px), (paths, index) => paths.samples[index][role][key]);
      }
    }
  }
  return rows;
}

export const layerGuidance = 'Keep layerPaths independent for each profile. Origin gives each opening center relative to the opening crop center. Add each sample’s signed dx and dy to that origin. Offsets and projected sizes are viewport fractions. Extent is travel in viewport heights. Onset is the first changed forward or settled geometry sample index, starting at zero, or null if none was observed. Preserve the foreground image’s own scaleX and scaleY separately from the crop aperture and the background. Match relative zoom, intermediate overlap, hold, reverse and measured return at the recorded scroll progress. Do not substitute a shared zoom or infer a renderer or easing curve.';
