export async function baselineRoot(page, x, y) {
  return page.evaluateHandle(({ x, y }) => {
    const doc = document.scrollingElement ?? document.documentElement;
    const viewportBody = getComputedStyle(document.documentElement).overflow === 'visible';
    let fixedRoot, layer;
    for (const hit of document.elementsFromPoint(x, y)) {
      if (hit.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) continue;
      let nested, fixed;
      for (let el = hit; el && el !== doc; el = el.parentElement) {
        if (viewportBody && el === document.body) break;
        const style = getComputedStyle(el);
        if (!nested && /^(auto|scroll)$/.test(style.overflowY) && el.scrollHeight > el.clientHeight + innerHeight * .25)
          nested = el;
        if (style.position === 'fixed') { fixed = el; break; }
      }
      if (fixed) {
        if (nested) { fixedRoot = nested; layer = fixed; }
        continue;
      }
      if (nested) return nested;
      if (!fixedRoot) return doc;
    }
    if (!fixedRoot) return doc;
    const surface = fixedRoot.getBoundingClientRect();
    const overlaps = box => box.right > surface.left && box.left < surface.right;
    function contentBounds(node) {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    }
    function underneath(el, box) {
      const x = (Math.max(box.left, surface.left) + Math.min(box.right, surface.right)) / 2;
      const y = (Math.max(box.top, surface.top) + Math.min(box.bottom, surface.bottom)) / 2;
      const stack = document.elementsFromPoint(x, y);
      const panel = stack.indexOf(fixedRoot);
      return panel >= 0 && stack.indexOf(el) > panel;
    }
    function behindPanel(el, box) {
      if (!overlaps(box) || box.top >= surface.bottom || box.bottom <= surface.top) return false;
      if (box.left >= surface.left && box.right <= surface.right && box.bottom < innerHeight) return false;
      return underneath(el, box);
    }
    function inlineBehind(child) {
      if (getComputedStyle(child).display !== 'inline') return false;
      const box = child.getBoundingClientRect();
      return !overlaps(box) || underneath(child, box);
    }
    function continuesBehind(el, paddingEdge = 0, bottom = 0) {
      if (el.nodeType === Node.TEXT_NODE && el.data.trim()) {
        const box = contentBounds(el);
        return overlaps(box) && (box.bottom > innerHeight ||
          paddingEdge > innerHeight && behindPanel(el.parentElement, box));
      }
      if (el.nodeType !== Node.ELEMENT_NODE || el === layer) return false;
      const style = getComputedStyle(el);
      if (el.contains(layer)) {
        if (parseFloat(style.paddingBottom) > 0) paddingEdge = Math.max(paddingEdge, el.getBoundingClientRect().bottom);
      } else {
        if (style.position === 'fixed' || style.display === 'none') return false;
        if (style.position === 'absolute') paddingEdge = 0;
        const box = el.getBoundingClientRect();
        if (paddingEdge > innerHeight && behindPanel(el, box)) {
          if (box.bottom >= innerHeight && [...el.children].every(inlineBehind)) return true;
          if (!el.childElementCount && overlaps(contentBounds(el))) return true;
        }
        const overflow = style.overflowY === 'visible' ? Math.max(0, el.scrollHeight - el.clientHeight) : 0;
        bottom = Math.max(bottom, box.bottom + overflow);
        if (!el.childElementCount || style.overflowY !== 'visible')
          return overlaps(box) && bottom > innerHeight;
      }
      return [...el.childNodes].some(child => continuesBehind(child, paddingEdge, bottom));
    }
    return continuesBehind(document.body) ? doc : fixedRoot;
  }, { x, y });
}
