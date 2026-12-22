export function inspectScene() {
  const doc = document.scrollingElement ?? document.documentElement;
  const secondary = 'aside,dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
  const visible = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const box = ({ left, top, right, bottom }) => ({ left, top, right, bottom });
  const rect = el => box(el.getBoundingClientRect());
  const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const viewportStyle = getComputedStyle(document.documentElement).overflow === 'visible'
    ? getComputedStyle(document.body) : getComputedStyle(document.documentElement);

  function surfaces() {
    const bodyScrollsViewport = getComputedStyle(document.documentElement).overflow === 'visible';
    return [doc, ...[...document.querySelectorAll('body,body *')].filter(el =>
      el !== doc && !(bodyScrollsViewport && el === document.body) &&
      el.clientHeight > 0 && el.scrollHeight > el.clientHeight &&
      /^(auto|scroll)$/.test(getComputedStyle(el).overflowY))];
  }
  const roots = surfaces();
  const index = new Map(roots.map((root, i) => [root, i]));
  function owner(el) {
    for (; el; el = el.parentElement) if (index.has(el)) return index.get(el);
    return 0;
  }
  const secondaryRoot = el => !!el.closest(secondary) || !visible(el);
  function fixedToViewport(el) {
    for (; el && el !== doc; el = el.parentElement) {
      if (getComputedStyle(el).position === 'fixed') return true;
    }
    return false;
  }
  const fixed = roots.map(fixedToViewport);
  const candidates = roots.map((el, i) => ({
    box: i ? rect(el) : viewport, max: el.scrollHeight - el.clientHeight,
    ...(!i && { flow: rect(document.body) }),
    parent: i ? owner(el.parentElement) : null,
    secondary: i > 0 && secondaryRoot(el),
    locked: i === 0 && ['hidden', 'clip'].includes(viewportStyle.overflowY),
    fragments: [],
  }));
  const nodes = roots.map(() => []);

  function lastLine(node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].findLast(r => r.height > 0 && r.width > 0);
  }
  function flow(el, root) {
    let block;
    const pads = [];
    for (; el && el !== root; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (['fixed', 'absolute', 'sticky'].includes(style.position)) return;
      if (['inline', 'contents'].includes(style.display) || style.float !== 'none') continue;
      if (el !== document.body && (!block || block.matches('h1,h2,h3,h4,h5,h6') && el.matches('section,article')))
        block = el;
      if (parseFloat(style.paddingBottom) > 0) pads.push(el);
    }
    return { block, pads };
  }
  function blockBox(el) {
    const style = getComputedStyle(el);
    return { ...rect(el), padding: parseFloat(style.paddingBottom), border: parseFloat(style.borderBottomWidth) };
  }
  function layerAt(el, line, i) {
    const surface = candidates[i].box;
    const left = Math.max(0, line.left, surface.left), right = Math.min(innerWidth, line.right, surface.right);
    const top = Math.max(0, line.top, surface.top), bottom = Math.min(innerHeight, line.bottom, surface.bottom);
    if (left >= right || top >= bottom) return;
    const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
    const layer = stack.indexOf(roots[i]);
    if (layer >= 0 && stack.includes(el)) return stack.indexOf(el) > layer ? 'behind' : 'front';
  }
  function* fragments() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!node.data.trim() || el.closest(`${secondary},script,style,noscript`)) continue;
      const i = owner(el), line = lastLine(node);
      if (!line || candidates[i].secondary) continue;
      const region = flow(el, roots[i]);
      if (region) yield { i, node, el, line, ...region };
    }
  }
  for (const { i, node, el, line, block, pads } of fragments()) {
    nodes[i].push({ node, el, text: node.data, block, pads, visible: visible(el) });
    candidates[i].fragments.push({
      line: box(line), block: block ? blockBox(block) : null, pads: pads.map(blockBox),
      layers: i ? [] : roots.map((_, j) => j ? layerAt(el, line, j) ?? null : null),
    });
  }

  function stableScene() {
    const current = surfaces();
    if (current.length !== roots.length || current.some((r, i) => r !== roots[i])) return false;
    for (const [i, root] of roots.entries()) {
      const candidate = candidates[i];
      if (root.scrollHeight - root.clientHeight !== candidate.max) return false;
      if (i && (secondaryRoot(root) !== candidate.secondary || owner(root.parentElement) !== candidate.parent)) return false;
      if (i) {
        const bounds = rect(root);
        if (fixed[i] !== fixedToViewport(root)) return false;
        if (!fixed[i]) {
          bounds.top += doc.scrollTop;
          bounds.bottom += doc.scrollTop;
        }
        if (Object.keys(bounds).some(key => bounds[key] !== candidate.box[key])) return false;
      }
    }
    const counts = roots.map(() => 0);
    for (const { i, node, el, line, block, pads } of fragments()) {
      const id = counts[i]++;
      const initial = nodes[i][id], fragment = candidates[i].fragments[id];
      if (initial?.node !== node || initial.el !== el || initial.text !== node.data || initial.visible !== visible(el) ||
          initial.block !== block || initial.pads.length !== pads.length || pads.some((p, j) => p !== initial.pads[j])) return false;
      const y = roots[i].scrollTop;
      if (line.left !== fragment.line.left || line.right !== fragment.line.right ||
          line.top + y !== fragment.line.top || line.bottom + y !== fragment.line.bottom) return false;
      if (!i && !y && fragment.layers.some((layer, j) => j && layer !== (layerAt(el, line, j) ?? null))) return false;
    }
    return counts.every((n, i) => n === nodes[i].length);
  }

  function watch({ selected, terminal }) {
    const root = roots[selected];
    const { node, el, block, pads } = nodes[selected][terminal];
    function transparentContainer(layer, style) {
      if (!layer.childElementCount || layer.matches('svg,canvas,video,iframe,object')) return false;
      if (style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backgroundImage !== 'none' ||
          style.boxShadow !== 'none' || style.outlineStyle !== 'none' || style.backdropFilter !== 'none' ||
          style.filter !== 'none' || style.borderImageSource !== 'none') return false;
      if (['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style[`border${side}Width`]))) return false;
      if (['::before', '::after'].some(pseudo => getComputedStyle(layer, pseudo).content !== 'none')) return false;
      return ![...layer.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.data.trim());
    }
    function nonInteractivePaint() {
      const boxes = [];
      for (const layer of document.querySelectorAll('body *')) {
        const style = getComputedStyle(layer);
        if (style.pointerEvents !== 'none' || layer.contains(el) || !visible(layer)) continue;
        if (transparentContainer(layer, style)) continue;
        boxes.push(rect(layer));
      }
      return (x, y) => boxes.some(b => x >= b.left && x < b.right && y >= b.top && y < b.bottom);
    }
    function lineVisibility(line, obscured) {
      const port = candidates[selected].box;
      const top = Math.max(port.top, line.top, 0), bottom = Math.min(port.bottom, line.bottom, innerHeight);
      if (bottom <= top) return 'outside';
      const left = Math.max(port.left, line.left, 0), right = Math.min(port.right, line.right, innerWidth);
      let cover;
      for (const fraction of [.5, .9, .1, .99, .01]) {
        const x = left + (right - left) * fraction, y = (top + bottom) / 2;
        if (obscured(x, y)) {
          cover = 'covered';
          continue;
        }
        const hit = document.elementFromPoint(x, y);
        if (hit === el) return 'visible';
        const other = owner(hit);
        const panel = hit?.closest(secondary) ?? (other && other !== selected ? roots[other] : null);
        const bounds = panel && rect(panel);
        const side = bounds && fixedToViewport(panel) && bounds.bottom >= port.bottom &&
          (bounds.left > port.left || bounds.right < port.right);
        const obstruction = side ? 'panel' : hit && rect(hit).top <= port.top ? 'top' : 'covered';
        cover = !cover || cover === obstruction ? obstruction : 'covered';
      }
      return cover;
    }
    function exposed(target, bottom, obscured) {
      const y = bottom - 1;
      if (y < 0 || y >= innerHeight) return false;
      const bounds = rect(target);
      const left = Math.max(0, bounds.left), right = Math.min(innerWidth, bounds.right);
      for (const fraction of [.5, .9, .1, .99, .01]) {
        const x = left + (right - left) * fraction;
        if (obscured(x, y)) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && target.contains(hit) && owner(hit) === selected && !hit.closest(secondary) && flow(hit, target)) return true;
      }
      return false;
    }
    return () => {
      const y = root.scrollTop, max = root.scrollHeight - root.clientHeight;
      if (!visible(el) || !stableScene()) return { connected: false };
      const line = lastLine(node);
      const blockBottom = block ? rect(block).bottom : -Infinity;
      const content = Math.max(line.bottom, blockBottom);
      const padded = pads.reduce((last, p) => !last || rect(p).bottom > rect(last).bottom ? p : last, null);
      const edge = padded ? Math.max(content, rect(padded).bottom) : content;
      const obscured = nonInteractivePaint();
      const observation = { selected, terminal, connected: true, y, max, tops: [line.top], content, edge,
        lineVisibility: lineVisibility(line, obscured),
        mixed: roots.some(other => other !== root && other.scrollTop !== 0) };
      if (y === max) {
        const target = blockBottom >= line.bottom ? block : el;
        observation.exposed = exposed(edge > content ? padded : target, edge, obscured);
        if (edge > content && content > 0) observation.exposed &&= exposed(target, content, obscured);
      }
      return observation;
    };
  }
  return { candidates, roots, watch };
}
