import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { assessCoverage } from '../src/coverage.mjs';
import { captureOrderedScroll } from '../src/ordered-scroll.mjs';
import { sceneSession } from '../src/scene-session.mjs';
import { captureNarrativeVideo } from '../src/narrative-recording.mjs';
import { observe } from '../scripts/journey-matrix/observe.mjs';
import { cases } from '../scripts/journey-matrix/cases.mjs';
import { captureGaps } from '../src/attempt.mjs';
import { videoGap } from '../src/capture-scope.mjs';
import { startMotionRecording } from '../src/motion-recording.mjs';
import { comparePaintedInteractions } from '../src/animation-architecture.mjs';

function dragPaint({ data, width, height }) {
  let suspect;
  let blueRow;
  for (let y = 0; y < height; y++) {
    let red = 0, blue = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r > 200 && b < 50) {
        suspect ??= { x, y, rgb: [r, g, b] };
        if (g < 50) red++;
      }
      if (b > 200 && r < 50 && g < 50) blue++;
    }
    if (red > width / 2) return { redRow: y, red, suspect };
    if (blue > width / 2) blueRow ??= y;
  }
  return { blueRow, suspect };
}

test('pressed drag survives recording without painting over the journey', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pressed-drag-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const target = new URL('https://scene.test/');
  for (const profile of ['desktop', 'mobile']) {
    const mobile = profile === 'mobile';
    const context = await browser.newContext({ viewport: { width: 600, height: 400 }, isMobile: mobile, hasTouch: mobile });
    t.after(() => context.close());
    await context.route('https://scene.test/**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{margin:0}section{height:80vh}canvas{position:absolute;left:0;top:94vh;width:100%;height:25vh;touch-action:pan-y}</style>
      <main><section>Drag to turn the painted dial<canvas></canvas></section><section>End of the journey</section></main>
      <script>
        const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
        let start;
        function paint(color) { ctx.fillStyle = color; ctx.fillRect(0,0,300,150); }
        paint('blue');
        if (location.pathname === '/replace') addEventListener('scroll', () => {
          if (scrollY > innerHeight / 2) canvas.replaceWith(canvas.cloneNode());
        });
        canvas.onpointerdown = e => { start = e.clientX; canvas.setPointerCapture(e.pointerId); };
        if (location.pathname !== '/frozen') canvas.onpointermove = e => {
          if (e.buttons && Math.abs(e.clientX - start) > 60) paint(e.clientX > start ? 'red' : 'blue');
        };
      </script>` }));
    const out = await mkdtemp(join(dir, profile));
    const run = async (recordMotion, path = '/') => captureOrderedScroll(context, new URL(path, target),
      recordMotion && path === '/' ? out : await mkdtemp(join(dir, profile)), profile, { settleMs: 0, recordMotion });
    const plain = await run(false);
    const recorded = await run(true);
    assert.equal(plain.paintedInteractions[0]?.status, 'measured', `${profile} ordered drag`);
    assert.ok(plain.paintedInteractions[0].samples[0].clock >= plain.frames.at(-1).clock);
    assert.equal(recorded.paintedInteractions[0]?.status, 'measured', `${profile} recorded drag`);
    const compare = candidate => comparePaintedInteractions(plain, candidate, profile).status;
    assert.equal(compare(recorded), 'observed');
    assert.equal(recorded.motionVideo.status, 'captured');
    const samples = recorded.paintedInteractions[0].samples;
    assert.ok(samples[0].clock >= recorded.motionVideo.telemetry.at(-1).pageClock);
    const paint = async frame => dragPaint(PNG.sync.read(await readFile(join(out, frame.image))));
    const pressed = await paint(samples.find(s => s.phase === 'forward-active'));
    assert.ok(pressed.redRow !== undefined, `${profile} pressed canvas: ${JSON.stringify(pressed)}`);
    let sawBlue = false, reported = false;
    for (const frame of recorded.motionVideo.frames) {
      const result = await paint(frame);
      const details = `${frame.image}: ${JSON.stringify(result)}`;
      assert.equal(result.redRow, undefined, details);
      if (result.suspect && !reported) {
        t.diagnostic(details);
        reported = true;
      }
      sawBlue ||= result.blueRow !== undefined;
    }
    assert.ok(sawBlue, `${profile} recording never showed the blue canvas`);
    const frozen = await run(false, '/frozen');
    const missing = await run(true, '/replace');
    assert.equal(missing.motionVideo.status, 'captured');
    const coverage = orderedScroll => assessCoverage({
      settings: { profiles: { [profile]: [600, 400] }, fullScroll: true },
      runs: { [profile]: { status: 'captured', viewport: [600, 400], samples: [{ inViewport: true }], orderedScroll } },
    }).profiles[profile].paintedDrag;
    assert.equal(compare(frozen), 'different');
    assert.match(coverage(frozen).reason, /frozen/);
    assert.equal(compare(missing), 'unverified');
    assert.equal(compare({ ...recorded, paintedInteractions: [] }), 'unverified');
    assert.equal(coverage(missing).status, 'unverified');
    assert.match(coverage(missing).reason, mobile ? /Touch drag/ : /Mouse drag/);
    for (const phase of ['forward-settled', 'reverse-active', ...(mobile ? [] : ['hover'])]) {
      const altered = structuredClone(recorded);
      altered.paintedInteractions[0].samples.find(s => s.phase === phase).changedFraction = phase === 'forward-settled' ? 0 : 1;
      assert.equal(compare(altered), phase === 'hover' ? 'unverified' : 'different', phase);
    }
  }
});

test('concurrent motion thumbnails preserve the live viewport and document travel', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'motion-viewport-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const viewport = { width: 720, height: 480 };
  const page = await browser.newPage({ viewport });
  await page.setContent(`<!doctype html><style>body{margin:0}section{height:100vh}</style>
    <main>${'<section>Chapter</section>'.repeat(4)}</main>`);
  await page.evaluate(() => {
    scrollTo(0, 960);
    window.sizes = new Set();
    const observe = () => sizes.add([innerWidth, innerHeight, document.scrollingElement.scrollHeight - innerHeight].join(','));
    observe();
    addEventListener('resize', observe);
    setInterval(observe, 4);
  });
  const surface = {
    root: await page.evaluateHandle(() => document.scrollingElement),
    read: await page.evaluateHandle(() => () => ({ connected: true, mixed: false })),
  };
  const recording = startMotionRecording(page, dir, 'desktop');
  const screenshots = [];
  await recording.bind(surface, { observe() { screenshots.push(page.screenshot()); } });
  await page.waitForFunction(() => window.sizes.size > 1, null, { timeout: 2500 })
    .catch(error => { if (error.name !== 'TimeoutError') throw error; });
  const result = await recording.stop('bottom');
  await Promise.all(screenshots);
  const sizes = await page.evaluate(() => [...window.sizes]);
  await page.close();
  assert.deepEqual(sizes, ['720,480,1440']);
  assert.equal(result.status, 'captured');
  for (const frame of result.frames) {
    const bytes = await readFile(join(dir, frame.image));
    assert.equal(bytes.readUInt32BE(16), 640);
    assert.equal(bytes.readUInt32BE(20), 427);
  }
});

test('concurrent videos stop at 448 in the app without chaining into the 40px document', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'recorded-shell-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const fixture = cases.find(row => row.name === 'combined-shell-visible');
  const target = new URL('https://scene.test/');
  const viewport = { width: 600, height: 400 };
  const [fast, slow, desktop, mobile] = await Promise.all([10, 95, 'desktop', 'mobile'].map(async mode => {
    const out = await mkdtemp(join(dir, `${mode}-`));
    const context = await browser.newContext({ viewport,
      isMobile: mode === 'mobile', hasTouch: mode === 'mobile' });
    try {
      await context.route(target.href, route => route.fulfill({ contentType: 'text/html', body: fixture.html }));
      const offsets = [];
      const wheels = [];
      await context.exposeFunction('offset', (y, doc, type) => {
        offsets.push([y, doc]);
        if (type === 'wheel') wheels.push(y);
      });
      await context.addInitScript(() => {
        const report = event => window.offset(document.querySelector('main').scrollTop, scrollY, event.type);
        addEventListener('scroll', report, true);
        // A passive listener can see the compositor's post-wheel offset.
        addEventListener('wheel', report, { capture: true, passive: false });
      });
      const narrative = typeof mode === 'number';
      const trace = narrative
        ? await captureNarrativeVideo(context, target, out, { intervalMs: mode, targetDurationMs: 1200, maxDurationMs: 6500 })
        : await captureOrderedScroll(context, target, out, mode, { recordMotion: true, settleMs: 0 });
      assert.equal(trace.status, 'captured', `${mode}: ${trace.reason ?? trace.termination}`);
      assert.deepEqual(offsets.at(-1), [448, 0]);
      assert.ok(offsets.every(([, doc]) => doc === 0));
      assert.ok(wheels.every(y => y < 448));
      if (mode !== 'mobile') assert.equal(wheels.length, trace.ownership.inputs.length);
      assert.ok(trace.ownership.inputs.every(({ before }) => before.y < 448 && before.max === 448));
      const video = narrative ? trace : trace.motionVideo;
      assert.equal(video.status, 'captured');
      assert.deepEqual([...(await readFile(join(out, video.video))).subarray(0, 4)], [26, 69, 223, 163]);
      const rows = narrative ? video.samples : video.telemetry;
      assert.equal(rows[0].y, 0);
      assert.equal(rows.at(-1).y, 448);
      assert.ok(rows.every(row => row.root === 'nested' && row.max === 448 && row.documentY === 0));
      if (narrative) assert.equal(video.coverage.complete, true);
      else assert.ok(video.frames.length >= 2);
      return trace;
    } finally {
      await context.close();
    }
  }));
  const size = [600, 400];
  for (const narrativeVideo of [fast, slow]) {
    const run = { status: 'captured', viewport: size, orderedScroll: desktop, narrativeVideo };
    assert.equal(videoGap('desktop', run, size), undefined);
    const different = structuredClone(run);
    const selection = different.narrativeVideo.ownership.selection;
    selection.candidates[selection.selected].box.left++;
    assert.ok(videoGap('desktop', different, size));
    const mixed = structuredClone(run);
    mixed.orderedScroll.motionVideo.telemetry[1].documentY = 15;
    assert.ok(videoGap('desktop', mixed, size));
  }
  assert.equal(videoGap('mobile', { status: 'captured', viewport: size, orderedScroll: mobile }, size), undefined);
});

test('a replaced app, mixed travel or transient navigation invalidates recorded evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'invalid-videos-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const fixture = cases.find(row => row.name === 'combined-shell-visible');
  const target = new URL('https://scene.test/');
  for (const change of ['main.replaceWith(main.cloneNode(true))', 'scrollTo(0, 40)',
    `history.pushState({}, '', '#away'); history.replaceState({}, '', '/')`]) {
    const body = `${fixture.html}<script>
      const main = document.querySelector('main');
      main.addEventListener('scroll', () => { ${change} }, {once:true});
    </script>`;
    const context = await browser.newContext({ viewport: { width: 600, height: 400 } });
    try {
      await context.route(target.href, route => route.fulfill({ contentType: 'text/html', body }));
      const [ordered, narrative] = await Promise.all([
        captureOrderedScroll(context, target, dir, 'desktop', { recordMotion: true, settleMs: 0, gestureWaitMs: 100 }),
        captureNarrativeVideo(context, target, dir, { maxDurationMs: 3000, targetDurationMs: 1000 }),
      ]);
      assert.notEqual(ordered.status, 'captured', change);
      assert.notEqual(ordered.motionVideo.status, 'captured', change);
      assert.notEqual(narrative.status, 'captured', change);
      assert.equal(narrative.coverage.complete, false, change);
    } finally {
      await context.close();
    }
  }
});

test('one pixel of movement in another root prevents recovery', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mixed-travel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const html = `<!doctype html><style>
    body {margin:0} section {height:402px;background:#ddd}
    aside {position:fixed;top:0;width:100px;height:100px;overflow:auto} div {height:101px}
  </style><section id="terminal">Tiny travel</section><aside data-root="panel"><div>Panel</div></aside>
  <script>addEventListener('scroll', () => document.querySelector('aside').scrollTop = 1)</script>`;
  const { trace, offsets, reached } = await observe(browser, { captureOrderedScroll }, { html }, 'desktop', dir, {
    bindRoot: page => page.evaluateHandle(() => document.scrollingElement),
  });
  assert.deepEqual(offsets, { document: [2, 2], panel: [1, 1] });
  assert.equal(reached, null);
  assert.equal(trace.status, 'partial');
  const run = { status: 'captured', orderedScroll: trace };
  assert.ok(captureGaps('desktop', run, { fullScroll: true }, { checkOpening: false }).length);
});

test('short native recordings require a visible terminal even at one or two pixels', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'short-native-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  for (const range of [1, 2]) for (const covered of [false, true]) {
    const html = `<!doctype html><style>
      body {margin:0} section {height:${400 + range}px;background:#ddd}
      aside {position:fixed;bottom:0;width:100%;height:10px;background:#aaa}
    </style><section id="terminal">Short page</section>${covered ? '<aside></aside>' : ''}`;
    const { trace, visible, offsets } = await observe(browser, { captureNarrativeVideo }, { html }, 'narrative', dir, {
      bindRoot: page => page.evaluateHandle(() => document.scrollingElement),
    });
    assert.deepEqual(offsets.document, [range, range]);
    assert.equal(visible, !covered);
    assert.equal(trace.coverage.coordinate, 'native');
    assert.equal(trace.coverage.complete, !covered);
    assert.equal(trace.status, covered ? 'partial' : 'captured');
  }
});

test('without paint, pending touch settles before the next input decision', async () => {
  const position = y => ({ y, max: 448, connected: true, mixed: false, tops: [-y] });
  const ownership = { observations: [position(0)], reason: null, inputs: [] };
  let live = position(0), gestures = 0;
  const surface = {
    ownership, point: async () => ({ x: 300, y: 240 }),
    read: { evaluate: async read => read(() => live) },
  };
  const page = { async waitForTimeout() {
    if (live.y === 446) live = position(448);
  } };
  const cdp = { async send(_, { type }) {
    if (type === 'touchEnd') {
      gestures++;
      live = position(446);
    }
  } };
  const session = sceneSession(page, surface, { touch: true, cdp, onInput() {} });
  assert.equal(await session.dispatch(80), 'sent');
  ownership.observations.push(live);
  assert.equal(await session.dispatch(80), 'bottom');
  assert.equal(gestures, 1);
  assert.equal(ownership.observations.at(-1).y, 446);
  assert.deepEqual(ownership.inputs, [{ before: position(0), delta: 80 }]);
});

test('touch inertia settles before sampling and movement during paint stays distinct', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'scene-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 600, height: 400 }, hasTouch: true });
  const target = new URL('https://scene.test/');
  await context.route(target.href, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <style>body{margin:0;height:440px}main{position:fixed;inset:0;overflow:auto}section{height:424px}</style>
    <main><section>Opening</section><section>End</section></main>` }));
  const unbound = await captureOrderedScroll(context, target, dir, 'mobile', {
    bindRoot: async () => null, settleMs: 0, maxGestures: 2,
  });
  assert.equal(unbound.status, 'partial');
  assert.equal(unbound.ownership.binding, 'unresolved');
  assert.equal(unbound.ownership.inputs.length, 0);
  for (const mixed of [false, true]) {
    let gestures = 0;
    const trace = await captureOrderedScroll({
      async newPage() {
        const page = await context.newPage();
        const wait = page.waitForTimeout.bind(page);
        page.waitForTimeout = async ms => {
          if (gestures === 1 && ms > 0) {
            page.waitForTimeout = wait;
            await page.evaluate(() => document.querySelector('main').scrollTop++);
          }
          return wait(ms);
        };
        const screenshot = page.screenshot.bind(page);
        page.screenshot = async options => {
          if (gestures === 2) await page.evaluate(mixed => {
            document.querySelector('main').scrollTop = 448;
            if (mixed) scrollTo(0, 40);
          }, mixed);
          return screenshot(options);
        };
        return page;
      },
      async newCDPSession(page) {
        return {
          async send(_, { type }) {
            if (type === 'touchEnd') await page.evaluate(count => {
              if (count <= 2) document.querySelector('main').scrollTop = count === 1 ? 199 : 446;
              else scrollTo(0, 40);
            }, ++gestures);
          },
          async detach() {},
        };
      },
    }, target, dir, 'mobile', {
      bindRoot: page => page.evaluateHandle(() => document.querySelector('main')),
      settleMs: 0, gestureWaitMs: 0, maxGestures: 3,
    });
    assert.equal(trace.frames[1]?.afterY, trace.ownership.inputs[1].before.y, trace.reason);
    assert.equal(trace.frames[1].y, 200);
    assert.equal(trace.frames[2].y, 446);
    assert.equal(trace.frames[2].afterY, 448);
    assert.equal(gestures, 2);
    assert.equal(trace.frames.at(-1).documentY, mixed ? 40 : 0);
    assert.equal(trace.frames.at(-1).y, 448);
    assert.equal(trace.status, mixed ? 'partial' : 'captured');
    assert.deepEqual(trace.ownership.inputs.map(({ before, delta }) => [before.y, delta]), [[0, 40], [200, 40]]);
  }
});
