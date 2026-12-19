import { swipeScene } from '../../src/scene-input.mjs';
import { installObserver } from './observe.mjs';

const viewport = { width: 600, height: 400 };
const url = 'https://journey.test/';

function inventory() {
  const doc = document.scrollingElement;
  const roots = [doc, ...document.querySelectorAll('body *')].filter(el =>
    el.scrollHeight > el.clientHeight && (el === doc
      ? getComputedStyle(document.body).overflowY !== 'hidden'
      : /auto|scroll/.test(getComputedStyle(el).overflowY)));
  const owner = el => {
    for (; el; el = el.parentElement) if (roots.includes(el)) return el;
    return doc;
  };
  const content = [...document.querySelectorAll('section,footer,p,article')];
  if (document.body.firstChild?.nodeType === Node.TEXT_NODE) content.push(document.body);
  window.readJourney = () => roots.map(el => ({
    y: el.scrollTop, max: el.scrollHeight - el.clientHeight, connected: el.isConnected,
    tops: content.filter(node => owner(node) === el).map(node => node.getBoundingClientRect().top),
  }));
  const targets = roots.map(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const key = JSON.stringify([el.tagName, x, y, width, height, el.scrollHeight, el.innerText]);
    const column = [300, 550, 30, 150, 450].find(left =>
      [80, 200, 320].every(top => owner(document.elementFromPoint(left, top)) === el));
    return { key, column, secondary: !!el.closest('aside'), tag: el.tagName };
  });
  return { targets, opening: JSON.stringify([innerWidth, innerHeight, navigator.maxTouchPoints,
    document.body.innerText, targets, window.readJourney()]) };
}

async function visit(browser, mode, html, dir, log, action, signal) {
  const mobile = mode === 'mobile';
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile,
    ...(dir && mode === 'narrative' && { recordVideo: { dir, size: viewport } }) });
  const cancel = () => { void context.close(); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    let observed;
    await context.route('**/*', route => {
      if (route.request().url() !== url || log.visits) return route.abort();
      log.visits++;
      return route.fulfill({ contentType: 'text/html', body: html });
    });
    await context.exposeFunction('reportJourney', value => { observed = value; });
    await context.addInitScript(installObserver);
    await context.addInitScript(() => {
      window.inputs = [];
      for (const type of ['wheel', 'touchstart'])
        addEventListener(type, event => window.inputs.push(event.type), true);
    });
    const page = await context.newPage();
    await page.goto(url);
    const { opening, targets } = await page.evaluate(inventory);
    const cdp = mobile && await context.newCDPSession(page);
    const sample = async () => {
      const frame = await page.evaluate(() => ({ roots: window.readJourney(), inputs: window.inputs }));
      if (dir && mode !== 'narrative') await page.screenshot({ path: `${dir}/${log.frames.length}.png` });
      log.frames.push(frame);
      return frame.roots;
    };
    const start = await sample();
    log.opening = opening;
    async function move(index, reverse) {
      const x = targets[index].column;
      const delta = reverse ? -180 : 180;
      if (mobile) await swipeScene(page, cdp, delta, { x, y: reverse ? 80 : 320 });
      else {
        await page.mouse.move(x, 200);
        await page.mouse.wheel(0, delta);
      }
      log.gestures.push(delta);
      await page.waitForTimeout(250);
      return sample();
    }
    const result = await action({ opening, targets, start, move, page });
    log.observed = observed;
    return result;
  } catch (error) {
    if (!signal?.aborted) throw error;
    return 'timeout';
  } finally {
    signal?.removeEventListener('abort', cancel);
    await context.close();
  }
}

function journal() {
  return { visits: 0, gestures: [], frames: [] };
}

async function travel(session, index, probe) {
  const { start, move, targets } = session;
  if (targets[index].column === undefined || start.some(root => root.y)) return 'unreachable';
  let previous = start[index];
  let contentMoved = false;
  for (let step = 0; step < (probe ? 5 : 16); step++) {
    const reverse = probe && previous.y === previous.max;
    if (probe && step === 4 && !reverse) return 'exhausted';
    const roots = await move(index, reverse);
    if (roots.some((root, i) => !root.connected || (i !== index && root.y))) return 'mixed-or-lost';
    const current = roots[index];
    if (reverse) return current.y < previous.y && contentMoved ? 'verified' : 'unconfirmed';
    if (current.y <= previous.y || current.max !== previous.max) return 'unstable';
    contentMoved ||= current.tops.some((top, i) => top < previous.tops[i]);
    previous = current;
    if (!probe && current.y === current.max) return 'bottom';
  }
  return 'exhausted';
}

async function explore(browser, fixture, mode, probes, budgetMs) {
  const signal = AbortSignal.timeout(Math.min(15000, budgetMs));
  const matches = [];
  let opening;
  let candidates;
  for (let i = 0; i < (candidates?.length ?? 1); i++) {
    if (signal.aborted) return { reason: 'timeout' };
    const log = journal();
    probes.push(log);
    log.result = await visit(browser, mode, fixture.html, null, log, async session => {
      opening ??= session.opening;
      if (session.opening !== opening) return 'changed';
      candidates ??= session.targets.filter(target => !target.secondary);
      if (!candidates.length || candidates.length > 3) return 'budget-or-empty';
      const indices = session.targets.flatMap((t, j) => t.key === candidates[i].key ? [j] : []);
      if (indices.length !== 1) return 'ambiguous';
      return travel(session, indices[0], true);
    }, signal);
    if (signal.aborted) return { reason: 'timeout' };
    if (log.result === 'verified') matches.push(candidates[i].key);
    else if (!['unconfirmed', 'unreachable'].includes(log.result)) return { reason: log.result };
  }
  return matches.length === 1 ? { opening, key: matches[0] } : { reason: 'unresolved' };
}

export async function compare(browser, fixture, mode, strategy, dir, options = {}) {
  const probes = [];
  const recording = journal();
  const started = performance.now();
  const binding = strategy !== 'B' ? {} : options.denied ? { reason: 'denied' }
    : await explore(browser, fixture, mode, probes, options.budgetMs ?? 15000);
  const probeMs = Math.round(performance.now() - started);
  const result = binding.reason ?? await visit(browser, mode, options.html ?? fixture.html, dir,
    recording, async session => {
      const { targets, opening } = session;
      const matches = targets.flatMap((target, i) => {
        if (strategy === 'A') return target.secondary ? [] : [i];
        if (strategy === 'B') return target.key === binding.key ? [i] : [];
        return target.tag === (fixture.html.includes('data-root="main"') ? 'MAIN' : 'HTML') ? [i] : [];
      });
      if (matches.length !== 1) return 'unresolved';
      if (binding.opening && opening !== binding.opening) return 'changed';
      const outcome = await travel(session, matches[0], false);
      if (strategy === 'C' && outcome === 'bottom') {
        const visible = await session.page.evaluate(() => {
          const end = document.querySelector('#terminal');
          if (end) return end.getBoundingClientRect().bottom <= innerHeight;
          const range = document.createRange();
          range.selectNodeContents(document.body.firstChild);
          return range.getBoundingClientRect().bottom <= innerHeight;
        });
        if (!visible) return 'missing-terminal';
      }
      return outcome;
    });
  const observed = recording.observed;
  const claimed = result === 'bottom';
  const correct = observed?.reached === fixture.expected;
  const verdict = claimed ? (correct ? 'complete' : 'false completion')
    : fixture.expected === 'partial' ? 'unresolved' : 'false partial';
  return { name: fixture.name, mode, strategy, verdict, result, probes, recording,
    probeMs, elapsedMs: Math.round(performance.now() - started) };
}
