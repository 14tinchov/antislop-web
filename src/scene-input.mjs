import { createHash } from 'node:crypto';
import { candidatesFor, moved, valid, verifiedTarget } from './scene-ownership.mjs';

export const stalledInput = 'Native input could not advance the scroll surface. Check for an overlay or a handler blocking scrolling.';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function observeOpening() {
  const doc = document.scrollingElement ?? document.documentElement;
  const viewport = getComputedStyle(document.documentElement).overflow === 'visible' ? document.body : doc;
  const roots = [doc];
  for (const el of document.querySelectorAll('body,body *')) {
    if (el !== doc && el !== viewport && el.scrollHeight > el.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY))
      roots.push(el);
  }
  const owner = el => {
    for (; el; el = el.parentElement) if (roots.includes(el)) return el;
    return doc;
  };
  const secondary = 'aside,dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
  function fixedLayer(el) {
    for (; el && el !== doc; el = el.parentElement) {
      if (getComputedStyle(el).position === 'fixed') return el;
    }
  }
  function textBlock(el, root) {
    for (; el && el !== root && el !== document.body; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.float === 'none' && style.display !== 'inline' && style.display !== 'contents') return el;
    }
  }
  const pageText = [];
  const content = new Map(roots.map(root => [root, new Set()]));
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!node.data.trim() || el.closest(`${secondary},header,nav,script,style`)) continue;
    const root = owner(node);
    const block = textBlock(el, root);
    if (root === doc && !fixedLayer(el)) pageText.push({ node, block });
    const section = el.closest('section,article');
    const region = section && section !== root && owner(section) === root ? section : block;
    content.get(root).add(region && region.scrollHeight <= region.clientHeight ? region : node);
  }
  const box = node => {
    if (node.nodeType !== Node.TEXT_NODE) return node.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  };
  const groups = roots.map(root => [...content.get(root)].filter(node => box(node).height > 0));
  const layers = roots.slice(1).filter(root => !root.closest(secondary) && fixedLayer(root));
  function flowBoxes(node) {
    const flow = [];
    for (let el = node.parentElement; el && el !== doc; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.position === 'absolute' || style.position === 'fixed') return [];
      const size = parseFloat(style.paddingBottom);
      const border = parseFloat(style.borderBottomWidth);
      if ((size > 0 || border > 0) && el.clientHeight) {
        const borderEnd = box(el).bottom + doc.scrollTop;
        const paddingEnd = borderEnd - border;
        flow.push({ contentEnd: paddingEnd - size, paddingEnd, borderEnd });
      }
    }
    return flow.reverse();
  }
  function covered(rect, element, layer) {
    const surface = box(layer);
    const left = Math.max(0, rect.left, surface.left), right = Math.min(innerWidth, rect.right, surface.right);
    const top = Math.max(0, rect.top, surface.top), bottom = Math.min(innerHeight, rect.bottom, surface.bottom);
    if (bottom <= top || right <= left) return false;
    const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
    const index = stack.indexOf(layer);
    return index >= 0 && stack.indexOf(element) > index;
  }
  const fragments = layers.length ? pageText.flatMap(({ node, block }) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
    if (!rects.length) return [];
    const region = node.parentElement.closest('main,article,section,[role=main],[role=region]') ?? block;
    const style = region && getComputedStyle(region);
    const distinct = region && (region.matches('main,article,section,[role=main],[role=region]') ||
      style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)');
    const backdrop = distinct ? layers.filter(layer => !region.contains(layer) &&
      covered(box(region), region, layer)).map(layer => roots.indexOf(layer)) : [];
    return [{ bottom: box(node).bottom + doc.scrollTop, flow: flowBoxes(node), backdrop,
      covered: layers.filter(layer => rects.some(r => covered(r, node.parentElement, layer))).map(layer => roots.indexOf(layer)) }];
  }) : [];
  const targets = roots.map((root, i) => {
    const { x, y, width, height } = box(root);
    const max = root.scrollHeight - root.clientHeight;
    const locked = !i && /^(hidden|clip)$/.test(getComputedStyle(viewport).overflowY);
    const top = i ? Math.max(0, y) : 0;
    const bottom = i ? Math.min(innerHeight, y + height) : innerHeight;
    const left = i ? Math.max(0, x) : 0;
    const right = i ? Math.min(innerWidth, x + width) : innerWidth;
    const band = [.2,.5,.8].map(v => Math.round(top + (bottom - top) * v));
    const column = [.5,.9,.1,.25,.75].map(v => Math.round(left + (right - left) * v)).find(x =>
      bottom > top && right > left && band.every(y => owner(document.elementFromPoint(x, y)) === root));
    return { key: [root.tagName, x, y, width, height, max, root.innerText], column, band, max,
      locked, secondary: Boolean(root.closest(secondary)), fixed: layers.includes(root),
      primary: root.matches('main,[role=main]') };
  });
  function exposed(node, root) {
    const rect = box(node);
    if (root === doc && rect.bottom <= 0) return true;
    const directText = node.nodeType === Node.TEXT_NODE;
    const el = directText ? node.parentElement : node;
    const y = rect.bottom - 1;
    if (y < 0 || y >= innerHeight || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const line = box(el);
    const left = Math.max(0, line.left), right = Math.min(innerWidth, line.right);
    for (const fraction of [.5,.9,.1,.99,.01]) {
      const hit = document.elementFromPoint(left + (right - left) * fraction, y);
      if (!hit || owner(hit) !== root || hit.closest(secondary)) continue;
      if (el.contains(hit) || (directText && hit.contains(el))) return true;
    }
    return false;
  }
  function read(i) {
    const root = roots[i], nodes = groups[i];
    const max = root.scrollHeight - root.clientHeight;
    const last = nodes.at(-1);
    return { y: root.scrollTop, max,
      ...(last && root.scrollTop === max && { exposed: exposed(last, root) }),
      connected: roots.every(el => el.isConnected) && nodes.every(node => node.isConnected && owner(node) === root),
      mixed: roots.some(el => el !== root && el.scrollTop !== 0), tops: nodes.map(node => box(node).top) };
  }
  const opening = [location.href, innerWidth, innerHeight, navigator.maxTouchPoints, document.body.innerText,
    targets, fragments, roots.map((_, i) => read(i))];
  return { roots, opening, targets, read, fragments, height: doc.clientHeight };
}

async function inspect(page) {
  const handle = await page.evaluateHandle(observeOpening);
  const { opening, targets, fragments, height } = await handle.evaluate(({ opening, targets, fragments, height }) =>
    ({ opening, targets, fragments, height }));
  const roots = targets.map(({ key, ...target }, index) => ({ ...target, index, key: digest(key) }));
  const inventory = { roots, fragments, height };
  return { handle, opening: digest(opening), targets: roots, inventory, candidates: candidatesFor(inventory) };
}

async function probe(page, scene, target, mobile, steps) {
  const { column: x, index, max, band } = target;
  if (x === undefined) return 'unreachable';
  const read = () => scene.handle.evaluate((scene, i) => scene.read(i), index);
  const start = await read();
  steps.push(start);
  if (!valid(start, max) || start.y !== 0) return 'changed';
  const cdp = mobile && await page.context().newCDPSession(page);
  let previous = start;
  for (let n = 0; n < 5; n++) {
    const reverse = previous.y === max;
    if (n === 4 && !reverse) return 'exhausted';
    const delta = Math.round((band[2] - band[0]) * .75) * (reverse ? -1 : 1);
    if (mobile) await swipeScene(page, cdp, delta, { x, y: reverse ? band[0] : band[2] });
    else {
      await page.mouse.move(x, band[1]);
      await page.mouse.wheel(0, delta);
    }
    await page.waitForTimeout(250);
    const current = await read();
    steps.push({ ...current, delta });
    if (!valid(current, max)) return 'mixed-or-lost';
    if (reverse) return current.y < previous.y && moved(start, previous) ? 'verified' : 'unconfirmed';
    if (current.y <= previous.y) return 'unstable';
    previous = current;
  }
}

export async function exploreScene(context, target, { allowProbes, createProbeContext, settleMs, mobile, probeBudgetMs = 15000 }) {
  if (allowProbes !== true) return null;
  const probes = [];
  if (typeof createProbeContext !== 'function') return { probes, reason: 'denied' };
  const visited = new Set([context]);
  if (!Number.isSafeInteger(probeBudgetMs) || probeBudgetMs <= 0) return { probes, reason: 'timeout' };
  const signal = AbortSignal.timeout(Math.min(15000, probeBudgetMs));
  let opening, candidates;
  try {
    for (let i = 0; i < (candidates?.length ?? 1); i++) {
      signal.throwIfAborted();
      const isolated = await createProbeContext();
      if (visited.has(isolated)) return { probes, reason: 'not-isolated' };
      visited.add(isolated);
      const cancel = () => { void isolated.close().catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        signal.throwIfAborted();
        const page = await isolated.newPage();
        const response = await page.goto(target.href, { waitUntil: 'domcontentloaded' });
        if (response && !response.ok()) return { probes, reason: 'navigation' };
        await page.waitForTimeout(settleMs);
        const scene = await inspect(page);
        opening ??= scene.opening;
        if (opening !== scene.opening) return { probes, reason: 'changed' };
        candidates ??= scene.candidates;
        if (!candidates.length || candidates.length > 3) return { probes, reason: 'budget-or-empty' };
        const { key } = candidates[i];
        const matches = scene.targets.filter(t => t.key === key);
        if (matches.length !== 1) return { probes, reason: 'ambiguous' };
        const journal = { opening, key, steps: [] };
        probes.push(journal);
        journal.result = await probe(page, scene, matches[0], mobile, journal.steps);
        if (!['verified','unreachable','unconfirmed'].includes(journal.result)) return { probes, reason: journal.result };
      } finally {
        signal.removeEventListener('abort', cancel);
        await isolated.close();
      }
    }
    signal.throwIfAborted();
    const winner = verifiedTarget(candidates, probes, opening);
    if (!winner) return { probes, reason: 'unresolved' };
    return { probes, opening, key: winner.key };
  } catch {
    return { probes, reason: signal.aborted ? 'timeout' : 'probe-failed' };
  }
}

export async function sceneTarget(page, x, y, binding) {
  const scene = await inspect(page);
  const winner = verifiedTarget(scene.candidates, binding?.probes ?? [], scene.opening);
  const reason = binding?.reason ?? (binding && binding.opening !== scene.opening ? 'changed' :
    !winner || (binding && binding.key !== winner.key) ? 'unresolved' : null);
  const selected = winner ?? scene.targets[0];
  const root = await scene.handle.evaluateHandle((scene, i) => scene.roots[i], selected.index);
  const ownership = { opening: scene.opening, key: selected.key, root: selected.index ? 'nested' : 'document',
    probes: binding?.probes ?? [], inventory: scene.inventory, reason, observations: [], inputs: [] };
  const read = await scene.handle.evaluateHandle((scene, i) => () => scene.read(i), selected.index);
  let index = 0;
  async function point(distance = 0, retry = false) {
    if (reason) return null;
    const candidate = await root.evaluate((root, { x, y, distance, start }) => {
      const points = [[x, y]];
      for (const row of [.75, .25, .5]) for (const column of [.9, .1, .5])
        points.push([Math.round(column * innerWidth), Math.round(row * innerHeight)]);
      let fallback = null;
      for (let i = 0; i < points.length; i++) {
        const index = (start + i) % points.length;
        const [x, center] = points[index], y = center + distance / 2;
        if (y <= 0 || y >= innerHeight || y - distance <= 0 || y - distance >= innerHeight) continue;
        let el = document.elementFromPoint(x, y), indirect = false;
        while (el && el !== root) {
          const style = getComputedStyle(el);
          const viewportBody = el === document.body && getComputedStyle(document.documentElement).overflow === 'visible';
          if (!viewportBody && /^(auto|scroll)$/.test(style.overflowY)) {
            if (style.overscrollBehaviorY !== 'auto') break;
            if (el.scrollHeight > el.clientHeight) indirect = true;
          }
          if (style.position === 'fixed') indirect = true;
          el = el.parentElement;
        }
        if (el !== root) continue;
        if (!indirect) return { x, y, index };
        fallback ??= { x, y, index };
      }
      return fallback;
    }, { x, y, distance, start: index + Number(retry) });
    if (candidate) index = candidate.index;
    return candidate;
  }
  return { root, point, read, ownership };
}

export async function wheelScene(page, delta, settleMs) {
  await page.mouse.wheel(0, delta);
  await page.waitForTimeout(settleMs);
}

export async function swipeScene(page, cdp, distance, { x, y }) {
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', [{ x, y }]);
  for (let step = 1; step <= 8; step++) {
    await send('touchMove', [{ x, y: Math.round(y - distance * step / 8) }]);
    await page.waitForTimeout(16);
  }
  await send('touchEnd', []);
}
