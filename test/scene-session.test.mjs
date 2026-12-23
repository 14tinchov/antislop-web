import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { captureOrderedScroll } from '../src/ordered-scroll.mjs';
import { sceneSession } from '../src/scene-session.mjs';
import { captureNarrativeVideo } from '../src/narrative-recording.mjs';
import { observe } from '../scripts/journey-matrix/observe.mjs';
import { captureGaps } from '../src/attempt.mjs';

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
