import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { install, workspace } from './packages.mjs';

const viewport = { width: 600, height: 400 };
const budgetMs = 15_000;
const windows = [[0, 1200], [1800, 3000]];
const cases = [
  { name: 'delayed-wheel', wheelAt: 1500, early: 'none', late: 'wheel', coverage: 'measured' },
  { name: 'timer', revealAt: 2400, early: 'none', late: 'timed', coverage: 'unverified' },
  { name: 'static', early: 'none', late: 'none', coverage: 'unverified' },
  { name: 'background', animate: true, early: 'ambient', late: 'ambient', coverage: 'unverified' },
  { name: 'native', native: true, early: 'native', late: 'native', coverage: 'measured' },
  { name: 'beyond-budget', wheelAt: budgetMs + 1000, early: 'none', late: 'none', coverage: 'unverified' },
];

async function visit(browser, pkg, native) {
  const page = await browser.newPage({ viewport });
  await page.setContent(`<!doctype html><style>
    body { margin: 0 }
    section:not([hidden]) { display:grid; height:100vh; place-items:center; font:48px sans-serif }
    #first { background:#fcdca4 } #last { background:#a0d0fc }
    aside { position:fixed; inset:0 0 auto; height:32px; background:#111 }
  </style><main><section id="first">Opening</section>
    <section id="last" ${native ? '' : 'hidden'}>Destination</section></main><aside></aside>`);
  const opening = await pkg.observeEntry(page);
  assert.equal(opening.status, 'available-candidate');
  return { page, opening };
}

function arm({ animate, wheelAt, revealAt }) {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const panel = () => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.id;
  const events = [];
  addEventListener('wheel', event => events.push({
    ms: elapsed(), deltaY: event.deltaY, trusted: event.isTrusted,
  }), { capture: true, passive: true });
  const reveal = () => {
    document.querySelector('#first').hidden = true;
    document.querySelector('#last').hidden = false;
  };
  if (wheelAt) setTimeout(() => addEventListener('wheel', reveal), wheelAt);
  if (revealAt) setTimeout(reveal, revealAt);
  if (animate) document.querySelector('aside').animate({ background: ['#111', '#fff'] },
    { duration: 4000, iterations: Infinity, direction: 'alternate' });
  window.sample = async at => {
    await new Promise(resolve => setTimeout(resolve, at - elapsed()));
    return { ms: elapsed(), panel: panel(), y: scrollY, max: document.scrollingElement.scrollHeight - innerHeight,
      events: events.splice(0) };
  };
}

async function frame(page, at) {
  const state = await page.evaluate(at => window.sample(at), at);
  assert.ok(Math.abs(state.ms - at) <= 200, `Unmatched sample at ${state.ms}ms, expected ${at}ms`);
  const { data, width } = PNG.sync.read(await page.screenshot());
  const color = y => {
    const offset = 4 * (width * y + 20);
    return data.toString('hex', offset, offset + 3);
  };
  const paint = color(200);
  assert.equal(paint, { first: 'fcdca4', last: 'a0d0fc' }[state.panel]);
  return { ...state, paint, background: color(10) };
}

async function trial({ page, opening }, fixture, wheelProbe) {
  await page.evaluate(arm, fixture);
  const samples = [];
  for (const [start, end] of windows) {
    const reset = samples.at(-1)?.after.y > 0;
    if (reset) await page.evaluate(() => scrollTo(0, 0));
    const before = await frame(page, start);
    assert.equal(before.panel, 'first');
    assert.equal(before.y, 0);
    assert.equal(before.max, fixture.native ? viewport.height : 0);
    assert.deepEqual(before.events, []);
    const probe = wheelProbe && await wheelProbe(page, [viewport.width, viewport.height], () => null);
    const after = await frame(page, end);
    if (probe) {
      assert.equal(probe.event?.trusted, true);
      assert.equal(probe.context.maxScrollY, before.max);
      assert.equal(probe.samples[0].scrollY, before.y);
      assert.equal(probe.samples.at(-1).scrollY, after.y);
      assert.equal(after.events.length, 1);
      const [event] = after.events;
      assert.ok(event.ms >= before.ms && event.ms < start + 600);
      assert.ok(event.trusted && event.deltaY > 0 && event.deltaY === probe.input.deltaY);
    } else assert.deepEqual(after.events, []);
    samples.push({ reset, before, after, probe });
  }
  await page.close();
  return { opening, samples };
}

function response(control, input) {
  const idle = control.after;
  const wheel = input.after;
  assert.equal(idle.y, 0);
  assert.equal(idle.max, control.before.max);
  assert.equal(wheel.max, input.before.max);
  assert.equal(wheel.y, wheel.max);
  const ambient = idle.background !== control.before.background;
  assert.equal(ambient, wheel.background !== input.before.background);
  if (idle.panel === 'last') {
    assert.equal(wheel.panel, 'last');
    return 'timed';
  }
  if (wheel.panel === 'last') return wheel.y > 0 ? 'native' : 'wheel';
  return ambient ? 'ambient' : 'none';
}

async function pair(browser, pkg, { name, early, late, coverage, ...fixture }) {
  const started = performance.now();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(`${name}: shared probe deadline exceeded`)), budgetMs);
  });
  async function measure() {
    const visits = await Promise.all([visit(browser, pkg, fixture.native), visit(browser, pkg, fixture.native)]);
    const [control, input] = await Promise.all([
      trial(visits[0], fixture), trial(visits[1], fixture, pkg.wheelProbe),
    ]);
    const elapsedMs = Math.ceil(performance.now() - started);
    const events = input.samples.flatMap(sample => sample.after.events);
    const forward = events.filter(event => event.deltaY > 0).length;
    const reverse = events.filter(event => event.deltaY < 0).length;
    assert.ok(visits.length <= 3 && forward <= 4 && reverse <= 1 && elapsedMs <= budgetMs);
    const responses = input.samples.map((sample, i) => response(control.samples[i], sample));
    const measured = responses.some(result => result === 'wheel' || result === 'native');
    const actual = { early: responses[0], late: responses[1], wheelCoverage: measured ? 'measured' : 'unverified',
      journey: 'unverified' };
    return { name, fixture, expected: { early, late, wheelCoverage: coverage, journey: 'unverified' }, actual,
      cost: { visits: visits.length, forward, reverse, elapsedMs }, control, input };
  }
  try {
    return await Promise.race([measure(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const root = await workspace();
const file = join(root, 'receptivity.json');
const pkg = await install(root, 'HEAD');
const browser = await chromium.launch({ channel: 'chromium' });
const rows = [];
try {
  for (const fixture of cases) rows.push(await pair(browser, pkg, fixture));
} finally {
  await browser.close();
}
await writeFile(file, JSON.stringify({ viewport, budgetMs, windows, rows }, null, 2));
console.error('Private evidence:', file);
console.table(rows.map(({ name, actual, cost }) => ({ name, ...actual, ...cost })));
const check = predictions => assert.deepEqual(predictions, rows.map(row => row.expected));
check(rows.map(row => row.actual));
assert.throws(() => check(rows.map(({ actual }) => ({ ...actual, wheelCoverage: 'unverified' }))), assert.AssertionError);
assert.throws(() => check(rows.map(({ input, actual }) => input.samples[0].before.max === 0
  ? { ...actual, journey: 'complete' } : actual)), assert.AssertionError);
console.log('Rejected always abstain and zero range complete.');
