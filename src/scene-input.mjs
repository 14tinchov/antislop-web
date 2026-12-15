export const stalledInput = 'Native input could not advance the scroll surface. Check for an overlay or a handler blocking scrolling.';

export async function sceneTarget(page, x, y) {
  const root = await page.evaluateHandle(({ x, y }) => {
    const doc = document.scrollingElement ?? document.documentElement;
    const html = getComputedStyle(document.documentElement);
    const viewport = html.overflow === 'visible' ? getComputedStyle(document.body) : html;
    const documentScrolls = !['hidden', 'clip'].includes(viewport.overflowY) && doc.scrollHeight > doc.clientHeight;
    let fixedRoot;
    for (const hit of document.elementsFromPoint(x, y)) {
      if (hit.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) continue;
      let nested, fixed = false;
      for (let el = hit; el && el !== doc; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (!nested && /^(auto|scroll)$/.test(style.overflowY) && el.scrollHeight > el.clientHeight + innerHeight * .25)
          nested = el;
        if (style.position === 'fixed') { fixed = true; break; }
      }
      if (fixed) {
        if (nested) fixedRoot = nested;
        continue;
      }
      if (nested) return nested;
      if (documentScrolls && !fixedRoot) return doc;
    }
    if (!fixedRoot || !documentScrolls) return fixedRoot ?? doc;
    const box = fixedRoot.getBoundingClientRect();
    const spansPage = box.left <= 0 && box.right >= doc.clientWidth && box.bottom >= doc.clientHeight;
    const body = getComputedStyle(document.body);
    const contentHeight = document.body.scrollHeight - parseFloat(body.paddingTop) - parseFloat(body.paddingBottom);
    return spansPage && contentHeight <= doc.clientHeight ? fixedRoot : doc;
  }, { x, y });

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
  return { root, point };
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
