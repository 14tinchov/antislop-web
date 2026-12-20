export const openingCadence = { earlyMs: 65, lateMs: 200, switchMs: 1200, windowMs: 4000 };
export const mobileJitterMs = 90;
export const openingOffsets = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, openingCadence.windowMs];

export async function installHeroMotion(page, checkExposure = false) {
  await page.addInitScript(({ earlyMs, lateMs, switchMs, windowMs, checkExposure }) => {
    if (window !== window.top) return;
    const opening = [];
    const targets = new Map();
    const ids = new WeakMap();
    const limits = { text: 96, visual: 48 };
    const counts = { text: 0, visual: 0 };
    let nextId = 1;

    const round = value => Math.round(value * 100) / 100;
    const boxOf = rect => [rect.x, rect.y, rect.width, rect.height].map(round);

    function clipOf(style) {
      const value = style.clipPath !== 'none' ? style.clipPath : style.clip;
      if (!value || value === 'none' || value === 'auto') return null;
      const kind = value.match(/^(inset|polygon|circle|ellipse|rect|xywh|path|shape)\(/)?.[1];
      if (!kind) return { kind: 'reference', values: [] };
      return {
        kind,
        ...(kind === 'inset' && { simpleInset: /^inset\(-?[\d.]+(?:px|%)(?:\s+-?[\d.]+(?:px|%)){0,3}\)$/.test(value) }),
        values: [...value.matchAll(/(-?(?:\d*\.)?\d+)(%|px|deg)?/g)]
          .slice(0, 64).map(match => [round(Number(match[1])), match[2] ?? ''])
      };
    }

    function matrixOf(transform) {
      if (transform === 'none') return null;
      const matrix = new DOMMatrixReadOnly(transform);
      return Array.from(matrix.toFloat64Array(), round);
    }

    function discover() {
      if (!document.body) return;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      for (let element = walker.currentNode, visited = 0;
        element && visited < 2000; element = walker.nextNode(), visited++) {
        if (ids.has(element)) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 ||
          rect.right < -innerWidth || rect.left > innerWidth * 2 ||
          rect.bottom < -innerHeight || rect.top > innerHeight * 1.5) continue;
        const directText = Array.from(element.childNodes).some(node =>
          node.nodeType === Node.TEXT_NODE && /\S/.test(node.nodeValue));
        const style = getComputedStyle(element);
        const graphic = element.matches('svg, canvas, img, video, picture, object, iframe');
        const substantial = rect.width >= innerWidth * .12 && rect.height >= innerHeight * .08;
        const effect = style.clipPath !== 'none' || style.clip !== 'auto' ||
          style.transform !== 'none' || style.animationName !== 'none' ||
          style.opacity !== '1' || style.overflowX !== 'visible' || style.overflowY !== 'visible';
        const heading = checkExposure && element.matches('h1,h2,h3,h4,h5,h6,[role="heading"]') && /\S/.test(element.textContent);
        const role = directText || heading ? 'text' : 'visual';
        if (!directText && !graphic && !substantial && !effect) continue;
        if (counts[role] >= limits[role]) continue;
        const id = nextId++;
        ids.set(element, id);
        targets.set(id, { element, role, graphic, heading });
        counts[role]++;
      }
    }

    const hitTesting = checkExposure ? new CSSStyleSheet() : null;
    hitTesting?.replaceSync('@layer { *, ::before, ::after { pointer-events: auto !important } }');

    function textRects(element, heading) {
      const range = document.createRange();
      const rects = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((!heading && node.parentElement !== element) || !/\S/.test(node.nodeValue)) continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width && rect.height && rect.right > 0 && rect.bottom > 0 &&
            rect.left < innerWidth && rect.top < innerHeight) rects.push({ rect, owner: node.parentElement });
        }
      }
      return rects;
    }

    function exposed(element, rect, role) {
      const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
      const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
      const hit = document.elementFromPoint(x, y);
      if (hit !== element) return role !== 'text' && element.contains(hit);
      // A pseudo-element hit resolves to its host, even when it covers the host's own text.
      return !['::before', '::after'].some(pseudo => {
        const style = getComputedStyle(element, pseudo);
        return style.content !== 'none' && ['absolute', 'fixed'].includes(style.position);
      });
    }

    function unresolvedCover() {
      for (const animation of document.getAnimations()) {
        if (animation.playState !== 'running' && !animation.pending) continue;
        const effect = animation.effect;
        if (!effect || effect.pseudoElement || !ids.has(effect.target) || effect.target === document.body) return true;
        if (effect.getKeyframes().some(frame => Object.keys(frame).some(key =>
          !['offset', 'computedOffset', 'easing', 'composite', 'opacity'].includes(key)))) return true;
      }
      const elements = document.getElementsByTagName('*');
      if (elements.length > 2000) return true;
      for (const element of elements) {
        if (getComputedStyle(element).pointerEvents === 'none') {
          const rect = element.getBoundingClientRect();
          if (rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight) return true;
        }
        for (const pseudo of ['::before', '::after']) {
          const style = getComputedStyle(element, pseudo);
          if (style.content !== 'none' && style.pointerEvents === 'none') return true;
        }
      }
      return false;
    }

    function targetSelector(id) {
      let element = targets.get(id)?.element;
      if (!element?.isConnected) return null;
      const path = [];
      while (element.parentElement) {
        const index = Array.prototype.indexOf.call(element.parentElement.children, element);
        path.unshift(`:nth-child(${index + 1})`);
        element = element.parentElement;
      }
      return `:root > ${path.join(' > ')}`;
    }

    function measure() {
      const measured = [];
      for (const [id, { element, role, graphic, heading }] of targets) {
        if (!element.isConnected) continue;
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const paint = checkExposure && role === 'text' ? textRects(element, heading) : [{ rect, owner: element }];
        const transparent = checkExposure && !element.checkVisibility({ checkOpacity: true });
        measured.push({
          id, role, graphic, box: boxOf(rect),
          opacity: round(Number(style.opacity)),
          visible: style.visibility === 'visible' && style.display !== 'none',
          ...(checkExposure && {
            transparent,
            exposed: !transparent && paint.length > 0 && paint.every(part => exposed(part.owner, part.rect, role)),
            paintBoxes: paint.map(part => boxOf(part.rect)),
          }),
          clip: clipOf(style),
          overflow: [style.overflowX, style.overflowY].map(value =>
            ['hidden', 'clip', 'scroll', 'auto'].includes(value)),
          transform: matrixOf(style.transform)
        });
      }
      return { ms: round(performance.now()), x: round(scrollX), y: round(scrollY),
        viewport: [innerWidth, innerHeight], targets: measured };
    }

    function snapshot() {
      discover();
      if (!hitTesting) return measure();
      document.adoptedStyleSheets.push(hitTesting);
      try {
        return unresolvedCover() ? { ...measure(), ambiguousPaint: true } : measure();
      } finally {
        document.adoptedStyleSheets.pop();
      }
    }

    const firstFrame = performance.now();
    let last = -Infinity;
    function record(now) {
      const elapsed = now - firstFrame;
      if (now - last >= (elapsed < switchMs ? earlyMs : lateMs)) {
        opening.push(snapshot());
        last = now;
      }
      if (elapsed < windowMs && opening.length < 34) requestAnimationFrame(record);
    }
    requestAnimationFrame(record);
    Object.defineProperty(window, '__extractorHeroMotion', {
      value: { opening, snapshot, ...(checkExposure && { targetSelector }) }
    });
  }, { ...openingCadence, checkExposure });
}

export async function readHeroMotion(page) {
  return page.evaluate(() => window.__extractorHeroMotion?.opening ?? []);
}

export async function sampleHeroScroll(page) {
  return page.evaluate(async () => {
    const motion = window.__extractorHeroMotion;
    if (!motion) return [];
    const origin = [scrollX, scrollY];
    const height = innerHeight;
    const max = Math.max(0, document.documentElement.scrollHeight - height);
    if (!max) return [];
    const scroll = [];
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    try {
      for (const fraction of [0, .12, .25, .45, .7, .95, .45, 0]) {
        scrollTo({ left: origin[0], top: Math.min(max, Math.round(height * fraction)), behavior: 'instant' });
        await wait(65);
        scroll.push(motion.snapshot());
        if (fraction === .45 || fraction === .95) {
          await wait(180);
          scroll.push(motion.snapshot());
        }
      }
    } finally {
      scrollTo({ left: origin[0], top: origin[1], behavior: 'instant' });
    }
    return scroll;
  });
}
