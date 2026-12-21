import { createHash } from 'node:crypto';

export const stalledInput = 'Native input could not advance the scroll surface. Check for an overlay or a handler blocking scrolling.';
export const targetSelection = 'probe-v5';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function inventory() {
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
    if (root === doc && !fixedLayer(el)) pageText.push(node);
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
  const documentRange = doc.scrollHeight - doc.clientHeight;
  function terminalPadding(node) {
    const padding = [];
    for (let el = node.parentElement; el && el !== doc; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.position === 'absolute' || style.position === 'fixed') return false;
      const size = parseFloat(style.paddingBottom);
      if (size > 0 && el.clientHeight) {
        const end = box(el).top + el.clientTop + el.clientHeight;
        padding.push({ start: end - size, end });
      }
    }
    let edge = doc.scrollHeight;
    for (const { start, end } of padding.reverse()) {
      if (end >= edge) edge = Math.min(edge, start);
    }
    return edge <= documentRange && box(node).bottom <= edge;
  }
  function behind(node, layer) {
    const surface = box(layer);
    const range = document.createRange();
    range.selectNodeContents(node);
    function covered(rect, element) {
      const left = Math.max(0, rect.left, surface.left), right = Math.min(innerWidth, rect.right, surface.right);
      const top = Math.max(0, rect.top, surface.top), bottom = Math.min(innerHeight, rect.bottom, surface.bottom);
      if (bottom <= top || right <= left) return false;
      const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
      const index = stack.indexOf(layer);
      return index >= 0 && stack.indexOf(element) > index;
    }
    const rects = [...range.getClientRects()];
    if (!rects.length) return false;
    return rects.some(rect => rect.bottom > innerHeight || covered(rect, node.parentElement)) ||
      terminalPadding(node);
  }
  const panels = new Set(layers.filter(layer => documentRange > 0 && pageText.some(text => behind(text, layer))));
  const competing = layers.some(layer => !panels.has(layer));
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
      candidate: max > 0 && !locked && !root.closest(secondary) && (i ? !panels.has(root) : !competing),
      content: groups[i].length };
  });
  function exposed(node, root) {
    const rect = box(node);
    if (root === doc && rect.bottom <= 0) return !competing;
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
    targets, roots.map((_, i) => read(i))];
  return { roots, opening, targets, read };
}

async function inspect(page) {
  const handle = await page.evaluateHandle(inventory);
  const { opening, targets } = await handle.evaluate(({ opening, targets }) => ({ opening, targets }));
  return { handle, opening: digest(opening), targets: targets.map(({ key, ...target }, index) =>
    ({ ...target, index, key: digest(key) })) };
}

function valid(row, max) {
  return row?.connected === true && row.mixed === false && row.max === max && Number.isFinite(row.y) &&
    row.y >= 0 && row.y <= max && Array.isArray(row.tops) && row.tops.every(Number.isFinite);
}

function moved(start, end) {
  return (end.y !== end.max || end.exposed === true) &&
    end.y > start.y && start.tops.some((top, i) => end.tops[i] < top);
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
        candidates ??= scene.targets.filter(t => t.candidate);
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
    const matches = probes.filter(p => p.result === 'verified');
    if (matches.length !== 1) return { probes, reason: 'unresolved' };
    const winner = candidates.find(t => t.key === matches[0].key);
    if (winner.index === 0 && probes.length !== 1) return { probes, reason: 'unresolved' };
    return { probes, opening, key: winner.key };
  } catch {
    return { probes, reason: signal.aborted ? 'timeout' : 'probe-failed' };
  }
}

export async function sceneTarget(page, x, y, binding) {
  const scene = await inspect(page);
  const candidates = scene.targets.filter(t => t.candidate && (t.content || t.index !== 0));
  const matches = binding ? scene.targets.filter(t => t.key === binding.key) : candidates;
  const reason = binding?.reason ?? (binding && binding.opening !== scene.opening ? 'changed' :
    matches.length !== 1 ? 'unresolved' : null);
  const selected = matches.length === 1 ? matches[0] : scene.targets[0];
  const root = await scene.handle.evaluateHandle((scene, i) => scene.roots[i], selected.index);
  const ownership = { opening: scene.opening, key: selected.key, root: selected.index ? 'nested' : 'document',
    probes: binding?.probes ?? [], candidates: candidates.length, reason, observations: [] };
  if (binding) ownership.probeKeys = scene.targets.filter(t => t.candidate).map(t => t.key);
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

function provenProbe({ steps, result }) {
  if (!Array.isArray(steps)) return false;
  if (result === 'unreachable') return steps.length === 0;
  if (steps.length < 3 || steps.length > 6) return false;
  const [start] = steps, end = steps.at(-2), reverse = steps.at(-1);
  if (!Number.isFinite(start?.max) || start.max <= 0 || start.y !== 0 ||
      !steps.every(s => valid(s, start.max) && s.tops.length === start.tops.length) ||
      !steps.slice(1,-1).every((s, i) => Number.isFinite(s.delta) && s.delta > 0 && s.y > steps[i].y) ||
      end.y !== start.max || !Number.isFinite(reverse.delta) || reverse.delta >= 0) return false;
  return result === (reverse.y < end.y && moved(start, end) ? 'verified' : 'unconfirmed');
}

function supported(trace) {
  const rows = trace?.frames ?? trace?.samples, o = trace?.ownership;
  if (trace?.targetSelection !== targetSelection || !Array.isArray(rows) || rows.length < 2 || o?.reason !== null ||
      !['document','nested'].includes(o.root) || ![o.key,o.opening].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) ||
      !Array.isArray(o.observations) || o.observations.length !== rows.length || !Array.isArray(o.probes) || o.probes.length > 3) return false;
  if (o.probes.length || o.probeKeys !== undefined) {
    if (!Array.isArray(o.probeKeys) || o.probeKeys.length !== o.probes.length ||
        new Set(o.probeKeys).size !== o.probes.length ||
        !o.probes.every((p, i) => p?.opening === o.opening && p.key === o.probeKeys[i] && provenProbe(p))) return false;
    const verified = o.probes.filter(p => p.result === 'verified');
    if (o.root === 'document' && o.probes.length !== 1) return false;
    if (verified.length !== 1 || verified[0].key !== o.key || verified[0].steps[0].max !== rows[0]?.max) return false;
  } else if (o.candidates !== 1) return false;
  const [start] = o.observations, end = o.observations.at(-1);
  if (!Number.isFinite(start?.max) || start.max <= 0 || start.y !== 0) return false;
  for (const [i, observation] of o.observations.entries()) {
    const row = rows[i];
    if (!valid(observation, start.max) || observation.tops.length !== start.tops.length ||
        row?.root !== o.root || row.max !== start.max || row.y !== observation.y) return false;
    if (row.documentY !== undefined && row.documentY !== (o.root === 'document' ? row.y : 0)) return false;
  }
  if (end.y !== start.max || !moved(start, end)) return false;
  if (trace.frames) return ['touch','wheel'].includes(trace.inputMethod) && rows.some((r,i) =>
    r.phase === 'forward' && Number.isFinite(r.input) && r.input > 0 && i && moved(o.observations[i-1], o.observations[i]));
  return Array.isArray(trace.inputs) && trace.inputs.length > 0 && trace.inputs.every(input =>
    Number.isFinite(input?.delta) && input.delta > 0 && Number.isFinite(input.ms) &&
    input.ms >= rows[0].ms && input.ms <= rows.at(-1).ms) &&
    rows.some((row, i) => i && row.ms >= trace.inputs[0].ms && moved(o.observations[i-1], o.observations[i]));
}

export function finishOwnership(trace) {
  const ownership = trace.ownership;
  ownership.verdict = supported(trace) ? 'supported' : 'unverified';
  if (ownership.verdict !== 'supported') ownership.reason ??= 'unconfirmed-travel';
  return ownership;
}

export function unverifiedTarget(trace) {
  return trace?.ownership?.verdict !== 'supported' || !supported(trace);
}
