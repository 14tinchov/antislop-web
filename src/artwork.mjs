import { PNG } from 'pngjs';

async function probeLetters(page, heading, shot) {
  const effect = await page.evaluateHandle(({ node, type }) => {
    const el = document.body.querySelectorAll('*')[node];
    if (!(el instanceof HTMLElement) || el.childElementCount || !el.textContent.trim()) return null;
    const css = getComputedStyle(el);
    if (!/^rgb\(\d+, \d+, \d+\)$/.test(css.color) || css.color !== type.color || css.webkitTextFillColor !== css.color ||
        css.textShadow !== 'none' || css.textDecorationLine !== 'none' || css.boxShadow !== 'none' ||
        css.backgroundImage !== 'none' || css.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
        css.webkitTextStrokeWidth !== '0px' || css.outlineStyle !== 'none' ||
        ['::before', '::after'].some(p => getComputedStyle(el, p).content !== 'none')) return null;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.mixBlendMode !== 'normal' || style.opacity !== '1' || style.filter !== 'none') return null;
    }
    const animation = el.animate([{ color: 'black' }, { color: 'white' }], { duration: 1, fill: 'both' });
    animation.pause();
    return animation;
  }, heading);
  try {
    if (!await effect.evaluate(animation => Boolean(animation))) return;
    const frame = async time => {
      await effect.evaluate((animation, t) => { animation.currentTime = t; }, time);
      return PNG.sync.read(await shot());
    };
    return [await frame(0), await frame(1)];
  } finally {
    await effect.evaluate(animation => animation?.cancel());
    await effect.dispose();
  }
}

export async function measureImage(page, sample, viewport, opening, heading) {
  const { node, box, viewportBox, asset, paint } = sample;
  const image = await page.evaluateHandle(index => document.body.querySelectorAll('*')[index], node);
  const matches = offset => image.evaluate((el, expected) => {
    if (!(el instanceof HTMLImageElement) || !el.isConnected || !el.complete || !el.naturalWidth ||
        el.currentSrc !== expected.asset || scrollX || scrollY ||
        innerWidth !== expected.viewport[0] || innerHeight !== expected.viewport[1]) return false;
    const rect = el.getBoundingClientRect();
    return [rect.x, rect.y, rect.width, rect.height].every((v, i) => Math.round(v * 100) / 100 === expected.box[i]) &&
      getComputedStyle(el).objectPosition === expected.offset;
  }, { box, asset, viewport, offset });
  const shot = () => page.screenshot({ timeout: 2500, scale: 'css' });
  try {
    if (!await matches(paint.objectPosition)) return;
    // Move only the replaced content. Hiding the element would also remove its border and background.
    const offset = await image.evaluate(el => `${el.clientWidth + 1}px 0px`);
    const animation = await image.evaluateHandle((el, objectPosition) =>
      el.animate([{ objectPosition }, { objectPosition }], { duration: 1, fill: 'both' }), offset);
    let hidden, letters;
    try {
      if (!await matches(offset)) return;
      hidden = await shot();
      const text = heading?.textViewportBox;
      if (text && text[0] < viewportBox[0] + viewportBox[2] && viewportBox[0] < text[0] + text[2] &&
          text[1] < viewportBox[1] + viewportBox[3] && viewportBox[1] < text[1] + text[3]) {
        letters = await probeLetters(page, heading, shot);
      }
      if (!await matches(offset)) return;
    } finally {
      await animation.evaluate(effect => effect.cancel());
      await animation.dispose();
    }
    const restored = await shot();
    if (!await matches(paint.objectPosition)) return;
    const [before, isolated, after] = [opening, hidden, restored].map(buffer => PNG.sync.read(buffer));
    if ([before, isolated, after, ...(letters ?? [])].some(p => p.width !== viewport[0] || p.height !== viewport[1])) return;
    const [x, y, width, height] = viewportBox;
    let changed = 0, total = 0, covered = 0, identical = true;
    for (let row = Math.ceil(y); row < Math.floor(y + height); row++) {
      for (let col = Math.ceil(x); col < Math.floor(x + width); col++) {
        const i = (row * before.width + col) * 4;
        if (before.data.readUInt32LE(i) !== after.data.readUInt32LE(i)) return;
        if (before.data.readUInt32LE(i) !== isolated.data.readUInt32LE(i)) {
          identical = false;
          if (Math.abs(before.data[i] - isolated.data[i]) >= 24 ||
              Math.abs(before.data[i + 1] - isolated.data[i + 1]) >= 24 ||
              Math.abs(before.data[i + 2] - isolated.data[i + 2]) >= 24) {
            changed++;
            // Only opaque glyph interiors rule out background paint showing through an antialiased edge.
            if (letters && letters[0].data.readUInt32BE(i) === 0x000000ff &&
                letters[1].data.readUInt32BE(i) === 0xffffffff) {
              const [left, top, w, h] = heading.textViewportBox;
              if (col >= left && col < left + w && row >= top && row < top + h) covered++;
            }
          }
        }
        total++;
      }
    }
    if (identical || changed > 0) return { viewportBox, changed, total,
      ...(covered > 1 && { covered, headlineNode: heading.node }) };
  } finally {
    await image.dispose();
  }
}

function artworkState() {
  const elements = document.querySelectorAll('img,video,canvas,svg');
  const subjects = [];
  const links = document.querySelectorAll('link[rel~="preload"][href]');
  const preloads = [];
  for (let i = 0; i < Math.min(links.length, 256); i++) {
    if (/^(https?|file):/.test(links[i].href)) preloads.push(links[i].href);
  }
  const state = { startedMs: performance.now(), scroll: [scrollX, scrollY], subjects, preloads,
    capped: elements.length > 256 || links.length > 256 };
  if (!elements.length) return state;
  return new Promise(resolve => {
    const observer = new IntersectionObserver(entries => {
      for (const { target, intersectionRect: rect, isVisible } of entries) {
        if (!rect.width || !rect.height || !target.isConnected) continue;
        const tag = target.localName;
        const url = /^(https?|file):/.test(target.currentSrc) ? target.currentSrc : null;
        const ready = tag === 'img' ? target.complete && target.naturalWidth > 0 :
          tag === 'video' ? target.readyState >= 2 && !target.poster : true;
        subjects.push({ tag, url, box: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
          visibility: isVisible && ready ? 'visible' : 'unknown' });
      }
      finish({ ...state, observedMs: performance.now() });
    }, { trackVisibility: true, delay: 100 });
    const timer = setTimeout(() => finish({ ...state, unavailable: true }), 300);
    function finish(result) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(result);
    }
    for (let i = 0; i < Math.min(elements.length, 256); i++) observer.observe(elements[i]);
  });
}

export function watchArtwork(page, visits, kind) {
  if (!visits) return;
  const resources = new Map();
  const requests = new WeakMap();
  const visit = { kind, visibilityBasis: 'element-exposure', frameAttribution: 'unknown', resources: [], states: [] };
  let count = 0;
  visits.push(visit);
  function resource(url) {
    if (!resources.has(url)) {
      const item = { url, visibility: 'unknown', requests: [] };
      resources.set(url, item);
      visit.resources.push(item);
    }
    return resources.get(url);
  }
  function start(request) {
    const type = request.resourceType();
    if (!['image', 'media', 'fetch', 'xhr'].includes(type) || !/^(https?|file):/.test(request.url())) return;
    if (++count > 1024) {
      visit.requestsCapped = true;
      return;
    }
    const item = { type, afterState: visit.states.at(-1)?.afterFrame ?? null, outcome: 'pending' };
    resource(request.url()).requests.push(item);
    requests.set(request, item);
  }
  page.on('request', start);
  page.on('response', response => {
    const item = requests.get(response.request());
    if (!item) return;
    item.status = response.status();
    item.mime = response.headers()['content-type']?.split(';')[0];
    if (item.status >= 400) item.outcome = 'failed';
  });
  function finish(request) {
    const item = requests.get(request);
    if (!item) return;
    item.finishedAfterState = visit.states.at(-1)?.afterFrame ?? null;
    if (request.failure()) item.outcome = 'failed';
    else if (request.redirectedTo()) item.outcome = 'redirected';
    else item.outcome = item.status >= 200 && item.status < 300 ? 'loaded' : 'failed';
  }
  page.on('requestfinished', finish);
  page.on('requestfailed', finish);
  return {
    stop: () => page.off('request', start),
    async observe(afterFrame) {
      const { preloads, ...observation } = await page.evaluate(artworkState)
        .catch(() => ({ unavailable: true, subjects: [], preloads: [] }));
      visit.states.push({ afterFrame, ...observation });
      for (const url of preloads) resource(url).preload = true;
      for (const { url, visibility } of observation.subjects) {
        if (url && visibility === 'visible') resource(url).visibility = visibility;
      }
    },
  };
}
