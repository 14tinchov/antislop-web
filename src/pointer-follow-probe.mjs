import { randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';
import { paintedFraction } from './animation-painted-probe.mjs';
import { covered, entryGeometry } from './entry-availability.mjs';
import { watchArtwork } from './artwork.mjs';

const phases = [
  ['center', 'center', 400],
  ['edge', 'edge', 60], ['hold', null, 400],
  ['return', 'center', 60], ['settle', null, 400],
  ['leave', 'outside', 60], ['end', null, 400],
];

function monitor(key) {
  if (window !== top) return;
  let drift = false;
  const invalidate = () => { drift = true; };
  addEventListener('scroll', invalidate, true);
  addEventListener('resize', invalidate);
  visualViewport.addEventListener('resize', invalidate);
  window[key] = () => drift || scrollX || scrollY || visualViewport.scale !== 1;
}

function findArtwork({ key, viewport }) {
  const drift = window[key];
  delete window[key];
  const control = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[aria-haspopup],[contenteditable=true]';
  const role = '[data-motion-role="artwork"]';
  const hitTesting = new CSSStyleSheet();
  hitTesting.replaceSync('@layer { *, ::before, ::after { pointer-events: auto !important } }');
  function exposed(element, r) {
    if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    document.adoptedStyleSheets.push(hitTesting);
    try {
      return [.15, .5, .85].every(x => [.25, .5, .75].every(y =>
        element.contains(document.elementFromPoint(r.x + x * r.width, r.y + y * r.height))));
    } finally {
      document.adoptedStyleSheets.pop();
    }
  }
  const candidates = [...document.querySelectorAll(`img,svg,canvas,${role}`)]
    .filter(el => !el.closest(control) && !el.querySelector(control) && (!el.matches('img') || el.naturalWidth))
    .map(el => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width >= 64 && r.height >= 48 && r.left >= 0 && r.right <= innerWidth &&
      r.top >= 0 && r.bottom <= innerHeight)
    .sort((a, b) => b.el.matches(role) - a.el.matches(role) || b.r.width * b.r.height - a.r.width * a.r.height);
  const { el, r } = candidates.find(({ el, r }) => exposed(el, r)) ?? {};
  if (!el) throw Error('No exposed artwork');
  const center = [r.x + r.width / 2, r.y + r.height / 2];
  const points = { center, edge: [r.x + .85 * r.width, center[1]], outside: [center[0], -1] };
  const root = document.scrollingElement;
  function read() {
    const rect = el.getBoundingClientRect();
    if (drift() || innerWidth !== viewport[0] || innerHeight !== viewport[1] ||
        root !== document.scrollingElement || !el.isConnected || !exposed(el, rect))
      throw Error('Incompatible artwork frame');
    return { clock: performance.now(), x: rect.x + rect.width / 2 };
  }
  function point(name) {
    const xy = points[name];
    if (document.elementFromPoint(...xy)?.closest(control)) throw Error('Pointer would hover a control');
    return xy;
  }
  return { box: [r.x, r.y, r.width, r.height].map(Math.round), tag: el.localName, read, point };
}

function paintedDirection(before, after, displacement) {
  const shift = Math.round(Math.abs(displacement));
  const { width, height } = before;
  if (shift < 3 || shift >= width / 2 || width !== after.width || height !== after.height) return null;
  function error(dx) {
    let sum = 0;
    for (let y = 0; y < height; y++) {
      for (let x = shift; x < width - shift; x++) {
        const i = 4 * (y * width + x);
        const j = i + 4 * dx;
        for (let c = 0; c < 3; c++) sum += Math.abs(before.data[i + c] - after.data[j + c]);
      }
    }
    return sum;
  }
  const left = error(-shift), right = error(shift);
  if (Math.min(left, right) >= 0.6 * Math.min(error(0), Math.max(left, right))) return null;
  return left < right ? 'left' : 'right';
}

async function visit(ctx, { url, viewport, artworkVisits }, stimulus, index) {
  const page = await ctx.newPage();
  const visitArtwork = watchArtwork(page, artworkVisits, `pointer-${index}-${stimulus}`);
  const key = randomUUID();
  await page.addInitScript(monitor, key);
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  const response = await page.goto(url, { timeout: 8000 });
  if (response && !response.ok()) throw Error('Opening unavailable');
  const artwork = await page.evaluateHandle(findArtwork, { key, viewport });
  const { box, tag } = await artwork.evaluate(({ box, tag }) => ({ box, tag }));
  const [x, y, width, height] = box;
  async function read() {
    const geometry = await page.evaluate(entryGeometry);
    if (navigations !== 1 || page.url() !== url || covered(geometry)) throw Error('Opening changed');
    return artwork.evaluate(a => a.read());
  }
  await read();
  const samples = [];
  let baseline, edge, start, input;
  async function sample(phase, point, delay) {
    if (point) {
      if (phase === 'center' || stimulus === 'path')
        await page.mouse.move(...await artwork.evaluate((a, name) => a.point(name), point));
      input = performance.now();
    }
    await page.waitForTimeout(Math.max(0, input + delay - performance.now()));
    const frame = await read();
    const bytes = await page.screenshot({ clip: { x, y, width, height }, timeout: 1800 });
    await read();
    await visitArtwork?.observe(phase);
    const png = PNG.sync.read(bytes);
    start ??= frame.clock;
    const paint = baseline ? paintedFraction(baseline, png) : 0;
    baseline ??= png;
    const sample = { phase, ms: Math.round(frame.clock - start), x: frame.x, paint };
    if (phase === 'edge') edge = png;
    if (phase === 'hold') {
      sample.direction = paintedDirection(baseline, png, frame.x - samples[0].x);
      sample.sinceEdge = paintedFraction(edge, png);
    }
    samples.push(sample);
    return frame.clock;
  }
  return { trial: { stimulus, box, samples }, tag, sample };
}

export async function capturePointerFollow({ context, contextOptions, isolateLocal, url, viewport, captureId, artworkVisits }) {
  const trace = { version: 1, captureId, viewport, trials: [] };
  const contexts = [];
  let closed = false, timer;
  async function open(stimulus, index) {
    const ctx = await context.browser().newContext(contextOptions);
    if (closed) return ctx.close();
    contexts.push(ctx);
    await isolateLocal(ctx);
    return visit(ctx, { url, viewport, artworkVisits }, stimulus, index);
  }
  async function measure() {
    const opened = await Promise.allSettled(['idle', 'path', 'path'].map(open));
    if (closed || opened.some(v => v.status === 'rejected')) return [];
    const visits = opened.map(v => v.value);
    if (visits.some(v => v.tag !== visits[0].tag)) return [];
    for (const step of phases) {
      const clocks = await Promise.all(visits.map(v => v.sample(...step)));
      if (Math.max(...clocks) - Math.min(...clocks) > 200) return [];
    }
    return visits.map(v => v.trial);
  }
  try {
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve([]), 12_000); });
    trace.trials = await Promise.race([measure(), timeout]);
  } catch {
    return trace;
  } finally {
    closed = true;
    clearTimeout(timer);
    await Promise.allSettled(contexts.map(ctx => ctx.close()));
  }
  return trace;
}
