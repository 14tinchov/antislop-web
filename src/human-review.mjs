import { isDeepStrictEqual } from 'node:util';
import { compareVisual } from './visual-checks.mjs';

const criteria = {
  opening: { phase: 'entry', prompt: 'Watch the entrance. Record order, direction, timing and stagger.' },
  initial: { state: 'initial', prompt: 'Compare the settled layout, hierarchy, wrapping and colors.' },
  ambient: { phase: 'ambient', profile: 'desktop', prompt: 'Compare continuous motion and reduced motion.' },
  'scroll-forward': { prompt: 'Where permitted, scroll forward. Describe progress, pinning and reveals.' },
  'scroll-back': { prompt: 'Where permitted, scroll back. What reverses or stays changed?' },
  'after-one-screen': { state: 'after-one-screen', prompt: 'Where permitted, compare the tonal balance one screen down.' },
  controls: { phase: 'controls', prompt: 'Try safe controls and undo each action. Record behavior and appearance.' },
  focus: { phase: 'focus', prompt: 'Compare the visible focus treatment and its removal.' },
  'keyboard-focus': { prompt: 'Use Tab and Shift+Tab. Check order, visibility and focus return.' },
  gestures: { profile: 'mobile', prompt: 'Try permitted taps and swipes. Describe feedback and recovery.' },
  'art-direction': { state: 'initial', prompt: 'Compare framing, crop, lighting, perspective and visual weight. Only crop position is measured here.' },
  'wheel-reveal': { phase: 'wheelReveal', profile: 'desktop', prompt: 'If permitted, compare the opening at rest and after one wheel input.' },
  'pointer-follow': { phase: 'pointerFollow', profile: 'desktop', prompt: 'Compare artwork at rest, on movement to the right edge, on return to center and after exit.' },
};

const outcomes = {
  pending: 'Leave blank or save a draft without revealing results.',
  passed: 'Describe the match.',
  failed: 'Describe what differed.',
  unverified: 'Explain what you could not observe.',
  'brief-change': 'Name the brief requirement and the intentional change.',
};

export function worksheet(plan, binding) {
  if (plan?.version !== 1 || !Array.isArray(plan.checks) || !plan.checks.length)
    throw new Error('Expected a version 1 visual plan with checks');
  const rows = [];
  for (const profile of ['desktop', 'mobile']) {
    for (const [criterion, rule] of Object.entries(criteria)) {
      if (rule.profile && rule.profile !== profile) continue;
      if (['wheelReveal', 'pointerFollow'].includes(rule.phase) && !Object.hasOwn(plan.journeys ?? {}, rule.phase)) continue;
      rows.push({ profile, criterion, prompt: rule.prompt, status: 'pending', note: '' });
    }
  }
  return { version: 1, binding, outcomes, rows };
}

function readNotes(sheet, notes) {
  if (notes?.version !== sheet.version || !Array.isArray(notes.rows))
    throw new Error('Expected a version 1 review worksheet');
  if (!isDeepStrictEqual(notes.binding, sheet.binding))
    throw new Error('Stale review. Start a new worksheet for this plan and candidate.');
  const remaining = new Set(sheet.rows);
  for (const input of notes.rows) {
    const row = sheet.rows.find(r => r.profile === input?.profile && r.criterion === input?.criterion);
    if (!remaining.delete(row)) throw new Error('Unknown or duplicate review criterion');
    const { status, note } = input;
    if (typeof status !== 'string' || !Object.hasOwn(outcomes, status) || typeof note !== 'string' ||
        (status !== 'pending' && !note.trim()))
      throw new Error(`Invalid status or note for ${row.profile}/${row.criterion}`);
    row.status = status;
    row.note = note;
  }
  return sheet.rows;
}

function machineResult(report, { profile, criterion }) {
  const { state, phase } = criteria[criterion];
  if (!state && !phase) return { status: 'unsupported' };
  const matches = row => {
    if (row.profile !== profile) return false;
    if (phase) return row.phase === phase;
    const crop = ['cropXPercent', 'cropYPercent'].includes(row.property);
    return row.state === state && crop === (criterion === 'art-direction');
  };
  const checks = (state ? report.checks : report.journeys ?? []).filter(matches);
  const excluded = state ? report.excluded.filter(matches).map(({ role, property, excludeReason }) =>
    ({ role, property, excludeReason })) : [];
  const counts = { passed: 0, failed: 0, unverified: 0 };
  for (const check of checks) counts[check.status]++;
  const status = counts.failed ? 'failed' : !checks.length || counts.unverified ? 'unverified' : 'passed';
  const findings = checks.filter(check => check.status !== 'passed')
    .map(({ role, property, dimension, status, reason }) => ({ role, property, dimension, status, reason }));
  if (!checks.length) findings.push({ status: 'unverified', reason: 'No comparable checks in this plan.' });
  return { status, counts, findings, excluded };
}

function reconcileRow(report, { profile, criterion, status, note }) {
  const row = { profile, criterion, human: { status, note } };
  if (status === 'pending') return { ...row, result: 'pending' };
  const machine = machineResult(report, row);
  let result;
  if (status === 'brief-change') result = 'brief-change';
  else if (status === 'unverified' || machine.status === 'unverified') result = 'evidence-gap';
  else if (machine.status === 'unsupported') result = 'human-only';
  else result = status === machine.status ? 'agreement' : 'disagreement';
  return { ...row, machine, result };
}

export function reconcile(plan, candidate, binding, notes) {
  const rows = readNotes(worksheet(plan, binding), notes);
  const report = rows.some(row => row.status !== 'pending') ? compareVisual(plan, candidate) : null;
  return { version: 1, binding, rows: rows.map(row => reconcileRow(report, row)) };
}
