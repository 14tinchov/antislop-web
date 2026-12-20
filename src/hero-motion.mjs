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
        const role = directText ? 'text' : 'visual';
        if (!directText && !graphic && !substantial && !effect) continue;
        if (counts[role] >= limits[role]) continue;
        const id = nextId++;
        ids.set(element, id);
        targets.set(id, { element, role, graphic });
        counts[role]++;
      }
    }

    function snapshot() {
      discover();
      const measured = [];
      for (const [id, { element, role, graphic }] of targets) {
        if (!element.isConnected) continue;
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        measured.push({
          id, role, graphic, box: boxOf(rect),
          opacity: round(Number(style.opacity)),
          visible: style.visibility === 'visible' && style.display !== 'none',
          ...(checkExposure && { exposed: element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
            element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) }),
          clip: clipOf(style),
          overflow: [style.overflowX, style.overflowY].map(value =>
            ['hidden', 'clip', 'scroll', 'auto'].includes(value)),
          transform: matrixOf(style.transform)
        });
      }
      return { ms: round(performance.now()), x: round(scrollX), y: round(scrollY),
        viewport: [innerWidth, innerHeight], targets: measured };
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
      value: { opening, snapshot }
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
