import { createHash, randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';
import { paintedDifference } from './animation-painted-probe.mjs';
import { observeEntry } from './entry-availability.mjs';
import { wheelProbe } from './probe.mjs';
import { inputAtMs, probeLimits, revealVersion, sampleAtMs } from './wheel-reveal.mjs';

export function openingProbeBudget() {
  const started = performance.now();
  const signal = AbortSignal.timeout(probeLimits.elapsedMs);
  const counts = { contexts: 0, forward: 0, reverse: 0 };
  const elapsed = () => Math.ceil(performance.now() - started);
  return {
    signal,
    take(key) {
      if (signal.aborted || elapsed() >= probeLimits.elapsedMs || counts[key] >= probeLimits[key])
        throw Error('Opening probe budget exhausted');
      counts[key]++;
    },
    cost: () => ({ ...counts, elapsedMs: elapsed() }),
  };
}

function monitor() {
  const root = document.scrollingElement;
  const panels = new Map();
  const events = [];
  const start = performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd;
  const elapsed = () => Math.round(performance.now() - start);
  let drift = false;
  let peakY = 0;
  window.addEventListener('resize', () => { drift = true; });
  visualViewport.addEventListener('resize', () => { drift = true; });
  window.addEventListener('scroll', e => {
    if (e.target !== document || window.scrollX !== 0) drift = true;
    peakY = Math.max(peakY, scrollY);
  }, true);
  window.addEventListener('wheel', event => {
    if (events.length < 2) events.push({ ms: elapsed(), deltaY: event.deltaY, trusted: event.isTrusted });
  }, { capture: true, passive: true });
  function read() {
    const panel = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('section,article,[role=region]');
    if (!panel || !panel.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    if (!panels.has(panel)) panels.set(panel, panels.size);
    const r = panel.getBoundingClientRect();
    const box = [r.x, r.y, r.width, r.height].map(Math.round);
    const points = [.3, .5, .7];
    const exposed = points.every(x => points.every(y =>
      panel.contains(document.elementFromPoint(x * innerWidth, y * innerHeight))));
    return { ms: elapsed(), viewport: [innerWidth, innerHeight], y: scrollY, peakY, panel: panels.get(panel),
      stable: exposed && !drift && root === document.scrollingElement && scrollX === 0 && visualViewport.scale === 1,
      landmark: [box, panel.localName, panel.innerText.slice(0, 512)] };
  }
  return { read, events, wait: at => new Promise(resolve => setTimeout(resolve, at - elapsed())) };
}

const hash = value => createHash('sha256').update(value).digest('hex');

async function frame(page, recorder, at, baseline) {
  await recorder.evaluate((r, at) => r.wait(at), at);
  const first = await recorder.evaluate(r => r.read());
  const bytes = await page.screenshot({ timeout: 1800 });
  const last = await recorder.evaluate(r => r.read());
  if (!first || !last || first.panel !== last.panel || first.y !== last.y || !last.stable ||
      JSON.stringify(first.landmark) !== JSON.stringify(last.landmark)) throw Error('Unstable panel');
  const { landmark, ...sample } = first;
  sample.endMs = last.ms;
  const png = PNG.sync.read(bytes);
  const [width, height] = sample.viewport;
  if (width !== png.width || height !== png.height) throw Error('Incompatible viewport');
  sample.signature = hash(JSON.stringify(landmark));
  sample.paint = hash(bytes);
  if (baseline) sample.changedFraction = paintedDifference(baseline, png, [0, 0, width, height], sample.viewport);
  return { sample, png };
}

async function trial(page, trace, stimulus, budget) {
  const response = await page.goto(trace.url, { waitUntil: 'domcontentloaded', timeout: 8000 });
  if (response && !response.ok()) throw Error('Opening unavailable');
  const recorder = await page.evaluateHandle(monitor);
  const compatible = sample => page.url() === trace.url && sample.viewport.every((n, i) => n === trace.viewport[i]) &&
    sample.scroll.every(n => n === 0);
  const opening = await observeEntry(page, { compatible, maxMs: inputAtMs });
  if (opening.status !== 'available-candidate') throw Error('No comparable opening');
  const { timeOrigin, viewport, scroll } = opening.samples[opening.selected].after;
  await page.mouse.move(...viewport.map(n => Math.floor(n / 2)));
  const before = await frame(page, recorder, inputAtMs);
  if (!before.sample.stable || page.url() !== trace.url || before.sample.y !== 0 ||
      before.sample.ms > inputAtMs + 300) throw Error('No matching reset');
  const probe = stimulus === 'wheel' ? await wheelProbe(page, viewport, () => null, { budget, positioned: true }) : null;
  const after = await frame(page, recorder, sampleAtMs + (probe ? 0 : 150), before.png);
  const events = await recorder.evaluate(r => r.events);
  if (page.url() !== trace.url) throw Error('Navigation during probe');
  return { id: randomUUID(), profile: trace.profile, captureId: trace.captureId, stimulus,
    reset: { status: opening.status, timeOrigin, viewport, scroll }, before: before.sample, after: after.sample, events, probe };
}

export async function captureWheelReveal({ context, contextOptions, isolateLocal, budget, ...metadata }) {
  const browser = context.browser();
  const trace = { version: revealVersion, profile: 'desktop', browser: browser.version(), ...metadata };
  const { signal } = budget;
  async function visit(stimulus, sharedContext) {
    const fresh = !sharedContext;
    if (fresh) budget.take('contexts');
    const ctx = sharedContext ?? await browser.newContext(contextOptions);
    let page;
    const close = () => (fresh ? ctx : page)?.close().catch(() => {});
    signal.addEventListener('abort', close, { once: true });
    try {
      signal.throwIfAborted();
      if (fresh) await isolateLocal(ctx);
      page = await ctx.newPage();
      signal.throwIfAborted();
      return await trial(page, trace, stimulus, budget);
    } finally {
      signal.removeEventListener('abort', close);
      await close();
    }
  }
  const visits = await Promise.allSettled([visit('idle'), visit('wheel'), visit('wheel', context)]);
  const trials = visits.flatMap(v => v.status === 'fulfilled' ? [v.value] : []);
  return { ...trace, cost: budget.cost(), trials };
}
