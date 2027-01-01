import { chromium } from 'playwright';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { compositionSources, firstViewComposition, mediaRole, renderedFrame, renderedTone } from './visual.mjs';
import { interactionProbes, runtimeMarkers, sceneGeometry, touchProbe, wheelProbe } from './probe.mjs';
import { captureTypography } from './typography.mjs';
import { captureHeroVisual, captureReducedAmbient } from './hero-visual.mjs';
import { documentFailure, orderedGap, rejectVideo } from './capture-scope.mjs';
import { motionGap, narrativeGap } from './video-evidence.mjs';
import { captureOrderedScroll } from './ordered-scroll.mjs';
import { captureNarrativeVideo } from './narrative-recording.mjs';
import { consentPanels, observeConsent, observeNamedNavigation } from './editorial-state.mjs';
import { measureHeading } from './painted-text-contrast.mjs';
import { covered, entryGeometry, observeEntry, observeProfileOpening, probeViewportRecovery } from './entry-availability.mjs';
import { captureFixedScene, captureWheelReveal, openingProbeBudget } from './wheel-reveal-probe.mjs';
import { capturePointerFollow } from './pointer-follow-probe.mjs';
import { measureImage, watchArtwork } from './artwork.mjs';

export const defaultProfiles = { desktop: [1440, 900], tablet: [768, 1024], mobile: [390, 844] };
export const browserChannel = process.env.STYLE_CHROME === '1' ? 'chrome' : 'chromium';

export async function inspect(panels = []) {
  const round = n => Math.round(n * 100) / 100;
  const properties = {
    type: 'fontFamily fontSize fontWeight fontStyle fontStretch lineHeight letterSpacing textTransform textAlign textDecorationLine fontVariationSettings color',
    layout: 'display position zIndex width maxWidth minHeight gridTemplateColumns gridTemplateRows flexDirection flexWrap justifyContent alignItems rowGap columnGap padding margin overflow aspectRatio',
    paint: 'backgroundColor backgroundImage borderRadius borderWidth borderStyle borderColor boxShadow opacity mixBlendMode filter backdropFilter objectFit objectPosition clipPath',
    motion: 'transitionProperty transitionDuration transitionTimingFunction transitionDelay animationName animationDuration animationTimingFunction animationDelay animationIterationCount transform transformOrigin',
  };
  const read = s => Object.fromEntries(Object.entries(properties).map(([group, keys]) =>
    [group, Object.fromEntries(keys.split(' ').map(k => [k, s[k]]))]));
  const samples = [];
  const hidden = [];
  const undisplayed = new WeakSet();
  const content = (el, rendered = false) => {
    if (!panels.some(panel => el.contains(panel))) return rendered ? el.innerText : el.textContent;
    return [...el.childNodes].filter(node => !panels.includes(node) &&
      (!rendered || node.nodeType === Node.TEXT_NODE || node.checkVisibility?.({ checkVisibilityCSS: true })))
      .map(node => node.nodeType === Node.TEXT_NODE ? node.textContent : content(node, rendered)).join(' ');
  };
  const identity = el => ({
    id: el.id,
    href: el.closest('a[href]')?.getAttribute('href'),
    label: el.getAttribute('aria-label')?.trim().slice(0, 500),
    content: el.localName === 'input' && ['button', 'submit', 'reset'].includes(el.type)
      ? el.value.slice(0, 500)
      : el.localName === 'textarea' ? '' : content(el).trim().replace(/\s+/g, ' ').slice(0, 500),
    inputType: el.localName === 'input' ? el.type : undefined,
  });
  const clipped = box => {
    const x = Math.max(0, box.left), y = Math.max(0, box.top);
    const w = Math.min(innerWidth, box.right) - x, h = Math.min(innerHeight, box.bottom) - y;
    return w > 0 && h > 0 ? [x, y, w, h].map(round) : null;
  };
  function contentSize(css) {
    const inset = side => parseFloat(css[`padding${side}`]) + parseFloat(css[`border${side}Width`]);
    const width = parseFloat(css.width), height = parseFloat(css.height);
    return css.boxSizing === 'border-box'
      ? [width - inset('Left') - inset('Right'), height - inset('Top') - inset('Bottom')]
      : [width, height];
  }
  function exposed(el) {
    if (!('isVisible' in IntersectionObserverEntry.prototype)) return false;
    const media = getComputedStyle(el);
    const width = el.clientWidth - parseFloat(media.paddingLeft) - parseFloat(media.paddingRight);
    const height = el.clientHeight - parseFloat(media.paddingTop) - parseFloat(media.paddingBottom);
    if (!(width >= 1 && height >= 1)) return false;
    const position = media.objectPosition.split(' ');
    if (position.length !== 2 || !position.every(value =>
      value.endsWith('%') && parseFloat(value) >= 0 && parseFloat(value) <= 100)) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.contentVisibility === 'hidden' || style.maskImage !== 'none' || style.clipPath !== 'none') return false;
    }
    return new Promise(resolve => {
      const observer = new IntersectionObserver(([entry]) => finish(entry.isVisible && entry.intersectionRatio === 1),
        { trackVisibility: true, delay: 100 });
      const timeout = setTimeout(() => finish(false), 300);
      function finish(visible) {
        clearTimeout(timeout);
        observer.disconnect();
        resolve(visible);
      }
      observer.observe(el);
    });
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let leadMedia;
  const elements = document.body.querySelectorAll('*');
  for (const [index, el] of Array.from(elements).entries()) {
    if (panels.some(panel => panel.contains(el))) continue;
    if (!(el instanceof HTMLElement || el instanceof SVGSVGElement)) continue;
    const box = el.getBoundingClientRect();
    const css = getComputedStyle(el);
    const tag = el.localName;
    if (css.display === 'none' || undisplayed.has(el.parentElement)) undisplayed.add(el);
    const text = [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    const size = parseFloat(css.fontSize);
    const role = el.getAttribute('role');
    const kind = /^(img|picture|video|svg|canvas)$/.test(tag) ? 'media'
      : /^(a|button|input|textarea|select)$/.test(tag) || role === 'button' ? 'control'
      : size >= 90 && (text || /^h[12]$/.test(tag)) ? 'display'
      : /^h[1-6]$/.test(tag) || (text && size >= 26) ? 'heading'
      : text ? 'body' : 'surface';
    const backgroundImage = css.backgroundImage;
    const candidate = backgroundImage !== 'none' || (kind !== 'surface' && kind !== 'body');
    if (undisplayed.has(el) || css.visibility === 'hidden') {
      if (!candidate || hidden.length >= 1800 || (tag === 'input' && el.type === 'hidden')) continue;
      const asset = el.currentSrc || (tag === 'img' ? el.src : tag === 'video' ? el.poster : '');
      hidden.push({ node: index, tag, asset, match: identity(el), paint: { backgroundImage } });
      continue;
    }
    if (box.width < 3 || box.height < 3) continue;
    if (css.visibility !== 'visible' || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const viewportBox = clipped(box);
    let textViewportBox = null;
    if (viewportBox && (kind === 'heading' || kind === 'display')) {
      const range = document.createRange();
      range.selectNodeContents(el);
      textViewportBox = clipped(range.getBoundingClientRect());
    }
    const aria = el.getAttribute('aria-label');
    const decodedVideo = tag === 'video' && el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0;
    const replacedMedia = tag === 'img' && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0
      ? { source: 'image', intrinsic: [el.naturalWidth, el.naturalHeight],
        ...(css.objectFit === 'cover' && { contentSize: contentSize(css) }) }
      : decodedVideo ? { source: 'decoded-video', intrinsic: [el.videoWidth, el.videoHeight] } : null;
    const video = tag === 'video' ? {
      readiness: decodedVideo ? 'decoded-frame' : 'no-decoded-frame',
      durationSec: Number.isFinite(el.duration) ? round(el.duration) : null,
      pauseState: el.paused ? 'paused' : 'not-paused',
      autoplay: el.autoplay, muted: el.muted, loop: el.loop,
      hasPoster: !!el.getAttribute('poster')?.trim(), controls: el.controls,
    } : null;
    if (viewportBox && (reduced ? replacedMedia?.source === 'image' : video)) {
      const area = viewportBox[2] * viewportBox[3];
      if (!leadMedia || area > leadMedia.area) leadMedia = { el, area, video, replacedMedia, viewportBox };
    }
    const state = Object.fromEntries(['aria-expanded', 'aria-pressed', 'aria-selected', 'aria-current', 'disabled']
      .filter(k => el.hasAttribute(k)).map(k => [k, el.getAttribute(k)]));
    const pseudo = Object.fromEntries(['::before', '::after'].flatMap(p => {
      const s = getComputedStyle(el, p);
      return s.content === 'none' || s.content === 'normal' ? [] : [[p, { generated: true, ...read(s) }]];
    }));
    samples.push({
      node: index, tag, role, kind, box: [box.x + scrollX, box.y + scrollY, box.width, box.height].map(round),
      ...(viewportBox && candidate && { match: identity(el) }),
       inViewport: !!viewportBox, viewportBox, textViewportBox,
      text: kind !== 'surface' && kind !== 'media' ? (aria || content(el, true) || '').trim().slice(0, 500) : '',
       asset: el.currentSrc || (tag === 'video' ? el.poster : '') || null,
       ...(replacedMedia && { replacedMedia }),
       ...(video && { video }),
      state, ...read(css), pseudo,
      ...(viewportBox && { ancestorBlend: (() => {
        const modes = [];
        for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const mode = getComputedStyle(parent).mixBlendMode;
          if (mode !== 'normal') modes.push(mode);
        }
        return [...new Set(modes)];
      })() }),
    });
    if (samples.length === 1800) break;
  }
  const declared = { media: new Set(), container: new Set(), keyframes: new Set(), unreadable: 0 };
  const visit = rules => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) declared.media.add(rule.conditionText);
      if (typeof CSSContainerRule !== 'undefined' && rule instanceof CSSContainerRule) declared.container.add(rule.conditionText);
      if (rule instanceof CSSKeyframesRule) declared.keyframes.add(rule.name);
      if (rule.cssRules) visit(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) {
    try { visit(sheet.cssRules); } catch { declared.unreadable++; }
  }
  const evidence = {
    viewport: [innerWidth, innerHeight],
    scrollOffset: [scrollX, scrollY],
    height: document.documentElement.scrollHeight,
    background: [document.documentElement, document.body].map(el => getComputedStyle(el).backgroundColor),
    fonts: [...document.fonts].map(({ family, status, weight, style }) => ({ family, status, weight, style })),
    css: { media: [...declared.media], container: [...declared.container], keyframes: [...declared.keyframes], unreadable: declared.unreadable },
    samples,
    ...(hidden.length && { hidden }),
    capped: samples.length === 1800,
  };
  if (reduced && leadMedia) leadMedia.replacedMedia.exposed = await exposed(leadMedia.el);
  if (leadMedia?.video?.readiness === 'decoded-frame' && !leadMedia.el.paused &&
      leadMedia.el.requestVideoFrameCallback && await exposed(leadMedia.el)) {
    const { el, video, viewportBox } = leadMedia;
    const source = el.currentSrc;
    const presentations = await new Promise(resolve => {
      const frames = [];
      const timeout = setTimeout(() => {
        el.cancelVideoFrameCallback(id);
        resolve(frames);
      }, 750);
      function observe(_, { presentedFrames, mediaTime }) {
        const box = clipped(el.getBoundingClientRect());
        if (el.isConnected && !document.hidden && !el.paused && !el.seeking && !el.ended && el.readyState >= 2 &&
            el.currentSrc === source && box?.every((n, i) => Math.abs(n - viewportBox[i]) <= 1) &&
            el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
          frames.push({ presentedFrames, mediaTime });
          if (frames.length < 2) {
            id = el.requestVideoFrameCallback(observe);
            return;
          }
        }
        clearTimeout(timeout);
        resolve(frames);
      }
      let id = el.requestVideoFrameCallback(observe);
    });
    if (presentations.length === 2 && await exposed(el)) video.presentations = presentations;
  }
  return evidence;
}

async function readFrame(page, checkViewport = false) {
  const panels = await page.evaluateHandle(consentPanels);
  return page.evaluate(frame, { checkViewport, panels }).finally(() => panels.dispose());
}

function frame({ checkViewport, panels }) {
  const animations = document.getAnimations().filter(a =>
    !panels.some(panel => panel.contains(a.effect?.target))).slice(0, 50).flatMap(a => {
    const effect = a.effect;
    if (!(effect instanceof KeyframeEffect)) return [];
    const { duration, delay, easing, iterations } = effect.getTiming();
    const box = checkViewport ? effect.target?.getBoundingClientRect?.() : null;
    return [{ tag: effect.target?.localName, name: a.animationName || a.transitionProperty || null,
      ...(checkViewport && { targetInViewport: !!box && box.width > 0 && box.height > 0 &&
        box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight }),
      timeline: a.timeline?.constructor.name ?? null,
      playState: a.playState, currentTime: typeof a.currentTime === 'number' ? a.currentTime : null,
      duration, delay, easing, iterations: Number.isFinite(iterations) ? iterations : 'infinite',
      keyframes: effect.getKeyframes() }];
  });
  return { scrollY, time: performance.now(), animations, ...(checkViewport && { timeOrigin: performance.timeOrigin }) };
}

function motionNodes(panels) {
  return [...document.body.querySelectorAll('*')].filter(el => {
    if (panels.some(panel => panel.contains(el))) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 24 && r.height >= 20 && r.bottom > 0 && r.top < innerHeight * 2;
  }).slice(0, 300);
}

async function frames(page, nodes) {
  return page.evaluate(nodes => nodes.map((el, node) => {
    const s = getComputedStyle(el);
    return { node, tag: el.localName, transform: s.transform, opacity: s.opacity, clipPath: s.clipPath,
      borderRadius: s.borderRadius, backgroundPosition: s.backgroundPosition };
  }), nodes);
}

async function settle(page) {
  const fontsReady = await page.evaluate(() => Promise.race([
    document.fonts.ready.then(() => true),
    new Promise(resolve => setTimeout(() => resolve(false), 2300)),
  ]));
  await page.waitForTimeout(450);
  return fontsReady;
}

export async function captureOpening(browser, target, { settleMs = 2900 } = {}) {
  const [width, height] = defaultProfiles.desktop;
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1,
    acceptDownloads: false, serviceWorkers: 'block',
  });
  let timer;
  try {
    return await Promise.race([
      observeOpening(context, target, settleMs),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Opening capture timed out')), 35_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

async function observeOpening(context, target, settleMs) {
  if (target.protocol === 'file:') {
    await context.route(/^(https?|ftp):/i, route => route.abort());
  }
  const page = await context.newPage();
  const artworkVisits = [];
  const artwork = watchArtwork(page, artworkVisits, 'opening');
  const pageErrors = new Set();
  page.on('pageerror', error => pageErrors.add(error.message));
  const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
  if (response && !response.ok()) throw new Error(`HTTP ${response.status()}`);
  const openedAt = Date.now();
  const fontsReady = await settle(page);
  await page.waitForTimeout(Math.max(0, settleMs - (Date.now() - openedAt)));
  const title = await page.title();
  if (/^(just a moment|access denied|attention required|domain for sale|site not found|403 forbidden|404(?:\s|$))/i.test(title.trim())) {
    throw new Error(`Interstitial: ${title}`);
  }
  const entryAvailability = await observeEntry(page);
  if (entryAvailability.status !== 'available-candidate') throw new Error('Entry availability unresolved');
  const panels = await page.evaluateHandle(consentPanels);
  const evidence = await page.evaluate(inspect, panels);
  const visible = evidence.samples.filter(sample => sample.inViewport);
  if (!visible.length) throw new Error('No visible samples');
  const blocked = /^(?:preparing renderer[.…]*$|module failed to load:|this browser can.t show the 3d experience|graphics not supported$|page not found$|404 page not found$)/i;
  if (visible.some(sample => blocked.test(sample.text.trim()))) throw new Error('Opening shows a loading or error screen');
  const screenshot = await page.screenshot({ timeout: 8000 });
  await artwork.observe('desktop-initial.png');
  const rendered = renderedTone(screenshot);
  if (Object.values(rendered.tonePct).some(value => value === 100) &&
      rendered.swatches[0]?.areaPct === 100 && !rendered.contrastAgainstGround) {
    throw new Error('Uniform opening screenshot');
  }
  const visual = { initial: { rendered, composition: firstViewComposition(evidence) } };
  const desktop = {
    consent: { status: await panels.evaluate(roots => roots.length) ? 'changed-or-inconclusive' : 'not-observed' },
    ...evidence, status: 'captured', finalUrl: page.url(), title, fontsReady, visual, entryAvailability,
    checkpoints: [{ action: 'initial', screenshot: 'desktop-initial.png', changes: [] }],
    hover: { status: 'not-requested' }, artworkVisits, assets: [], failures: [], pageErrors: [...pageErrors],
  };
  return { desktop, screenshot };
}

async function recordJourney(browser, options, isolateLocal, record) {
  const context = await browser.newContext(options);
  try {
    await isolateLocal(context);
    return await record(context);
  } finally {
    await context.close();
  }
}

async function navigateDocument(page, target) {
  let scheme = target.protocol.slice(0, -1);
  function observeRequest(request) {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      scheme = new URL(request.url()).protocol.slice(0, -1);
  }
  let failedResponse;
  function documentResponse(response) {
    return { outcome: 'response', scheme: new URL(response.url()).protocol.slice(0, -1), status: response.status() };
  }
  function observeStatus(response) {
    const request = response.request();
    if (response.status() >= 400 && request.isNavigationRequest() && request.frame() === page.mainFrame())
      failedResponse = documentResponse(response);
  }
  page.on('request', observeRequest);
  page.on('response', observeStatus);
  try {
    const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 25000 });
    if (response) return documentResponse(response);
    return { outcome: 'other', scheme };
  } catch (error) {
    if (target.protocol === 'file:') throw error;
    // Chromium can reject goto after receiving an empty HTTP error response.
    if (failedResponse && /^page\.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE(?:\s|$)/.test(error.message)) return failedResponse;
    if (/^page\.goto: net::ERR_CERT_[A-Z0-9_]+(?:\s|$)/.test(error.message)) return { outcome: 'certificate', scheme };
    if (error.name === 'TimeoutError' || /^page\.goto: net::ERR_TIMED_OUT(?:\s|$)/.test(error.message))
      return { outcome: 'timeout', scheme };
    return { outcome: 'other', scheme };
  } finally {
    page.off('request', observeRequest);
    page.off('response', observeStatus);
  }
}

export async function capture(target, out, options = {}, attempt) {
  const motionVideo = options.motionVideo === true;
  rejectVideo(options, motionVideo ? new Map([[options, ['motionVideo']]]) : undefined);
  const fullScroll = motionVideo || options.fullScroll === true;
  const { settleMs = 2900, scenes = true, screenshotTimeoutMs = 8000, gestureFrames = false,
    profiles = defaultProfiles, openingAttempts, wheelReveal = false } = options;
  const mobileOpening = options.mobileOpening === true;
  const channel = browserChannel;
  let browser;
  const runs = {};
  try {
    for (const [name, [width, height]] of Object.entries(profiles)) {
      const restored = await attempt?.restore(name);
      if (restored) {
        runs[name] = restored;
        continue;
      }
      browser ??= await chromium.launch({ channel });
      const contextOptions = {
        viewport: { width, height }, deviceScaleFactor: 1,
        isMobile: name === 'mobile', hasTouch: name === 'mobile',
        reducedMotion: 'no-preference', acceptDownloads: false, serviceWorkers: 'block',
      };
      const context = await browser.newContext(contextOptions);
      const isolateLocal = async ctx => {
        if (target.protocol !== 'file:') return;
        if (process.env.STYLE_LOCAL_ISOLATED === '1') {
          await ctx.setOffline(true);
          await ctx.route('**/*', route => route.request().url() === target.href ? route.continue() : route.abort());
          await ctx.routeWebSocket('**/*', socket => socket.close());
        } else await ctx.route(/^(https?|ftp):/i, route => route.abort());
      };
      const assets = new Map();
      const artworkVisits = [];
      const failures = new Set();
      const failedSubresources = new Set();
      let documentNavigation;
      const pageErrors = new Set();
      const captureWarnings = new Set();
      const pending = [];
      const checkpoints = [];
      const visual = {};
      let entryAvailability;
      try {
        await isolateLocal(context);
        const page = await context.newPage();
        const artwork = watchArtwork(page, artworkVisits, 'checkpoints');
        let opening = true;
        function recordFailure(request, reason) {
          failures.add(`${reason}: ${request.url()}`);
          if (opening && request.resourceType() !== 'document' && request.frame() === page.mainFrame())
            failedSubresources.add(request);
        }
        page.on('requestfailed', r => recordFailure(r, r.failure()?.errorText));
        page.on('pageerror', e => pageErrors.add(e.message));
        page.on('response', response => {
          const type = response.request().resourceType();
          if (response.status() >= 400) recordFailure(response.request(), response.status());
          if (!['font', 'script', 'image', 'stylesheet', 'media'].includes(type) || !response.ok()) return;
          const url = response.url();
          if (assets.has(url)) return;
          const asset = { type, url, sha256: null };
          assets.set(url, asset);
          const length = Number(response.headers()['content-length']);
          if (type === 'image' && length > 0 && length <= 5_000_000 && pending.length < 100) {
            pending.push(response.body().then(body => {
              asset.sha256 = createHash('sha256').update(body).digest('hex');
            }).catch(() => {}));
          }
        });
        const navigationResult = await navigateDocument(page, target);
        if (target.protocol !== 'file:') documentNavigation = navigationResult;
        const failure = documentFailure(documentNavigation);
        if (failure) throw new Error(failure);
        const openingUrl = page.url();
        const arrival = await readFrame(page, true);
        const intro = `${name}-arrival.png`;
        await page.screenshot({ path: join(out, intro), timeout: screenshotTimeoutMs });
        await artwork.observe(intro);
        const openedAt = Date.now();
        const fontsReady = await settle(page);
        await page.waitForTimeout(Math.max(0, settleMs - (Date.now() - openedAt)));
        const fixedTrial = name === 'desktop' && wheelReveal === true && attempt?.allowFixedTrial !== false;
        let lastOpening;
        const save = async (sample, png) => {
          sample.image = `${name}-availability-${sample.id}.png`;
          await writeFile(join(out, sample.image), png);
          if (fixedTrial) lastOpening = png;
        };
        const checkOpening = !!attempt || openingAttempts !== undefined || fixedTrial;
        const incompatibleOpening = 'Opening URL, document, viewport or scroll position changed.';
        const compatible = sample => {
          sample.url = page.url();
          return sample.url === openingUrl && sample.timeOrigin === arrival.timeOrigin &&
            sample.viewport.every((n, i) => n === profiles[name][i]) && sample.scroll.every(n => n === 0);
        };
        const saveAvailability = () => writeFile(join(out, `${name}-availability.json`), JSON.stringify(entryAvailability, null, 2));
        async function confirmOpening() {
          if (!checkOpening) return;
          const sample = await page.evaluate(entryGeometry);
          const matches = compatible(sample);
          if (matches && !covered(sample) && !sample.paintTransition && sample.ready !== 'loading') return;
          entryAvailability.status = matches ? 'unresolved' : 'incompatible';
          entryAvailability.sawCover ||= covered(sample);
          entryAvailability.selected = null;
          entryAvailability.recovery.termination = entryAvailability.status;
          entryAvailability.recovery.rejectedFrame = sample;
          await saveAvailability();
          throw new Error(matches ? 'Opening content became covered or unstable.' : incompatibleOpening);
        }
        entryAvailability = checkOpening
          ? await observeProfileOpening(page, { compatible, maxAttempts: openingAttempts, save })
          : await observeEntry(page, { save });
        if (checkOpening) entryAvailability.identity = {
          attemptId: attempt?.attemptId, openingUrl, timeOrigin: arrival.timeOrigin, profile: name, viewport: profiles[name],
        };
        await saveAvailability();
        opening = false;
        if (entryAvailability.status !== 'available-candidate') {
          if (fixedTrial && entryAvailability.status === 'unresolved') {
            const captureId = randomUUID();
            const { fixedScene, measurement } = await captureFixedScene({
              page, target, entry: entryAvailability, original: lastOpening, contextOptions, isolateLocal,
              channel, captureId, out, motionVideo, measure: async tab => ({
                ...await tab.evaluate(inspect), typography: await captureTypography(tab),
                fontsReady: await tab.evaluate(() => document.fonts.status === 'loaded'),
              }),
            });
            const common = { captureId, fixedScene, entryAvailability, checkpoints,
              failures: [...failures], pageErrors: [...pageErrors], captureWarnings: [...captureWarnings] };
            if (!measurement) {
              runs[name] = { ...common, status: 'failed', reason: fixedScene.reason };
              continue;
            }
            const { before, after, probe } = fixedScene.trials[2];
            checkpoints.push({ action: 'initial', screenshot: before.image, changes: [] });
            runs[name] = { ...common, ...measurement, status: 'captured', finalUrl: openingUrl,
              consent: { status: 'not-observed' }, hover: { status: 'not-requested' }, assets: [...assets.values()],
              wheel: { ...probe, beforeScreenshot: before.image, screenshot: after.image },
              ...(fullScroll && { orderedScroll: { status: 'unavailable', termination: 'error', reason: 'Opening only' } }) };
            continue;
          }
          if (name === 'tablet' && openingAttempts === undefined && entryAvailability.status === 'unresolved') {
            const recovery = await probeViewportRecovery(page, { initial: entryAvailability, save: async (phase, sample, png) => {
              sample.image = `${name}-viewport-${phase}-${sample.id}.png`;
              await writeFile(join(out, sample.image), png);
            } });
            await writeFile(join(out, `${name}-viewport-recovery.json`), JSON.stringify(recovery, null, 2));
            if (recovery.status === 'reversible-viewport-gate-candidate') {
              runs[name] = { status: 'failed', reason: 'Reversible viewport gate; portrait content unavailable', entryAvailability, viewportRecovery: recovery, checkpoints, failures: [...failures], pageErrors: [...pageErrors] };
              continue;
            }
          }
          if (entryAvailability.status === 'incompatible') throw new Error(incompatibleOpening);
          throw new Error(entryAvailability.reason ?? 'Entry availability unresolved');
        }
        const consent = await observeConsent(page, async label => {
          const screenshot = `${name}-${label}.png`;
          await page.screenshot({ path: join(out, screenshot), timeout: screenshotTimeoutMs });
          return screenshot;
        }).catch(() => ({ status: 'changed-or-inconclusive' }));
        await confirmOpening();
        const panels = await page.evaluateHandle(consentPanels);
        const nodes = await page.evaluateHandle(motionNodes, panels);
        let previous = await frames(page, nodes);
        let evidence, typography, paintedContrast;
        const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        for (const [label, distance] of [['initial', 0], ['after-one-screen', height], ['middle', pageHeight / 2], ['bottom', pageHeight]]) {
          await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), distance);
          await page.waitForTimeout(160);
          const early = await readFrame(page);
          const now = await frames(page, nodes);
          const changes = now.flatMap((sample, i) => {
            const properties = Object.keys(sample).filter(key => sample[key] !== previous[i]?.[key]);
            return properties.length ? [{ node: sample.node, tag: sample.tag,
              properties: Object.fromEntries(properties.map(key => [key, [previous[i]?.[key], sample[key]]])) }] : [];
          });
          previous = now;
          await page.waitForTimeout(280);
          const late = await readFrame(page);
          const screenshot = `${name}-${label}.png`;
          if (label === 'initial') {
            await confirmOpening();
            evidence = await page.evaluate(inspect, panels);
            typography = await captureTypography(page);
          }
          const scene = scenes ? await page.evaluate(sceneGeometry, panels).catch(() => null) : null;
          const png = await page.screenshot({ path: join(out, screenshot), timeout: screenshotTimeoutMs });
          await artwork.observe(screenshot);
          if (label === 'initial') await confirmOpening();
          if (label === 'initial' || (label === 'after-one-screen' && late.scrollY > 0)) {
            const sources = label === 'initial' ? compositionSources(evidence) : null;
            const composition = sources && firstViewComposition(evidence, sources);
            let rendered = null;
            if (label !== 'initial' || evidence.scrollOffset.every(offset => offset === 0)) {
              try {
                const frame = renderedFrame(png, evidence.viewport, sources);
                rendered = frame.rendered;
                if (frame.canvasSubject) evidence.canvasSubject = frame.canvasSubject;
              } catch (error) { captureWarnings.add(`Visual PNG: ${error.message}`); }
            }
            visual[label] = { composition, rendered };
            const role = mediaRole(sources);
            if (rendered && role?.kind === 'img' && role.sample.replacedMedia?.source === 'image') {
              evidence.visibleSubject = await measureImage(page, role.sample, evidence.viewport, png,
                sources.counts.headline === 1 ? sources.headline : undefined).catch(() => null);
            }
          }
          checkpoints.push({ action: label, screenshot, early, late, changes, ...(scene ? { scene } : {}) });
          if (label === 'initial') paintedContrast = await measureHeading(page, panels).catch(() => ({ status: 'unavailable' }));
        }
        if (!evidence.samples.some(s => s.inViewport)) throw new Error('No visible samples after navigation');
        await nodes.dispose();
        const finalUrl = page.url();
        const runtimeSignals = await page.evaluate(runtimeMarkers).catch(() => []);
        const viewport = [width, height];
        const reset = async (tab = page) => {
          await tab.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await tab.waitForTimeout(120);
        };
        const shot = async (label, tab = page, visit = artwork) => {
          const screenshot = `${name}-${label}.png`;
          try {
            await tab.screenshot({ path: join(out, screenshot), timeout: 2500 });
            await visit.observe(screenshot);
            return screenshot;
          } catch {
            return null;
          }
        };
        const unavailable = { status: 'unavailable', reason: 'probe-failed' };
        const captureId = randomUUID();
        const desktopOpening = name === 'desktop' && consent.status === 'not-observed' && finalUrl === openingUrl;
        const budget = wheelReveal && desktopOpening ? openingProbeBudget() : undefined;
        budget?.take('contexts');
        const wheel = await reset().then(() => wheelProbe(page, viewport, shot, { recordBefore: gestureFrames && name === 'desktop', budget }))
          .catch(() => unavailable);
        const reveal = budget && await captureWheelReveal({
          context, contextOptions, isolateLocal, budget, captureId, channel, viewport, url: finalUrl, artworkVisits,
        });
        const pointerFollow = options.pointerFollow && desktopOpening && await capturePointerFollow({
          context, contextOptions, isolateLocal, captureId, viewport, url: finalUrl, artworkVisits,
        });
        const { interactions, legacyHover: hover } = await reset()
          .then(() => interactionProbes(page, name, viewport, label => shot(label), () => readFrame(page)))
          .catch(() => ({
            interactions: { focus: unavailable, hover: unavailable, menu: unavailable },
            legacyHover: { status: 'unavailable' },
          }));
        const navigation = await reset().then(() => observeNamedNavigation(page, label => shot(label), name === 'mobile')).catch(() => ({status:'inconclusive'}));
        let touch = { status: 'unavailable', reason: 'non-touch-profile' };
        if (name === 'mobile') {
          let tab;
          try {
            tab = await context.newPage();
            const touchArtwork = watchArtwork(tab, artworkVisits, 'touch');
            const response = await tab.goto(finalUrl, { waitUntil: 'domcontentloaded', timeout: 8000 });
            if (response && !response.ok()) throw new Error('Touch probe navigation failed');
            if (gestureFrames) {
              const openedAt = Date.now();
              await settle(tab);
              await tab.waitForTimeout(Math.max(0, settleMs - (Date.now() - openedAt)));
              if ((await observeEntry(tab)).status !== 'available-candidate') throw new Error('Entry availability unresolved');
            }
            await observeConsent(tab).catch(() => {});
            await reset(tab);
            touch = await touchProbe(tab, viewport, label => shot(label, tab, touchArtwork), { recordBefore: gestureFrames });
          } catch {
            touch = unavailable;
          } finally {
            await tab?.close().catch(() => {});
          }
        }
        const heroVisual = name === 'desktop' || (name === 'mobile' && mobileOpening)
          ? await captureHeroVisual(context, target, out, name, artworkVisits) : undefined;
        let orderedScroll, narrativeVideo;
        if (fullScroll && (name === 'desktop' || name === 'mobile')) {
          const ordered = ctx => captureOrderedScroll(ctx, target, out, name, {
            settleMs, screenshotTimeoutMs, recordMotion: motionVideo, artworkVisits,
          });
          orderedScroll = motionVideo
            ? await recordJourney(browser, contextOptions, isolateLocal, ordered) : await ordered(context);
          if (motionVideo && name === 'desktop')
            narrativeVideo = await recordJourney(browser, contextOptions, isolateLocal,
              ctx => captureNarrativeVideo(ctx, target, out, { settleMs, artworkVisits }));
        }
        let reduced = null;
        if (name === 'desktop') {
          try {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            const options = { waitUntil: 'domcontentloaded', timeout: 15000 };
            let reducedArtwork;
            function startReduced(frame) {
              if (frame !== page.mainFrame()) return;
              page.off('framenavigated', startReduced);
              artwork.stop();
              reducedArtwork = watchArtwork(page, artworkVisits, 'reduced-motion');
            }
            page.on('framenavigated', startReduced);
            if (page.url() === finalUrl) await page.reload(options);
            else await page.goto(finalUrl, options);
            const initial = await readFrame(page);
            const [reducedFontsReady, ambient] = await Promise.all([settle(page), captureReducedAmbient(page)]);
            if ((await observeEntry(page)).status !== 'available-candidate') throw new Error('Entry availability unresolved');
            const reducedConsent = await observeConsent(page).catch(() => null);
            await page.screenshot({ path: join(out, 'desktop-reduced-motion.png'), timeout: screenshotTimeoutMs });
            await reducedArtwork?.observe('desktop-reduced-motion.png');
            reduced = { screenshot: 'desktop-reduced-motion.png', initial, settled: await readFrame(page), ...ambient };
            if (visual.initial.composition?.dominantMediaBox?.kind === 'video' && reducedFontsReady &&
                page.url() === finalUrl && reducedConsent?.status === consent.status) {
              const roots = await page.evaluateHandle(consentPanels);
              const still = await page.evaluate(inspect, roots).finally(() => roots.dispose());
              const { dominant, counts, sharedWith } = compositionSources(still);
              if (!still.capped && still.viewport.every((n, i) => n === viewport[i]) && still.scrollOffset.every(n => n === 0) &&
                  counts.media === 1 && !sharedWith && dominant.kind === 'img' && dominant.sample.replacedMedia?.exposed &&
                  !still.samples.some(sample => sample.tag === 'video' && sample.inViewport)) {
                reduced.fallback = { kind: 'decoded-image', viewportBox: dominant.sample.viewportBox };
              }
            }
          } catch {
            captureWarnings.add('Reduced-motion capture unavailable');
          }
        }
        let timer;
        await Promise.race([Promise.allSettled(pending), new Promise(resolve => { timer = setTimeout(resolve, 1500); })]);
        clearTimeout(timer);
        runs[name] = { status: 'captured', captureId, finalUrl, fontsReady, entryAvailability, ...evidence, typography, consent, paintedContrast, navigation,
          ...(reveal && { wheelReveal: reveal }),
          ...(pointerFollow && { pointerFollow }),
          arrival: { ...arrival, screenshot: intro }, checkpoints, hover, reduced, visual, wheel, touch, interactions, runtimeSignals,
          ...(heroVisual && { heroVisual }), ...(orderedScroll && { orderedScroll }),
          ...(narrativeVideo && { narrativeVideo }),
          assets: [...assets.values()], failures: [...failures], pageErrors: [...pageErrors], captureWarnings: [...captureWarnings] };
        if (orderedScroll?.status === 'captured') {
          const gap = orderedGap(name, runs[name], viewport);
          if (gap) Object.assign(orderedScroll, { status: 'partial', reason: gap });
        }
        if (motionVideo && orderedScroll) {
          const motion = orderedScroll.motionVideo;
          if (motion?.status === 'captured') {
            const reason = orderedScroll.status === 'captured' ? motionGap(name, orderedScroll, viewport) : 'incomplete';
            if (reason) Object.assign(motion, { status: 'partial', reason });
          }
          if (narrativeVideo?.status === 'captured') {
            const reason = narrativeGap(runs[name], viewport);
            if (reason) Object.assign(narrativeVideo, { status: 'partial', reason });
          }
        }
      } catch (e) {
        runs[name] = { status: 'failed', reason: e.message, entryAvailability, checkpoints, failures: [...failures],
          pageErrors: [...pageErrors], captureWarnings: [...captureWarnings] };
      } finally {
        runs[name].artworkVisits = artworkVisits;
        if (documentNavigation) {
          runs[name].documentNavigation = documentNavigation;
          runs[name].subresourceFailures = failedSubresources.size;
        }
        await attempt?.checkpoint(name, runs[name], browser.version());
        await context.close();
      }
    }
    return { version: 1, browser: browser?.version() ?? attempt.browser, capturedAt: new Date().toISOString(), target: target.href,
       settings: { channel, profiles, deviceScaleFactor: 1, firstViewWaitMs: settleMs, ...(gestureFrames && { gestureFrames }),
        ...(fullScroll && { fullScroll }), ...(wheelReveal && { wheelReveal }), ...(mobileOpening && { mobileOpening }),
        ...(options.pointerFollow && { pointerFollow: true }),
        ...(motionVideo && { motionVideo, narrativeVideo: true }),
        checkScrollDelayMs: [160, 440], reducedMotionProfile: 'desktop' }, runs };
  } finally {
    await browser?.close();
  }
}
