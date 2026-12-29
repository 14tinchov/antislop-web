import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { observeEntry, openingClock } from '../src/entry-availability.mjs';
import { inputAtMs, sampleAtMs } from '../src/wheel-reveal.mjs';
import { serveOpenings } from '../test-support/interactive-opening.mjs';

const profiles = { desktop: [1440, 900], tablet: [768, 1024], mobile: [390, 844] };
const siblings = ['heading', 'info'];
const cases = [
  ['active', 'stage', siblings, 'unresolved'],
  ['inert', 'stage', siblings, 'unresolved'],
  ['choice', 'stage', ['heading', 'silent', 'audio', 'credits'], 'unresolved'],
  ['drift', 'stage', siblings, 'unresolved'],
  ['loader', 'loader', [], 'unresolved'],
  ['ordinary', 'body', siblings, 'available-candidate'],
  ['missing', 'body', siblings, 'available-candidate'],
  ['fade', 'body', siblings, 'available-candidate'],
  ['dialog', 'dialog', ['decline'], 'available-candidate'],
];

function hits() {
  const owner = (x, y) => {
    const element = document.elementFromPoint(x, y);
    return element.id || element.localName;
  };
  const counts = {};
  for (const x of [.1, .3, .5, .7, .9]) for (const y of [.1, .3, .5, .7, .9]) {
    const id = owner(innerWidth * x, innerHeight * y);
    counts[id] = (counts[id] ?? 0) + 1;
  }
  const exposed = [...document.querySelectorAll('h1,button,a')].filter(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return owner(x + width / 2, y + height / 2) === element.id;
  });
  return {
    counts, center: owner(innerWidth / 2, innerHeight / 2), exposed: exposed.map(e => e.id),
    heading: exposed.find(e => e.localName === 'h1')?.innerText ?? null,
    timeOrigin: performance.timeOrigin, scroll: [scrollX, scrollY], viewport: [innerWidth, innerHeight],
  };
}

async function seek(page, ms) {
  await page.evaluate(time => {
    for (const animation of document.getAnimations()) {
      if (time >= animation.effect.getComputedTiming().endTime) {
        animation.playbackRate = 1;
        animation.finish();
      } else {
        // Pausing would hide a running fade from the opening observer.
        animation.playbackRate = 0;
        animation.currentTime = time;
      }
    }
  }, ms);
}

const digest = png => createHash('sha256').update(png).digest('hex');

async function opening(page, viewport, [name, owner, exposed, status]) {
  await seek(page, 0);
  const initial = await page.evaluate(hits);
  assert.equal(initial.heading, exposed.includes('heading') ? 'Morning' : null);
  assert.equal(initial.center, owner);
  assert.ok(initial.counts[owner] >= 20);
  assert.deepEqual(initial.exposed, exposed);
  const images = [];
  const entry = await observeEntry(page, {
    maxMs: inputAtMs,
    save: (sample, png) => images.push(digest(png)),
  });
  assert.equal(entry.status, status);
  assert.equal(images[0], images[1], 'a second identical screenshot');
  const samples = entry.samples.map(({ id, phase, before, after, delta }) => {
    for (const frame of [before, after]) {
      assert.equal(frame.timeOrigin, initial.timeOrigin);
      assert.deepEqual(frame.viewport, viewport);
      assert.deepEqual(frame.scroll, [0, 0]);
      assert.equal(frame.exposed, exposed.length);
      assert.equal(frame.cover, Number(owner === 'stage' || owner === 'loader'));
    }
    const { ready, cover, exposed: count, paintedCover, paintTransition } = after;
    return { id, phase, ready, cover, exposed: count, paintedCover, paintTransition, delta };
  });
  if (name === 'fade') {
    assert.equal(samples[0].paintedCover, 1);
    assert.equal(samples[0].paintTransition, 1);
    assert.equal(samples.at(-1).paintedCover, 0);
    assert.equal(samples.at(-1).paintTransition, 0);
    assert.notEqual(images[0], images.at(-1));
  }
  assert.equal(samples.at(-1).phase, status === 'unresolved' ? 'loading-candidate' : 'content-candidate');
  assert.equal(entry.selected, status === 'unresolved' ? null : samples.length - 1);

  await seek(page, inputAtMs);
  await page.mouse.move(...viewport.map(n => n / 2));
  const before = await page.evaluate(hits);
  assert.deepEqual(before, initial);
  const start = digest(await page.screenshot());
  assert.equal(start, images.at(-1));
  return { status: entry.status, selected: entry.selected, samples, initial: images[0], second: images[1], before, start };
}

async function trial(page, url, stimulus, viewport, expected) {
  const [name, owner] = expected;
  const failures = [];
  page.on('response', response => {
    if (response.status() >= 400) failures.push([response.request().resourceType(), response.status()]);
  });
  await page.addInitScript(() => {
    window.inputs = { wheels: [], clicks: 0 };
    addEventListener('wheel', event => inputs.wheels.push({
      trusted: event.isTrusted, deltaY: event.deltaY, target: event.target.id || event.target.localName,
    }), true);
    addEventListener('click', () => inputs.clicks++, true);
  });
  const response = await page.goto(url);
  assert.equal(response.status(), 200);
  assert.equal(page.url(), url);
  const { before, start, ...entry } = await opening(page, viewport, expected);
  if (stimulus !== 'idle') {
    await page.mouse.wheel(0, 600);
    await page.waitForFunction(() => inputs.wheels.length, null, { timeout: 2500 });
  }
  await seek(page, sampleAtMs);
  const after = await page.evaluate(hits);
  const inputs = await page.evaluate(() => window.inputs);
  const end = await page.screenshot();
  assert.equal(page.url(), url);
  assert.deepEqual(failures, name === 'missing' ? [['image', 404]] : []);
  assert.equal(inputs.clicks, 0);
  assert.deepEqual(inputs.wheels, stimulus === 'idle' ? [] : [{ trusted: true, deltaY: 600, target: owner }]);
  const changedScene = name === 'active' && stimulus !== 'idle';
  assert.deepEqual(after, { ...before, heading: changedScene ? 'Evening' : before.heading });
  const { data, width, height } = PNG.sync.read(end);
  const center = (width * (height / 2) + width / 2) * 4;
  const rgb = [...data.subarray(center, center + 3)];
  const coral = changedScene || name === 'drift';
  const background = ['loader', 'dialog'].includes(name) ? [255, 255, 255] : [135, 206, 235];
  assert.deepEqual(rgb, coral ? [255, 127, 80] : background);
  const finish = digest(end);
  assert.equal(finish !== start, coral);
  return {
    stimulus, http: response.status(), failures, ...entry, before: { ...before, png: start, ms: inputAtMs },
    inputs, after: { ...after, png: finish, rgb, ms: sampleAtMs },
  };
}

test('fixed opening diagnosis with fresh idle, wheel and repeat documents', async t => {
  const { origin, visits } = await serveOpenings(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let elapsed;
  t.mock.method(openingClock, 'now', () => elapsed);
  t.mock.method(openingClock, 'wait', (page, ms) => {
    elapsed += ms;
    return seek(page, elapsed);
  });
  for (const [profile, viewport] of Object.entries(profiles)) {
    const [width, height] = viewport;
    let active;
    for (const expected of cases) {
      const [name] = expected;
      await t.test(`${profile} ${name}`, async () => {
        const firstVisit = visits.length;
        const trials = [];
        for (const stimulus of ['idle', 'wheel', 'repeat']) {
          const page = await browser.newPage({ viewport: { width, height } });
          page.setDefaultTimeout(5000);
          try {
            elapsed = 0;
            trials.push(await trial(page, `${origin}/${name}`, stimulus, viewport, expected));
          } finally {
            await page.close();
          }
        }
        assert.deepEqual(visits.slice(firstVisit), Array(3).fill(`/${name}`));
        assert.equal(new Set(trials.map(run => run.before.timeOrigin)).size, 3);
        assert.equal(new Set(trials.map(run => run.initial)).size, 1);
        assert.equal(new Set(trials.map(run => run.before.png)).size, 1);
        const [idle, wheel, repeat] = trials;
        assert.equal(repeat.after.png, wheel.after.png);
        assert.equal(wheel.after.png !== idle.after.png, name === 'active');
        if (name === 'active') active = idle.initial;
        if (name === 'inert') assert.equal(idle.initial, active, 'identical fixed openings');
        if (process.env.CAP23_REPORT === '1') console.log(JSON.stringify({ profile, name, trials }));
      });
    }
  }
});
