import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { capturePointerFollow } from '../src/pointer-follow-probe.mjs';

const viewport = [640, 400];
const artwork = `<style>
  body { height: 200vh; margin: 0 }
  svg { position: absolute; top: 100px; left: 120px; background: navy }
  </style><svg width="320" height="200"></svg>`;

async function fixture(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const contextOptions = { viewport: { width: 640, height: 400 } };
  const context = await browser.newContext(contextOptions);
  const url = 'https://probe.invalid/';
  return async (html, expected = viewport) => {
    const isolateLocal = ctx => ctx.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }));
    const trace = await capturePointerFollow({
      context, contextOptions, isolateLocal, url, viewport: expected, captureId: 'capture',
    });
    assert.deepEqual(browser.contexts(), [context]);
    assert.deepEqual(context.pages(), []);
    return trace;
  };
}

test('two independent pointer paths move painted artwork while the parked pointer stays still', async t => {
  const capture = await fixture(t);
  const trace = await capture(`${artwork}<script>
    const art = document.querySelector('svg');
    art.onpointermove = event => {
      if (event.isTrusted) art.style.translate = event.clientX > 350 ? '32px' : '0px';
    };
    art.onpointerleave = () => art.style.translate = '-16px';
  </script>`);
  assert.deepEqual(trace.trials.map(t => t.stimulus), ['idle', 'path', 'path']);
  assert.deepEqual(trace, { version: 1, captureId: 'capture', viewport, trials: trace.trials });
  for (const { stimulus, box, samples } of trace.trials) {
    assert.deepEqual(box, [120, 100, 320, 200]);
    assert.deepEqual(samples.map(s => s.phase), ['center', 'edge', 'hold', 'return', 'settle', 'leave', 'end']);
    const shifts = stimulus === 'path' ? [0, 32, 32, 0, 0, -16, -16] : Array(7).fill(0);
    assert.deepEqual(samples.map(s => s.x), shifts.map(dx => 280 + dx));
    assert.deepEqual(samples.map(s => s.paint), shifts.map(dx => Math.abs(dx) / 320));
    assert.equal(samples[0].ms, 0);
    for (const i of [1, 3, 5]) {
      assert.ok(samples[i].ms > samples[i - 1].ms);
      assert.ok(samples[i + 1].ms - samples[i].ms >= 250);
    }
  }
});

test('autonomous translation remains visible in the idle control and both paths', async t => {
  const capture = await fixture(t);
  const { trials } = await capture(`<style>
    @keyframes drift { to { transform: translateX(160px) } }
    div { position: absolute; left: 80px; top: 100px; width: 240px; height: 160px;
      background: navy; pointer-events: none; animation: drift 4s linear forwards }
    </style><div data-motion-role="artwork"></div>`);
  assert.equal(trials.length, 3);
  for (const { samples } of trials) {
    assert.ok(samples.at(-1).x - samples[0].x > 30);
    assert.ok(samples.at(-1).paint > .1);
  }
});

test('a compromised visit invalidates the comparison even when the scroll offset recovers', async t => {
  const capture = await fixture(t);
  for (const html of [
    `${artwork}<script>onpointermove = e => {
      if (e.clientX > 350) { scrollTo(0, 80); scrollTo(0, 0) }
    }</script>`,
    `${artwork}<script>onpointermove = () => location.hash = 'other'</script>`,
    `${artwork}<div style="position:absolute;inset:100px 200px;background:black;pointer-events:none"></div>`,
    `<button>${artwork}</button>`,
  ]) assert.deepEqual((await capture(html)).trials, [], html);
  assert.deepEqual((await capture(artwork, [800, 600])).trials, []);
});
