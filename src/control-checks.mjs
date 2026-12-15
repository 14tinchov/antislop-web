import { controlResponses, cursorKeywords } from './editorial-state.mjs';

const boolean = value => typeof value === 'boolean' ? value : null;
const keyword = (value, allowed) => allowed.includes(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 10000;

function ordered(samples, phases) {
  return Array.isArray(samples) && samples.length === phases.length &&
    phases.every((phase, index) => samples[index]?.phase === phase);
}

function interaction(row, kind, profile) {
  const hover = kind === 'hover';
  const flag = hover ? 'hovered' : 'focused';
  if (row?.status !== 'sampled' || !['button', 'link'].includes(row.role) ||
      row.method !== (hover ? 'hover' : 'locator-focus') || row.before?.[flag] !== false ||
      !ordered(row.samples, ['early', 'held'])) return null;

  const functional = {
    trigger: keyword(row.trigger, ['pointer-enter', 'programmatic-focus']),
    release: keyword(row.release, ['pointer-leave', 'blur']),
  };
  const visual = {};
  const states = { early: row.samples[0], held: row.samples[1], returned: row.returned };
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
    if (row.before.controlledVisible === false) {
      functional[`${phase}.controlledVisible`] = boolean(state?.controlledVisible);
    }
  }
  if (typeof row.disclosureRestored === 'boolean') visual['returned.disclosure'] = row.disclosureRestored;

  const response = controlResponses({ [kind]: row }, profile)?.[kind];
  if (response) {
    for (const [phase, state] of [['early', response.samples[0]], ['held', response.samples[1]], ['returned', response.returned]]) {
      for (const [key, value] of Object.entries(state.styles ?? {})) {
        visual[`${phase}.${key}`] = key === 'outlineWidth' ? parseFloat(value) : value;
      }
    }
  }
  return { role: row.role, functional, visual };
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
  const position = point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
  if (position(before.scroll)) {
    functional['returned.scrollPx'] = position(returned?.scroll)
      ? Math.max(...before.scroll.map((n, i) => Math.abs(n - returned.scroll[i]))) : null;
  }
  if (typeof before.fullViewportPanel === 'boolean') visual['returned.fullViewportPanel'] = boolean(returned?.fullViewportPanel);
  const observedOpenAndReturn = samples[2].choiceRegion === 'open' && returned;
  visual['returned.paintRestored'] = observedOpenAndReturn ? boolean(row.paintRestored) : null;
  return { role: 'navigation', functional, visual, reversible: row.status === 'observed-reversible' };
}

export function controlPlan(run, profile) {
  const focus = interaction(run?.interactions?.focus, 'focus', profile);
  const hover = profile === 'mobile' ? null : interaction(run?.interactions?.hover, 'hover', profile);
  const menu = navigation(run?.navigation);
  return focus || hover || menu ? { focus, hover, navigation: menu } : null;
}

export function compareControls(expected, actual, profile) {
  const checks = [];
  const tolerances = {
    outlineWidth: profile === 'desktop' ? 0.5 : 1,
    scrollPx: profile === 'desktop' ? 1 : 2,
  };
  function compare(kind) {
    const phase = kind === 'focus' ? 'focus' : 'controls';
    const source = expected?.[kind], candidate = actual?.[kind];
    const role = source?.role ?? kind;
    const comparable = source && source.reversible !== false && candidate?.role === role;
    const sameInput = comparable && ['trigger', 'release'].every(key =>
      source.functional[key] && source.functional[key] === candidate.functional[key]);
    for (const dimension of ['functional', 'visual']) {
      for (const [key, value] of Object.entries(source?.[dimension] ?? { journey: null })) {
        const observed = comparable ? candidate[dimension][key] ?? null : null;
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
