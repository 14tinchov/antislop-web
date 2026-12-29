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
