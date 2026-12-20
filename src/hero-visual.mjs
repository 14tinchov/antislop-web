import { classifyOpeningPaint } from './opening-paint.mjs';
import { renderedTone } from './visual.mjs';
import { observeConsent } from './editorial-state.mjs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { installHeroMotion, openingOffsets, readHeroMotion } from './hero-motion.mjs';
import { ambientMotion } from './ambient-motion.mjs';
import { covered, entryGeometry } from './entry-availability.mjs';
import { paintedDifference } from './animation-painted-probe.mjs';
import { openingSequence } from './opening-sequence.mjs';

const entryOffsets = [...openingOffsets, 5000, 6500, 8000, 10000, 12000];

function shotPosition() {
  return { ms: performance.now(), y: scrollY, viewport: [innerWidth, innerHeight], x: scrollX, origin: performance.timeOrigin };
}

async function timedShot(page, options, entryOnly = false) {
  async function position() {
    if (!entryOnly) return page.evaluate(shotPosition);
    const sample = await page.evaluate(entryGeometry);
    const { clock: ms, scroll: [x, y], viewport, timeOrigin: origin } = sample;
    return { ms, x, y, viewport, origin, clear: !covered(sample) && !sample.paintTransition };
  }
  const { x, origin, ...before } = await position();
  const png = await page.screenshot(options);
  const { x: endX, origin: endOrigin, ...after } = await position();
  return { before, after, png, origin: x === 0 && endX === 0 && origin === endOrigin ? origin : null };
}

export function ambientEvidence(frames) {
  const viewport = frames[0]?.before.viewport;
  const stable = sample => sample.y === 0 && sample.viewport[0] === viewport[0] && sample.viewport[1] === viewport[1];
  if (frames.some(({ before, after, origin }) =>
    origin === null || origin !== frames[0].origin || !stable(before) || !stable(after))) {
    return { ambient: ambientMotion([]), ambientTimes: [] };
  }
  const ambient = ambientMotion(frames, openingOffsets.length);
  if (frames.length < entryOffsets.length) {
    if (ambient.presence === 'stationary') ambient.presence = 'unverified';
    ambient.continuity = 'unverified';
  }
  const samples = ambient.continuity === 'unverified' ? frames : frames.slice(0, openingOffsets.length);
  return { ambient, ambientTimes: samples.map(({ before, after }) => (before.ms + after.ms) / 2) };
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

function edgesChanged(first, middle, last, [x, y, width, height], role) {
  const margin = role === 'visual' ? 1 : 0;
  const right = Math.min(first.width, Math.floor(x + width) + margin);
  const bottom = Math.min(first.height, Math.floor(y + height));
  let edges = 0;
  for (let row = Math.max(0, Math.ceil(y)); row < bottom; row++) {
    for (let col = Math.max(0, Math.ceil(x) - margin); col + 1 < right; col++) {
      const offset = 4 * (row * first.width + col);
      for (let i = offset; i < offset + 3; i++) {
        const before = first.data[i] - first.data[i + 4];
        const during = middle.data[i] - middle.data[i + 4];
        const after = last.data[i] - last.data[i + 4];
        if (Math.min(before, after) + 8 < during && during < Math.max(before, after) - 8) {
          if (++edges >= 3) return true;
          break;
        }
      }
    }
  }
  return false;
}

async function confirmsPaint(page, target, viewport, origin, last) {
  const selector = await page.evaluate(id => window.__extractorHeroMotion.targetSelector(id), target.id);
  if (!selector) return false;
  const hide = target.role === 'text'
    ? '-webkit-text-fill-color: transparent !important; text-shadow: none !important'
    : 'visibility: hidden !important';
  const hidden = await timedShot(page, { style: `${selector} { ${hide} }`, timeout: 2500 }, true);
  const restored = await timedShot(page, { timeout: 2500 }, true);
  if (![hidden, restored].every(shot => shot.origin === origin &&
    [shot.before, shot.after].every(sample => sample.y === 0 && sample.clear &&
      sample.viewport[0] === viewport[0] && sample.viewport[1] === viewport[1]))) return false;
  const without = PNG.sync.read(hidden.png);
  const after = PNG.sync.read(restored.png);
  return target.paintBoxes.every(box => paintedDifference(last, after, box, viewport) === 0 &&
    paintedDifference(last, without, box, viewport, after) > 0);
}

async function mobileEntry(page, frames, shots, opening, viewport) {
  const trace = { status: 'sampled', entryOnly: true, frames, dom: { opening, openingCount: opening.length } };
  const { tracks } = openingSequence({ heroVisual: { status: 'sampled', dom: { opening } }, viewport });
  const moving = new Set(tracks.map(track => track.id));
  const first = PNG.sync.read(shots[0].png);
  const last = PNG.sync.read(shots.at(-1).png);
  const confirmed = new Set();
  for (const target of opening.at(-1)?.targets ?? []) {
    if (moving.has(target.id) && target.exposed &&
      await confirmsPaint(page, target, viewport, shots[0].origin, last)) confirmed.add(target.id);
  }
  for (let i = 1; i < shots.length - 1; i++) {
    const image = PNG.sync.read(shots[i].png);
    const sample = opening.findLast(row => row.ms <= frames[i].before.ms);
    frames[i].painted = (sample?.targets ?? []).filter(target => target.exposed && confirmed.has(target.id) &&
      target.paintBoxes.every(box => paintedDifference(first, image, box, viewport, last) > 0 &&
        edgesChanged(first, image, last, box, target.role))).map(target => target.id);
  }
  if (shots.some(shot => !shot.origin || shot.origin !== shots[0].origin) ||
    openingSequence({ heroVisual: trace, viewport }).status !== 'sampled') trace.status = 'partial';
  return trace;
}

export async function captureHeroVisual(context, target, out, profile) {
  const page = await context.newPage();
  const entryOnly = profile === 'mobile';
  const frames = [], paints = [], ambientFrames = [];
  let opening;
  try {
    await installHeroMotion(page, entryOnly);
    const response = await page.goto(target.href, { waitUntil: 'commit', timeout: 15000 });
    if (response && !response.ok()) throw Error(`HTTP ${response.status()}`);
    const start = performance.now();
    async function shot(phase, requestedY = null) {
      const screenshot = `${profile}-hero-${phase}-${frames.length}.png`;
      const frame = await timedShot(page, { path: join(out, screenshot), timeout: 2500 }, entryOnly);
      const { before, after, png } = frame;
      frames.push({ phase, requestedY, screenshot, before, after });
      if (phase === 'entry') {
        ambientFrames.push(frame);
        if (entryOnly) return;
        paints.push({ id: frames.length - 1, scrollY: before.y, afterY: after.y,
          viewport: before.viewport, afterViewport: after.viewport, paint: renderedTone(png) });
      }
    }
    for (const ms of entryOnly ? openingOffsets : entryOffsets) {
      await page.waitForTimeout(Math.max(0, ms - (performance.now() - start)));
      await shot('entry');
    }
    if (entryOnly) {
      opening = await readHeroMotion(page);
      const { width, height } = page.viewportSize();
      return await mobileEntry(page, frames, ambientFrames, opening, [width, height]);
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
    if (entryOnly) return { status: 'partial', entryOnly, frames, dom: { opening } };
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
