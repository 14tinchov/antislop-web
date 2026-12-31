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
  'visible-subject': { illustration: true, state: 'initial', prompt: 'Identify the visible subject and its crop. Cite the foreground region and paired renders, including the restored layer.' },
  'title-overlap': { illustration: true, prompt: 'Read the headline. Cite the intersection and isolated layers showing which paint covers the other.' },
  'focal-color': { illustration: true, prompt: 'Compare the area of the focal color, not just its hue. Cite the same region in both renders.' },
  'control-roles': { illustration: true, prompt: 'Locate the brand and primary action by purpose. Cite each position in both renders.' },
  'wheel-reveal': { phase: 'wheelReveal', profile: 'desktop', prompt: 'Cite the desktop region and paired idle and repeated wheel traces. Distinguish missing input from a missing response.' },
  'pointer-follow': { phase: 'pointerFollow', profile: 'desktop', prompt: 'Compare artwork at rest, on movement to the right edge, on return to center and after exit.' },
};

const outcomes = {
  pending: 'Leave blank or save a draft without revealing results.',
  passed: 'Describe the match.',
  failed: 'Describe what differed.',
  unverified: 'Explain what you could not observe.',
  'brief-change': 'Set decisionId to the approved decision for this profile and criterion. Copy its change into note.',
};

const profiles = ['desktop', 'tablet', 'mobile'];
const subject = row => row.property === 'visibleSubject' || row.property === 'subjectPresence';
const nonblank = value => typeof value === 'string' && value.trim().length > 0;

function prepareReview(plan, binding) {
  if (plan?.version !== 1 || !Array.isArray(plan.checks) || !plan.checks.length)
    throw new Error('Expected a version 1 visual plan with checks');
  const { review = {} } = plan;
  if (!review || typeof review !== 'object' || Array.isArray(review) ||
      Object.keys(review).some(key => !['requiredProfiles', 'decisions'].includes(key)))
    throw new Error('Invalid review policy');
  const { decisions = [], requiredProfiles = [...new Set([
    ...Object.keys(plan.contexts ?? {}), ...plan.checks.map(c => c.profile),
  ])] } = review;
  if (!Array.isArray(requiredProfiles) || !requiredProfiles.length ||
      new Set(requiredProfiles).size !== requiredProfiles.length || requiredProfiles.some(p => !profiles.includes(p)))
    throw new Error('Expected unique known review profiles in requiredProfiles');

  if (!Array.isArray(decisions)) throw new Error('Expected an array of review decisions');
  const byId = new Map();
  for (const decision of decisions) {
    if (!nonblank(decision?.id) || typeof decision.approved !== 'boolean' ||
        !profiles.includes(decision.profile) || typeof decision.criterion !== 'string' ||
        !Object.hasOwn(criteria, decision.criterion) || !nonblank(decision.change))
      throw new Error('Invalid review decision');
    if (byId.has(decision.id)) throw new Error('Duplicate review decision id');
    byId.set(decision.id, decision);
  }

  const rows = [];
  for (const profile of requiredProfiles) {
    for (const [criterion, rule] of Object.entries(criteria)) {
      if (rule.profile && rule.profile !== profile) continue;
      if (rule.illustration && !plan.checks.some(c => c.profile === profile && subject(c))) continue;
      if (['wheelReveal', 'pointerFollow'].includes(rule.phase) && !Object.hasOwn(plan.journeys ?? {}, rule.phase)) continue;
      rows.push({ profile, criterion, prompt: rule.prompt, status: 'pending', note: '' });
    }
  }
  return { sheet: { version: 1, binding, requiredProfiles: [...requiredProfiles], outcomes, rows }, decisions: byId };
}

export function worksheet(plan, binding) {
  return prepareReview(plan, binding).sheet;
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
    if (status === 'brief-change' && typeof input.decisionId === 'string') row.decisionId = input.decisionId;
  }
  return sheet.rows;
}

function machineResult(report, { profile, criterion }) {
  const { state, phase } = criteria[criterion];
  if (!state && !phase) return { status: 'unsupported' };
  const matches = row => {
    if (row.profile !== profile) return false;
    if (phase) return row.phase === phase;
    if (subject(row) || criterion === 'visible-subject') return subject(row) && criterion === 'visible-subject';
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

function reconcileRow(report, { profile, criterion, status, note, decisionId }, decisions) {
  const row = { profile, criterion, human: { status, note } };
  if (status === 'pending') return { ...row, result: 'pending', blocking: true };
  const machine = machineResult(report, row);
  if (status === 'brief-change') {
    if (decisionId !== undefined) row.human.decisionId = decisionId;
    const decision = decisions.get(decisionId);
    const authorized = decision?.approved === true && decision.profile === profile &&
      decision.criterion === criterion && decision.change === note;
    return { ...row, machine, result: authorized ? 'brief-change' : 'unauthorized-change', blocking: !authorized };
  }
  let result;
  if (status === 'failed' && ['unsupported', 'unverified'].includes(machine.status)) result = 'human-failed';
  else if (status === 'unverified' || machine.status === 'unverified') result = 'evidence-gap';
  else if (machine.status === 'unsupported') result = 'human-only';
  else result = status === machine.status ? 'agreement' : 'disagreement';
  const blocking = status !== 'passed' || !['passed', 'unsupported'].includes(machine.status);
  return { ...row, machine, result, blocking };
}

export function reconcile(plan, candidate, binding, notes) {
  const { sheet, decisions } = prepareReview(plan, binding);
  const claims = readNotes(sheet, notes);
  const report = claims.some(row => row.status !== 'pending') ? compareVisual(plan, candidate) : null;
  const rows = claims.map(row => reconcileRow(report, row, decisions));
  return { version: 1, binding, requiredProfiles: sheet.requiredProfiles, rows, blocking: rows.some(row => row.blocking) };
}
