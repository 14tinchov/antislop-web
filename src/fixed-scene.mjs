import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { privateOpeningPair } from './entry-availability.mjs';
import { readRegular } from './video-evidence.mjs';
import { inputAtMs, probeLimits, sampleAtMs } from './wheel-reveal.mjs';

export const digest = data => createHash('sha256').update(data).digest('hex');
export const fixedVisits = ['idle', 'wheel', 'repeat'];
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fraction = value => Number.isFinite(value) && value >= 0 && value <= 1;

const standard = { version: 1, opening: inputAtMs - 300, before: inputAtMs, wheel: inputAtMs + 350, after: sampleAtMs, limit: probeLimits.elapsedMs };

export function fixedSchedule(entry) {
  const pair = privateOpeningPair(entry);
  if (!pair) return standard;
  const starts = new Set(entry.recovery.attempts.map(attempt => attempt.firstSample));
  if (!entry.samples.some((s, i) => !starts.has(i) && s?.delta >= .15 && s.after?.clock > inputAtMs)) return standard;
  const opening = Math.min(18_000, Math.ceil(pair[1].after.clock));
  return { version: 2, opening, before: opening + 2000, wheel: opening + 4000, after: opening + 6800, limit: 30_000 };
}

export function sceneChange([[idle, rest], [first, action], [second, repeat]]) {
  const { width, height } = idle;
  const region = [Math.ceil(width * .25), Math.ceil(height * .15), Math.floor(width * .75), Math.floor(height * .85)];
  const [left, top, right, bottom] = region;
  let total = 0, idlePixels = 0, firstPixels = 0, secondPixels = 0, repeatedPixels = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const i = (y * width + x) * 4;
    const differs = (a, b) => Math.max(Math.abs(a.data[i] - b.data[i]),
      Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])) > 18;
    const drift = differs(idle, rest), moved = differs(first, action), confirmed = differs(second, repeat);
    total++;
    idlePixels += drift;
    firstPixels += moved;
    secondPixels += confirmed;
    if (!drift && moved && confirmed && !differs(idle, first) && !differs(idle, second) &&
        !differs(action, repeat) && differs(rest, action)) repeatedPixels++;
  }
  return { region, idle: idlePixels / total, wheel: firstPixels / total,
    repeat: secondPixels / total, repeated: repeatedPixels / total };
}

function matchedFrame(frame, image, at) {
  return frame?.image === image && hash(frame.paint) && hash(frame.signature) &&
    Number.isFinite(frame.ms) && Math.abs(frame.ms - at) <= 300 &&
    Number.isFinite(frame.endMs) && frame.endMs >= frame.ms && frame.endMs - frame.ms <= 500;
}

function matchedVisit(visit, role, trace, schedule) {
  const { before, after, events, probe } = visit ?? {};
  if (visit?.role !== role || !visit.id || !Number.isFinite(visit.timeOrigin) || visit.timeOrigin <= 0 ||
      !Number.isFinite(visit.readyMs) || visit.readyMs <= 0 || !Number.isFinite(visit.loadMs) ||
      visit.loadMs < visit.readyMs || visit.loadMs > before?.ms ||
      !matchedFrame(before, `desktop-fixed-${role}-before.png`, schedule.before) ||
      !matchedFrame(after, `desktop-fixed-${role}-after.png`, schedule.after) ||
      before.signature !== trace.source.signature || !fraction(before.difference) || before.difference > .01 ||
      !Array.isArray(events) || visit.documentTravelPx !== 0 || after.endMs > trace.cost.elapsedMs) return false;
  if (role === 'idle') return events.length === 0 && !probe && before.signature === after.signature;
  const [event] = events;
  return events.length === 1 && event?.trusted === true && event.deltaY === 600 &&
    (schedule.version === 1 || same(event.point, probe?.input?.point)) &&
    Number.isFinite(event.ms) && event.ms >= before.endMs &&
    (schedule.version === 1 ? event.ms < before.ms + 700 : Math.abs(event.ms - schedule.wheel) <= 300) &&
    probe?.status === 'sampled' && probe.event?.trusted === true && probe.input?.kind === 'wheel' &&
    probe.input.deltaY === event.deltaY && same(probe.input.point, trace.viewport.map(n => Math.floor(n / 2))) &&
    probe.context?.nestedMaxScrollY === null && probe.context.visibleScrollRegion === false &&
    Array.isArray(probe.samples) && probe.samples.length === 4 &&
    probe.samples.every((s, i, all) => s?.scrollY === 0 && s.nestedY === null && Number.isFinite(s.ms) &&
      (i ? s.ms > all[i - 1].ms : s.ms === 0));
}

function matchedOpening(visit, idle, schedule) {
  if (schedule.version === 1)
    return Math.abs(visit.readyMs - idle.readyMs) <= 200 && Math.abs(visit.loadMs - idle.loadMs) <= 200;
  return Number.isFinite(visit.openingMs) && visit.loadMs <= visit.openingMs &&
    Math.abs(visit.openingMs - schedule.opening) <= 300 && Math.abs(visit.openingMs - idle.openingMs) <= 200 &&
    fraction(visit.openingDifference) && visit.openingDifference <= .01;
}

export function fixedTrialGap(trace, entry) {
  const { cost, trials, change } = trace;
  const schedule = trace.version === 1 ? standard : fixedSchedule(entry);
  if (cost?.contexts !== probeLimits.contexts || cost.forward !== 2 || cost.reverse !== 0 ||
      trace.version !== schedule.version || !Number.isInteger(cost.elapsedMs) || cost.elapsedMs > schedule.limit)
    return 'The fixed opening trial did not fit the probe budget. Review the scope before retrying.';
  if (!Array.isArray(trials) || trials.length !== 3 ||
      !fixedVisits.every((role, i) => matchedVisit(trials[i], role, trace, schedule)) ||
      new Set(trials.map(t => t.id)).size !== 3 ||
      !trials.every(t => matchedOpening(t, trials[0], schedule) && Math.abs(t.before.ms - trials[0].before.ms) <= 200 &&
        Math.abs(t.after.ms - trials[0].after.ms) <= 200) ||
      Math.abs(trials[1].events[0].ms - trials[2].events[0].ms) > 200)
    return 'The idle and wheel visits did not match.';
  if (![change?.idle, change?.wheel, change?.repeat, change?.repeated].every(fraction) ||
      change.repeated < .02 || change.repeated < 3 * change.idle ||
      change.repeated > Math.min(change.wheel, change.repeat) ||
      change.repeated < .8 * Math.max(change.wheel, change.repeat) ||
      trials[1].after.signature !== trials[2].after.signature)
    return 'No repeatable local change beyond idle motion.';
  return null;
}

export function fixedSceneGap(run, viewport, evidence) {
  const trace = run.fixedScene;
  const entry = run.entryAvailability;
  const source = trace?.source;
  const sample = entry?.identity && privateOpeningPair(entry)?.[1];
  if (evidence && (run !== evidence.runs?.desktop || evidence.settings?.wheelReveal !== true ||
      evidence.settings.deviceScaleFactor !== 1 || trace?.channel !== evidence.settings.channel ||
      trace?.browser !== evidence.browser || trace?.target !== evidence.target))
    return 'The desktop wheel grant or capture conditions do not match.';
  if (trace?.status !== 'verified' || trace.profile !== 'desktop' ||
      run.status !== 'captured' || !run.captureId || trace.captureId !== run.captureId ||
      run.consent?.status !== 'not-observed' || !same(run.scrollOffset, [0, 0]) ||
      !sample || entry.identity.profile !== 'desktop' || !same(trace.identity, entry.identity) ||
      !Array.isArray(viewport) || viewport.length !== 2 || !viewport.every(n => Number.isInteger(n) && n > 0) ||
      !same(trace.viewport, viewport) || !same(run.viewport, viewport) || !same(entry.identity.viewport, viewport) ||
      !run.finalUrl || run.finalUrl !== entry.identity.openingUrl || source?.sampleId !== sample.id ||
      source.image !== sample.image || source.image !== `desktop-availability-${sample.id}.png` ||
      !hash(source.paint) || !hash(source.signature) || !Array.isArray(run.samples) ||
      !run.samples.some(s => s.inViewport) || trace.measurement !== digest(JSON.stringify(run.samples)) ||
      run.checkpoints?.[0]?.screenshot !== 'desktop-fixed-repeat-before.png')
    return 'The fixed scene does not match the measured opening.';
  const gap = fixedTrialGap(trace, entry);
  if (gap) return gap;
  const { before, after, probe } = trace.trials[2];
  if (!same(run.wheel, { ...probe, beforeScreenshot: before.image, screenshot: after.image }))
    return 'The wheel response does not match the confirmation visit.';
  return null;
}

export async function verifyFixedFrames(evidence, directory) {
  const { settings, runs } = evidence;
  const run = runs.desktop;
  const trace = run?.fixedScene;
  if (!trace || run.status !== 'captured') return;
  try {
    if (!fixedSceneGap(run, settings?.profiles?.desktop, evidence)) {
      const frames = [trace.source, ...trace.trials.flatMap(t => [t.before, t.after])];
      let opening;
      for (const { image, paint } of frames) {
        const bytes = await readRegular(directory, image);
        if (digest(bytes) !== paint) throw Error('Changed frame');
        if (image === run.checkpoints[0].screenshot) opening = bytes;
      }
      return opening;
    }
  } catch {}
  const reason = 'The fixed opening evidence is missing or incompatible.';
  runs.desktop = { status: 'failed', reason, fixedScene: { status: 'refused', reason } };
}
