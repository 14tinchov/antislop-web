import { classifyOpeningPaint } from './opening-paint.mjs';
import { renderedTone } from './visual.mjs';
import { observeConsent } from './editorial-state.mjs';
import { join } from 'node:path';
import { installHeroMotion, readHeroMotion } from './hero-motion.mjs';
import { ambientMotion } from './ambient-motion.mjs';

const ambientOffsets = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000];
const entryOffsets = [...ambientOffsets, 5000, 6500, 8000, 10000, 12000];

function shotPosition() {
  return { ms: performance.now(), y: scrollY, viewport: [innerWidth, innerHeight], x: scrollX, origin: performance.timeOrigin };
}

async function timedShot(page, options) {
  const { x, origin, ...before } = await page.evaluate(shotPosition);
  const png = await page.screenshot(options);
  const { x: endX, origin: endOrigin, ...after } = await page.evaluate(shotPosition);
  return { before, after, png, origin: x === 0 && endX === 0 && origin === endOrigin ? origin : null };
}

export function ambientEvidence(frames) {
  const viewport = frames[0]?.before.viewport;
  const stable = sample => sample.y === 0 && sample.viewport[0] === viewport[0] && sample.viewport[1] === viewport[1];
  if (frames.some(({ before, after, origin }) =>
    origin === null || origin !== frames[0].origin || !stable(before) || !stable(after))) {
    return { ambient: ambientMotion([]), ambientTimes: [] };
  }
  const early = frames.slice(0, ambientOffsets.length);
  const observation = samples => ({
    ambient: ambientMotion(samples),
    ambientTimes: samples.map(({ before, after }) => (before.ms + after.ms) / 2),
  });
  const initial = observation(early);
  if (frames.length <= early.length) return initial;
  const tail = frames.slice(early.length - 1);
  const unchanged = tail.every(frame => frame.png.equals(tail[0].png));
  if (initial.ambient.presence !== 'moving') return unchanged ? initial : observation(tail);
  const later = unchanged ? null : ambientMotion(tail);
  if (later?.presence === 'moving' && later.direction === initial.ambient.direction) return initial;
  initial.ambient.continuity = 'unverified';
  if (!unchanged) initial.ambient.direction = 'unverified';
  return initial;
}

export async function captureReducedAmbient(page) {
  const frames = [];
  const start = performance.now();
  try {
    for (const ms of entryOffsets) {
      await page.waitForTimeout(Math.max(0, ms - (performance.now() - start)));
      frames.push(await timedShot(page, { timeout: 500 }));
    }
  } catch {
    return ambientEvidence([]);
  }
  return ambientEvidence(frames);
}

export async function captureHeroVisual(context, target, out, profile) {
  const page = await context.newPage();
  const frames = [], paints = [], ambientFrames = [];
  let opening;
  try {
    await installHeroMotion(page);
    const response = await page.goto(target.href, { waitUntil: 'commit', timeout: 15000 });
    if (response && !response.ok()) throw Error(`HTTP ${response.status()}`);
    const start = performance.now();
    async function shot(phase, requestedY = null) {
      const screenshot = `${profile}-hero-${phase}-${frames.length}.png`;
      const frame = await timedShot(page, { path: join(out, screenshot), timeout: 2500 });
      const { before, after, png } = frame;
      frames.push({ phase, requestedY, screenshot, before, after });
      if (phase === 'entry') {
        ambientFrames.push(frame);
        paints.push({ id: frames.length - 1, scrollY: before.y, afterY: after.y,
          viewport: before.viewport, afterViewport: after.viewport, paint: renderedTone(png) });
      }
    }
    for (const ms of entryOffsets) {
      await page.waitForTimeout(Math.max(0, ms - (performance.now() - start)));
      await shot('entry');
    }
    await observeConsent(page).catch(() => {});
    const height = await page.evaluate(() => innerHeight);
    opening = await readHeroMotion(page);
    const scroll = [];
    for (const fraction of [0, .07, .14, .25, .4, .65, 1, .25, 0]) {
      const y = Math.round(height * fraction);
      await page.evaluate(y => scrollTo({ top: y, behavior: 'instant' }), y);
      await page.waitForTimeout(350);
      await shot('scroll', y);
      scroll.push(await page.evaluate(() => window.__extractorHeroMotion.snapshot()));
      if (fraction === .25) {
        await page.waitForTimeout(450);
        await shot('hold', y);
        scroll.push(await page.evaluate(() => window.__extractorHeroMotion.snapshot()));
      }
    }
    return { status: 'sampled', frames, ...ambientEvidence(ambientFrames), openingPaint:classifyOpeningPaint(paints), dom: { opening, scroll } };
  } catch {
    opening ??= await readHeroMotion(page).catch(() => []);
    return { status: 'partial', frames, ...ambientEvidence(ambientFrames), openingPaint:classifyOpeningPaint(paints), dom: { opening } };
  } finally {
    await page.close();
  }
}

export function heroVisualFacts(run, profile) {
  const trace = run.heroVisual;
  if (!trace) return undefined;
  const frames = (trace.frames ?? []).slice(0, 26).flatMap((frame, i) => {
    if (!['entry', 'scroll', 'hold'].includes(frame.phase) ||
        frame.screenshot !== `${profile}-hero-${frame.phase}-${i}.png` ||
        ![frame.before?.ms, frame.after?.ms, frame.before?.y, frame.after?.y].every(Number.isFinite)) return [];
    return [{ id: frame.screenshot.slice(0, -4), phase: frame.phase,
      timeWindowMs: [frame.before.ms, frame.after.ms].map(Math.round),
      scrollWindowPx: [frame.before.y, frame.after.y].map(Math.round) }];
  });
  return { status: trace.status === 'sampled' && frames.length === trace.frames.length ? 'sampled' : 'partial', frames, ...(trace.openingPaint?.status==='transient-dominant-paint-candidate'&&{openingPaint:{status:'transient-dominant-paint-candidate'}}) };
}
