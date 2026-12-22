import { inspectScene } from './scene-candidates.mjs';
import { automaticSelection, selectScene, targetSelection } from './scene-ownership.mjs';

export const stalledInput = 'Native input could not advance the scroll surface. Check for an overlay or a handler blocking scrolling.';

function watchSurface(selected) {
  const doc = document.scrollingElement ?? document.documentElement;
  const viewport = getComputedStyle(document.documentElement).overflow === 'visible' ? document.body : doc;
  const roots = [doc];
  for (const el of document.querySelectorAll('body,body *')) {
    if (el !== doc && el !== viewport && el.scrollHeight > el.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY))
      roots.push(el);
  }
  const owner = el => {
    for (; el; el = el.parentElement) if (roots.includes(el)) return el;
    return doc;
  };
  const secondary = 'aside,dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
  function textBlock(el, root) {
    for (; el && el !== root && el !== document.body; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.float === 'none' && style.display !== 'inline' && style.display !== 'contents') return el;
    }
  }
  if (!roots.includes(selected)) return () => ({ connected: false });
  const content = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!node.data.trim() || el.closest(`${secondary},header,nav,script,style`)) continue;
    if (owner(node) !== selected) continue;
    const block = textBlock(el, selected);
    const section = el.closest('section,article');
    const region = section && section !== selected && owner(section) === selected ? section : block;
    content.add(region && region.scrollHeight <= region.clientHeight ? region : node);
  }
  const box = node => {
    if (node.nodeType !== Node.TEXT_NODE) return node.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  };
  const nodes = [...content].filter(node => box(node).height > 0);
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
  return () => {
    const max = selected.scrollHeight - selected.clientHeight;
    const last = nodes.at(-1);
    return { y: selected.scrollTop, max,
      ...(last && selected.scrollTop === max && { exposed: exposed(last, selected) }),
      connected: roots.every(el => el.isConnected) && nodes.every(node => node.isConnected && owner(node) === selected),
      mixed: roots.some(el => el !== selected && el.scrollTop !== 0), tops: nodes.map(node => box(node).top) };
  };
}

async function automaticTarget(page) {
  const scene = await page.evaluateHandle(inspectScene);
  const candidates = await scene.evaluate(s => s.candidates);
  const decision = selectScene(candidates);
  const root = await scene.evaluateHandle((s, i) => s.roots[i], decision.selected ?? 0);
  const read = decision.reason ? await root.evaluateHandle(watchSurface) :
    await scene.evaluateHandle((s, decision) => s.watch(decision), decision);
  return { root, read, targetSelection: automaticSelection, ownership: {
    selection: { version: 1, candidates, ...decision },
    binding: decision.reason ? 'unresolved' : 'automatic',
    root: decision.selected ? 'nested' : 'document',
    reason: decision.reason, observations: [], inputs: [],
  } };
}

async function suppliedTarget(page, supplied) {
  const resolved = supplied && await supplied.evaluate(el => el instanceof Element && el.isConnected && el.ownerDocument === document);
  const root = resolved ? supplied : await page.evaluateHandle(() => document.scrollingElement ?? document.documentElement);
  const read = await root.evaluateHandle(watchSurface);
  const ownership = {
    binding: resolved ? 'supplied' : 'unresolved',
    root: await root.evaluate(el => el === document.scrollingElement ? 'document' : 'nested'),
    reason: resolved ? null : 'unresolved', observations: [], inputs: [],
  };
  return { root, read, ownership, targetSelection };
}

export async function sceneTarget(page, x, y, bindRoot) {
  const surface = bindRoot === undefined ? await automaticTarget(page) : await suppliedTarget(page, await bindRoot?.(page, x, y));
  const { ownership, root } = surface;
  let index = 0;
  async function point(distance = 0, retry = false) {
    if (ownership.reason) return null;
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
  return { ...surface, point };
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
