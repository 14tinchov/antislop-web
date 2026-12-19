import { isDeepStrictEqual as same } from 'node:util';

export const revealVersion = 1;
export const probeLimits = { contexts: 3, forward: 4, reverse: 1, elapsedMs: 15_000 };
export const inputAtMs = 1800;
export const sampleAtMs = 3300;

const near = (n, expected, tolerance) => Number.isFinite(n) && Math.abs(n - expected) <= tolerance;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const unknown = Object.freeze({ trigger: 'unverified', response: 'unverified', documentTravelPx: null });

function validFrame(frame, at, viewport) {
  return near(frame?.ms, at, 300) && frame.stable === true && same(frame.viewport, viewport) &&
    Number.isFinite(frame.endMs) && frame.endMs >= frame.ms && frame.endMs - frame.ms <= 500 &&
    Number.isFinite(frame.y) && frame.y >= 0 && Number.isFinite(frame.peakY) && frame.peakY >= 0 &&
    Number.isSafeInteger(frame.panel) && frame.panel >= 0 &&
    hash(frame.signature) && hash(frame.paint);
}

function validTrial(trial, index, trace) {
  const { reset, before, after, probe, events } = trial ?? {};
  if (trial?.profile !== 'desktop' || trial.captureId !== trace.captureId ||
      trial.stimulus !== (index ? 'wheel' : 'idle') || !trial.id || typeof trial.id !== 'string' ||
      reset?.status !== 'available-candidate' || !Number.isFinite(reset.timeOrigin) ||
      !Number.isFinite(reset.readyMs) || reset.readyMs <= 0 || !Number.isFinite(reset.loadMs) ||
      reset.loadMs < reset.readyMs || reset.loadMs > before?.ms ||
      !same(reset.viewport, trace.viewport) || !same(reset.scroll, [0, 0]) ||
      !validFrame(before, inputAtMs, trace.viewport) || before.y !== 0 || before.peakY !== 0 ||
      !validFrame(after, sampleAtMs, trace.viewport) || !Number.isFinite(after.changedFraction) ||
      after.changedFraction < 0 || after.changedFraction > 1 ||
      (after.changedFraction >= .02 && (!Number.isFinite(after.panelFraction) ||
        after.panelFraction < .02 || after.panelFraction > after.changedFraction)) ||
      !Array.isArray(events) || events.length !== (index ? 1 : 0)) return false;
  if (!index) return !probe && typeof trial.changedBeforeInput === 'boolean';
  const [event] = events;
  return trial.changedBeforeInput === false && event?.panel === before.panel &&
    event.trusted === true && event.deltaY === 600 && Number.isFinite(event.ms) && event.ms >= before.endMs &&
    event.ms < before.ms + 600 && probe?.status === 'sampled' && probe.event?.trusted === true &&
    probe.input?.kind === 'wheel' && probe.input.deltaY === event.deltaY &&
    same(probe.input.point, trace.viewport.map(n => Math.floor(n / 2))) &&
    probe.context?.nestedMaxScrollY === null && probe.context.visibleScrollRegion === false &&
    Array.isArray(probe.samples) && probe.samples.length === 4 &&
    probe.samples.every((sample, i, all) => Number.isFinite(sample?.scrollY) && sample.scrollY >= 0 && sample.nestedY === null &&
      Number.isFinite(sample.ms) && (i ? sample.ms > all[i - 1].ms : sample.ms === 0 && sample.scrollY === 0));
}

function matches(a, b) {
  return a.panel === b.panel && a.signature === b.signature && a.paint === b.paint;
}

export function matchedTrials({ runs, browser, settings }) {
  const run = runs?.desktop;
  const trace = run?.wheelReveal;
  const { cost, trials, viewport } = trace ?? {};
  if (settings?.wheelReveal !== true || run?.status !== 'captured' || run.entryAvailability?.status !== 'available-candidate' ||
      run.consent?.status !== 'not-observed' || !same(run.scrollOffset, [0, 0]) ||
      trace?.version !== revealVersion || trace.profile !== 'desktop' || !run.captureId ||
      trace.captureId !== run.captureId || !browser || trace.browser !== browser || !trace.url || trace.url !== run.finalUrl ||
      !['chrome', 'chromium'].includes(trace.channel) || trace.channel !== settings.channel || settings.deviceScaleFactor !== 1 ||
      !Array.isArray(viewport) || viewport.length !== 2 || !viewport.every(n => Number.isInteger(n) && n > 0) ||
      !same(viewport, run.viewport) || !same(viewport, settings.profiles?.desktop) ||
      cost?.contexts !== 3 || cost.forward < 2 ||
      !Object.entries(probeLimits).every(([key, limit]) => Number.isInteger(cost[key]) && cost[key] >= 0 && cost[key] <= limit) ||
      !Array.isArray(trials) || trials.length !== 3 || !trials.every((t, i) => validTrial(t, i, trace)) ||
      new Set(trials.map(t => t.id)).size !== 3) return null;

  const [idle, a, b] = trials;
  if (!trials.every(t => matches(idle.before, t.before) &&
      near(t.reset.readyMs, idle.reset.readyMs, 80) && near(t.reset.loadMs, idle.reset.loadMs, 80) &&
      near(t.before.ms, idle.before.ms, 200) && near(t.after.ms, idle.after.ms, 80) &&
      t.after.endMs <= cost.elapsedMs) ||
      !near(a.events[0].ms, b.events[0].ms, 200) || idle.after.y !== 0 || idle.after.peakY !== 0) return null;
  return trials;
}

export function classifyWheelReveal(evidence) {
  const trials = matchedTrials(evidence);
  if (!trials) return unknown;
  const [idle, a, b] = trials;
  const travel = t => Math.max(t.after.y, t.after.peakY, ...t.probe.samples.map(s => s.scrollY));
  const documentTravelPx = travel(a) === travel(b) ? travel(a) : null;
  const result = { ...unknown, documentTravelPx };
  const replaced = t => t.before.panel !== t.after.panel && t.before.paint !== t.after.paint &&
    t.before.signature !== t.after.signature && t.after.changedFraction >= .02;
  if (!replaced(a) || !replaced(b) || !matches(a.after, b.after)) return result;
  result.response = 'panel-replaced';
  if (replaced(idle) && matches(idle.after, a.after)) result.trigger = 'without-input';
  else if (!idle.changedBeforeInput && matches(idle.before, idle.after) && idle.after.changedFraction === 0 && documentTravelPx === 0)
    result.trigger = 'wheel-down';
  return result;
}

export function portableReveal(effect) {
  if (effect?.version !== undefined && effect.version !== revealVersion) return;
  if (effect?.trigger === 'wheel-down' && effect.response === 'panel-replaced' && effect.documentTravelPx === 0)
    return { version: revealVersion, role: 'opening-panel', trigger: 'wheel-down', response: 'panel-replaced', documentTravelPx: 0 };
}

export function revealInstructions(profiles) {
  return profiles.desktop?.wheelReveal ? [
    'On desktop, keep the opening panel in place while idle. On a downward wheel gesture over its center, replace it with the next visible panel at the same document position (0 px travel). Do not use a timer. No path, easing, return gesture or journey end was verified.',
  ] : [];
}
