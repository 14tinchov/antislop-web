import { isDeepStrictEqual } from 'node:util';

const phases = ['center', 'edge', 'hold', 'return', 'settle', 'leave', 'end'];
const regions = [
  ['upper left', 'upper center', 'upper right'],
  ['center left', 'center', 'center right'],
  ['lower left', 'lower center', 'lower right'],
];
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

function validTrial(trial, stimulus, idle) {
  return trial?.stimulus === stimulus && Array.isArray(trial.box) && trial.box.length === 4 &&
    trial.box.every((v, i) => Number.isFinite(v) && (i === 0 || near(v, idle.box[i], 3))) &&
    trial.box[2] > 0 && trial.box[3] > 0 &&
    Array.isArray(trial.samples) && trial.samples.length === phases.length &&
    trial.samples.every((s, i) => s?.phase === phases[i] && Number.isFinite(s.x) &&
      Number.isFinite(s.paint) && s.paint >= 0 && s.paint <= 1 &&
      Number.isFinite(s.ms) && s.ms >= 0 && near(s.ms, idle.samples[i].ms, 200) &&
      (!i || s.ms > trial.samples[i - 1].ms));
}

function response({ samples }) {
  const [center, , hold, back, settled, leave, end] = samples;
  const dx = hold.x - center.x;
  const tolerance = Math.max(2, Math.abs(dx) * 0.15);
  const returned = near(settled.x, center.x, tolerance) && settled.paint < hold.paint * 0.25;
  const recovery = returned ? (back.paint < hold.paint * 0.25 ? 'immediate' : 'delayed') : null;
  const rests = returned && [leave, end].every(s => near(s.x, center.x, tolerance) && s.paint < hold.paint * 0.25);
  return {
    direction: hold.direction,
    lag: hold.sinceEdge < hold.paint * 0.25 ? 'immediate' : 'delayed',
    recovery, exit: rests ? 'rest' : null,
  };
}

export function classifyPointer({ runs, settings }) {
  const run = runs?.desktop;
  const trace = run?.pointerFollow;
  if (!settings?.pointerFollow || run?.status !== 'captured' || run.consent?.status !== 'not-observed' ||
      run.entryAvailability?.status !== 'available-candidate' || trace?.version !== 1 ||
      !run.captureId || trace.captureId !== run.captureId || !Array.isArray(trace.viewport) ||
      !isDeepStrictEqual(trace.viewport, settings.profiles?.desktop) ||
      !Array.isArray(trace.trials) || trace.trials.length !== 3) return null;
  const [idle, a, b] = trace.trials;
  if (!trace.trials.every((t, i) => validTrial(t, i ? 'path' : 'idle', idle))) return null;
  const [x, y, w, h] = idle.box;
  const [width, height] = trace.viewport;
  const region = regions[Math.floor(3 * (y + h / 2) / height)]?.[Math.floor(3 * (x + w / 2) / width)];
  if (!region) return null;
  const drift = Math.max(...idle.samples.map(s => Math.abs(s.x - idle.samples[0].x)));
  const tolerance = Math.min(12, w * 0.05);
  if (drift >= 6 && [a, b].every(t => near(t.box[0], x, tolerance) &&
      t.samples.every((s, i) => near(s.x, idle.samples[i].x, tolerance))))
    return { region, trigger: 'no-response' };
  if (![a, b].every(t => near(t.box[0], x, 3))) return null;
  const noise = Math.max(...idle.samples.map(s => s.paint));
  const travel = t => t.samples[2].x - t.samples[0].x;
  if ([a, b].every(t => Math.abs(travel(t)) <= drift + 3)) return { region, trigger: 'no-response' };
  if (![a, b].every(t => Math.abs(travel(t)) >= drift + 6 && t.samples[2].paint > noise + 0.005 &&
      Number.isFinite(t.samples[2].sinceEdge) && t.samples[2].sinceEdge >= 0 && t.samples[2].sinceEdge <= 1) ||
      !near(travel(a), travel(b), Math.max(3, Math.abs(travel(a)) * 0.15))) return null;
  const effect = t => ({ region, trigger: 'pointer', ...response(t) });
  return commonPointer(effect(a), effect(b));
}

export function commonPointer(first, repeat) {
  if (!first || !repeat || first.trigger !== 'pointer' || repeat.trigger !== 'pointer' ||
      !['left', 'right'].includes(first.direction) || first.direction !== repeat.direction ||
      first.region !== repeat.region || first.lag !== repeat.lag) return null;
  const recovery = first.recovery === repeat.recovery ? first.recovery : null;
  const exit = recovery && first.exit === repeat.exit ? first.exit : null;
  return { ...first, recovery, exit };
}

export function portablePointer(effect) {
  if (effect?.trigger !== 'pointer' || !regions.some(row => row.includes(effect.region)) ||
      !['left', 'right'].includes(effect.direction) || !['delayed', 'immediate'].includes(effect.lag) ||
      ![null, 'delayed', 'immediate'].includes(effect.recovery) ||
      !(effect.exit === null || (effect.exit === 'rest' && effect.recovery))) return;
  const { region, direction, lag, recovery, exit } = effect;
  return { region, trigger: 'pointer', direction, lag, recovery, exit };
}

export function pointerInstructions(profiles) {
  const effect = portablePointer(profiles.desktop?.pointerFollow);
  if (!effect) return [];
  const timing = value => value === 'delayed' ? 'after a delay' : 'by the first sample';
  return [
    `On desktop at fixed scroll, move the artwork in the ${effect.region} of the viewport to the ${effect.direction} as the pointer moves from its center to its right edge. Reach the held position ${timing(effect.lag)}.`,
    ...(effect.recovery ? [`When the pointer returns to center, restore the initial position ${timing(effect.recovery)}.`] : []),
    ...(effect.exit ? ['Keep the artwork at rest after the pointer leaves.'] : []),
    'Touch behavior is unverified.',
  ];
}

export function comparePointer(expected, evidence, reason) {
  const actual = reason ? null : classifyPointer(evidence);
  return ['trigger', 'region', 'direction', 'lag', 'recovery', 'exit'].flatMap(property => {
    if (expected && expected[property] == null) return [];
    const row = { profile: 'desktop', phase: 'pointerFollow', role: 'artwork', property,
      dimension: property === 'trigger' ? 'functional' : 'visual',
      expected: expected?.[property] ?? null, actual: actual?.[property] ?? null };
    if (!expected || !actual || (actual.trigger !== 'pointer' && row.actual === null))
      return [{ ...row, status: 'unverified', reason: reason ?? 'No comparable independent pointer response' }];
    return [{ ...row, status: row.expected === row.actual ? 'passed' : 'failed' }];
  });
}
