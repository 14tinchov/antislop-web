export const stalledInput = 'Native input could not advance the scroll surface. Check for an overlay or a handler blocking scrolling.';
export const targetSelection = 'flow-v10';
export const uncertainTarget = 'Could not verify that native input advanced the intended content.';

function legacyDocumentMoved(first, last) {
  const travel = last.y - first.y;
  if (first.root !== 'document' || !(travel > 0) || !first.viewport) return false;
  if (!Array.isArray(first.regions) || !Array.isArray(last.regions)) return false;
  const center = first.viewport[0] / 2;
  const continuing = first.regions.filter(region => {
    if (!Array.isArray(region?.box)) return false;
    const [left, top, width, height] = region.box;
    return left <= center && left + width >= center && top + height > first.viewport[1];
  });
  return continuing.length > 0 && continuing.every(region => {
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
    return !['flow-v9', targetSelection].includes(trace.targetSelection);
  if (trace.targetSelection === 'flow-v9') return !legacyDocumentMoved(first, last);
  const proof = trace.ownership;
  const travel = last.y - first.y;
  const inputs = trace.frames ?? trace.inputs;
  return trace.targetSelection !== targetSelection || proof?.state !== 'supported' ||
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
    function* fragments(el, clip, flow, padding = 0) {
      const style = getComputedStyle(el);
      if (style.position === 'fixed' || style.display === 'none' || style.opacity === '0' ||
          style.contentVisibility === 'hidden') return;
      const box = el.getBoundingClientRect();
      if (style.position === 'absolute') { flow = undefined; padding = 0; }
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
        const frame = bounds && bounds.left <= x && x < bounds.right && bounds.top <= y && y < bounds.bottom
          ? { el, bounds } : flow?.frame;
        flow = { el, box: bounds, frame, end: Math.max(flow?.end ?? 0, Math.min(box.bottom, clip.bottom)) };
      }
      const children = [...el.childNodes].filter(child => {
        if (child.nodeType === Node.TEXT_NODE) return child.data.trim();
        if (child.nodeType !== Node.ELEMENT_NODE) return false;
        const css = getComputedStyle(child);
        return css.display !== 'none' && css.position !== 'fixed';
      });
      const inline = children.every(child => child.nodeType === Node.TEXT_NODE || getComputedStyle(child).display === 'inline');
      function* observe(rects, witness) {
        if (style.visibility !== 'visible') return;
        for (const rect of rects) {
          const fragment = intersect(rect, clip);
          if (!fragment) continue;
          const section = inline ? flow?.box : undefined;
          const overlap = intersect(fragment, surface);
          const frame = inline && flow?.frame;
          const aligned = frame && intersect({ ...frame.bounds, top: fragment.top, bottom: fragment.bottom }, surface);
          const paint = overlap ? paintOrder(el, overlap) : aligned && paintOrder(frame.el, aligned);
          yield { fragment, section, paint, end: inline ? flow?.end : undefined, padding, witness };
        }
      }
      const paintedBlock = !children.length && flow?.el === el &&
        (style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)') &&
        (box.bottom > innerHeight || box.top <= y && y < box.bottom);
      if (paintedBlock || el.matches('img,video,canvas,svg,iframe'))
        yield* observe([box], el);
      let trailing = true;
      for (const child of children.reverse()) {
        if (child.nodeType === Node.TEXT_NODE) {
          range.selectNodeContents(child);
          yield* observe(range.getClientRects(), child);
        } else {
          const inherits = inline || trailing;
          for (const part of fragments(child, clip, inherits ? flow : undefined, inherits ? padding : 0)) {
            trailing = false;
            yield part;
          }
        }
      }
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
    let target = { root: fixedRoot };
    for (const observation of fragments(document.body, { left: 0, right: innerWidth, top: 0, bottom: Infinity })) {
      const ownership = continuation(observation);
      if (ownership === 'page') return { root: doc, witness: observation.witness };
      if (ownership === 'unknown') target = null;
    }
    return target;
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
