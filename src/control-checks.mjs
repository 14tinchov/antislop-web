import { isDeepStrictEqual } from 'node:util';
import { controlStyles, cursorKeywords } from './editorial-state.mjs';

const boolean = value => typeof value === 'boolean' ? value : null;
const keyword = (value, allowed) => allowed.includes(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 10000;

function ordered(samples, phases) {
  return Array.isArray(samples) && samples.length === phases.length &&
    phases.every((phase, index) => samples[index]?.phase === phase);
}

function stablePosition(before, samples) {
  if (!Array.isArray(before) || before.length !== 4 || !before.every(Number.isFinite) ||
      before[0] <= 0 || before[1] <= 0 || !samples.every(point => isDeepStrictEqual(point, before))) return null;
  return [...before];
}

function measuredStyles(states) {
  const visual = {}, unchanged = {};
  for (const [key, pattern] of Object.entries(controlStyles)) {
    const values = {};
    for (const [phase, state] of Object.entries(states)) {
      const value = state?.styles?.[key];
      const safe = typeof value === 'string' && pattern.test(value);
      values[phase] = safe ? value : null;
      if (safe && key === 'outlineWidth') values[phase] = parseFloat(value);
    }
    if (Object.values(values).every(value => value === values.before)) {
      if (values.before != null) unchanged[key] = values.before;
      continue;
    }
    for (const [phase, value] of Object.entries(values)) {
      visual[`${phase}.${key}`] = values.before == null ? null : value;
    }
  }
  return { visual, unchanged };
}

function interaction(row, kind) {
  const hover = kind === 'hover';
  const flag = hover ? 'hovered' : 'focused';
  if (row?.status !== 'sampled' || !['button', 'link'].includes(row.role) ||
      row.method !== (hover ? 'hover' : 'locator-focus') || row.before?.[flag] !== false ||
      !ordered(row.samples, ['early', 'held'])) return null;

  const functional = {
    trigger: keyword(row.trigger, ['pointer-enter', 'programmatic-focus']),
    release: keyword(row.release, ['pointer-leave', 'blur']),
  };
  const states = { early: row.samples[0], held: row.samples[1], returned: row.returned };
  const { visual, unchanged } = measuredStyles({ before: row.before, ...states });
  for (const key of ['expanded', 'controlledVisible', 'popup']) {
    if (typeof row.before[key] !== 'boolean') continue;
    functional[`before.${key}`] = row.before[key];
    for (const [phase, state] of Object.entries(states)) functional[`${phase}.${key}`] = boolean(state?.[key]);
  }
  for (const [phase, state] of Object.entries(states)) {
    functional[`${phase}.${flag}`] = boolean(state?.[flag]);
    if (!hover && typeof row.before.focusVisible === 'boolean') {
      functional[`${phase}.focusVisible`] = boolean(state?.focusVisible);
    }
    visual[`${phase}.paint`] = row.before.paint === 'baseline'
      ? keyword(state?.paint, ['baseline', 'changed']) : null;
    if (hover && cursorKeywords.includes(row.before.cursor)) {
      visual[`${phase}.cursor`] = keyword(state?.cursor, cursorKeywords);
    }
  }
  if (row.before.popup || row.samples.some(s => s.expanded || s.controlledVisible) ||
      typeof row.disclosureRestored === 'boolean') {
    visual['held.disclosure'] = typeof row.disclosureRestored === 'boolean' ? true : null;
    visual['returned.disclosure'] = boolean(row.disclosureRestored);
  }

  const position = stablePosition(row.before.position, Object.values(states).map(state => state?.position));
  const { x, y, width, height } = row.box ?? {};
  const box = [x, y, width, height];
  if (!box.every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { role: row.role, box, position, functional, visual, unchanged };
}

function navigation(row) {
  const phases = ['early', 'intermediate', 'settled'];
  if (!['observed-reversible', 'inconclusive'].includes(row?.status) ||
      !ordered(row.samples, phases) || !count(row.before?.controls) || !row.controls) return null;
  const { before, controls, samples, returned } = row;
  const functional = {
    trigger: keyword(controls.open, ['keyboard', 'click', 'tap']),
    release: keyword(controls.close, ['escape', 'click', 'tap']),
    'returned.focus': boolean(controls.focusReturned),
  };
  const visual = {};
  for (const sample of samples) {
    functional[`${sample.phase}.controlsChanged`] = count(sample.controls) ? sample.controls !== before.controls : null;
    visual[`${sample.phase}.choiceRegion`] = keyword(sample.choiceRegion, ['open', 'closed', 'distinct']);
    if (typeof before.fullViewportPanel === 'boolean') {
      visual[`${sample.phase}.fullViewportPanel`] = boolean(sample.fullViewportPanel);
    }
  }
  for (const key of ['controls', 'navigationChoices']) {
    if (!count(before[key])) continue;
    functional[`returned.${key}Restored`] = count(returned?.[key]) ? returned[key] === before[key] : null;
  }
  const pair = point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
  const point = state => pair(state?.viewport) && pair(state.scroll) ? [...state.viewport, ...state.scroll] : null;
  const position = isDeepStrictEqual(before.viewport, returned?.viewport) && pair(returned?.scroll)
    ? stablePosition(point(before), samples.map(point)) : null;
  if (pair(before.scroll)) {
    functional['returned.scrollPx'] = pair(returned?.scroll)
      ? Math.max(...before.scroll.map((n, i) => Math.abs(n - returned.scroll[i]))) : null;
  }
  if (typeof before.fullViewportPanel === 'boolean') visual['returned.fullViewportPanel'] = boolean(returned?.fullViewportPanel);
  const observedOpenAndReturn = samples[2].choiceRegion === 'open' && returned;
  visual['returned.paintRestored'] = observedOpenAndReturn ? boolean(row.paintRestored) : null;
  return { role: 'navigation', position, functional, visual, reversible: row.status === 'observed-reversible' };
}

export function controlPlan(run, profile) {
  const focus = interaction(run?.interactions?.focus, 'focus');
  const hover = profile === 'mobile' ? null : interaction(run?.interactions?.hover, 'hover');
  const menu = navigation(run?.navigation);
  return focus || hover || menu ? { focus, hover, navigation: menu } : null;
}

function visualValues(row, other) {
  if (!row) return;
  const values = { ...row.visual };
  for (const key of Object.keys(other?.visual ?? {})) {
    const property = key.split('.')[1];
    if (Object.hasOwn(controlStyles, property) && !Object.hasOwn(values, key)) {
      values[key] = row.unchanged?.[property] ?? null;
    }
  }
  return values;
}

export function compareControls(expected, actual, profile) {
  const checks = [];
  const tolerances = {
    box: profile === 'desktop' ? 2 : 4,
    outlineWidth: profile === 'desktop' ? 0.5 : 1,
    scrollPx: profile === 'desktop' ? 1 : 2,
  };
  function compare(kind) {
    const phase = kind === 'focus' ? 'focus' : 'controls';
    const source = expected?.[kind], candidate = actual?.[kind];
    const role = source?.role ?? kind;
    const comparable = source?.position && source.reversible !== false && candidate?.role === role &&
      isDeepStrictEqual(source.position, candidate.position) &&
      (kind === 'navigation' || source.box?.every((n, i) => Math.abs(n - candidate.box?.[i]) <= tolerances.box));
    const sameInput = comparable && ['trigger', 'release'].every(key =>
      source.functional[key] && source.functional[key] === candidate.functional[key]);
    for (const [dimension, left, right] of [
      ['functional', source?.functional, candidate?.functional],
      ['visual', visualValues(source, candidate), visualValues(candidate, source)],
    ]) {
      for (const [key, value] of Object.entries(left ?? { journey: null })) {
        const observed = comparable ? right[key] ?? null : null;
        const tolerance = tolerances[key.split('.').at(-1)] ?? 0;
        const check = { phase, dimension, property: `${kind}.${key}`, role, expected: value, actual: observed, tolerance };
        const input = key === 'trigger' || key === 'release';
        const passed = typeof value === 'number' ? Math.abs(value - observed) <= tolerance : value === observed;
        if (value == null || observed == null || (!input && !sameInput) ||
            (candidate.reversible === false && (passed || !key.startsWith('returned.')))) {
          checks.push({ ...check, status: 'unverified', reason: 'Missing or ambiguous control journey' });
        } else {
          checks.push({ ...check, status: passed ? 'passed' : 'failed' });
        }
      }
    }
  }
  compare('focus');
  if (expected?.hover) compare('hover');
  if (expected?.navigation || !expected?.hover) compare('navigation');
  return checks;
}
