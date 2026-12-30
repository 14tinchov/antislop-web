import { PNG } from 'pngjs';
import { consentPanels, cursorKeywords, menuObservationMs, paintedDisclosure } from './editorial-state.mjs';

export function sceneGeometry(panels = []) {
  const viewport = [innerWidth, innerHeight];
  const visual = visualViewport;
  const [left, top, width, height] = visual
    ? [visual.offsetLeft, visual.offsetTop, visual.width, visual.height] : [0, 0, ...viewport];
  const landmarks = { header: 'banner', main: 'main', nav: 'navigation', aside: 'complementary', footer: 'contentinfo', section: 'region' };
  const roles = new Set([...Object.values(landmarks), 'heading', 'img', 'button', 'link', 'dialog', 'menu', 'menubar', 'list', 'listitem', 'form', 'search']);
  const mediaTags = new Set(['img', 'video', 'svg', 'canvas', 'iframe']);
  const headings = [], media = [], regions = [];
  const roleCounts = {};
  const layout = { fixed: 0, sticky: 0, grid: 0, flex: 0 };
  const clip = rect => {
    const x = Math.max(rect.left, left), y = Math.max(rect.top, top);
    const w = Math.min(rect.right, left + width) - x, h = Math.min(rect.bottom, top + height) - y;
    return w >= 1 && h >= 1 ? [x - left, y - top, w, h].map(Math.round) : null;
  };
  const area = box => box[2] * box[3];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  const scrolling = document.scrollingElement;
  const limited = (items, n) => items.sort((a, b) => b.score - a.score || a.box[1] - b.box[1])
    .slice(0, n).map(({ score, ...item }) => item);
  let scanned = 0, el;
  while ((el = walk.nextNode()) && scanned < 4500) {
    if (panels.some(panel => panel.contains(el))) continue;
    scanned++;
    const box = clip(el.getBoundingClientRect());
    if (!box || area(box) < 9 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const tag = el.localName;
    const explicit = el.getAttribute('role')?.trim().split(/\s+/, 1)[0];
    const nativeHeading = /^h[1-6]$/.test(tag);
    const landmark = Object.hasOwn(landmarks, tag) ? landmarks[tag] : null;
    const implicit = landmark || (nativeHeading ? 'heading' : tag === 'img' ? 'img'
      : tag === 'a' && el.hasAttribute('href') ? 'link' : tag === 'button' ? 'button' : null);
    const role = el.closest('[inert], [aria-hidden="true"]') ? null
      : roles.has(explicit) ? explicit : ['none', 'presentation'].includes(explicit) ? null : implicit;
    const css = getComputedStyle(el);
    if (role) roleCounts[role] = (roleCounts[role] || 0) + 1;
    if (css.position === 'fixed' || css.position === 'sticky') layout[css.position]++;
    if (css.display.includes('grid')) layout.grid++;
    if (css.display.includes('flex')) layout.flex++;
    if (Object.values(landmarks).includes(role) || role === 'dialog' || role === 'menu') {
      regions.push({ role, box, position: ['fixed', 'sticky', 'absolute', 'relative'].includes(css.position) ? css.position : 'static', score: area(box) });
    }
    const fontSize = Math.round(parseFloat(css.fontSize)) || 0;
    const largeText = fontSize >= 28 && [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (role === 'heading' || (largeText && !el.closest('h1,h2,h3,h4,h5,h6,[role="heading"]'))) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const textBox = clip(range.getBoundingClientRect());
      const level = nativeHeading ? Number(tag[1]) : Number(el.getAttribute('aria-level'));
      if (textBox) headings.push({ box: textBox, fontSize, level: Number.isInteger(level) && level > 0 && level <= 9 ? level : null,
        kind: role === 'heading' ? 'semantic' : 'large-text', score: fontSize * Math.sqrt(area(textBox)) });
    }
    const kind = mediaTags.has(tag) ? tag : role === 'img' ? 'image-role' : css.backgroundImage.includes('url(') ? 'background-image' : null;
    if (kind && area(box) >= 400) media.push({ kind, box, score: area(box) });
  }
  const root = getComputedStyle(scrolling ?? document.documentElement);
  const direction = root.direction === 'rtl' ? 'rtl' : 'ltr';
  return {
    viewport: [width, height].map(Math.round), scrollOffset: [scrollX, scrollY].map(Math.round),
    headings: limited(headings, 6), media: limited(media, 6), regions: limited(regions, 6),
    roleCounts, layout: { ...layout, direction, horizontalOverflow: (scrolling?.scrollWidth ?? width) > width + 2 },
    truncated: Boolean(el),
  };
}

export function runtimeMarkers() {
  const globals = [
    ['GSAP', 'gsap'], ['ScrollTrigger', 'ScrollTrigger'], ['Lenis', 'Lenis'], ['Locomotive Scroll', 'LocomotiveScroll'],
    ['Three.js', 'THREE'], ['Lottie', 'lottie'], ['Swiper', 'Swiper'], ['Motion', 'Motion'], ['Webflow', 'Webflow'],
  ];
  const dom = [
    ['Lenis', '.lenis'], ['Locomotive Scroll', '.has-scroll-smooth'], ['AOS', '[data-aos]'],
    ['Swiper', '.swiper-initialized'], ['Lottie', 'lottie-player'], ['Webflow', '[data-wf-site]'],
    ['Framer', '[data-framer-name]'],
  ];
  return [
    ...globals.filter(([, key]) => {
      const value = Object.getOwnPropertyDescriptor(window, key)?.value;
      return value != null && ['function', 'object'].includes(typeof value);
    }).map(([library, marker]) => ({ library, source: 'global', marker })),
    ...dom.filter(([, selector]) => document.querySelector(selector))
      .map(([library, marker]) => ({ library, source: 'dom', marker })),
  ];
}

async function observePaint(page) {
  let session, baseline, timer;
  let changed = false;
  const fail = () => { changed = true; };
  try {
    session = await page.context().newCDPSession(page);
    const firstFrame = new Promise(resolve => {
      session.on('Page.screencastFrame', ({ data, sessionId }) => {
        void session.send('Page.screencastFrameAck', { sessionId }).catch(fail);
        baseline ??= data;
        changed ||= !data || data !== baseline;
        resolve();
      });
    });
    // Let Chromium present the new document before requesting its first frame.
    const arm = async () => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (changed) return;
      await session.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
      await firstFrame;
    };
    await Promise.race([arm(), new Promise((_, reject) => { timer = setTimeout(reject, 1000); })]);
  } catch {
    fail();
  } finally {
    clearTimeout(timer);
  }
  return async () => {
    await session?.send('Page.stopScreencast').catch(fail);
    await session?.detach().catch(fail);
    return !!baseline && !changed;
  };
}

async function scrollProbe(page, viewport, screenshot, kind, send, { recordBefore = false, positioned = false, directWheel = false } = {}) {
  const point = await page.evaluate(fallback => {
    const v = visualViewport;
    return (v ? [v.offsetLeft + v.width / 2, v.offsetTop + v.height / 2] : fallback.map(n => n / 2)).map(Math.floor);
  }, viewport);
  if (kind === 'wheel' && !positioned && !directWheel) await page.mouse.move(...point);
  const beforeScreenshot = recordBefore ? await screenshot(`before-${kind}`) : null;
  const recorder = await page.evaluateHandle(({ point: [x, y], kind }) => {
    const events = [];
    const eventType = kind === 'wheel' ? 'wheel' : 'touchmove';
    const record = event => { if (events.length < 20) events.push(event); };
    window.addEventListener(eventType, record, { capture: true, passive: true });
    const root = document.scrollingElement;
    let nested = document.elementFromPoint(x, y);
    while (nested && (nested === root || nested.scrollHeight <= nested.clientHeight + 1
      || !/^(auto|scroll|overlay)$/.test(getComputedStyle(nested).overflowY))) nested = nested.parentElement;
    const visibleScrollRegion = (() => {
      let examined = 0;
      const scopes = [document];
      for (const scope of scopes) for (const el of scope.querySelectorAll('*')) {
        if (++examined > 5000) return null;
        if (el.shadowRoot) scopes.push(el.shadowRoot);
        if (el === root || el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + 1) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth &&
            /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY) &&
            el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return true;
      }
      return false;
    })();
    const visible = node => node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
    const anchors = Array.from(document.querySelectorAll('main, section, h1, h2, [role="main"], canvas, video'))
      .slice(0,100).filter(node => {
        const r = node.getBoundingClientRect();
        return r.width > 16 && r.height > 16 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && visible(node);
      }).slice(0,8);
    if (!anchors.length) {
      const backdrop = Array.from(document.querySelectorAll('img,[role="img"]')).slice(0,100).find(node => {
        const r = node.getBoundingClientRect();
        return r.left <= 2 && r.right >= innerWidth - 2 &&
          Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= innerHeight / 2 && visible(node);
      });
      if (backdrop) anchors.push(backdrop);
    }
    const surfaceAnchors = new Set();
    for (const rx of [.2,.5,.8]) for (const ry of [.2,.5,.8]) {
      const x = innerWidth*rx, y = innerHeight*ry;
      let node = document.elementFromPoint(x,y);
      while (node?.shadowRoot) {
        const inner = node.shadowRoot.elementFromPoint(x,y);
        if (!inner || node === inner) break;
        node = inner;
      }
      if (node && node !== document.body && node !== document.documentElement) surfaceAnchors.add(node);
    }
    return {
      read() {
        return {
          ms: Math.round(performance.now()), scrollY: Math.round(scrollY), nestedY: nested ? Math.round(nested.scrollTop) : null,
          anchors: anchors.map(el => el.isConnected ? Math.round(el.getBoundingClientRect().top) : null),
          surfaceAnchors: Array.from(surfaceAnchors,el => el.isConnected ? Math.round(el.getBoundingClientRect().top) : null),
        };
      },
      event() {
        return events.length ? {
          trusted: events.every(event => event.isTrusted),
          cancelable: events.some(event => event.cancelable),
          defaultPrevented: events.some(event => event.defaultPrevented),
        } : null;
      },
      context: {
        maxScrollY: Math.max(0, (root?.scrollHeight ?? 0) - (root?.clientHeight ?? 0)),
        nestedMaxScrollY: nested ? nested.scrollHeight - nested.clientHeight : null,
        visibleScrollRegion,
        scrollSnap: [root, nested].some(el => el && getComputedStyle(el).scrollSnapType !== 'none'),
      },
      stop() { window.removeEventListener(eventType, record, true); },
    };
  }, { point, kind });
  try {
    const context = await recorder.evaluate(probe => probe.context);
    const fixedCandidate = context.maxScrollY === 0 && (context.nestedMaxScrollY ?? 0) === 0 &&
      context.visibleScrollRegion === false;
    const stopPaint = fixedCandidate && !directWheel ? await observePaint(page) : null;
    let before, input, paintStable;
    const samples = [];
    try {
      before = await recorder.evaluate(probe => probe.read());
      input = await send(point);
      for (const delay of [45, 105, 350]) {
        await page.waitForTimeout(delay);
        samples.push(await recorder.evaluate(probe => probe.read()));
      }
    } finally {
      paintStable = await stopPaint?.();
    }
    const event = await recorder.evaluate(probe => probe.event());
    return {
      status: 'sampled', input, event, context,
      ...(stopPaint && { paintStable }),
      samples: [before, ...samples].map(({ ms, ...sample }) => ({ ms: ms - before.ms, ...sample })),
      ...(recordBefore && { beforeScreenshot }),
      screenshot: await screenshot(kind),
    };
  } finally {
    await recorder.evaluate(probe => probe.stop()).catch(() => {});
    await recorder.dispose();
  }
}

export function wheelProbe(page, viewport, screenshot, options) {
  return scrollProbe(page, viewport, screenshot, 'wheel', async point => {
    const deltaY = 600;
    if (options?.beforeWheel) await options.beforeWheel();
    options?.budget?.take('forward');
    if (options?.directWheel) {
      const session = await page.context().newCDPSession(page);
      try {
        await session.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: point[0], y: point[1], deltaX: 0, deltaY,
        });
      } finally {
        await session.detach();
      }
    } else await page.mouse.wheel(0, deltaY);
    return { kind: 'wheel', device: 'mouse', point, deltaY };
  }, options);
}

export function touchProbe(page, viewport, screenshot, options) {
  return scrollProbe(page, viewport, screenshot, 'touch-swipe', async ([x, y]) => {
    const pixelsPerDevice = await page.evaluate(() => 1 / (visualViewport?.scale || 1));
    const deltaY = -Math.min(Math.round(240 * pixelsPerDevice), Math.floor(y * 0.75));
    const session = await page.context().newCDPSession(page);
    const dispatch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
    let active = false;
    try {
      await dispatch('touchStart', [{ x, y }]);
      active = true;
      for (let step = 1; step <= 6; step++) {
        await dispatch('touchMove', [{ x, y: Math.round(y + deltaY * step / 6) }]);
        await page.waitForTimeout(24);
      }
      await dispatch('touchEnd', []);
      active = false;
    } finally {
      if (active) await dispatch('touchCancel', []).catch(() => {});
      await session.detach();
    }
    return { kind: 'touch-swipe', device: 'touch', point: [x, y], deltaY };
  }, options);
}

const styleKeys = ['color', 'backgroundColor', 'transform', 'opacity', 'textDecorationLine', 'cursor',
  'outlineWidth', 'outlineColor', 'outlineStyle', 'borderTopColor'];

function controlState(el, { keys, point, cursors }) {
  if (!el.isConnected) throw Error('Detached control');
  const css = getComputedStyle(el);
  const hit = point && document.elementFromPoint(...point);
  const styles = Object.fromEntries(keys.map(key => [key, css[key]]));
  if (!cursors.includes(styles.cursor)) delete styles.cursor;
  const cursor = hit && (!el.matches(':hover') || el.contains(hit)) && getComputedStyle(hit).cursor;
  return {
    styles, ...(cursors.includes(cursor) && { cursor }),
    position: [innerWidth, innerHeight, scrollX, scrollY],
    focused: el.matches(':focus'), focusVisible: el.matches(':focus-visible'), hovered: el.matches(':scope:hover'),
    expanded: el.getAttribute('aria-expanded') === 'true', popup: el.getAttribute('aria-haspopup') === 'menu' || el.getAttribute('aria-haspopup') === 'true',
    controlledVisible: (el.getAttribute('aria-controls') ?? '').trim().split(/\s+/, 8).some(id => {
      const target = document.getElementById(id);
      return target && target.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        && target.getBoundingClientRect().width > 0 && target.getBoundingClientRect().height > 0;
    }),
  };
}

async function controlTrace(page, el, box, viewport, kind, screenshot, frame) {
  const hover = kind === 'hover';
  const outside = [box.x > 0 ? 0 : viewport[0] - 1, box.y > 0 ? 0 : viewport[1] - 1];
  const x = Math.max(0, Math.floor(box.x) - 8), y = Math.max(0, Math.floor(box.y) - 8);
  const clip = { x, y, width: Math.min(viewport[0], Math.ceil(box.x + box.width) + 8) - x,
    height: Math.min(viewport[1], Math.ceil(box.y + box.height) + 8) - y };
  const paint = async () => PNG.sync.read(await page.screenshot({ clip, scale: 'css', timeout: 800 })).data;
  const read = point => el.evaluate(controlState, { keys: styleKeys, cursors: cursorKeywords, point: hover ? point : null });
  const url = page.url();
  if (hover || await el.evaluate(node => node.matches(':scope:hover'))) await page.mouse.move(...outside);
  const before = await read(outside);
  if (before.focused || before.hovered) return;
  const baseline = await paint();
  before.paint = baseline.equals(await paint()) ? 'baseline' : 'unstable';
  const sample = async (phase, point) => {
    const state = await read(point);
    if (url !== page.url() || state.position.some((n, i) => n !== before.position[i])) throw Error('Control view changed');
    const pixels = await paint();
    return { phase, ...state, paint: baseline.equals(pixels) ? 'baseline' : 'changed' };
  };
  const panelBaseline = !before.controlledVisible && await el.getAttribute('aria-controls')
    ? await page.screenshot({ scale: 'css', timeout: 1000 }) : null;
  let early, shot, checkReturn, pointer;
  const samples = [];
  try {
    if (hover) {
      pointer = await el.evaluateHandle(node => {
        const listener = event => { listener.point = [event.clientX, event.clientY]; };
        node.addEventListener('pointermove', listener, true);
        return listener;
      });
      await el.hover({ timeout: 650 });
    } else await el.focus({ timeout: 500 });
    if (hover && frame) early = await frame();
    const point = await pointer?.evaluate(listener => listener.point);
    samples.push(await sample('early', point));
    await page.waitForTimeout(panelBaseline ? menuObservationMs : 280);
    samples.push(await sample('held', point));
    if (!samples.every(s => hover ? s.hovered : s.focused)) return;
    if (panelBaseline && samples.at(-1).controlledVisible) checkReturn = await paintedDisclosure(page, el, panelBaseline);
    shot = await screenshot(kind);
  } finally {
    if (pointer) {
      await el.evaluate((node, listener) => node.removeEventListener('pointermove', listener, true), pointer)
        .finally(() => pointer.dispose());
    }
    if (hover) await page.mouse.move(...outside);
    else await el.evaluate(node => node.blur());
  }
  await page.waitForTimeout(checkReturn ? menuObservationMs : 280);
  const returned = await sample('returned', outside);
  const after = samples.at(-1);
  return { status: 'sampled', method: hover ? 'hover' : 'locator-focus',
    trigger: hover ? 'pointer-enter' : 'programmatic-focus', release: hover ? 'pointer-leave' : 'blur',
    box, before, samples, after, returned, early, screenshot: shot,
    ...(checkReturn && { disclosureRestored: await checkReturn() }),
    reversible: before.paint === 'baseline' && returned.paint === 'baseline' && samples.some(s => s.paint === 'changed')
      && !returned.focused && !returned.hovered,
    changedStyles: styleKeys.filter(key => before.styles[key] !== after.styles[key]) };
}

export async function interactionProbes(page, profile, viewport, screenshot, frame) {
  const panels = await page.evaluateHandle(consentPanels);
  const inNotice = el => el.evaluate((node, roots) => roots.some(root => root.contains(node)), panels, { timeout: 500 });
  const unavailable = reason => ({ status: 'unavailable', reason });
  const interactions = {
    hover: unavailable(profile === 'mobile' ? 'touch-profile' : 'no-first-view-control'),
    focus: unavailable('no-first-view-control'),
    menu: unavailable('no-safe-first-view-menu'),
  };
  let legacyHover = { status: 'unavailable' };
  const inView = box => box && box.width >= 24 && box.height >= 20 && box.x >= 0 && box.y >= 0
    && box.x + box.width <= viewport[0] && box.y + box.height <= viewport[1];
  const buttons = page.getByRole('button');
  const links = page.getByRole('link');
  const popup = page.locator('[aria-haspopup="true"], [aria-haspopup="menu"], [aria-controls][aria-expanded]');
  const forms = page.locator('form *, label, label *, [form], input, textarea, select, [contenteditable], [contenteditable] *, [inert], [inert] *, [aria-disabled="true"], [aria-disabled="true"] *, :disabled, :has(form, label, input, textarea, select, button, a)');
  const popupButtons = buttons.or(page.locator('button')).and(popup).and(page.locator(':not(a):not([href])')).filter({ visible: true });
  const safeControls = buttons.or(links).filter({ visible: true });
  for (const kind of profile === 'mobile' ? ['focus'] : ['focus', 'hover']) {
    let attempts = 0;
    for (const controls of [popupButtons, safeControls]) {
      for (let i = 0, count = Math.min(18, await controls.count()); i < count; i++) {
        const el = controls.nth(i);
        try {
          const box = await el.boundingBox({ timeout: 500 });
          if (!inView(box) || await forms.and(el).count() || await inNotice(el)) continue;
          if (++attempts > 4) break;
          const role = await buttons.or(page.locator('button')).and(el).count() ? 'button' : 'link';
          const isPopup = await popupButtons.and(el).count();
          const handle = await el.elementHandle({ timeout: 500 });
          const trace = await controlTrace(page, handle, box, viewport, kind, screenshot, profile === 'desktop' && frame)
            .finally(() => handle.dispose());
          if (!trace) continue;
          const { early, ...record } = trace;
          const { before, after, screenshot: shot } = record;
          interactions[kind] = { ...record, role };
          if (isPopup && (before.expanded !== after.expanded || before.controlledVisible !== after.controlledVisible)) {
            interactions.menu = { status: 'sampled', method: trace.method, before, after, screenshot: shot };
          }
          if (kind === 'hover' && profile === 'desktop' && shot) legacyHover = { status: 'sampled', box,
            keys: styleKeys, before: styleKeys.map(k => before.styles[k]), after: styleKeys.map(k => after.styles[k]), early, screenshot: shot };
          break;
        } catch {
          interactions[kind] = unavailable(`${kind}-failed`);
          if (kind === 'hover') legacyHover = { status: 'unavailable', reason: 'First-view control was not hoverable' };
        }
      }
      if (interactions[kind].status === 'sampled') break;
    }
  }
  if (interactions.menu.status !== 'sampled') {
    const disclosures = page.locator('nav details > summary:first-of-type, [role="navigation"] details > summary:first-of-type').filter({ visible: true });
    for (let i = 0, count = Math.min(8, await disclosures.count()); i < count; i++) {
      const el = disclosures.nth(i);
      try {
        if (await forms.and(el).count() || !inView(await el.boundingBox({ timeout: 500 })) || await inNotice(el)) continue;
        const details = await el.evaluateHandle(summary => summary.parentElement, null, { timeout: 500 });
        try {
          const before = await details.evaluate(node => node.open);
          if (before) continue;
          try {
            const after = await details.evaluate(node => {
              if (!node.isConnected || !(node instanceof HTMLDetailsElement)) return false;
              node.open = true;
              return node.open;
            });
            if (after) interactions.menu = { status: 'sampled', method: 'native-disclosure-property',
              before: { expanded: before }, after: { expanded: after }, screenshot: await screenshot('menu') };
          } finally {
            await details.evaluate((node, open) => { node.open = open; }, before).catch(() => {});
          }
        } finally {
          await details.dispose();
        }
        if (interactions.menu.status === 'sampled') break;
      } catch {
        interactions.menu = unavailable('disclosure-failed');
      }
    }
  }
  await panels.dispose();
  return { interactions, legacyHover };
}
