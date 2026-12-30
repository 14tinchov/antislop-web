import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual as same } from 'node:util';
import { PNG } from 'pngjs';
import { paintedDifference, paintedFraction } from './animation-painted-probe.mjs';
import { covered, entryGeometry, observeEntry, privateOpeningPair } from './entry-availability.mjs';
import { consentPanels } from './editorial-state.mjs';
import { digest as hash, fixedSchedule, fixedTrialGap, fixedVisits, sceneChange } from './fixed-scene.mjs';
import { wheelProbe } from './probe.mjs';
import { inputAtMs, probeLimits, revealVersion, sampleAtMs } from './wheel-reveal.mjs';
import { watchArtwork } from './artwork.mjs';

export function openingProbeBudget(limit = probeLimits.elapsedMs) {
  const started = performance.now();
  const signal = AbortSignal.timeout(limit);
  const counts = { contexts: 0, forward: 0, reverse: 0 };
  const elapsed = () => Math.ceil(performance.now() - started);
  return {
    signal,
    take(key) {
      if (signal.aborted || elapsed() >= limit || counts[key] >= probeLimits[key])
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

class Refusal extends Error {}

function fixedMonitor(key) {
  if (window !== window.top) return;
  const events = [];
  let moved = false, blocked = false;
  addEventListener('resize', () => { moved = true; });
  addEventListener('scroll', () => { moved = true; }, true);
  addEventListener('wheel', event => {
    if (events.length < 2) events.push({ event, ms: performance.now() });
  }, { capture: true, passive: true });
  const observe = () => {
    blocked ||= !!document.querySelector(':modal,dialog[open]') ||
      [...document.querySelectorAll('[aria-modal="true" i]:not([hidden])')].some(el =>
        !el.closest('[inert]') || getComputedStyle(el).visibility !== 'hidden' ||
        [...el.querySelectorAll('*')].some(child => child.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
    if (!blocked) requestAnimationFrame(observe);
  };
  observe();
  window[key] = () => {
    const root = document.documentElement, body = document.body;
    return {
      read: () => ({
        moved, blocked, replaced: root !== document.documentElement || body !== document.body,
        events: events.map(({ event, ms }) => ({
          ms, trusted: event.isTrusted, deltaY: event.deltaY, cancelable: event.cancelable,
          defaultPrevented: event.defaultPrevented, point: [event.clientX, event.clientY],
        })),
      }),
      wait: at => new Promise(resolve => setTimeout(resolve, at - performance.now())),
    };
  };
}

async function fixedStage(page, identity, timeOrigin, monitor) {
  const panels = await page.evaluateHandle(consentPanels);
  const consent = await panels.evaluate(roots => roots.length).finally(() => panels.dispose());
  const state = await page.evaluate(entryGeometry, true);
  const { stage, viewport, scroll, height, clock } = state;
  const continuity = await monitor?.evaluate(m => m.read());
  if (page.url() !== identity.openingUrl || state.timeOrigin !== timeOrigin || continuity?.replaced)
    throw new Refusal('The opening document changed.');
  if (consent || continuity?.blocked || state.blockingModal || state.paintedCover || state.paintTransition)
    throw new Refusal('Consent, a dialog or an opaque layer blocked the opening.');
  if (!stage?.desktop || stage.scale !== 1 || !stage.centered || !stage.landmarks.length ||
      state.ready !== 'complete' || continuity?.moved || !same(scroll, [0, 0]) || !same(viewport, identity.viewport))
    throw new Refusal('No stable desktop wheel target at the opening position.');
  return { clock, events: continuity?.events, signature: hash(JSON.stringify(stage)), landmarks: stage.landmarks,
    geometry: [height, stage.tag, stage.box] };
}

async function checkLandmarkPaint(page, png, landmarks, camera) {
  const key = `landmarks-${randomUUID()}`;
  await page.evaluate(key => {
    const text = new Highlight();
    for (const element of document.querySelectorAll('h1,button,a[href],input,select,textarea,[role=button]')) {
      const range = new Range();
      range.selectNodeContents(element);
      text.add(range);
    }
    CSS.highlights.set(key, text);
  }, key);
  const color = key.slice(-6);
  const marker = Buffer.from(color, 'hex');
  const render = async fill => {
    const style = `::highlight(${key}) {color:${fill}!important}`;
    if (!camera) return PNG.sync.read(await page.screenshot({ timeout: 1800, style }));
    const sheet = await page.evaluateHandle(style => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(style);
      document.adoptedStyleSheets.push(sheet);
      return sheet;
    }, style);
    try {
      return PNG.sync.read(await snapshot(camera));
    } finally {
      await sheet.evaluate(sheet => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet); });
      await sheet.dispose();
    }
  };
  try {
    const hidden = await render('transparent');
    const marked = await render(`#${color}`);
    for (const [, [x, y, w, h]] of landmarks) {
      const left = Math.max(0, x), right = Math.min(png.width, x + w);
      const top = Math.max(0, y), bottom = Math.min(png.height, y + h);
      let painted = 0;
      for (let row = top; row < bottom; row++) for (let col = left; col < right; col++) {
        const i = (row * png.width + col) * 4;
        if (marked.data[i] !== marker[0] || marked.data[i + 1] !== marker[1] || marked.data[i + 2] !== marker[2]) continue;
        if (marker.some((_, c) => Math.abs(png.data[i + c] - hidden.data[i + c]) > 18) && ++painted >= 16) return;
      }
    }
    throw new Refusal('No exposed landmark contributed visible paint.');
  } finally {
    await page.evaluate(key => CSS.highlights.delete(key), key);
  }
}

async function snapshot(camera) {
  const { data } = await camera.send('Page.captureScreenshot', { optimizeForSpeed: true });
  return Buffer.from(data, 'base64');
}

async function fixedTrial(page, role, trace, source, budget, out, measure, schedule) {
  const { identity, viewport } = trace;
  const key = randomUUID();
  let navigations = 0, dialog = false, requested = false, interrupted = false;
  await page.context().route('**/*', async route => {
    const request = route.request();
    if (!request.isNavigationRequest()) return route.fallback();
    if (requested || request.method() !== 'GET') {
      interrupted = true;
      return route.abort();
    }
    requested = true;
    if (request.url().startsWith('file:')) return route.fallback();
    const response = await route.fetch({ maxRedirects: 0, timeout: 8000 }).catch(() => null);
    if (!response?.ok()) return route.abort();
    return route.fulfill({ response });
  });
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  page.on('dialog', async value => { dialog = true; await value.dismiss().catch(() => {}); });
  await page.addInitScript(fixedMonitor, key);
  const response = await page.goto(identity.openingUrl, { waitUntil: 'domcontentloaded', timeout: 8000 });
  if (response && (!response.ok() || response.request().redirectedFrom()))
    throw new Refusal('The opening request changed or failed.');
  const monitor = await page.evaluateHandle(key => {
    const start = window[key];
    delete window[key];
    return start();
  }, key);
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const camera = schedule.version === 2 ? await page.context().newCDPSession(page) : null;
  async function check(before) {
    const state = await fixedStage(page, identity, timeOrigin, monitor);
    if (interrupted || navigations !== 1 || dialog) throw new Refusal('Navigation or a dialog interrupted the opening.');
    if (!same(state.geometry, trace.source.geometry) || (before && state.signature !== trace.source.signature))
      throw new Refusal('The fixed stage or exposed opening landmarks changed.');
    return state;
  }
  async function sample(phase, at) {
    await monitor.evaluate((m, at) => m.wait(at), at);
    const before = phase === 'before';
    const start = await check(before);
    const bytes = camera ? await snapshot(camera) : await page.screenshot({ timeout: 1800 });
    const end = await check(before);
    if (start.signature !== end.signature || start.clock > at + 300 || end.clock - start.clock > 500)
      throw new Refusal('No stable fixed scene within the sampling window. Review the scope before retrying.');
    if (camera) await monitor.evaluate((m, at) => m.wait(at), at + 800);
    const image = `desktop-fixed-${role}-${phase}.png`;
    await writeFile(join(out, image), bytes);
    const png = PNG.sync.read(bytes);
    if (!same([png.width, png.height], viewport)) throw new Refusal('The opening viewport changed.');
    await checkLandmarkPaint(page, png, end.landmarks, camera);
    if ((await check(before)).signature !== end.signature) throw new Refusal('The scene changed during the paint check.');
    const frame = { ms: start.clock, endMs: end.clock, signature: start.signature, image, paint: hash(bytes) };
    if (before) {
      frame.difference = paintedFraction(source, png);
      if (frame.difference > .01) throw new Refusal('The starting paint did not match the original opening.');
    }
    return { frame, png, events: end.events };
  }
  await monitor.evaluate((m, at) => m.wait(at), schedule.opening);
  const opening = await check(true);
  const alignment = {};
  if (camera) {
    alignment.openingMs = opening.clock;
    alignment.openingDifference = paintedFraction(source, PNG.sync.read(await snapshot(camera)));
    if (alignment.openingDifference === null || alignment.openingDifference > .01)
      throw new Refusal('The late opening did not match the original scene.');
  }
  const measurement = role === 'repeat' ? await measure(page) : null;
  const before = await sample('before', schedule.before);
  const probe = role === 'idle' ? null : await wheelProbe(page, viewport, () => null, {
    budget, directWheel: true, beforeWheel: async () => {
      await monitor.evaluate((m, at) => m.wait(at), schedule.wheel);
      await check(true);
    },
  });
  const after = await sample('after', schedule.after);
  if (probe && !probe.event && after.events.length === 1) {
    const { trusted, cancelable, defaultPrevented, point } = after.events[0];
    if (same(point, probe.input.point)) probe.event = { trusted, cancelable, defaultPrevented };
  }
  const timing = await monitor.evaluate(() => {
    const navigation = performance.getEntriesByType('navigation')[0];
    return { readyMs: navigation.domContentLoadedEventEnd, loadMs: navigation.loadEventEnd };
  });
  const trial = { role, id: randomUUID(), timeOrigin, ...timing, ...alignment, before: before.frame, after: after.frame,
    events: after.events, probe, documentTravelPx: 0 };
  return { trial, images: [before.png, after.png], measurement };
}

export async function captureFixedScene({ page, target, entry, original, contextOptions, isolateLocal,
  channel, captureId, out, measure }) {
  const browser = page.context().browser();
  const schedule = fixedSchedule(entry);
  const budget = openingProbeBudget(schedule.limit);
  const { identity } = entry;
  const trace = { version: schedule.version, profile: 'desktop', captureId, target: target.href, identity,
    viewport: identity.viewport, browser: browser.version(), channel, trials: [] };
  try {
    const last = entry.samples.at(-1)?.after;
    if (last?.blockingModal) throw new Refusal('A blocking dialog prevented the wheel trial.');
    if (last?.paintedCover) throw new Refusal('An opaque layer prevented the wheel trial.');
    const sample = privateOpeningPair(entry)?.[1];
    if (!sample || !original || new URL(identity.openingUrl).origin !== target.origin)
      throw new Refusal('No comparable same-origin fixed opening with exposed content.');
    const { signature, geometry, landmarks } = await fixedStage(page, identity, identity.timeOrigin);
    trace.source = { signature, geometry, sampleId: sample.id, image: sample.image, paint: hash(original) };
    const source = PNG.sync.read(original);
    if (!same([source.width, source.height], trace.viewport)) throw new Refusal('The opening viewport changed.');
    await checkLandmarkPaint(page, source, landmarks);
    await page.close();
    async function visit(role, index) {
      if (schedule.version === 2 && index) await delay(index * 200, undefined, { signal: budget.signal });
      budget.take('contexts');
      const context = await browser.newContext(contextOptions);
      const close = () => context.close().catch(() => {});
      budget.signal.addEventListener('abort', close, { once: true });
      try {
        budget.signal.throwIfAborted();
        await isolateLocal(context);
        return await fixedTrial(await context.newPage(), role, trace, source, budget, out, measure, schedule);
      } finally {
        budget.signal.removeEventListener('abort', close);
        await close();
      }
    }
    const results = await Promise.allSettled(fixedVisits.map(visit));
    trace.trials = results.flatMap(r => r.status === 'fulfilled' ? [r.value.trial] : []);
    const failure = results.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
    trace.change = sceneChange(results.map(r => r.value.images));
    trace.cost = budget.cost();
    const gap = fixedTrialGap(trace, entry);
    if (gap) throw new Refusal(gap);
    const measurement = results[2].value.measurement;
    trace.measurement = hash(JSON.stringify(measurement.samples));
    return { fixedScene: { ...trace, status: 'verified' }, measurement };
  } catch (error) {
    const reason = budget.signal.aborted || error.name === 'TimeoutError' || budget.cost().elapsedMs >= schedule.limit
      ? 'Probe budget exhausted. Review the scope before retrying.'
      : error instanceof Refusal ? error.message : 'The opening document changed or the trial was interrupted.';
    return { fixedScene: { ...trace, status: 'refused', reason, cost: budget.cost() } };
  }
}
