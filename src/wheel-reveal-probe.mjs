import { createHash, randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';
import { paintedDifference } from './animation-painted-probe.mjs';
import { covered, entryGeometry, observeEntry } from './entry-availability.mjs';
import { wheelProbe } from './probe.mjs';
import { inputAtMs, probeLimits, revealVersion, sampleAtMs } from './wheel-reveal.mjs';
import { watchArtwork } from './artwork.mjs';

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

function monitor(key) {
  if (window !== window.top) return;
  let root;
  const panels = new Map();
  const events = [];
  const elapsed = () => Math.round(performance.now());
  let drift = false;
  let peakY = 0;
  window.addEventListener('resize', () => { drift = true; });
  visualViewport.addEventListener('resize', () => { drift = true; });
  window.addEventListener('scroll', e => {
    if (e.target !== document || window.scrollX !== 0) drift = true;
    peakY = Math.max(peakY, scrollY);
  }, true);
  const centralPanel = () => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('section,article,[role=region]');
  let initial, changed = false;
  function observe() {
    if (events.length || changed) return;
    changed = centralPanel() !== initial;
    if (!changed) requestAnimationFrame(observe);
  }
  window.addEventListener('wheel', event => {
    if (events.length < 2) events.push({ ms: elapsed(), deltaY: event.deltaY, trusted: event.isTrusted,
      panel: panels.get(centralPanel()) ?? null });
  }, { capture: true, passive: true });
  function read() {
    const panel = centralPanel();
    if (!panel || !panel.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    if (!initial) {
      root = document.scrollingElement;
      initial = panel;
      requestAnimationFrame(observe);
    }
    if (!panels.has(panel)) panels.set(panel, panels.size);
    const r = panel.getBoundingClientRect();
    const box = [r.x, r.y, r.width, r.height].map(Math.round);
    const left = Math.max(0, r.left), top = Math.max(0, r.top);
    const width = Math.min(innerWidth, r.right) - left, height = Math.min(innerHeight, r.bottom) - top;
    const exposed = [.25, .5, .75].every(x => [.15, .3, .5, .7, .85].every(y =>
      panel.contains(document.elementFromPoint(left + x * width, top + y * height))));
    return { ms: elapsed(), viewport: [innerWidth, innerHeight], y: scrollY, peakY, panel: panels.get(panel),
      stable: exposed && !drift && root === document.scrollingElement && scrollX === 0 && visualViewport.scale === 1,
      landmark: [box, panel.localName, panel.innerText.slice(0, 512)] };
  }
  Object.defineProperty(window, key, { configurable: true, value: {
    read, events, centralPanel, get changedBeforeInput() { return changed; },
    wait: at => new Promise(resolve => setTimeout(resolve, at - elapsed())),
  } });
}

const hash = value => createHash('sha256').update(value).digest('hex');

async function frame(page, recorder, at, artwork, baseline) {
  await recorder.evaluate((r, at) => r.wait(at), at);
  const first = await recorder.evaluate(r => r.read());
  if (covered(await page.evaluate(entryGeometry))) throw Error('Covered panel');
  const bytes = await page.screenshot({ timeout: 1800 });
  if (covered(await page.evaluate(entryGeometry))) throw Error('Covered panel');
  const last = await recorder.evaluate(r => r.read());
  await artwork?.observe(baseline ? 'after' : 'before');
  if (!first || !last || first.panel !== last.panel || first.y !== last.y || !last.stable ||
      JSON.stringify(first.landmark) !== JSON.stringify(last.landmark)) throw Error('Unstable panel');
  const { landmark, ...sample } = first;
  sample.endMs = last.ms;
  const png = PNG.sync.read(bytes);
  const [width, height] = sample.viewport;
  if (width !== png.width || height !== png.height) throw Error('Incompatible viewport');
  sample.signature = hash(JSON.stringify(landmark));
  sample.paint = hash(bytes);
  const [x, y, w, h] = landmark[0];
  const bounds = [Math.max(0, x), Math.max(0, y), Math.min(width, x + w), Math.min(height, y + h)];
  if (baseline) {
    const left = Math.max(bounds[0], baseline.bounds[0]);
    const top = Math.max(bounds[1], baseline.bounds[1]);
    const right = Math.min(bounds[2], baseline.bounds[2]);
    const bottom = Math.min(bounds[3], baseline.bounds[3]);
    const region = [left, top, right - left, bottom - top];
    sample.changedFraction = paintedDifference(baseline.png, png, region, sample.viewport);
    if (sample.changedFraction >= .02) {
      await recorder.evaluate(r => {
        const panel = r.centralPanel();
        panel.style.setProperty('transition', 'none', 'important');
        panel.style.setProperty('opacity', '0', 'important');
      });
      const hidden = PNG.sync.read(await page.screenshot({ timeout: 1800 }));
      sample.panelFraction = paintedDifference(baseline.png, png, region, sample.viewport, hidden);
      if (!(sample.panelFraction >= .02)) throw Error('No visible panel contribution');
    }
  }
  return { sample, png, bounds };
}

async function trial(page, trace, stimulus, budget, artwork) {
  const key = randomUUID();
  await page.addInitScript(monitor, key);
  const response = await page.goto(trace.url, { waitUntil: 'domcontentloaded', timeout: 8000 });
  if (response && !response.ok()) throw Error('Opening unavailable');
  const recorder = await page.evaluateHandle(key => {
    const value = window[key];
    delete window[key];
    return value;
  }, key);
  const compatible = sample => page.url() === trace.url && sample.viewport.every((n, i) => n === trace.viewport[i]) &&
    sample.scroll.every(n => n === 0);
  const opening = await observeEntry(page, { compatible, maxMs: inputAtMs });
  if (opening.status !== 'available-candidate') throw Error('No comparable opening');
  const { timeOrigin, viewport, scroll } = opening.samples[opening.selected].after;
  await page.mouse.move(...viewport.map(n => Math.floor(n / 2)));
  const before = await frame(page, recorder, inputAtMs, artwork);
  if (!before.sample.stable || page.url() !== trace.url || before.sample.y !== 0 ||
      before.sample.ms > inputAtMs + 300) throw Error('No matching reset');
  const probe = stimulus === 'wheel' ? await wheelProbe(page, viewport, () => null, { budget, positioned: true }) : null;
  const after = await frame(page, recorder, sampleAtMs, artwork, before);
  const { events, readyMs, loadMs, changedBeforeInput } = await recorder.evaluate(r => {
    const navigation = performance.getEntriesByType('navigation')[0];
    return { events: r.events, changedBeforeInput: r.changedBeforeInput,
      readyMs: navigation.domContentLoadedEventEnd, loadMs: navigation.loadEventEnd };
  });
  if (page.url() !== trace.url) throw Error('Navigation during probe');
  return { id: randomUUID(), profile: trace.profile, captureId: trace.captureId, stimulus, changedBeforeInput,
    reset: { status: opening.status, timeOrigin, readyMs, loadMs, viewport, scroll }, before: before.sample, after: after.sample, events, probe };
}

export async function captureWheelReveal({ context, contextOptions, isolateLocal, budget, artworkVisits, ...metadata }) {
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
      const artwork = watchArtwork(page, artworkVisits, `reveal-${fresh ? 'fresh' : 'shared'}-${stimulus}`);
      return await trial(page, trace, stimulus, budget, artwork);
    } finally {
      signal.removeEventListener('abort', close);
      await close();
    }
  }
  const visits = await Promise.allSettled([visit('idle'), visit('wheel'), visit('wheel', context)]);
  const trials = visits.flatMap(v => v.status === 'fulfilled' ? [v.value] : []);
  return { ...trace, cost: budget.cost(), trials };
}
