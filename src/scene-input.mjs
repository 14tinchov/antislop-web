export const stalledInput = 'Native input could not advance the scroll surface. Check for an overlay or a handler blocking scrolling.';
export const targetSelection = 'flow-v11';
export const uncertainTarget = 'Could not verify that native input advanced the intended content.';

function legacyDocumentMoved(first, last) {
  const travel = last.y - first.y;
  if (first.root !== 'document' || !(travel > 0) || !first.viewport) return false;
  if (!Array.isArray(first.regions) || !Array.isArray(last.regions)) return false;
  const [width, height] = first.viewport;
  if (Array.isArray(first.rows) && first.rows.some(row => {
    if (row?.position !== 'fixed' || !Array.isArray(row.box)) return false;
    const [left, top, w, h] = row.box;
    return left <= width / 2 && left + w >= width / 2 && top <= height / 2 && top + h >= height / 2;
  })) return false;
  const central = first.regions.filter(region => {
    if (!Array.isArray(region?.box)) return false;
    const [left, top, w, h] = region.box;
    return left <= width / 2 && left + w >= width / 2 && top + h >= height / 2;
  });
  if (!central.some(({ box }) => box[1] + box[3] > height)) return false;
  return central.every(region => {
    if (!Number.isInteger(region.id)) return false;
    const end = last.regions.find(other => other?.id === region.id);
    if (!Array.isArray(end?.box)) return false;
    return Math.abs(region.box[1] - end.box[1] - travel) <= 2;
  });
}

export function unverifiedTarget(trace) {
  const samples = trace.frames ?? trace.samples;
  const first = samples?.[0], last = samples?.at(-1);
  if (trace.targetSelection === undefined) return first?.root === 'nested';
  if (!first || !last) return true;
  if (trace.termination === 'footer-observed' && trace.coverage?.coordinate === 'visual-regions')
    return !['flow-v9', 'flow-v10', targetSelection].includes(trace.targetSelection);
  if (trace.targetSelection === 'flow-v9') return !legacyDocumentMoved(first, last);
  if (trace.targetSelection === 'flow-v10' && first.root !== 'document') return true;
  const proof = trace.ownership;
  const travel = last.y - first.y;
  const inputs = trace.frames ?? trace.inputs;
  return !['flow-v10', targetSelection].includes(trace.targetSelection) || proof?.state !== 'supported' ||
    proof.root !== first.root || !(travel > 0) || !(Math.abs(proof.contentShift - travel) <= 2) ||
    !Array.isArray(inputs) || !inputs.some(row => (row?.input ?? row?.delta) > 0);
}

function watchContent({ root, witness }) {
  const doc = document.scrollingElement ?? document.documentElement;
  const nested = root !== doc;
  const container = nested ? root : document.body;
  const anchors = [];
  function* renderedChildren(parent) {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.ELEMENT_NODE && getComputedStyle(node).display === 'contents')
        yield* renderedChildren(node);
      else yield node;
    }
  }
  for (const node of witness ? [witness] : renderedChildren(container)) {
    let anchor = node;
    if (node.nodeType === Node.TEXT_NODE && node.data.trim()) {
      anchor = document.createRange();
      anchor.selectNodeContents(node);
    } else if (node.nodeType !== Node.ELEMENT_NODE ||
      ['fixed', 'sticky'].includes(getComputedStyle(node).position)) continue;
    const box = anchor.getBoundingClientRect();
    if (box.width && box.height) anchors.push({ node, anchor, top: box.top });
    if (anchors.length === 12) break;
  }
  const start = root.scrollTop, pageStart = doc.scrollTop;
  let state = 'pending', input = false;
  const markInput = event => { if (event.isTrusted) input = true; };
  for (const type of ['wheel', 'touchmove'])
    window.addEventListener(type, markInput, { capture: true, passive: true });
  document.addEventListener('scroll', event => {
    if (state === 'contradicted') return;
    if (nested && doc.scrollTop !== pageStart) state = 'contradicted';
    else if (event.target === (nested ? root : document) && root.scrollTop > start)
      state = input ? 'supported' : 'contradicted';
  }, true);
  const observer = new MutationObserver(records => {
    if (records.some(record => [...record.removedNodes].some(node => node.contains(root)))) state = 'contradicted';
  });
  observer.observe(document, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    const travel = root.scrollTop - start;
    if (!root.isConnected || (nested && doc.scrollTop !== pageStart)) return { state: 'contradicted' };
    if (state !== 'supported') return { state };
    for (const { node, anchor, top } of anchors) {
      if (!container.contains(node)) continue;
      const contentShift = top - anchor.getBoundingClientRect().top;
      if (travel > 0 && contentShift > 0 && Math.abs(contentShift - travel) <= 2)
        return { state: 'supported', root: nested ? 'nested' : 'document', contentShift };
    }
    return { state: 'pending' };
  };
}

export async function sceneTarget(page, x, y) {
  const selection = await page.evaluateHandle(({ x, y }) => {
    const doc = document.scrollingElement ?? document.documentElement;
    const viewportBody = getComputedStyle(document.documentElement).overflow === 'visible';
    let fixedRoot, layer;
    for (const hit of document.elementsFromPoint(x, y)) {
      if (hit.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) continue;
      let nested, fixed, scrollable;
      for (let el = hit; el && el !== doc; el = el.parentElement) {
        if (viewportBody && el === document.body) break;
        const style = getComputedStyle(el);
        if (/^(auto|scroll)$/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
          scrollable ??= el;
          if (el.scrollHeight > el.clientHeight + innerHeight * .25) nested ??= el;
        }
        if (style.position === 'fixed') { fixed = el; break; }
      }
      if (fixed) {
        nested ??= scrollable;
        if (nested) { fixedRoot = nested; layer = fixed; }
        continue;
      }
      if (nested) return { root: nested };
      if (!fixedRoot) return { root: doc };
    }
    if (!fixedRoot) return { root: doc };
    const surface = fixedRoot.getBoundingClientRect();
    const range = document.createRange();
    const coversOpening = box => box && box.left <= x && x < box.right && box.top <= y && y < box.bottom;
    function intersect(a, b) {
      const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
      const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom);
      if (left < right && top < bottom) return { left, right, top, bottom };
    }
    function paintOrder(el, box) {
      const stack = document.elementsFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      const panel = stack.indexOf(fixedRoot), content = stack.indexOf(el);
      if (panel < 0 || content < 0) return 'unknown';
      return content > panel ? 'behind' : 'ahead';
    }
    function* fragments(el, clip, flow, padding = 0, trailing = true) {
      const style = getComputedStyle(el);
      if (style.position === 'fixed' || style.position === 'absolute' || style.display === 'none' || style.opacity === '0' ||
          style.contentVisibility === 'hidden') return;
      const box = el.getBoundingClientRect();
      if (!(viewportBody && el === document.body) && style.display !== 'inline') {
        clip = intersect(clip, {
          left: style.overflowX === 'visible' ? clip.left : box.left + el.clientLeft,
          right: style.overflowX === 'visible' ? clip.right : box.left + el.clientLeft + el.clientWidth,
          top: style.overflowY === 'visible' ? clip.top : box.top + el.clientTop,
          bottom: style.overflowY === 'visible' ? clip.bottom : box.top + el.clientTop + el.clientHeight,
        });
        if (!clip) return;
      }
      if (parseFloat(style.paddingBottom) > 0) padding = Math.max(padding, Math.min(box.bottom, clip.bottom));
      if (style.display !== 'inline' && style.display !== 'contents' && !el.contains(layer)) {
        const bounds = intersect(box, clip);
        const frame = coversOpening(bounds) ? { el, bounds } : flow?.frame;
        flow = { el, box: bounds, frame, end: Math.max(flow?.end ?? 0, Math.min(box.bottom, clip.bottom)) };
      }
      if (!trailing && !flow?.frame) padding = 0;
      let inline = true, rendered = false;
      for (let child = el.lastElementChild; child; child = child.previousElementSibling) {
        const childInline = getComputedStyle(child).display === 'inline';
        const inherits = !rendered || (inline && childInline);
        for (const part of fragments(child, clip, inherits ? flow : undefined, padding, inherits)) {
          inline &&= childInline;
          rendered = true;
          yield part;
        }
      }
      function* observe(rects, witness) {
        if (style.visibility !== 'visible') return;
        for (const rect of rects) {
          const fragment = intersect(rect, clip);
          if (!fragment) continue;
          const section = inline ? flow?.box : undefined;
          const overlap = intersect(fragment, surface);
          const frame = inline && flow?.frame;
          const frameOverlap = frame && intersect(frame.bounds, surface);
          const paint = overlap ? paintOrder(el, overlap) : frameOverlap && paintOrder(frame.el, frameOverlap);
          yield { fragment, section, paint, end: inline ? flow?.end : undefined, padding, witness };
        }
      }
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
        range.selectNodeContents(node);
        for (const part of observe(range.getClientRects(), node)) {
          rendered = true;
          yield part;
        }
      }
      const paintedBlock = inline && flow?.el === el &&
        (style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)') &&
        (box.bottom > innerHeight || box.top <= y && y < box.bottom);
      if (paintedBlock || el.matches('img,video,canvas,svg,iframe'))
        yield* observe([box], el);
    }
    function continuation({ fragment, section, paint, end, padding }) {
      const lane = section || fragment;
      if (lane.right <= surface.left || lane.left >= surface.right || paint === 'ahead') return 'shell';
      if (fragment.top >= innerHeight) return 'page';
      if (!paint) return 'shell';
      const exposed = lane.left < surface.left || lane.right > surface.right;
      if (fragment.bottom > innerHeight || end > innerHeight || padding > innerHeight && (exposed || end >= innerHeight))
        return paint === 'behind' ? 'page' : 'unknown';
      return 'shell';
    }
    let unresolved = false;
    for (const observation of fragments(document.body, { left: 0, right: innerWidth, top: 0, bottom: Infinity })) {
      const ownership = continuation(observation);
      if (ownership === 'page') return { root: doc, witness: observation.witness };
      if (ownership === 'unknown') unresolved = true;
    }
    if (unresolved) return null;
    const body = getComputedStyle(document.body);
    const spacing = ['marginTop', 'marginBottom', 'paddingTop', 'paddingBottom']
      .reduce((sum, edge) => sum + parseFloat(body[edge]), 0);
    const documentRange = doc.scrollHeight - doc.clientHeight;
    return coversOpening(surface) && documentRange <= Math.round(spacing) ? { root: fixedRoot } : null;
  }, { x, y });

  if (await selection.evaluate(value => value === null)) return null;
  const root = await selection.getProperty('root');
  const witness = await selection.evaluateHandle(watchContent);
  let index = 0;
  async function point(distance = 0, retry = false) {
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
  return { root, point, evidence: () => witness.evaluate(read => read()) };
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
