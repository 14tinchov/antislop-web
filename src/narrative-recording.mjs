import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { observeConsent } from './editorial-state.mjs';
import { observeEntry } from './entry-availability.mjs';
import { startJourneyVideo } from './journey-video.mjs';
import { sceneTarget, stalledInput } from './scene-input.mjs';
import { finishOwnership } from './scene-ownership.mjs';
import { sceneSession, trackNavigation } from './scene-session.mjs';
import { watchArtwork } from './artwork.mjs';

const stationaryRoot = sample => sample.max === 0 && sample.y === 0;

export function narrativeCoverage(samples, inputs, viewport, termination) {
  const first = samples[0], last = samples.at(-1);
  const deltas = samples.slice(1).map((sample, i) => sample.y - samples[i].y);
  const viewportDrift = samples.some(sample => sample.viewport.some((v, i) => v !== viewport[i]));
  const backwardSamples = deltas.filter(delta => delta < -2).length;
  const rootChanged = samples.some(sample => sample.root !== first?.root);
  const maxForwardGap = Math.max(0, ...deltas);
  const nativeComplete = termination === 'bottom' && first?.y <= 4 && last?.max > 0 &&
    last.y >= last.max - 4 && !viewportDrift && !rootChanged && !backwardSamples &&
    maxForwardGap <= viewport[1] && inputs.every(input => input.delta > 0);
  const eligible = new Set(samples.flatMap(s => (s.regions ?? []).map(r => r.id)));
  const visited = new Set(samples.flatMap(s => (s.regions ?? []).filter(r => r.visible).map(r => r.id)));
  const virtual = samples.length > 1 && samples.every(stationaryRoot);
  const virtualComplete = virtual && termination === 'footer-observed' && eligible.size > 1 &&
    visited.size === eligible.size && !viewportDrift && !rootChanged && inputs.length > 0 && inputs.every(i => i.delta > 0);
  return { complete: nativeComplete || virtualComplete, coordinate: virtual ? 'visual-regions' : 'native',
    regions: { eligible: eligible.size, visited: visited.size }, viewportDrift, rootChanged, backwardSamples, maxForwardGap,
    firstY: first?.y ?? null, lastY: last?.y ?? null, max: last?.max ?? null };
}

export async function captureNarrativeVideo(context, target, out, {
  settleMs = 0, maxDurationMs = 90000, targetDurationMs = 60000, intervalMs = 25, bindRoot, artworkVisits,
} = {}) {
  const page = await context.newPage();
  const artwork = watchArtwork(page, artworkVisits, 'narrative');
  let video, start = performance.now();
  const { width, height } = page.viewportSize(), viewport = [width, height];
  const samples = [], inputs = [];
  let lastArtworkMs = -Infinity;
  let termination = 'limit', reason, videoTiming, timer, pending, surface, session, navigated;
  const errors = [];
  page.on('pageerror', error => errors.push(String(error.message).slice(0, 300)));
  const x = Math.round(width * .15), y = Math.round(height * .60);
  const sample = async () => {
    const { observation, ...data } = await surface.root.evaluate((root, read) => {
      const doc = document.scrollingElement ?? document.documentElement;
      const state = window.__antislopNarrativeRegions ??= { ids: new WeakMap(), next: 0 };
      const regions = [...document.querySelectorAll('main section,main article,section,article,footer,[role=region]')].slice(0, 200).flatMap(el => {
        const r = el.getBoundingClientRect(), s = getComputedStyle(el);
        if (!r.width || !r.height || s.display === 'none' || s.visibility === 'hidden') return [];
        if (!state.ids.has(el)) state.ids.set(el, ++state.next);
        return [{ id: state.ids.get(el), box: [r.x,r.y,r.width,r.height].map(Math.round),
          visible: r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight,
          footer: el.matches('footer,[role=contentinfo]') }];
      });
      return { observation: read(), y: root.scrollTop, documentY: scrollY, max: root.scrollHeight - root.clientHeight, regions,
        root: root === doc ? 'document' : 'nested', viewport: [innerWidth, innerHeight] };
    }, surface.read);
    surface.ownership.observations.push(observation);
    session?.observe(observation);
    const row = { ms: Math.round(performance.now() - start), ...data };
    samples.push(row);
    if (row.ms - lastArtworkMs >= 1000 || termination !== 'limit') {
      lastArtworkMs = row.ms;
      await artwork?.observe(samples.length - 1);
    }
    return row;
  };
  const filename = 'desktop-narrative.webm';
  try {
    const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (response && !response.ok()) throw Error(`HTTP ${response.status()}`);
    navigated = trackNavigation(page);
    await page.waitForTimeout(settleMs);
    if ((await observeEntry(page)).status !== 'available-candidate') throw Error('Entry availability unresolved');
    await observeConsent(page).catch(() => {});
    surface = await sceneTarget(page, x, y, bindRoot);
    const cdp = await context.newCDPSession(page);
    start = performance.now();
    video = await startJourneyVideo(page, join(out, filename));
    let previous = await sample(), stalls = 0, footerHits = 0, checked = samples.length;
    const virtual = stationaryRoot(previous) && surface.ownership.binding === 'supplied';
    let requested = previous.y;
    session = sceneSession(page, surface, { cdp, navigated, virtualPoint: virtual ? { x, y } : undefined,
      onInput: delta => inputs.push({ ms: Math.round(performance.now() - start), delta }) });
    session.observe(surface.ownership.observations[0]);
    const began = performance.now(), targetSpeed = Math.max(300, previous.max * 1000 / targetDurationMs);
    const samplingMs = virtual ? 500 : Math.min(150, Math.max(50, intervalMs));
    timer = setInterval(() => {
      if (!pending) pending = sample().catch(error => errors.push(String(error.message).slice(0,300))).finally(() => { pending = undefined; });
    }, samplingMs);
    while (performance.now() - began < maxDurationMs) {
      if (navigated()) { termination = 'navigation-changed'; break; }
      if (errors.length) { termination = 'error'; break; }
      const freshSample = samples.length !== checked;
      if (freshSample) {
        const current = samples.at(-1);
        checked = samples.length;
        if (current.root !== previous.root) { termination = 'root-changed'; break; }
        const geometry = s => JSON.stringify(s.regions.map(r => [r.id,r.box[0],r.box[1]]));
        stalls = (virtual ? geometry(current) === geometry(previous) : Math.abs(current.y - previous.y) < 2) ? stalls + 1 : 0;
        const footer = current.regions.some(r => r.footer && r.visible && r.box[1]+r.box[3] <= height+4);
        footerHits = virtual && footer ? footerHits + 1 : 0;
        if (footerHits >= 2) { termination = 'footer-observed'; break; }
        if (stalls >= Math.ceil(3500 / samplingMs)) { termination = 'stalled'; break; }
        if (!virtual && stalls >= 2) requested = current.y;
        previous = current;
      }
      if (!virtual && requested >= previous.max) {
        const { action } = await session.preflight();
        if (action !== 'advance') { termination = action; break; }
        await page.waitForTimeout(intervalMs);
        continue;
      }
      const step = Math.max(1, Math.min(height*.25, Math.round(targetSpeed * (intervalMs+16) / 1000)));
      const delta = virtual ? 1200 : Math.min(step, previous.max - requested);
      const result = await session.dispatch(delta, stalls > 0 && freshSample);
      if (result !== 'sent') { termination = result; break; }
      requested += delta;
      await page.waitForTimeout(intervalMs);
    }
    clearInterval(timer);
    await pending;
    await page.waitForTimeout(800);
    await sample();
    if (!virtual && termination === 'stalled') reason = stalledInput;
  } catch (error) {
    termination = 'error';
    reason = String(error.message).split('\n')[0];
  } finally {
    clearInterval(timer);
    await pending;
    videoTiming = await video?.stop();
    await page.close().catch(() => {});
    if (navigated?.()) termination = 'navigation-changed';
  }
  const saved = videoTiming?.encoder === 'saved';
  const coverage = narrativeCoverage(samples, inputs, viewport, termination);
  const targetSelection = surface?.targetSelection;
  const ownership = surface && finishOwnership({ ownership: surface.ownership, samples, inputs, targetSelection, viewport, coverage });
  if (errors.length || (coverage.coordinate === 'native' && ownership?.verdict !== 'supported')) {
    coverage.complete = false;
    reason ??= ownership?.reason;
  }
  return { version: 1, ownership, status: saved ? coverage.complete ? 'captured' : 'partial' : 'unavailable',
    termination, ...(reason && { reason }), ...(saved && { video: filename }), targetSelection, viewport, samples, inputs,
    coverage, videoTiming, errors, durationMs: Math.round(performance.now() - start),
    limitations: 'Forward-only desktop wheel traversal; asynchronous geometry samples and approximate video clock. Region visitation does not prove painted visibility, interaction coverage, or continuous motion fidelity.' };
}
