import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { PNG } from 'pngjs';
import { paintedFraction, pixelDiffers } from './animation-painted-probe.mjs';
import { privateOpeningPair } from './entry-availability.mjs';
import { readRegular } from './video-evidence.mjs';
import { inputAtMs, probeLimits, sampleAtMs } from './wheel-reveal.mjs';

export const digest = data => createHash('sha256').update(data).digest('hex');
export const fixedVisits = ['idle', 'wheel', 'repeat'];
export const openingOffsets = [0, 500, 1000];
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fraction = value => Number.isFinite(value) && value >= 0 && value <= 1;

const standard = { version: 1, opening: inputAtMs - 300, before: inputAtMs, wheel: inputAtMs + 350, after: sampleAtMs, limit: probeLimits.elapsedMs };

export function fixedSchedule(entry, version = 4) {
  if (version === 1) return standard;
  if (![2, 3, 4].includes(version)) return null;
  const pair = privateOpeningPair(entry);
  if (!pair) return standard;
  const starts = new Set(entry.recovery.attempts.map(attempt => attempt.firstSample));
  if (!entry.samples.some((s, i) => !starts.has(i) && s?.delta >= .15 && s.after?.clock > inputAtMs)) return standard;
  const opening = Math.min(18_000, Math.ceil(pair[1].after.clock));
  return { version, opening, before: opening + 2000, wheel: opening + 4000, after: opening + 6800, limit: 30_000 };
}

function largestChangedComponent(a, b) {
  const { width, height } = a;
  const stride = width + 2;
  const mask = new Uint8Array(stride * (height + 2));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (pixelDiffers(a, b, (y * width + x) * 4)) mask[(y + 1) * stride + x + 1] = 1;
  }
  const stack = [];
  const offsets = [-stride, -1, 1, stride];
  let largest = 0;
  for (let i = stride; i < mask.length; i++) {
    if (!mask[i]) continue;
    stack.push(i);
    mask[i] = 0;
    let size = 0;
    while (stack.length) {
      const current = stack.pop();
      size++;
      for (const offset of offsets) {
        const next = current + offset;
        if (mask[next]) {
          mask[next] = 0;
          stack.push(next);
        }
      }
    }
    largest = Math.max(largest, size);
  }
  return largest / (width * height);
}

export function openingPaint(source, png, version) {
  const difference = paintedFraction(source, png);
  if (version === 4 && difference > .01 && difference <= .02)
    return { difference, largestComponent: largestChangedComponent(source, png) };
  return { difference };
}

function validPaint(frame, version) {
  if (![1, 2, 3, 4].includes(version) || !fraction(frame?.difference)) return false;
  return version === 4 && frame.difference > .01 && frame.difference <= .02
    ? fraction(frame.largestComponent) && frame.largestComponent > 0
    : frame.largestComponent === undefined;
}

export function matchesPaint(frame, version) {
  return validPaint(frame, version) && (frame.difference <= .01 ||
    (version === 4 && frame.difference <= .02 && frame.largestComponent <= .0025));
}

function matchesSet(frames, version) {
  return frames.every(frame => matchesPaint(frame, version)) && frames.some(frame => frame.difference <= .01);
}

export function sceneChange([[idle, rest], [first, action], [second, repeat]]) {
  const { width, height } = idle;
  const region = [Math.ceil(width * .25), Math.ceil(height * .15), Math.floor(width * .75), Math.floor(height * .85)];
  const [left, top, right, bottom] = region;
  let total = 0, idlePixels = 0, firstPixels = 0, secondPixels = 0, repeatedPixels = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const i = (y * width + x) * 4;
    const differs = (a, b) => pixelDiffers(a, b, i);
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
      before.signature !== trace.source.signature || !matchesPaint(before, schedule.version) ||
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

export function matchedOpenings(trials, source, schedule) {
  const [idle] = trials;
  if (schedule.version === 1)
    return trials.every(visit => Math.abs(visit.readyMs - idle.readyMs) <= 200 && Math.abs(visit.loadMs - idle.loadMs) <= 200);
  if (schedule.version === 2) return trials.every(visit => visit.openingFrames === undefined &&
    Number.isFinite(visit.openingMs) && visit.loadMs <= visit.openingMs &&
    Math.abs(visit.openingMs - schedule.opening) <= 300 && Math.abs(visit.openingMs - idle.openingMs) <= 200 &&
    matchesPaint({ difference: visit.openingDifference }, schedule.version));
  if (![3, 4].includes(schedule.version) || trials.length !== fixedVisits.length ||
      !fixedVisits.every(role => trials.some(t => t.role === role)) ||
      !matchesSet(trials.map(t => t.before), schedule.version)) return false;
  const baseline = trials.find(t => t.role === 'idle').before;
  if (!trials.every(({ before, role }) => matchedFrame(before, `desktop-fixed-${role}-before.png`, schedule.before) &&
      before.signature === source.signature && Math.abs(before.ms - baseline.ms) <= 200)) return false;
  if (!trials.every(t => t.openingMs === undefined && t.openingDifference === undefined &&
      Array.isArray(t.openingFrames) && t.openingFrames.length === openingOffsets.length))
    return false;
  let matches = 0;
  for (const [i, offset] of openingOffsets.entries()) {
    const frames = trials.map(t => t.openingFrames[i]);
    if (!frames.every((frame, j) => {
      const { role, loadMs, openingFrames, before } = trials[j];
      return matchedFrame(frame, `desktop-fixed-${role}-opening-${i}.png`, schedule.opening + offset) &&
        frame.ms >= loadMs && (!i || frame.ms > openingFrames[i - 1].endMs) && frame.endMs <= before.ms &&
        frame.signature === source.signature && validPaint(frame, schedule.version);
    })) return false;
    const times = frames.map(f => f.ms);
    if (Math.max(...times) - Math.min(...times) > 200) return false;
    if (matchesSet(frames, schedule.version)) matches++;
  }
  return matches >= 2;
}

function fixedVisitGap(trace, entry) {
  const { cost, trials } = trace;
  const schedule = fixedSchedule(entry, trace.version);
  if (!schedule || cost?.contexts !== probeLimits.contexts || cost.forward !== 2 || cost.reverse !== 0 ||
      trace.version !== schedule.version || !Number.isInteger(cost.elapsedMs) || cost.elapsedMs > schedule.limit)
    return 'The fixed opening trial did not fit the probe budget. Review the scope before retrying.';
  if (!Array.isArray(trials) || trials.length !== 3 ||
      !fixedVisits.every((role, i) => matchedVisit(trials[i], role, trace, schedule)) ||
      new Set(trials.map(t => t.id)).size !== 3 ||
      !matchedOpenings(trials, trace.source, schedule) ||
      !trials.every(t => Math.abs(t.before.ms - trials[0].before.ms) <= 200 &&
        Math.abs(t.after.ms - trials[0].after.ms) <= 200) ||
      Math.abs(trials[1].events[0].ms - trials[2].events[0].ms) > 200)
    return 'The idle and wheel visits did not match.';
  return null;
}

export function fixedTrialGap(trace, entry) {
  const gap = fixedVisitGap(trace, entry);
  if (gap) return gap;
  const { trials, change } = trace;
  if (![change?.idle, change?.wheel, change?.repeat, change?.repeated].every(fraction) ||
      change.repeated < .02 || change.repeated < 3 * change.idle ||
      change.repeated > Math.min(change.wheel, change.repeat) ||
      change.repeated < .8 * Math.max(change.wheel, change.repeat) ||
      trials[1].after.signature !== trials[2].after.signature)
    return 'No repeatable local change beyond idle motion.';
  return null;
}

function fixedSourceGap(run, viewport, evidence) {
  const trace = run.fixedScene;
  const entry = run.entryAvailability;
  const source = trace?.source;
  const sample = entry?.identity && privateOpeningPair(entry)?.[1];
  if (evidence && (run !== evidence.runs?.desktop || evidence.settings?.wheelReveal !== true ||
      evidence.settings.deviceScaleFactor !== 1 || trace?.channel !== evidence.settings.channel ||
      trace?.browser !== evidence.browser || trace?.target !== evidence.target))
    return 'The desktop wheel grant or capture conditions do not match.';
  if (trace?.profile !== 'desktop' || !run.captureId || trace.captureId !== run.captureId ||
      !sample || entry.identity.profile !== 'desktop' || !same(trace.identity, entry.identity) ||
      !Array.isArray(viewport) || viewport.length !== 2 || !viewport.every(n => Number.isInteger(n) && n > 0) ||
      !same(trace.viewport, viewport) || !same(entry.identity.viewport, viewport) || source?.sampleId !== sample.id ||
      source.image !== sample.image || source.image !== `desktop-availability-${sample.id}.png` ||
      !hash(source.paint) || !hash(source.signature))
    return 'The fixed scene does not match the measured opening.';
  return null;
}

export function fixedSceneGap(run, viewport, evidence) {
  const sourceGap = fixedSourceGap(run, viewport, evidence);
  if (sourceGap) return sourceGap;
  const { fixedScene: trace, entryAvailability: entry } = run;
  if (trace.status !== 'verified' || run.status !== 'captured' ||
      run.consent?.status !== 'not-observed' || !same(run.scrollOffset, [0, 0]) ||
      !same(run.viewport, viewport) || !run.finalUrl || run.finalUrl !== entry.identity.openingUrl ||
      !Array.isArray(run.samples) ||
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

export function fixedResponse(evidence) {
  const run = evidence.runs?.desktop;
  const trace = run?.fixedScene;
  const viewport = evidence.settings?.profiles?.desktop;
  if (!trace || !evidence.browser || !evidence.target || !evidence.settings?.channel) return null;
  const centered = () => trace.trials.slice(1).every(t => same(t.events[0].point, t.probe.input.point));
  if (run.status === 'captured') return fixedSceneGap(run, viewport, evidence) || !centered() ? null : 'responded';
  if (run.status !== 'failed' || trace.status !== 'refused' || fixedSourceGap(run, viewport, evidence) ||
      fixedVisitGap(trace, run.entryAvailability)) return null;
  const { change, trials } = trace;
  if (![change?.idle, change?.wheel, change?.repeat, change?.repeated].every(fraction) ||
      change.repeated > Math.min(change.idle, change.wheel, change.repeat) ||
      change.idle > .01 || Math.max(change.wheel, change.repeat) > Math.min(.01, 3 * change.idle) ||
      !centered() ||
      !trials.every(t => t.after.signature === t.before.signature)) return null;
  return 'no-response';
}

async function readFrame(directory, frame) {
  const bytes = await readRegular(directory, frame.image);
  if (digest(bytes) !== frame.paint) throw Error('Changed frame');
  return bytes;
}

function verifyPaint(source, png, frame, version) {
  const { difference, largestComponent } = openingPaint(source, png, version);
  if (difference === null || difference !== frame.difference || largestComponent !== frame.largestComponent)
    throw Error('Changed opening paint');
}

export async function verifyFixedFrames(evidence, directory) {
  const { runs } = evidence;
  const run = runs.desktop;
  const trace = run?.fixedScene;
  if (!trace) return;
  try {
    const response = fixedResponse(evidence);
    if (!response && run.status !== 'captured') return;
    if (response) {
      const source = PNG.sync.read(await readFrame(directory, trace.source));
      const pairs = [];
      let opening;
      for (const { openingFrames, before, after } of trace.trials) {
        if (trace.version >= 3) for (const frame of openingFrames) {
          const png = PNG.sync.read(await readFrame(directory, frame));
          verifyPaint(source, png, frame, trace.version);
        }
        const bytes = await readFrame(directory, before);
        const start = PNG.sync.read(bytes);
        const end = PNG.sync.read(await readFrame(directory, after));
        if (!same([start.width, start.height], trace.viewport) || !same([end.width, end.height], trace.viewport))
          throw Error('Changed opening');
        verifyPaint(source, start, before, trace.version);
        pairs.push([start, end]);
        if (before.image === run.checkpoints?.[0]?.screenshot) opening = bytes;
      }
      if (!same(sceneChange(pairs), trace.change)) throw Error('Changed wheel observation');
      return opening;
    }
  } catch {}
  const reason = 'The fixed opening evidence is missing or incompatible.';
  runs.desktop = { status: 'failed', reason, fixedScene: { status: 'refused', reason } };
}
