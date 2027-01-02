import { randomUUID } from 'node:crypto';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual as same } from 'node:util';
import { PNG } from 'pngjs';
import { paintedDifference } from './animation-painted-probe.mjs';
import { hasVideoEncoder } from './journey-video.mjs';
import { covered, entryGeometry, observeEntry, privateOpeningPair } from './entry-availability.mjs';
import { consentPanels } from './editorial-state.mjs';
import { digest as hash, fixedSchedule, fixedTrialGap, fixedVisits, matchedOpenings, matchesPaint,
  openingOffsets, openingPaint, sceneChange } from './fixed-scene.mjs';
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

const continuationLimit = 16;

function fixedMonitor({ key, maxEvents }) {
  if (window !== window.top) return;
  const events = [];
  let moved = false, blocked = false;
  addEventListener('resize', () => { moved = true; });
  addEventListener('scroll', () => { moved = true; }, true);
  addEventListener('wheel', event => {
    if (events.length < maxEvents) events.push({ event, ms: performance.now() });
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

async function fixedStage(page, identity, timeOrigin, monitor, observationOnly = false) {
  const panels = await page.evaluateHandle(consentPanels);
  const consent = await panels.evaluate(roots => roots.length).finally(() => panels.dispose());
  const state = await page.evaluate(entryGeometry, true);
  const { stage, viewport, scroll, height, clock } = state;
  const continuity = await monitor?.evaluate(m => m.read());
  if (page.url() !== identity.openingUrl || state.timeOrigin !== timeOrigin || continuity?.replaced)
    throw new Refusal('The opening document changed.');
  if (consent || continuity?.blocked || state.blockingModal || state.paintedCover || state.paintTransition)
    throw new Refusal('Consent, a dialog or an opaque layer blocked the opening.');
  if (observationOnly && state.ready === 'complete' && same(viewport, identity.viewport) && state.exposed > 0)
    return { clock, events: continuity.events, signature: hash(JSON.stringify([stage, scroll, height])) };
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

function openingBarrier(source, schedule, signal) {
  const visits = [];
  let release;
  const verdict = new Promise(resolve => { release = resolve; });
  signal.addEventListener('abort', () => release(signal.reason), { once: true });
  return {
    fail: release,
    async arrive(visit) {
      visits.push(visit);
      if (visits.length === fixedVisits.length)
        release(matchedOpenings(visits, source, schedule) ? null : new Refusal('The late opening did not match the original scene.'));
      const error = await verdict;
      if (error) throw error;
    },
  };
}

async function fixedTrial(page, role, trace, source, budget, out, measure, schedule, barrier) {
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
  await page.addInitScript(fixedMonitor, { key, maxEvents: continuationLimit + 2 });
  const response = await page.goto(identity.openingUrl, { waitUntil: 'domcontentloaded', timeout: 8000 });
  if (response && (!response.ok() || response.request().redirectedFrom()))
    throw new Refusal('The opening request changed or failed.');
  const monitor = await page.evaluateHandle(key => {
    const start = window[key];
    delete window[key];
    return start();
  }, key);
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const camera = await page.context().newCDPSession(page);
  async function check(before, observationOnly = false) {
    const state = await fixedStage(page, identity, timeOrigin, monitor, observationOnly);
    if (interrupted || navigations !== 1 || dialog) throw new Refusal('Navigation or a dialog interrupted the opening.');
    if (observationOnly) return state;
    if (!same(state.geometry, trace.source.geometry) || (before && state.signature !== trace.source.signature))
      throw new Refusal('The fixed stage or exposed opening landmarks changed.');
    return state;
  }
  async function sample(phase, at) {
    await monitor.evaluate((m, at) => m.wait(at), at);
    const before = phase !== 'after';
    const start = await check(before);
    const bytes = await snapshot(camera);
    const end = await check(before);
    if (start.signature !== end.signature)
      throw new Refusal(`The fixed scene changed during ${role} ${phase}.`);
    if (start.clock > at + 300 || end.clock - start.clock > 500)
      throw new Refusal(`Missed ${role} ${phase} sampling window: ${Math.round(start.clock - at)} ms late, ${Math.round(end.clock - start.clock)} ms duration.`);
    const slot = phase.startsWith('opening-');
    if (barrier && !slot) await monitor.evaluate((m, at) => m.wait(at), at + 800);
    const image = `desktop-fixed-${role}-${phase}.png`;
    await writeFile(join(out, image), bytes);
    const png = PNG.sync.read(bytes);
    if (!same([png.width, png.height], viewport)) throw new Refusal('The opening viewport changed.');
    if (!slot) {
      await checkLandmarkPaint(page, png, end.landmarks, camera);
      if ((await check(before)).signature !== end.signature) throw new Refusal('The scene changed during the paint check.');
    }
    const frame = { ms: start.clock, endMs: end.clock, signature: start.signature, image, paint: hash(bytes) };
    if (before) {
      Object.assign(frame, openingPaint(source, png, schedule.version));
      if (!slot && !matchesPaint(frame, schedule.version))
        throw new Refusal('The starting paint did not match the original opening.');
    }
    return { frame, png, events: end.events };
  }
  const alignment = {};
  if (barrier) {
    alignment.openingFrames = [];
    for (const [i, offset] of openingOffsets.entries()) {
      const { frame } = await sample(`opening-${i}`, schedule.opening + offset);
      alignment.openingFrames.push(frame);
    }
  } else {
    await monitor.evaluate((m, at) => m.wait(at), schedule.opening);
    await check(true);
  }
  const [measurement, before] = await Promise.all([
    role === 'repeat' ? measure(page) : null,
    sample('before', schedule.before),
  ]);
  if (barrier) {
    const loadMs = await monitor.evaluate(() => performance.getEntriesByType('navigation')[0].loadEventEnd);
    await barrier.arrive({ role, loadMs, ...alignment, before: before.frame });
  }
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
  return { trial, images: [before.png, after.png], measurement,
    continueVisit: () => continueFixedScene({ page, camera, viewport, previous: after.png, monitor,
      check: () => check(false), observe: () => check(false, true), out, visit: trial.id }) };
}

async function continueFixedScene({ page, camera, viewport, previous, monitor, check, observe, out, visit }) {
  const steps = [];
  const report = reason => ({ status: 'review-only', reason, visit, steps });
  let stalls = 0;
  const limitMs = 60000;
  const deadline = performance.now() + limitMs;
  const timeout = AbortSignal.timeout(limitMs);
  const stop = () => { void page.context().close().catch(() => {}); };
  timeout.addEventListener('abort', stop, { once: true });
  try {
    while (steps.length < continuationLimit && performance.now() + 3000 < deadline) {
      const start = await check();
      if (start.events.length !== steps.length + 1) return report('unexpected-input');
      const probe = await wheelProbe(page, viewport, () => null, { directWheel: true, beforeWheel: check });
      const { events } = await monitor.evaluate(m => m.read());
      const event = events.at(-1);
      if (events.length !== start.events.length + 1 || !event.trusted || event.deltaY !== probe.input.deltaY ||
          !same(event.point, probe.input.point)) return report('unverified-input');
      const step = { ms: event.ms, deltaY: event.deltaY, trusted: event.trusted };
      steps.push(step);
      await page.waitForTimeout(2000);
      let bytes, end;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await page.waitForTimeout(350);
        const settled = await observe();
        bytes = await snapshot(camera);
        end = await observe();
        if (end.events.length !== events.length) return report('unexpected-input');
        if (settled.signature === end.signature) break;
        if (attempt === 2 || performance.now() >= deadline) return report('unstable-frame');
      }
      const image = PNG.sync.read(bytes);
      const difference = paintedDifference(previous, image, [0, 0, ...viewport], viewport);
      if (difference === null) return report('viewport-changed');
      Object.assign(step, { endMs: end.clock, difference });
      await writeFile(join(out, `desktop-fixed-step-${steps.length}.png`), bytes, { mode: 0o600, flag: 'wx' });
      step.paint = hash(bytes);
      stalls = difference < .02 ? stalls + 1 : 0;
      if (stalls === 2) return report('no-visible-progress');
      previous = image;
    }
    return report('limit');
  } catch (error) {
    if (timeout.aborted) return report('limit');
    return report(error instanceof Refusal ? error.message : 'interrupted');
  } finally {
    timeout.removeEventListener('abort', stop);
  }
}

export async function captureFixedScene({ page, target, entry, original, contextOptions, isolateLocal,
  channel, captureId, out, measure, motionVideo }) {
  const browser = page.context().browser();
  const schedule = fixedSchedule(entry);
  const budget = openingProbeBudget(schedule.limit);
  const { identity } = entry;
  const trace = { version: schedule.version, profile: 'desktop', captureId, target: target.href, identity,
    viewport: identity.viewport, browser: browser.version(), channel, trials: [] };
  let finishRepeat;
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
    const barrier = schedule.version === 4 ? openingBarrier(trace.source, schedule, budget.signal) : null;
    async function visit(role, index) {
      // Separate encoder startup and paint probes while sampling at the same document age.
      if (index && (barrier || motionVideo))
        await delay(index * (barrier ? 200 : 350), undefined, { signal: budget.signal });
      budget.take('contexts');
      const record = motionVideo && role !== 'idle';
      const canRecord = record && hasVideoEncoder();
      const context = await browser.newContext(canRecord
        ? { ...contextOptions, recordVideo: { dir: out, size: contextOptions.viewport } }
        : contextOptions);
      const close = () => context.close().catch(() => {});
      let recording;
      async function finish() {
        await close();
        if (record) {
          trace.recordings ??= {};
          trace.recordings[role] = 'failed';
          if (!recording) return;
          try {
            await rename(await recording.path(), join(out, `desktop-opening-${role}.webm`));
            trace.recordings[role] = 'saved';
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        }
      }
      budget.signal.addEventListener('abort', close, { once: true });
      try {
        budget.signal.throwIfAborted();
        await isolateLocal(context);
        const tab = await context.newPage();
        recording = tab.video();
        const result = await fixedTrial(tab, role, trace, source, budget, out, measure, schedule, barrier);
        if (role === 'repeat' && barrier && recording) finishRepeat = finish;
        return result;
      } finally {
        budget.signal.removeEventListener('abort', close);
        if (finishRepeat !== finish) await finish();
      }
    }
    const results = await Promise.allSettled(fixedVisits.map((role, i) => visit(role, i).catch(error => {
      barrier?.fail(error);
      throw error;
    })));
    trace.trials = results.flatMap(r => r.status === 'fulfilled' ? [r.value.trial] : []);
    const failure = results.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
    trace.change = sceneChange(results.map(r => r.value.images));
    trace.cost = budget.cost();
    const gap = fixedTrialGap(trace, entry);
    if (gap) throw new Refusal(gap);
    const measurement = results[2].value.measurement;
    trace.measurement = hash(JSON.stringify(measurement.samples));
    if (finishRepeat) {
      const continuation = await results[2].value.continueVisit();
      const finish = finishRepeat;
      finishRepeat = null;
      await finish();
      trace.continuation = continuation;
    }
    return { fixedScene: { ...trace, status: 'verified' }, measurement };
  } catch (error) {
    const reason = budget.signal.aborted || error.name === 'TimeoutError' || budget.cost().elapsedMs >= schedule.limit
      ? 'Probe budget exhausted. Review the scope before retrying.'
      : error instanceof Refusal ? error.message : 'The opening document changed or the trial was interrupted.';
    if (finishRepeat) await finishRepeat();
    return { fixedScene: { ...trace, status: 'refused', reason, cost: budget.cost() } };
  }
}
