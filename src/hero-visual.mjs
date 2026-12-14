import { classifyOpeningPaint } from './opening-paint.mjs';
import { renderedTone } from './visual.mjs';
import { observeConsent } from './editorial-state.mjs';
import { join } from 'node:path';
import { installHeroMotion, readHeroMotion } from './hero-motion.mjs';

export async function captureHeroVisual(context, target, out, profile) {
  const page = await context.newPage();
  const frames = [], paints = [];
  let opening;
  try {
    await installHeroMotion(page);
    const response = await page.goto(target.href, { waitUntil: 'commit', timeout: 15000 });
    if (response && !response.ok()) throw Error(`HTTP ${response.status()}`);
    const start = performance.now();
    async function shot(phase, requestedY = null) {
      const screenshot = `${profile}-hero-${phase}-${frames.length}.png`;
      const before = await page.evaluate(() => ({ ms: performance.now(), y: scrollY, viewport:[innerWidth,innerHeight] }));
      const png = await page.screenshot({ path: join(out, screenshot), timeout: 2500 });
      const after = await page.evaluate(() => ({ ms: performance.now(), y: scrollY, viewport:[innerWidth,innerHeight] }));
      frames.push({ phase, requestedY, screenshot, before, after });
      if(phase==='entry')paints.push({id:frames.length-1,scrollY:before.y,afterY:after.y,viewport:before.viewport,afterViewport:after.viewport,paint:renderedTone(png)});
    }
    for (const ms of [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6500, 8000, 10000, 12000]) {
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
    return { status: 'sampled', frames, openingPaint:classifyOpeningPaint(paints), dom: { opening, scroll } };
  } catch {
    opening ??= await readHeroMotion(page).catch(() => []);
    return { status: 'partial', frames, openingPaint:classifyOpeningPaint(paints), dom: { opening } };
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
