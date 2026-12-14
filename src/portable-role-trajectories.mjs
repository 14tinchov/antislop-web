import { matrixMotion } from './animation-architecture.mjs';

const round = n => Math.round(n * 1000) / 1000;
const role = row => row.tag === 'article' ? 'editorial-panel' :
  row.kind === 'media' ? 'media' : row.kind === 'text' ? 'text' : 'layer';
const distance = (a, b) => Math.abs(a - b);
const angleDelta = (a, b) => ((b - a + 540) % 360) - 180;
const validBox = box => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
const sameViewport = (a, b) => a.root === b.root && a.viewport.every((v, i) => distance(v, b.viewport[i]) <= 1);
const holdPhases = new Set(['settled', 'hold']);
const forwardPhases = new Set(['opening', 'forward', 'settled', 'hold', 'return', 'end']);

function segments(frames, expected) {
  const groups = [];
  let active = [];
  for (const f of frames) {
    if (!f.viewport?.every((v, i) => Number.isFinite(v) && v > 0 && (!expected || distance(v, expected[i]) <= 1))) {
      active = [];
      continue;
    }
    const previous = active.at(-1);
    if (!previous || f.id !== previous.id + 1 || !sameViewport(previous, f) ||
        (f.phase === 'forward' && f.y < previous.y - 2)) {
      active = [];
      groups.push(active);
    }
    active.push(f);
  }
  return groups.filter(g => g.length >= 3);
}

function state(frame, row) {
  const [w, h] = frame.viewport, [x, y, width, height] = row.box;
  const motion = matrixMotion(row);
  return {
    frame: frame.id, phase: frame.phase, scrollPx: frame.y,
    x: (x + width / 2) / w, y: (y + height / 2) / h,
    width: width / w, height: height / h,
    scale: motion.scale, scaleY: motion.scaleY, rotation: motion.rotation,
    opacity: Number.isFinite(row.opacity) ? row.opacity : null,
    projected3d: motion.matrix3d
  };
}

function changes(a, b, h) {
  const result = [];
  if (distance(a.x, b.x) >= .025) result.push('horizontal');
  if (distance(a.y, b.y + (b.scrollPx - a.scrollPx) / h) >= .035) result.push('relative-vertical');
  if (distance(a.scale, b.scale) >= .035 || distance(a.scaleY, b.scaleY) >= .035) result.push('scale');
  if (Math.abs(angleDelta(a.rotation, b.rotation)) >= 2) result.push('rotation');
  if (a.opacity !== null && b.opacity !== null && distance(a.opacity, b.opacity) >= .08) result.push('opacity');
  return result;
}

function stable(a, b) {
  return distance(a.x, b.x) <= .015 && distance(a.y, b.y) <= .015 &&
    distance(a.scale, b.scale) <= .025 && distance(a.scaleY, b.scaleY) <= .025 &&
    Math.abs(angleDelta(a.rotation, b.rotation)) <= 2 &&
    (a.opacity === b.opacity || (a.opacity !== null && b.opacity !== null && distance(a.opacity, b.opacity) <= .04));
}

function buildTrack(series, h) {
  const forward = series.points.filter(p => forwardPhases.has(p.phase));
  const events = [];
  for (let i = 1; i < forward.length; i++) {
    const a = forward[i - 1], b = forward[i];
    if (b.frame !== a.frame + 1 || b.scrollPx - a.scrollPx <= 3) continue;
    const channels = changes(a, b, h);
    if (channels.length) events.push({ a, b, channels });
  }
  // At least two independent forward intervals; a stationary fixed box is not movement.
  if (events.length < 2) return null;
  const start = events[0].a, end = events.at(-1).b;
  const channels = [...new Set(events.flatMap(e => e.channels))];
  const active = forward.filter(p => p.frame >= start.frame && p.frame <= end.frame);
  if (!channels.includes('scale') && ['scale', 'scaleY'].some(key =>
    Math.max(...active.map(p => p[key])) - Math.min(...active.map(p => p[key])) >= .035)) channels.push('scale');
  if (channels.length === 1 && channels[0] === 'relative-vertical') {
    const actualMotion = events.some(({ a, b }) => distance(a.y, b.y) >= .025);
    if (!actualMotion && series.position === 'fixed') return null;
  }
  const holds = [], returns = [];
  for (let i = 1; i < series.points.length; i++) {
    const b = series.points[i], a = series.points[i - 1];
    if (b.frame < start.frame || a.frame > end.frame + 4) continue;
    if (b.phase === 'hold' && holdPhases.has(a.phase) && b.frame === a.frame + 1 && distance(a.scrollPx, b.scrollPx) <= 2) {
      holds.push({ frames: [a.frame, b.frame], stable: stable(a, b) });
    }
    if (b.phase === 'return' && a.phase === 'reverse' && b.frame === a.frame + 1) {
      const before = series.points.slice(0, i - 1).reverse().find(p =>
        holdPhases.has(p.phase) && p.frame === a.frame - 1 && distance(p.scrollPx, b.scrollPx) <= 2);
      if (before && distance(a.scrollPx, b.scrollPx) > 3 && !stable(before, a)) {
        returns.push({ frames: [before.frame, a.frame, b.frame], stable: stable(before, b), positionErrorPx: round(distance(before.scrollPx, b.scrollPx)) });
      }
    }
  }
  const middle = events[Math.floor(events.length / 2)].a;
  const prefix = forward.filter(p => p.frame < start.frame && p.scrollPx <= start.scrollPx).slice(-2);
  const suffix = forward.filter(p => p.frame > end.frame && p.scrollPx >= end.scrollPx).slice(0, 2);
  const stationary = [];
  for (const { a, b } of events) {
    if (distance(a.x, b.x) >= .035 || distance(a.y, b.y) >= .035) continue;
    const current = stationary.at(-1);
    if (current && current.at(-1).frame === a.frame) current.push(b);
    else stationary.push([a, b]);
  }
  const longest = stationary.sort((a, b) => b.length - a.length)[0];
  const pinned = longest?.length >= 3 ? [longest[0].frame, longest.at(-1).frame] : null;
  const selected = new Set([prefix[0]?.frame, start.frame, middle.frame, end.frame, suffix.at(-1)?.frame,
    ...pinned ?? [],
    ...holds.slice(0, 1).flatMap(h => h.frames), ...returns.slice(0, 1).flatMap(r => r.frames)]);
  const states = series.points.filter(p => selected.has(p.frame)).map(p => ({
    frame: p.frame, phase: p.phase, scrollScreens: round(p.scrollPx / h),
    center: [round(p.x), round(p.y)], size: [round(p.width), round(p.height)],
    scale: round(p.scale), scaleY: round(p.scaleY), rotationDegrees: round(p.rotation),
    opacity: p.opacity === null ? null : round(p.opacity),
    ...(p.projected3d && { projected3d: true })
  }));
  return {
    node: series.node, parent: series.parent, role: series.role, channels,
    forwardIntervals: events.length, frames: [start.frame, end.frame], ...(pinned && { viewportStationaryInterval: pinned }),
    states, holds: holds.slice(0, 3), returns: returns.slice(0, 3)
  };
}

export function portableRoleTrajectories(frames, trace = {}) {
  const groups = segments(frames, trace.expectedViewport);
  const candidates = [];
  for (const group of groups) {
    const series = new Map();
    for (const f of group) for (const row of f.rows) {
      if (!Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.parent) || !validBox(row.box)) continue;
      const [w, h] = f.viewport;
      if (row.box[2] < w * .12 || row.box[3] < h * .06) continue;
      const key = `${row.id}/${row.parent}`;
      const item = series.get(key) ?? { node: row.id, parent: row.parent, role: role(row), position: row.position, points: [] };
      item.points.push(state(f, row)); series.set(key, item);
    }
    const tracks = [...series.values()].map(s => buildTrack(s, group[0].viewport[1])).filter(Boolean);
    // Preserve distinct panels and media alongside general layers; bound the prompt.
    for (const category of ['editorial-panel', 'media', 'text', 'layer']) {
      const limit = category === 'editorial-panel' ? 6 : category === 'layer' ? 4 : 2;
      candidates.push(...tracks.filter(t => t.role === category).sort((a, b) =>
        b.channels.length - a.channels.length || b.forwardIntervals - a.forwardIntervals).slice(0, limit).map(t => ({
        ...t, segment: [group[0].id, group.at(-1).id]
      })));
    }
  }
  const tracks = candidates.slice(0, 14);
  const relationships = [];
  for (let i = 0; i < tracks.length; i++) for (const b of tracks.slice(i + 1)) {
    const a = tracks[i];
    if (a.node === b.node || a.parent !== b.parent || a.segment[0] !== b.segment[0]) continue;
    const overlap = [Math.max(a.frames[0], b.frames[0]), Math.min(a.frames[1], b.frames[1])];
    if (overlap[1] > overlap[0]) relationships.push({ nodes: [a.node, b.node], kind: 'sibling-active-interval-overlap', frames: overlap });
  }
  return {
    status: tracks.length ? 'observed' : 'unverified',
    tracks, relationships: relationships.slice(0, 24),
    scope: groups.length > 1 || trace.status !== 'captured' || trace.viewportDrift ? 'partial-segments' : 'sampled',
    limitations: 'Anonymous role candidates and projected geometry, not semantic identity or painted visibility. Center coordinates are viewport fractions; scrollScreens is effective scroll in viewport heights. Overlap is not dependency. Missing holds or returns are unverified. Segments never bridge resets, gaps or viewport changes.'
  };
}

export const roleTrajectoryGuidance = 'Cuando existan trayectorias por rol visual, conserva la identidad de cada capa a través de sus estados medidos, el sentido de entrada y salida, desplazamiento relativo, escala y giro por separado, y los solapamientos de intervalos entre capas hermanas. Distingue escritorio y móvil: no traslades una coreografía lateral a un apilamiento vertical sin evidencia. Interpreta los roles candidatos con los fotogramas citados; no copies coordenadas ni confundas cajas con pintura. Mantén pausas y recuperaciones solo donde se midieron; una relación temporal no prueba dependencia ni driver. No unas segmentos separados por reinicio, deriva de viewport o falta de muestras, ni atribuyas un loop a un retorno aparente.';
