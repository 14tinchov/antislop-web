import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { validateResume } from '../src/capture-scope.mjs';
import { captureHeroVisual } from '../src/hero-visual.mjs';
import { serveOpenings } from '../test-support/interactive-opening.mjs';

const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

test('passive mobile opening leaves both sound choices untouched', async t => {
  const { origin, visits } = await serveOpenings(t);
  const out = await mkdtemp(join(tmpdir(), 'mobile-choice-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext(mobile);
  const events = [];
  await context.exposeFunction('report', event => events.push(event));
  await context.addInitScript(() => {
    for (const type of ['touchstart', 'pointerdown', 'click', 'play']) {
      addEventListener(type, () => report(type), true);
    }
    addEventListener('load', () => report(document.querySelectorAll('button').length));
  });
  const trace = await captureHeroVisual(context, new URL('/choice', origin), out, 'mobile');
  assert.equal(trace.entryOnly, true);
  assert.ok(trace.frames.length > 1);
  assert.deepEqual(visits, ['/choice']);
  assert.deepEqual(events, [2]);
  t.diagnostic(`${trace.frames.length} frames, ${trace.status}, one visit, zero activations`);
});

async function approveSilent(page, url, expires) {
  const target = await page.$('#silent');
  const original = await page.evaluateHandle(() => document);
  let available = true;
  return {
    target,
    revoke() { available = false; },
    async use(candidate) {
      if (!available || candidate !== target) return false;
      available = false;
      if (page.url() !== url || page.isClosed()) return false;
      const valid = await target.evaluate((button, doc) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return document === doc && innerWidth === 390 && innerHeight === 844 &&
          navigator.maxTouchPoints > 0 && button.isConnected && button.matches('button#silent:enabled') &&
          document.querySelectorAll('button').length === 2 && document.querySelectorAll('#silent').length === 1 &&
          document.querySelector('button#audio') && document.elementFromPoint(x + width / 2, y + height / 2) === button;
      }, original).catch(() => false);
      if (!valid || performance.now() >= expires) return false;
      await target.tap({ timeout: 1000 });
      return true;
    },
  };
}

async function scene(page) {
  const { data } = PNG.sync.read(await page.screenshot({ clip: { x: 200, y: 400, width: 1, height: 1 } }));
  const state = await page.evaluate(() => ({
    heading: document.querySelector('h1').innerText,
    choice: document.body.dataset.sound ?? null,
    playing: [...document.querySelectorAll('audio,video')].filter(el => !el.paused).length,
    events: window.events,
  }));
  return { ...state, rgb: [...data.subarray(0, 3)] };
}

test('a fresh silent grant changes only the local choice scene', async t => {
  const { origin, visits } = await serveOpenings(t);
  const url = `${origin}/choice`;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const morning = { heading: 'Morning', choice: null, playing: 0, events: [], rgb: [135, 206, 235] };
  const evening = {
    heading: 'Evening', choice: 'silent', playing: 0, rgb: [255, 127, 80],
    events: ['touchstart:silent', 'click:silent'],
  };
  const trials = ['idle', 'approved', 'repeat', 'audio', 'credits', 'external', 'donate', 'consent',
    'replaced', 'ambiguous', 'expired', 'revoked', 'resumed', 'new document', 'wrong profile'];
  for (const trial of trials) {
    const context = await browser.newContext(trial === 'wrong profile' ? {} : mobile);
    const page = await context.newPage();
    let remaining = trial === 'new document' ? 2 : 1;
    await context.route('**/*', route => {
      if (route.request().url() === url && remaining > 0) {
        remaining--;
        return route.continue();
      }
      return route.abort();
    });
    await page.addInitScript(() => {
      window.events = [];
      for (const type of ['touchstart', 'click', 'play']) {
        addEventListener(type, event => window.events.push(`${type}:${event.target.id}`), true);
      }
    });
    await page.goto(url);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', `<a id="external" href="https://example.invalid/">External</a>
        <a id="donate" href="#donate">Donate</a><input type="button" id="consent" value="Accept">`);
    });
    assert.deepEqual(await scene(page), morning, trial);
    const approved = trial === 'approved' || trial === 'repeat';
    if (trial !== 'idle') {
      const grant = await approveSilent(page, url, performance.now() + (trial === 'expired' ? -1 : 5000));
      let candidate = grant.target;
      if (['audio', 'credits', 'external', 'donate', 'consent'].includes(trial)) {
        candidate = await page.$(`#${trial}`);
        assert.ok(candidate);
      }
      if (trial === 'replaced') await candidate.evaluate(el => el.replaceWith(el.cloneNode(true)));
      if (trial === 'ambiguous') await candidate.evaluate(el => el.after(el.cloneNode(true)));
      if (trial === 'revoked') grant.revoke();
      if (trial === 'resumed') {
        const saved = await candidate.evaluate(el => ({ id: el.id, text: el.innerText }));
        const manifest = { options: { mobileOpening: true }, profiles: { mobile: { saved } } };
        validateResume(manifest, { mobileOpening: true });
        candidate = manifest.profiles.mobile.saved;
      }
      if (trial === 'new document') await page.reload();
      assert.equal(await grant.use(candidate), approved, trial);
      if (approved) assert.equal(await grant.use(candidate), false);
    }
    await page.waitForTimeout(300);
    const after = await scene(page);
    assert.deepEqual(after, approved ? evening : morning, trial);
    assert.equal(remaining, 0);
    assert.equal(page.url(), url);
    t.diagnostic(`${trial}: ${JSON.stringify(after)}`);
    await context.close();
  }
  assert.deepEqual(visits, Array(trials.length + 1).fill('/choice'));
});
