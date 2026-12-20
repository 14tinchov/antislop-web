import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { installHeroMotion, readHeroMotion, sampleHeroScroll } from '../src/hero-motion.mjs';
import { captureHeroVisual } from '../src/hero-visual.mjs';
import { compareEntry, entryPlan } from '../src/entry-checks.mjs';
import { openingSequence } from '../src/opening-sequence.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';
import { specialistPrompt } from '../src/specialists.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';

function briefFor(opening, scroll = []) {
  const desktop = {
    status: 'captured', viewport: opening[0].viewport, samples: [], background: [], checkpoints: [],
    failures: [], css: {}, hover: {}, heroVisual: { status: 'sampled', dom: { opening, scroll } },
  };
  return portableBrief(fingerprint({ runs: { desktop } }));
}

test('mobile entry measures the visible stagger without a scroll journey', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const viewport = [390, 844];
  async function visit({ reverse = false, reducedMotion = 'no-preference', cover, stationary = false,
    inline = false, wide = false, wrapped = false, empty = false, backdrop } = {}) {
    const out = await mkdtemp(join(tmpdir(), 'mobile-entry-'));
    t.after(() => rm(out, { recursive: true, force: true }));
    const context = await browser.newContext({
      viewport: { width: viewport[0], height: viewport[1] }, isMobile: true, hasTouch: true, reducedMotion,
    });
    const events = [];
    await context.exposeFunction('report', event => events.push(event));
    const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        body { margin: 0; height: 200vh }
        div, canvas, h1 { width: 150px; height: 100px; background: black; color: white; margin: 0 }
        ${wide ? 'div:first-child { width: 360px; background: white; color: black } aside { width: 150px }' : ''}
        @media (max-width: 500px) and (prefers-reduced-motion: no-preference) {
          div, canvas, h1 { animation: show 600ms linear ${reverse ? 700 : 350}ms both }
          div + div, h1 + div, canvas { animation-delay: ${reverse ? 350 : 700}ms }
        }
        @keyframes show { from { opacity: 0 } to { opacity: 1 } }
        ${stationary ? 'div { animation: none }' : ''}
        @keyframes cover { from { background: white } to { background: blue } }
        ${empty ? 'div + div { background: transparent } body { animation: cover 600ms linear 700ms both }' : ''}
        ${backdrop ? `
          @keyframes stripes { from { opacity: 0; transform: translateX(-60px) } to { opacity: 1; transform: none } }
          html::before { content: ""; position: absolute; z-index: -1; inset: 0;
            background: repeating-linear-gradient(90deg, black 0 4px, white 4px 8px);
            animation: stripes 600ms linear ${backdrop === 'canvas' ? 700 : 350}ms both }
          canvas { background: transparent }
          ${backdrop === 'filter' ? 'div:first-child { filter: opacity(0) }' : ''}
        ` : ''}
        ${cover === 'transparent' ? `
          div:first-child { color: transparent; background: transparent }
          body { animation: cover 600ms linear 350ms both }
        ` : cover === 'layer' ? `
          @layer utilities {
            html::after { content: ""; position: absolute; left: 0; top: 0; width: 150px; height: 100px;
              pointer-events: none !important; animation: cover 600ms linear 350ms both }
          }
        ` : `${cover ?? 'aside'} {
          content: ""; position: absolute; inset: 0 0 auto; height: 100px; background: white;
          ${stationary ? '' : 'pointer-events: none; animation: cover 600ms linear 350ms both'}
        }`}
      </style>
      ${wrapped === 'full' ? '<h1><span>PRIVATE</span></h1>' : `<div>${wrapped ? 'PRI<span>VATE</span>' : 'PRIVATE'}</div>`}
      ${backdrop === 'canvas' ? '<canvas></canvas>' : '<div></div>'}
      ${cover === 'aside' ? `<aside ${inline ? 'style="pointer-events:none!important"' : ''}></aside>` : ''}
      <script>
        report('visit');
        ${backdrop ? `setTimeout(() => {
          document.querySelector('div').style.filter = 'none';
          document.querySelector('canvas')?.getContext('2d').fillRect(0, 0, 300, 150);
        }, 2000);` : ''}
        for (const name of ['scroll', 'wheel', 'touchstart', 'click']) addEventListener(name, () => report(name));
        for (const name of ['scrollTo', 'scrollBy', 'scroll']) window[name] = () => report(name);
      </script>`;
    const heroVisual = await captureHeroVisual(context, new URL(`data:text/html,${encodeURIComponent(html)}`), out, 'mobile');
    await context.close();
    assert.deepEqual(events, ['visit']);
    assert.equal(heroVisual.dom.scroll, undefined);
    const pixels = [];
    for (const { phase, requestedY, screenshot, before, after } of heroVisual.frames) {
      assert.equal(phase, 'entry');
      assert.equal(requestedY, null);
      assert.ok(before.ms < after.ms && before.y === 0 && after.y === 0);
      const { data, width } = PNG.sync.read(await readFile(join(out, screenshot)));
      if (cover) assert.equal(data[4 * (50 * width + 75) + 2], 255);
      pixels.push([50, 150].map(y => data[4 * (y * width + 75)]));
    }
    return { viewport, heroVisual, pixels };
  }
  const reference = await visit();
  const reversed = await visit({ reverse: true });
  for (const [run, roles] of [[reference, ['text', 'visual']], [reversed, ['visual', 'text']]]) {
    const mobile = { ...run, status: 'captured', samples: [], background: [], checkpoints: [], failures: [], css: {}, hover: {} };
    const brief = portableBrief(fingerprint({ runs: { mobile } }));
    const sequence = brief.profiles.mobile.openingSequence;
    assert.equal(sequence.status, 'sampled');
    assert.deepEqual(sequence.tracks.map(track => track.role), roles);
    const exported = validateSpec(JSON.parse(JSON.stringify(buildSpec(brief))));
    assert.deepEqual(exported.profiles.mobile.channels.map(track => track.onsetMs),
      sequence.tracks.map(track => track.onsetMs));
    const first = run === reference ? 0 : 1;
    assert.ok(run.pixels.some(pair => pair[first] < 240 && pair[1 - first] === 255));
    assert.deepEqual(run.pixels.at(-1), [0, 0]);
    for (const [i, track] of sequence.tracks.entries()) {
      assert.equal(track.property, 'opacity');
      const [lo, hi] = track.onsetMs;
      const delay = i ? 700 : 350;
      assert.ok(lo <= delay + 90 && hi >= delay - 90 && hi - lo <= 155);
      assert.ok(track.durationMs[0] <= 690 && track.durationMs[1] >= 510);
    }
    assert.ok(sequence.tracks[1].staggerMs[0] > 0);
  }
  const plan = entryPlan(reference, 'mobile');
  for (const wrapped of [true, 'full']) {
    const title = await visit({ wrapped });
    assert.deepEqual(entryPlan(title, 'mobile')?.tracks.map(track => track.role), ['text', 'visual']);
  }
  const checks = compareEntry(plan, entryPlan(reversed, 'mobile'), 'mobile');
  assert.ok(checks.some(row => row.property === 'order' && row.status === 'failed'));
  for (const still of await Promise.all([visit({ reducedMotion: 'reduce' }), visit({ stationary: true })])) {
    const actual = entryPlan(still, 'mobile');
    assert.deepEqual(actual.tracks, []);
    assert.ok(still.pixels.every(pair => pair.every(value => value === 0)));
    assert.ok(compareEntry(plan, actual, 'mobile').every(check => check.status === 'failed'));
  }
  function unsupported(run) {
    const sequence = openingSequence(run, 'mobile');
    assert.notEqual(sequence.status, 'sampled');
    assert.deepEqual(sequence.tracks, []);
    assert.equal(entryPlan(run, 'mobile'), null);
  }
  for (const hidden of await Promise.all([
    visit({ cover: 'aside' }), visit({ cover: 'body::after' }), visit({ cover: 'aside', inline: true }),
  ])) {
    assert.equal(hidden.pixels[0][0], 255);
    assert.ok(hidden.pixels.some(([red]) => red > 0 && red < 255));
    assert.equal(hidden.pixels.at(-1)[0], 0);
    unsupported(hidden);
  }
  const hidden = await visit({ cover: 'aside', stationary: true });
  assert.ok(hidden.pixels.every(pair => pair[0] === 255));
  unsupported(hidden);
  const offCenter = await visit({ cover: 'aside', wide: true });
  assert.ok(offCenter.pixels.some(([red]) => red > 0 && red < 255));
  unsupported(offCenter);
  const empty = await visit({ empty: true });
  assert.ok(empty.pixels.some(([, red]) => red > 0 && red < 255));
  unsupported(empty);
  for (const backdrop of ['canvas', 'filter']) unsupported(await visit({ backdrop }));
  for (const cover of ['layer', 'transparent']) {
    const masked = await visit({ cover, wide: true });
    assert.ok(masked.pixels.some(([red]) => red > 0 && red < 255));
    unsupported(masked);
  }
  for (const remove of [
    trace => trace.frames.pop(),
    trace => delete trace.frames,
    trace => { delete trace.frames; delete trace.entryOnly; },
    trace => { trace.dom.opening.at(-1).targets.find(t => t.role === 'text').exposed = false; },
    trace => { trace.frames[1].before.clear = false; },
    trace => { trace.frames[1].painted = []; },
    trace => trace.dom.opening.pop(),
    trace => { trace.dom.opening = trace.dom.opening.filter((_, i) => i % 4 === 0); },
    trace => { trace.dom.opening[4].y = 1; },
  ]) {
    const run = structuredClone(reference);
    remove(run.heroVisual);
    unsupported(run);
  }
});

test('the portable opening follows painted stagger and keeps incomplete timing uncertain', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
  await installHeroMotion(page);
  await page.goto(`data:text/html,${encodeURIComponent(`
    <style>
      body { margin: 0 }
      div { width: 100px; height: 80px; background: black; animation: show 400ms linear 200ms both paused }
      div + div { animation-delay: 400ms }
      @keyframes show { from { opacity: 0 } to { opacity: 1 } }
    </style>
    <div>PRIVATE</div><div></div>
  `)}`);

  const opening = [];
  for (let ms = 0; ms <= 1100; ms += 50) {
    const snapshot = await page.evaluate(time => {
      for (const animation of document.getAnimations()) animation.currentTime = time;
      return window.__extractorHeroMotion.snapshot();
    }, ms);
    opening.push({ ...snapshot, ms });
    if (ms === 400 || ms === 600) {
      const { data, width } = PNG.sync.read(await page.screenshot());
      const painted = [40, 120].map(y => 1 - data[4 * (y * width + 50)] / 255);
      const expected = ms === 400 ? [0.5, 0] : [1, 0.5];
      painted.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 0.01));
    }
  }

  const brief = briefFor(opening);
  const sequence = brief.profiles.desktop.openingSequence;
  assert.equal(sequence.status, 'sampled');
  const opacity = sequence.tracks.filter(track => track.property === 'opacity');
  assert.deepEqual(opacity.map(track => track.role), ['text', 'visual']);
  const contains = ([low, high], expected) => assert.ok(low <= expected && expected <= high && high - low <= 100);
  contains(opacity[0].onsetMs, 200);
  contains(opacity[1].staggerMs, 200);
  for (const track of opacity) {
    contains(track.durationMs, 400);
    assert.equal(track.easing, 'linear-like');
  }
  const sparseTail = opening.filter(({ ms }) => ms < 800 || ms >= 950);
  const late = briefFor(sparseTail).profiles.desktop.openingSequence.tracks[1];
  assert.equal(late.easing, 'linear-like');
  assert.ok(late.durationMs[0] <= 400 && late.durationMs[1] >= 400);
  assert.equal(brief.profiles.mobile.openingSequence, undefined);
  const exported = validateSpec(JSON.parse(JSON.stringify(buildSpec(brief))));
  const tracks = exported.profiles.desktop.channels;
  assert.deepEqual(tracks.map(track => track.samples), opacity.map(track => track.samples));
  contains(tracks[1].staggerMs, 200);
  assert.equal(exported.profiles.mobile?.channels, undefined);
  const facts = { profiles: { desktop: { status: 'captured' } }, libraries: { entries: [] } };
  for (const prompt of [promptFor(brief), specialistPrompt(brief, { version: 2, roles: {}, facts })]) {
    assert.match(prompt, /openingSequence records DOM changes before scrolling/);
    assert.match(prompt, /start time, duration and offset are estimates/);
    const data = JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]);
    assert.deepEqual((data.profiles ?? data.measurements).desktop.openingSequence, sequence);
    assert.doesNotMatch(prompt, /PRIVATE/);
  }

  const partial = briefFor(opening.slice(0, 12)).profiles.desktop.openingSequence;
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.tracks.map(track => track.role), ['text', 'visual']);
  for (const track of partial.tracks) {
    assert.equal(track.durationMs, undefined);
    assert.equal(track.easing, undefined);
  }
  const stationary = opening.map(({ ms }) => ({ ...opening.at(-1), ms }));
  assert.deepEqual(briefFor(stationary, opening).profiles.desktop.openingSequence.tracks, []);
  const scrolled = opening.map(frame => frame.ms > 200 ? { ...frame, y: 100 } : frame);
  assert.deepEqual(briefFor(scrolled).profiles.desktop.openingSequence.tracks, []);
  const resized = opening.map(frame => frame.ms > 200 ? { ...frame, viewport: [240, 320] } : frame);
  assert.equal(briefFor(resized).profiles.desktop.openingSequence.status, 'partial');
  assert.deepEqual(briefFor(resized).profiles.desktop.openingSequence.tracks, []);
  const reversed = await page.evaluate(times => {
    const [text, visual] = document.getAnimations();
    text.effect.updateTiming({ delay: 400 });
    visual.effect.updateTiming({ delay: 200 });
    return times.map(ms => {
      text.currentTime = visual.currentTime = ms;
      return { ...window.__extractorHeroMotion.snapshot(), ms };
    });
  }, opening.map(frame => frame.ms));
  assert.deepEqual(briefFor(reversed).profiles.desktop.openingSequence.tracks.map(track => track.role), ['visual', 'text']);

  const controls = await page.evaluate(() => {
    const element = document.querySelector('div');
    element.style.animation = 'none';
    return ['rounded', 'circle', 'late', 'paused'].map(kind =>
      [0, 0, 0.5, 0.5, 1, 1].map((value, index) => {
        element.style.clipPath = {
          rounded: `inset(0px round ${10 + 20 * value}px)`,
          circle: `circle(${100 * value}%)`,
          late: value ? `inset(${20 * value}px)` : 'none',
          paused: 'none',
        }[kind];
        element.style.opacity = kind === 'paused' ? value : 1;
        return { ...window.__extractorHeroMotion.snapshot(), ms: index * 100 };
      }));
  });
  for (const trace of controls.slice(0, 3)) {
    const result = briefFor(trace).profiles.desktop.openingSequence;
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.tracks, []);
  }
  const paused = briefFor(controls[3]).profiles.desktop.openingSequence;
  assert.equal(paused.status, 'partial');
  assert.equal(paused.tracks[0].durationMs, undefined);
});

test('opening reveal and early scroll retain geometry, identity and lateral letter motion without source text', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await installHeroMotion(page);
  await page.goto(`data:text/html,${encodeURIComponent(`
    <style>
      body { margin: 0; height: 2200px; }
      section { position: sticky; top: 0; height: 600px; }
      .panel { width: 700px; height: 350px; background: #333;
        animation: reveal 900ms linear both; }
      @keyframes reveal {
        from { clip-path: inset(40% 45%); }
        to { clip-path: inset(0% 0%); }
      }
      svg { width: 100%; height: 100%; }
      h1 { margin: 0; font-size: 80px; }
      span { display: inline-block; }
    </style>
    <section>
      <div class="panel"><svg><rect width="100%" height="100%" fill="orange"/></svg></div>
      <h1><span>PRIVATE</span><span>LETTERS</span></h1>
    </section>
    <script>
      addEventListener('scroll', () => {
        const [a, b] = document.querySelectorAll('span');
        a.style.transform = 'translateX(' + -scrollY * 1.5 + 'px)';
        b.style.transform = 'translateX(' + scrollY * 1.5 + 'px)';
        a.style.opacity = b.style.opacity = Math.max(0, 1 - scrollY / 300);
      });
    </script>
  `)}`);
  await page.waitForTimeout(1200);
  const opening = await readHeroMotion(page);
  const panel = opening.flatMap(frame => frame.targets).find(target =>
    target.role === 'visual' && target.clip?.kind === 'inset' && target.box[2] === 700);
  assert.ok(panel, 'the rectangular artwork wrapper is captured');
  const reveal = opening.flatMap(frame => frame.targets.filter(target => target.id === panel.id));
  assert.ok(reveal.some(target => target.clip.values[0][0] > 20));
  assert.ok(reveal.some(target => target.clip.values[0][0] === 0));
  const sequence = briefFor(opening).profiles.desktop.openingSequence;
  assert.ok(sequence.tracks.some(track => track.property === 'inset-top-%' && track.samples.at(-1)[1] === 0));

  await page.evaluate(() => scrollTo(0, 35));
  const scroll = await sampleHeroScroll(page);
  assert.equal(await page.evaluate(() => scrollY), 35);
  assert.ok(scroll.some(frame => frame.y >= 500));
  assert.equal(scroll.at(-1).y, 0);
  assert.ok(scroll.some((frame, index) => index && frame.y === scroll[index - 1].y &&
    frame.ms > scroll[index - 1].ms), 'there are dwell observations');

  const first = scroll[0].targets.filter(target => target.role === 'text');
  assert.ok(first.length >= 2);
  const peak = scroll.find(frame => frame.y >= 400);
  const displacements = first.map(target => {
    const moved = peak.targets.find(other => other.id === target.id);
    assert.ok(moved, 'the same letter group remains identifiable even when it leaves the viewport');
    assert.equal(moved.opacity, 0);
    assert.ok(moved.transform);
    return moved.box[0] - target.box[0];
  });
  assert.ok(displacements.some(x => x < -300));
  assert.ok(displacements.some(x => x > 300));
  for (const target of first) {
    const restored = scroll.at(-1).targets.find(other => other.id === target.id);
    assert.equal(restored.opacity, 1);
    assert.equal(restored.box[0], target.box[0]);
  }
  assert.ok(!JSON.stringify({ opening, scroll }).match(/PRIVATE|LETTERS|orange|panel/));
});
