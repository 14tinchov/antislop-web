const viewport = { width: 600, height: 400 };

export function installObserver() {
  const roots = () => ({
    document: document.scrollingElement,
    ...Object.fromEntries([...document.querySelectorAll('[data-root]')].map(el => [el.dataset.root, el])),
  });

  function terminalVisible() {
    const end = document.querySelector('#terminal') ?? document.body;
    let rect = end.getBoundingClientRect();
    if (end === document.body && end.firstChild.nodeType === Node.TEXT_NODE) {
      const text = document.createRange();
      text.selectNodeContents(end.firstChild);
      rect = [...text.getClientRects()].at(-1);
    }
    const y = rect.bottom - 2;
    if (y < 0 || y >= innerHeight || !end.checkVisibility({ opacityProperty: true })) return false;
    // Hit testing also respects ancestor clipping and the fixed panel over the left edge.
    for (let x = Math.min(innerWidth, rect.right) - 2; x >= Math.max(0, rect.left); x -= 10) {
      const hit = document.elementFromPoint(x, y);
      if (hit === end || (end !== document.body && end.contains(hit))) return true;
    }
    return false;
  }

  addEventListener('DOMContentLoaded', () => {
    const initial = roots();
    const moved = new Set();
    let continuous = true;
    function report() {
      const current = roots();
      const offsets = {};
      for (const [key, el] of Object.entries(current)) {
        offsets[key] = [el.scrollTop, el.scrollHeight - el.clientHeight];
        if (el.scrollTop !== 0) moved.add(key);
      }
      continuous &&= Object.keys(initial).every(key => initial[key] === current[key]);
      const visible = terminalVisible();
      const owner = current.main ? 'main' : 'document';
      const [y, max] = offsets[owner];
      const reached = continuous && visible && moved.size === 1 && y > 0 && y === max ? owner : null;
      window.reportJourney({ offsets, visible, continuous, reached });
    }
    report();
    addEventListener('scroll', report, true);
    new MutationObserver(report).observe(document.body, { childList: true, subtree: true });
  });
}

export async function observe(browser, pkg, fixture, mode, dir, { allowProbes = false } = {}) {
  const mobile = mode === 'mobile';
  const narrative = mode === 'narrative';
  const profile = { viewport, isMobile: mobile, hasTouch: mobile };
  const context = await browser.newContext({ ...profile, ...(narrative && { recordVideo: { dir, size: viewport } }) });
  const url = new URL('https://journey.test/');
  const serve = (ctx, body) => ctx.route('**/*', route => route.request().url() === url.href
    ? route.fulfill({ contentType: 'text/html', body })
    : route.abort());
  let probes = 0;
  async function createProbeContext() {
    const probe = await browser.newContext(profile);
    await serve(probe, fixture.probeHtml ?? fixture.html);
    probes++;
    return probe;
  }
  try {
    await serve(context, fixture.html);
    let observation;
    await context.exposeFunction('reportJourney', value => { observation = value; });
    await context.addInitScript(installObserver);
    const trace = narrative
      ? await pkg.captureNarrativeVideo(context, url, dir, { allowProbes, createProbeContext, maxDurationMs: 6000, targetDurationMs: 1200 })
      : await pkg.captureOrderedScroll(context, url, dir, mode, { allowProbes, createProbeContext, settleMs: 0, maxGestures: 16, gestureWaitMs: 200 });
    if (!observation) throw new Error(`No browser observation for ${fixture.name} ${mode}`);
    return { trace, ...observation, probes };
  } finally {
    await context.close();
  }
}
