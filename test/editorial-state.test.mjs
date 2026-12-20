import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { consentPanels, observeConsent, observeNamedNavigation, navigationFact, singleScreenFact } from '../src/editorial-state.mjs';
import { interactionProbes, wheelProbe, touchProbe } from '../src/probe.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';
import { specialistFacts } from '../src/specialist-facts.mjs';
import { specialistPrompt } from '../src/specialists.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';
import { reusePrompt } from '../src/compose.mjs';
import { capture, inspect } from '../src/capture.mjs';
import { assessCoverage } from '../src/coverage.mjs';
import { compositingFacts } from '../src/optical-compositing.mjs';
import { measureHeading, portablePaintedContrast } from '../src/painted-text-contrast.mjs';
import { centralPaint } from '../src/painted-trajectory.mjs';
import pngjs from 'pngjs';
const { PNG } = pngjs;

const navigationClaim = 'Reversible discrete navigation was observed';

function prompts(profile, viewport, observations) {
  return capturePrompts({ [profile]: { viewport, ...observations } });
}

function capturePrompts(runs) {
  const capture = { runs: Object.fromEntries(Object.entries(runs).map(([name, run]) => [name, {
    status: 'captured', height: run.viewport[1], samples: [], checkpoints: [], background: [],
    failures: [], css: { unreadable: 0 }, hover: { status: 'unavailable' }, ...run,
  }])) };
  const measured = fingerprint(capture);
  const brief = portableBrief(measured);
  const facts = specialistFacts(capture, measured);
  return [promptFor(brief), specialistPrompt(brief, { version: 2, facts, roles: {} })];
}

test('both prompts and offline reuse preserve the visible side of a cover image', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="800">
    <rect width="800" height="800" fill="red"/><rect x="800" width="800" height="800" fill="blue"/></svg>`;
  await page.setContent(`<style>
    img { width:350px; height:240px; object-fit:cover; object-position:0% 50% }
    @media (max-width:400px) { img { object-position:100% 50% } }
  </style><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`);
  const img = page.locator('img');
  await img.evaluate(el => el.decode());
  const runs = {};
  for (const [name, width, rgb] of [['desktop', 1200, [255, 0, 0]], ['mobile', 390, [0, 0, 255]]]) {
    await page.setViewportSize({ width, height: 844 });
    const shot = PNG.sync.read(await img.screenshot());
    assert.deepEqual([shot.width, shot.height], [350, 240]);
    const { data } = shot;
    const center = 4 * (350 * 120 + 175);
    assert.deepEqual([...data.subarray(center, center + 3)], rgb);
    runs[name] = { ...await page.evaluate(inspect), status: 'captured', checkpoints: [], failures: [], hover: {} };
  }
  const spec = JSON.parse(JSON.stringify(buildSpec(portableBrief(fingerprint({ runs })))));
  for (const text of [...capturePrompts(runs), reusePrompt(validateSpec(spec), 'Sell watches.')]) {
    assert.match(text, /same axis/i);
    const parsed = JSON.parse(text.match(/```json([\s\S]*?)```/)[1]);
    for (const [name, percent] of [['desktop', 0], ['mobile', 100]]) {
      const profile = (parsed.profiles ?? parsed.measurements)[name];
      const crop = profile.layout?.roles.media.cropAlignment ??
        profile.measurements.find(row => row.role === 'media').properties.cropAlignment.value;
      assert.deepEqual(crop, { axis: 'x', percent });
    }
    assert.doesNotMatch(text, /data:image|object-position:|<svg/);
  }
  const media = spec.profiles.mobile.measurements.find(row => row.role === 'media').properties;
  media.cropAlignment.value.percent = 101;
  assert.throws(() => validateSpec(spec), /Invalid portable spec/);
  for (const profile of [spec.profiles.desktop, spec.profiles.mobile]) {
    delete profile.measurements.find(row => row.role === 'media').properties.cropAlignment;
  }
  assert.doesNotThrow(() => validateSpec(spec));
  assert.doesNotMatch(reusePrompt(spec, 'Sell watches.'), /cropAlignment/);

  await page.addStyleTag({ content: 'img { box-sizing:border-box; padding-block:50px; object-position:0% 25% }' });
  const padded = await page.evaluate(inspect);
  const [prompt] = prompts('mobile', padded.viewport, padded);
  const { profiles } = JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]);
  assert.deepEqual(profiles.mobile.layout.roles.media.cropAlignment, { axis: 'y', percent: 25 });
});

test('both prompts distinguish responsive changes from missing or ambiguous opening roles', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<style>
    body { margin:0; display:flex; align-items:start }
    h1 { margin:0; width:40vw; font-size:48px }
    img { width:400px; height:200px }
    @media (max-width:650px) {
      body { flex-direction:column-reverse }
      h1 { font-size:24px }
      button { display:none }
    }
  </style><h1>PrivateTitle</h1><img alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="><button>PrivateAction</button>`);
  const runs = {};
  for (const [name, width] of [['desktop', 1200], ['tablet', 900], ['mobile', 360]]) {
    await page.setViewportSize({ width, height: 800 });
    runs[name] = await page.evaluate(inspect);
  }
  for (const prompt of capturePrompts(runs)) {
    const instructions = prompt.split('```json')[0];
    assert.match(instructions, /desktop \(1200px\) to tablet \(900px\).*headline.*480x.*360x/);
    assert.doesNotMatch(instructions, /desktop \(1200px\) to tablet \(900px\).*(reorder|stack)/i);
    assert.match(instructions, /tablet \(900px\) to mobile \(360px\).*headline.*48px to 24px/);
    assert.match(instructions, /reorder.*headline.*media.*stack.*media.*headline/i);
    assert.match(instructions, /media viewport crop.*right 40px/);
    assert.match(instructions, /control.*visible to explicitly hidden/);
    assert.match(instructions, /no exact breakpoint/i);
    assert.doesNotMatch(prompt, /PrivateTitle|PrivateAction|data:image|650px/);
  }
  for (const [css, hidden] of [
    ['button { display:block; position:absolute; top:1200px }', false],
    ['button { display:block; visibility:hidden }', true],
  ]) {
    await page.addStyleTag({ content: css });
    const mobile = await page.evaluate(inspect);
    for (const prompt of capturePrompts({ desktop: runs.desktop, mobile })) {
      assert.equal(prompt.includes('control visible to explicitly hidden'), hidden);
    }
  }
  await page.addStyleTag({ content: 'body { flex-direction:column }' });
  const stacked = await page.evaluate(inspect);
  for (const prompt of capturePrompts({ desktop: runs.desktop, mobile: stacked })) {
    assert.match(prompt, /reflow from row headline then media to stack headline then media/);
    assert.doesNotMatch(prompt, /reorder/);
  }
  await page.setContent('<h1>AnotherTitle</h1><button>PrivateAction</button><button>Other</button>');
  const mobile = await page.evaluate(inspect);
  for (const prompt of capturePrompts({ desktop: runs.desktop, mobile })) {
    const instructions = prompt.split('```json')[0];
    assert.match(instructions, /control.*ambiguous/);
    assert.match(instructions, /headline.*unverified/);
    assert.match(instructions, /media.*unverified/);
    assert.doesNotMatch(instructions, /explicitly hidden|reorder|headline box scale/);
  }

  await page.setContent('<nav><button style="text-transform:uppercase">PrivateAction</button></nav>');
  const visible = await page.evaluate(inspect);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator('nav').evaluate(nav => { nav.hidden = true; });
  const hidden = await page.evaluate(inspect);
  for (const prompt of capturePrompts({ desktop: visible, mobile: hidden })) {
    assert.match(prompt, /control visible to explicitly hidden/);
    assert.doesNotMatch(prompt, /PrivateAction/i);
  }
  await page.setContent('<div style="font-size:48px">PrivateDisplay</div><input id="PrivateInput">');
  const input = await page.evaluate(inspect);
  await page.setViewportSize({ width: 300, height: 800 });
  await page.addStyleTag({ content: 'input, div { display:none }' });
  const hiddenInput = await page.evaluate(inspect);
  for (const prompt of capturePrompts({ desktop: input, mobile: hiddenInput })) {
    assert.match(prompt, /control visible to explicitly hidden/);
    assert.match(prompt, /headline visible to explicitly hidden/);
    assert.doesNotMatch(prompt, /PrivateInput|PrivateDisplay/);
  }
});

test('only the reversed grid instructs both generators to reorder scaled roles', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<style>
    body { margin:0; display:grid; grid-template-columns:40vw 40vw }
    h1, a, input { margin:0; width:40vw; height:16vw; font-size:4vw }
  </style><h1>Title</h1><a id="private-original" href="/private-link" aria-label="Select">Monthly</a>`);
  await page.setViewportSize({ width: 1000, height: 800 });
  const desktop = await page.evaluate(inspect);
  await page.setViewportSize({ width: 500, height: 400 });
  for (const reverse of [false, true]) {
    if (reverse) await page.addStyleTag({ content: 'h1 { order: 2 }' });
    const mobile = await page.evaluate(inspect);
    for (const prompt of capturePrompts({ desktop, mobile })) {
      const instructions = prompt.split('```json')[0];
      assert.match(instructions, /headline box scale 400x160px to 200x80px/);
      if (reverse) assert.match(instructions, /reorder from row headline then control to row control then headline/);
      else assert.doesNotMatch(instructions, /reorder|reflow/);
    }
    if (reverse) {
      for (const sample of mobile.samples) delete sample.match;
      for (const prompt of capturePrompts({ desktop, mobile })) {
        assert.match(prompt, /control match unverified/);
        assert.doesNotMatch(prompt, /reorder/);
      }
    }
  }
  for (const attr of ['id', 'href', 'content']) {
    await page.locator('a').evaluate((link, attr) => {
      link.id = 'private-original';
      link.setAttribute('href', '/private-link');
      if (attr === 'content') link.textContent = 'Yearly';
      else link.setAttribute(attr, 'private-replacement');
    }, attr);
    const replacement = await page.evaluate(inspect);
    for (const prompt of capturePrompts({ desktop, mobile: replacement })) {
      assert.match(prompt, /control match unverified/);
      assert.doesNotMatch(prompt, /reorder|private-original|private-replacement|private-link|Monthly|Yearly/);
    }
  }
  await page.locator('a').evaluate(link => {
    link.outerHTML = '<input type="submit" aria-label="Select" value="Monthly">';
  });
  const monthly = await page.evaluate(inspect);
  await page.setViewportSize({ width: 450, height: 400 });
  await page.locator('input').evaluate(input => {
    input.value = 'Yearly';
    input.style.order = '3';
  });
  const yearly = await page.evaluate(inspect);
  for (const prompt of capturePrompts({ desktop: monthly, mobile: yearly })) {
    assert.match(prompt, /control match unverified/);
    assert.doesNotMatch(prompt, /reorder|Monthly|Yearly/);
  }
  await page.setContent(`<style>
    body { display:flex }
    div { width:120px; height:100px; background:linear-gradient(red, blue) }
  </style><h1>Title</h1><div id="private-art" aria-label="PrivateArt"></div>`);
  const art = await page.evaluate(inspect);
  await page.setViewportSize({ width: 400, height: 400 });
  for (const change of ['id', 'background']) {
    await page.locator('div').evaluate((div, change) => {
      div.id = change === 'id' ? 'private-other' : 'private-art';
      div.style.order = '-1';
      if (change === 'background') div.style.background = 'linear-gradient(blue, red)';
    }, change);
    const other = await page.evaluate(inspect);
    for (const prompt of capturePrompts({ desktop: art, mobile: other })) {
      assert.match(prompt, /media match unverified/);
      assert.doesNotMatch(prompt, /reorder|private-art|private-other|PrivateArt/);
    }
  }
});

function promptStates(profile, viewport, observations) {
  return prompts(profile, viewport, observations).map(prompt => {
    const [instructions, json] = prompt.split('```json');
    const data = JSON.parse(json.split('```')[0]);
    return { instructions, state: data.measurements?.[profile] ?? data.profiles[profile].editorialState };
  });
}

async function pixel(page, y) {
  const { data } = PNG.sync.read(await page.screenshot({ clip: { x: 180, y, width: 1, height: 1 } }));
  return [...data.slice(0, 3)];
}

for (const [profile, width] of [['desktop', 1280], ['mobile', 390]]) {
  test(`${profile} painted navigation and gesture claims in both prompts`, async t => {
    const browser = await chromium.launch({ channel: 'chromium' });
    t.after(() => browser.close());
    const touch = profile === 'mobile';
    const viewport = [width, 844];
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch });
    const meta = '<meta name="viewport" content="width=device-width, initial-scale=1">';
    const red = [255, 0, 0], white = [255, 255, 255];
    await t.test('a live drawer keeps its own Home link when the utility nav remounts', async () => {
      await page.setContent(`<!doctype html>${meta}<header><nav><a href="#home">Home</a></nav></header>
        <button onclick="document.querySelector('header').replaceWith(document.querySelector('header').cloneNode(true));
          document.querySelector('body > nav').hidden=false">Menu</button>
        <nav hidden style="position:fixed;inset:0;padding:80px 32px;background:red">
          <a href="#home" style="display:block;color:white;font:24px sans-serif">Home</a>
          <button onclick="this.parentElement.hidden=true">Close menu</button></nav>`);
      let settled;
      const navigation = await observeNamedNavigation(page, async phase => {
        if (phase === 'navigation-settled') settled = await pixel(page, 200);
        return null;
      }, touch);
      assert.deepEqual(settled, red);
      assert.deepEqual(await pixel(page, 200), white);
      assert.equal(navigationFact(navigation)?.fullViewportPanel, true, JSON.stringify(navigation));
      for (const prompt of prompts(profile, viewport, { navigation })) {
        assert.ok(prompt.includes(navigationClaim));
      }
    });
    for (const remount of ['link', 'header']) {
      await t.test(`replacing the utility ${remount} cannot reveal an invisible duplicate`, async () => {
        await page.setContent(`${meta}<header>
          <a href="#home">Home</a><a href="#news">News</a>
          <button aria-expanded="false" onclick="
            this.ariaExpanded=String(this.ariaExpanded!=='true');
            const active=this.ariaExpanded==='true';
            this.parentElement.firstElementChild.style.color=active?'red':'';
            this.previousElementSibling.outerHTML=this.previousElementSibling.outerHTML;
            this.previousElementSibling.style.position='relative';
            this.previousElementSibling.style.top=active?'24px':'0';
            const drawer=document.querySelector('nav');
            if(active) document.body.prepend(drawer); else document.body.append(drawer);
            drawer.hidden=!active;
            if (${remount === 'header'}) this.parentElement.replaceWith(this.parentElement.cloneNode(true))">Menu</button>
        </header><nav hidden style="position:fixed;top:80px;opacity:0"><a href="#home">Home</a></nav>`);
        const navigation = await observeNamedNavigation(page, async () => null, touch);
        assert.equal(navigation.controls?.open, touch ? 'tap' : 'keyboard');
        assert.equal(navigation.controls?.close, touch ? 'tap' : 'click');
        assert.equal(navigationFact(navigation), undefined);
        for (const prompt of prompts(profile, viewport, { navigation })) {
          assert.ok(!prompt.includes(navigationClaim));
        }
      });
    }
    for (const [tag, visible] of [['nav', true], ['nav', false], ['div', true], ['div', false]]) {
      await t.test(`utility links do not determine ${visible ? 'visible' : 'transparent'} ${tag} drawer state`, async () => {
        await page.setContent(`${meta}<style>
          #utility{display:flex;gap:12px}
          #utility:has([aria-expanded=true]) a{transform:translateX(${visible ? 0 : 20}px)}
          #drawer{position:fixed;top:80px;bottom:0;left:0;width:300px;background:red;opacity:${Number(visible)}}
        </style><${tag} id="utility" role="navigation" aria-label="Utility">
          <a href="#a">Home</a><a href="#b">Contact</a><a href="#c">News</a>
          <button aria-expanded="false" onclick="this.ariaExpanded=String(this.ariaExpanded!=='true');document.getElementById('drawer').hidden=this.ariaExpanded==='false'">Menu</button>
        </${tag}><${tag} id="drawer" hidden><a href="#item">Home</a></${tag}>`);
        let settled;
        const navigation = await observeNamedNavigation(page, async phase => {
          if (phase === 'navigation-settled') settled = await pixel(page, 200);
          return null;
        }, touch);
        assert.deepEqual(settled, visible ? red : white);
        assert.equal(!!navigationFact(navigation), visible);
        for (const prompt of prompts(profile, viewport, { navigation })) {
          assert.equal(prompt.includes(navigationClaim), visible);
        }
      });
    }
    await t.test('expanding a transparent container does not reveal its existing link', async () => {
      await page.setContent(`${meta}<style>
        body{margin:0}button{appearance:none;outline:none;background:white;color:black;border:none}nav{position:fixed;top:0;left:0}
        nav:has([aria-expanded=true]){inset:0}span{opacity:0}
      </style><nav><button aria-expanded="false" onclick="this.ariaExpanded=String(this.ariaExpanded!=='true');this.nextElementSibling.outerHTML=this.nextElementSibling.outerHTML">Menu</button>
      <a href="#home">Home</a><span><a href="#item">Item</a></span></nav>`);
      const before = await page.screenshot();
      let settled;
      const navigation = await observeNamedNavigation(page, async phase => {
        if (phase === 'navigation-settled') settled = await page.screenshot();
        return null;
      }, touch);
      assert.ok(before.equals(settled));
      assert.equal(navigationFact(navigation), undefined);
      for (const prompt of prompts(profile, viewport, { navigation })) {
        assert.ok(!prompt.includes(navigationClaim));
      }
    });
    await t.test('an existing link becomes painted when its panel opens', async () => {
      await page.setContent(`${meta}<style>
        body{margin:0}nav{position:fixed;top:0;left:0}nav a{color:transparent}
        nav a, button {transition:opacity .4s}
        nav a {opacity:1!important}
        nav:has([aria-expanded=true]){inset:0;background:red}
        nav:has([aria-expanded=true]) a{color:black}
      </style><nav><button aria-expanded="false" onclick="this.ariaExpanded=String(this.ariaExpanded!=='true')">Menu</button>
      <a href="#home">Home</a></nav>`);
      let settled;
      const navigation = await observeNamedNavigation(page, async phase => {
        if (phase === 'navigation-settled') settled = await pixel(page, 200);
        return null;
      }, touch);
      assert.deepEqual(settled, red);
      assert.deepEqual(await pixel(page, 200), white);
      assert.equal(navigationFact(navigation)?.fullViewportPanel, true);
      for (const prompt of prompts(profile, viewport, { navigation })) {
        assert.ok(prompt.includes(navigationClaim));
      }
    });
    for (const state of ['visible', 'drawer', 'translucent', 'invisible close', 'transparent', 'unpainted', 'occluded', 'pointer-transparent cover']) {
      await t.test(`${state} navigation`, async () => {
        const visible = ['visible', 'drawer', 'translucent'].includes(state);
        const opacity = state === 'transparent' ? 0 : state === 'translucent' ? .95 : 1;
        await page.setContent(`${meta}<button onclick="document.querySelector('nav').hidden=false">Menu</button>
          ${visible ? `<a href="#home">${state === 'drawer' ? 'Home' : 'Section'}</a>` : ''}
          <nav hidden style="position:fixed;inset:0;background:red;opacity:${opacity};${state === 'drawer' ? 'width:300px' : ''}">
            <a href="#section">Section</a><button onclick="this.parentElement.hidden=true">Close menu</button>
          </nav>
          <style>${state === 'unpainted' ? 'nav,nav *{color:transparent;background:transparent!important;border-color:transparent}' : ''}
          ${state === 'invisible close' ? 'nav button{opacity:0}' : ''}
          nav:not([hidden]) ~ div {position:fixed;inset:0;background:white;
            pointer-events:${state === 'occluded' ? 'auto' : 'none'}}</style>
          ${state.includes('cover') || state === 'occluded' ? '<div></div>' : ''}`);
        let settled;
        const navigation = await observeNamedNavigation(page, async phase => {
          if (phase === 'navigation-settled') settled = await pixel(page, 200);
          return null;
        }, touch);
        if (state === 'translucent') assert.ok(settled[0] === 255 && settled[1] > 0 && settled[1] < 20);
        else assert.deepEqual(settled, visible || state === 'invisible close' ? red : white);
        const fact = navigationFact(navigation);
        const claims = prompts(profile, viewport, { navigation }).map(prompt => [
          prompt.includes(navigationClaim), /"fullViewportPanel":\s*true/.test(prompt),
        ]);
        const full = visible && state !== 'drawer';
        assert.deepEqual([!!fact, ...claims], [visible, [visible, full], [visible, full]]);
        if (visible) {
          assert.equal(fact.controls.open, touch ? 'tap' : 'keyboard');
          assert.equal(fact.controls.close, touch ? 'tap' : 'click');
          assert.deepEqual(await pixel(page, 200), white);
        }
      });
    }
    for (const state of ['stationary', 'moving', 'returning', 'between samples']) {
      await t.test(`${state} pointer-transparent layer`, async () => {
        const moving = state !== 'stationary';
        await page.setContent(`${meta}<style>html,body{margin:0;overflow:hidden}main{height:100vh}
          aside{position:fixed;inset:0;pointer-events:none;background:red}</style>
          <main>Stage</main><aside></aside>
          <script type="module">
            const layer = document.querySelector('aside');
            const move = () => layer.style.transform = 'translateY(${moving ? -300 : 0}px)';
            const reset = () => layer.style.transform = 'none';
            if (${state === 'between samples'}) {
              addEventListener('touchmove', move);
              addEventListener('touchend', reset);
              addEventListener('wheel', () => { setTimeout(move, 300); setTimeout(reset, 500); });
            } else {
              addEventListener('${touch ? 'touchmove' : 'wheel'}', () => {
                move();
                if (${state === 'returning'}) setTimeout(reset, 400);
              });
            }
          </script>`);
        assert.deepEqual(await pixel(page, 700), red);
        const gesture = (touch ? touchProbe : wheelProbe)(page, viewport, async () => null);
        if (state === 'returning' || state === 'between samples') {
          await page.waitForFunction(() => document.querySelector('aside').getBoundingClientRect().top === -300,
            null, { timeout: 3000 });
          assert.deepEqual(await pixel(page, 700), white);
        }
        const probe = await gesture;
        assert.equal(probe.event.trusted, true);
        assert.ok(probe.samples.every(s => s.scrollY === 0));
        if (state === 'between samples') {
          await page.waitForFunction(() => document.querySelector('aside').getBoundingClientRect().top === 0,
            null, { timeout: 3000 });
        }
        assert.deepEqual(await pixel(page, 700), state === 'moving' ? white : red);
        const observations = { [touch ? 'touch' : 'wheel']: probe };
        const claims = prompts(profile, viewport, observations).map(prompt => [
          prompt.includes('Single-screen document'), /"singleScreen":\s*true/.test(prompt),
        ]);
        const fixed = singleScreenFact({ height: 844, viewport, ...observations }, profile);
        assert.deepEqual([!!fixed, ...claims], [!moving, [!moving, !moving], [!moving, !moving]]);
      });
    }
  });
}

test('a fixed consent region is observable without granting permission to click', async () => {
  const browser = await chromium.launch();
  try {
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      for (const [notice, status] of [
        ['We use cookies<button>Accept</button>', 'changed-or-inconclusive'],
        ['We use cookies<button>Decline</button>', 'changed-or-inconclusive'],
        ['Our website uses cookies to personalize content.', 'changed-or-inconclusive'],
        ['Cookie notice', 'changed-or-inconclusive'],
        ['<h2>Cookie settings explained</h2><a href="#">Read more</a>', 'not-observed'],
        ['<h1>Cookies</h1><nav><a href="#">Settings</a></nav>', 'not-observed'],
        ['<a href="/">Home</a><a href="#">Cookie settings</a>', 'not-observed'],
        ['<article>Cookie recipes<button>Save</button></article>', 'not-observed'],
        ['<div hidden>We use cookies<button>Decline</button></div>', 'not-observed'],
        ['Newsletter<button>Decline</button>', 'not-observed'],
      ]) {
        await page.setContent(`<article>Cookies<button>Read more</button></article>
          <section role="region" style="position:fixed;bottom:0" onclick="this.remove()">${notice}</section>`);
        assert.equal((await observeConsent(page)).status, status);
        assert.equal(await page.locator('section').count(), 1);
      }
      await page.setContent(`<section style="position:fixed;bottom:0">We use cookies
        <button onclick="this.remove()">Menu</button></section>`);
      await observeNamedNavigation(page, async () => null, width === 390);
      assert.equal(await page.getByRole('button').count(), 1);
      for (const notice of [
        'By continuing, you agree to our use of cookies.<button>Accept all</button>',
        'We use cookies<button>Accept all</button>',
        '<section>We use cookies</section><footer><button>Accept all</button></footer>',
        '<section>We use cookies</section><footer><a href="#">Privacy policy</a><button>Accept all</button></footer>',
        '<p>We use cookies</p><nav><a href="#">Privacy policy</a></nav><button>Accept all</button>',
        '<div role="region"><section aria-label="Details">We use cookies</section><footer><button>Accept all</button></footer></div>',
        '<div role="region"><header>Privacy choices</header><p>We use cookies</p><footer><button>Accept all</button></footer></div>',
        '<div role="region"><p>We use cookies</p><nav><a href="#">Privacy policy</a><a href="#">Cookie policy</a></nav><button>Accept all</button></div>',
        '<div role="region"><p>We use cookies</p><nav><a href="#">Learn more</a><button>Accept all</button></nav></div>',
        '<section aria-label="Cookie notice"><p>We use cookies</p><nav><a href="#">Learn more</a></nav><button>Accept all</button></section>',
        '<section role="region">We <strong>use cookies</strong><button>Accept all</button></section>',
        '<div role="region"><section aria-label="Details">We use cookies</section><nav><a href="#">Learn more</a></nav><button>Accept all</button></div>',
        '<div role="region"><header><h2>Cookie notice</h2><button>Close</button></header><button>Accept all</button></div>',
        '<div role="region"><header><button>Close</button></header><p>We use <a href="#">cookies</a></p><button>Accept</button></div>',
      ]) {
        await page.setContent(`<header style="position:fixed;top:0">
          <nav><a href="#">Settings</a><button>Menu</button></nav><div>${notice}</div></header>`);
        assert.equal((await observeConsent(page)).status, 'changed-or-inconclusive');
        const panels = await page.evaluateHandle(consentPanels);
        const { samples } = await page.evaluate(inspect, panels);
        assert.deepEqual(samples.filter(s => s.kind === 'control').map(s => s.text), ['Settings', 'Menu']);
      }
      await page.setContent(`<header style="position:fixed;top:0">
        <a href="/">Home</a><button>Menu</button>
        <section role="region"><p>We use cookies</p>
          <nav><a href="#">Privacy policy</a></nav><button>Accept all</button>
        </section></header>`);
      const roots = await page.evaluateHandle(consentPanels);
      const { samples } = await page.evaluate(inspect, roots);
      assert.deepEqual(samples.filter(s => s.kind === 'control').map(s => s.text), ['Home', 'Menu']);
      await page.setContent(`<div role="region" aria-label="Site tools" style="position:fixed;top:0">
        <header><a href="/">Home</a><button>Menu</button></header>
        <div>We use cookies<button>Accept all</button></div></div>`);
      const shared = await page.evaluate(inspect, await page.evaluateHandle(consentPanels));
      assert.deepEqual(shared.samples.filter(s => s.kind === 'control').map(s => s.text), ['Home', 'Menu']);
      await page.setContent(`<div style="position:fixed;top:0"><button>Live chat</button>
        <section aria-label="Cookie notice">We use cookies</section></div>`);
      const chat = await page.evaluate(inspect, await page.evaluateHandle(consentPanels));
      assert.deepEqual(chat.samples.filter(s => s.kind === 'control').map(s => s.text), ['Live chat']);
    }
  } finally { await browser.close(); }
});

test('consent controls stay out of editorial measurements and both prompts', async t => {
  const out = await mkdtemp(join(tmpdir(), 'editorial-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const file = join(out, 'article.html');
  await writeFile(file, `<!doctype html><meta name="viewport" content="width=device-width">
    <style>
      @keyframes pulse { from {opacity:.9} to {opacity:1} }
      #private-notice { animation:pulse 4321ms infinite }
      article h1 { animation:pulse 1234ms infinite }
    </style>
    <main>Magazine
      <header style="position:fixed;bottom:0;background:white;z-index:5">
      <nav><a href="#shop">Shop</a><button>Menu</button></nav>
      <section aria-label="Cookie notice">
        <h2>Cookie notice</h2><p style="font:16px NoticeFont">We use cookies to personalize content.</p>
        <nav><a href="#">Learn more</a></nav>
        <button id="private-notice" style="font:32px NoticeFont" onfocus="throw Error('notice focused')">OK</button>
      </section>
      </header>
      <article><h1>How cookies work</h1><button style="padding:12px">Read more</button></article>
    </main>`);
  const profiles = { desktop: [1280, 800], mobile: [390, 844] };
  const result = await capture(pathToFileURL(file), out, { profiles, settleMs: 100 });
  for (const run of Object.values(result.runs)) {
    assert.equal(run.status, 'captured', run.reason);
    assert.deepEqual(run.pageErrors, []);
    assert.deepEqual(run.samples.filter(s => s.kind === 'control').map(s => s.text), ['Shop', 'Menu', 'Read more']);
    assert.ok(run.samples.some(s => s.text === 'How cookies work'));
    assert.doesNotMatch(JSON.stringify([run.samples, run.typography]), /private-notice|NoticeFont|We use cookies|Accept all/);
    assert.equal(run.consent.status, 'changed-or-inconclusive');
  }
  for (const prompt of capturePrompts(result.runs)) {
    assert.match(prompt, /changed-or-inconclusive/);
    assert.match(prompt, /"durationMs":\s*1234\b/);
    assert.doesNotMatch(prompt, /"durationMs":\s*4321\b/);
    assert.doesNotMatch(prompt, /private-notice|NoticeFont|We use cookies|Accept all/);
  }
});

test('consent rejection is scoped to a named visible dialog and preserves geometry', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<main style="height:1200px">Editorial</main><div role="dialog" style="position:fixed;bottom:0;background:white">Cookies<button onclick="this.parentElement.remove()">Decline</button></div>');
    const phases=[];
    const result=await observeConsent(page,phase=>{phases.push(phase);return phase+'.png';});
    assert.equal(result.status,'dismissed-comparable');
    assert.deepEqual(phases,['consent-before','consent-after']);
    await page.setContent(`<div role="dialog">We use <a href="#policy">cookies</a> to personalize content.
      <button onclick="this.parentNode.remove()">Decline</button></div>`);
    assert.equal((await observeConsent(page)).status, 'dismissed-comparable');
    await page.setContent(`<div role="dialog">Our website uses cookies to personalize content.
      <button onclick="this.parentNode.remove()">Decline</button></div>`);
    assert.equal((await observeConsent(page)).status, 'dismissed-comparable');
    await page.setContent(`<div role="dialog">By continuing, you agree to our use of cookies.
      <button onclick="this.parentNode.remove()">Decline</button></div>`);
    assert.equal((await observeConsent(page)).status, 'dismissed-comparable');
    await page.setContent('<div role="dialog">Delete account<button onclick="this.parentElement.remove()">Decline</button></div>');
    assert.equal((await observeConsent(page)).status,'not-observed');
    assert.equal(await page.getByRole('dialog').count(),1);
    for (const action of ['other.remove()', 'document.body.style.height="2000px";this.parentNode.remove()']) {
      await page.setContent(`<div role="dialog" style="position:fixed;bottom:0">Cookies<button onclick='${action}'>Decline</button></div>
        <div role="dialog" id="other">Other</div>`);
      assert.equal((await observeConsent(page)).status, 'changed-or-inconclusive');
    }
    for (const controls of ['<button>Accept</button>', '<button disabled>Decline</button>',
      '<form><button>Decline</button></form>', '<button>Decline</button><button>Reject all</button>']) {
      await page.setContent(`<div role="dialog" onclick="this.remove()">We use cookies${controls}</div>`);
      assert.equal((await observeConsent(page)).status, 'changed-or-inconclusive');
      assert.equal(await page.getByRole('dialog').count(), 1);
    }
  } finally { await browser.close(); }
});

test('named navigation proves opening and restoration at the same scroll',async()=>{
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();
    await page.setContent('<header><button onclick="document.querySelector(\'nav\').hidden=false">Menu</button><nav hidden><a href="#x">Section</a><button onclick="this.parentElement.hidden=true">Close menu</button></nav></header><main id="x">Content</main>');
    const row=await observeNamedNavigation(page,async()=>null);
    assert.equal(row.status,'observed-reversible');
    assert.deepEqual(navigationFact(row).visibleControls,[1,3,1]);
    await page.setContent('<header><button>Unlabelled action</button></header>');
    assert.equal((await observeNamedNavigation(page,async()=>null)).status,'unavailable');
    const localizedMarkup = `<style>button:focus-visible { outline:8px solid lime }</style><header>
      <button aria-label="打开目录" aria-controls="menu" aria-expanded="false">目录</button>
      <nav id="menu" hidden><a href="#item">Item</a></nav>
    </header><script>
      const button = document.querySelector('button');
      const panel = document.querySelector('nav');
      window.inputs = [];
      for (const event of ['pointermove', 'pointerdown']) {
        addEventListener(event, e => window.inputs.push([e.type,e.pointerType]));
      }
      function set(open) {
        panel.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
        button.setAttribute('aria-label', open ? '关闭目录' : '打开目录');
      }
      button.onclick = () => set(panel.hidden);
      document.addEventListener('keydown', event => { if (event.key === 'Escape') set(false); });
    </script>`;
    const mobile = await browser.newPage({hasTouch:true, isMobile:true});
    for (const [open, close] of [['keyboard', 'escape'], ['click', 'click'], ['tap', 'tap']]) {
      const touch = open === 'tap';
      const tab = touch ? mobile : page;
      const profile = touch ? 'mobile' : 'desktop';
      const viewport = [1280, 720];
      await tab.goto('about:blank');
      await tab.setContent(localizedMarkup.replace('<button ', `<button type="button" ${open === 'click' ? 'tabindex="-1"' : ''} `));
      const { interactions } = await interactionProbes(tab, profile, viewport, async () => null);
      if (open === 'click') await tab.addStyleTag({ content: 'nav { opacity: 0 }' });
      const navigation = await observeNamedNavigation(tab, async phase => {
        if (open === 'click' && phase === 'navigation-early') await tab.addStyleTag({ content: 'nav { opacity: .5 }' });
        if (open === 'click' && phase === 'navigation-intermediate') await tab.addStyleTag({ content: 'nav { opacity: 1 }' });
        return `private-${phase}.png`;
      }, touch);
      assert.equal(navigation.status, 'observed-reversible', JSON.stringify(navigation));
      const coverage = assessCoverage({ settings: { profiles: { [profile]: viewport } }, runs: {
        [profile]: { status: 'captured', viewport, samples: [{ inViewport: true }], navigation, interactions },
      } });
      assert.equal(coverage.profiles[profile].menu.status, 'measured');
      const presses = await tab.evaluate(() => window.inputs.filter(([type]) => type === 'pointerdown').map(([, device]) => device));
      assert.deepEqual(presses, touch ? ['touch', 'touch'] : open === 'click' ? ['mouse', 'mouse'] : []);
      if (touch) assert.deepEqual(await tab.evaluate(() => window.inputs[0]), ['pointerdown', 'touch']);
      for (const { state, instructions } of promptStates(profile, viewport, { navigation, interactions })) {
        assert.ok(instructions.includes(navigationClaim));
        assert.match(instructions, touch ? /touch tap.*touch tap/ :
          open === 'click' ? /mouse click.*mouse click/ : /Enter.*Escape.*Return focus/);
        assert.deepEqual(state.navigation.controls, { open, close, focusReturned: open === 'keyboard' });
        assert.deepEqual(state.navigation.samples.map(s => s.phase), ['early', 'intermediate', 'settled']);
        assert.deepEqual(state.navigation.samples.map(s => s.choiceRegion),
          open === 'click' ? ['closed', 'distinct', 'open'] : ['open', 'open', 'open']);
        assert.deepEqual(state.navigation.visibleControls, [1, 2, 1]);
        assert.equal(state.navigation.paintRestored, true);
        assert.doesNotMatch(JSON.stringify(state), /private-|打开目录|关闭目录/);
        if (touch) assert.equal(state.controlResponses?.hover, undefined);
      }
    }
    await page.setContent(`<button onclick="this.textContent = this.textContent === 'Open menu' ? 'Close menu' : 'Open menu'">Open menu</button>`);
    assert.equal((await observeNamedNavigation(page,async()=>null)).status,'inconclusive');
    await page.setContent(`<button onclick="document.querySelector('nav').hidden=false;document.querySelector('#close').hidden=false">Open menu</button>
      <button id="close" hidden>Close menu</button><nav hidden style="position:fixed;inset:0;clip-path:inset(50%)"><a href="#x">Hidden choice</a></nav>`);
    assert.equal((await observeNamedNavigation(page,async()=>null)).status,'inconclusive');
    await page.setContent(`<!doctype html><style>button{appearance:none;background:white;border:0}</style>
      <button onclick="document.querySelector('nav').hidden=false">Menu</button>
      <nav hidden style="position:fixed;inset:0;background:red"><a href="#item">Item</a>
        <button onclick="this.parentNode.hidden=true;document.body.style.background='red'">Close menu</button></nav>`);
    const residue = await observeNamedNavigation(page, async () => null);
    assert.equal(residue.paintRestored, false);
    for (const prompt of prompts('desktop', [1280, 720], { navigation: residue })) assert.ok(!prompt.includes(navigationClaim));
  } finally {await browser.close();}
});

test('pointer entry and exit do not prove click opening or closure', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<button tabindex="-1" onclick="panel.hidden=false">Menu</button>
    <nav id="panel" hidden style="position:fixed;inset:0;background:white;padding:60px">
      <a href="#item">Item</a>
      <button onclick="window.clicked=true" onmouseleave="panel.hidden=true">Close menu</button>
    </nav>`);
  const navigation = await observeNamedNavigation(page, async () => null);
  assert.equal(await page.evaluate(() => window.clicked), true);
  for (const prompt of prompts('desktop', [1280, 720], { navigation })) assert.ok(!prompt.includes(navigationClaim));
  assert.equal(await page.locator('nav').isVisible(), true);
  await page.mouse.move(0, 0);
  assert.equal(await page.locator('nav').isVisible(), false);
  await page.goto('about:blank');
  await page.setContent(`<header style="padding:40px" onmouseenter="window.timer=setTimeout(()=>panel.hidden=false,500)" onmouseleave="clearTimeout(window.timer);setTimeout(()=>panel.hidden=true,500)">
    <button aria-controls="panel" aria-expanded="false" tabindex="-1" onclick="window.clicked=true">Menu</button>
    <nav id="panel" hidden><a href="#item">Item</a>
      <button onclick="panel.hidden=true">Close menu</button>
    </nav></header>`);
  const hoverMenu = await observeNamedNavigation(page, async () => null);
  for (const prompt of prompts('desktop', [1280, 720], { navigation: hoverMenu })) assert.ok(!prompt.includes(navigationClaim));
  assert.equal(await page.evaluate(() => !!window.clicked), false);
  assert.equal(await page.locator('nav').isVisible(), true);
  await page.mouse.move(0, 0);
  await page.locator('nav').waitFor({state:'hidden'});
  const { interactions } = await interactionProbes(page, 'desktop', [1280, 720], async () => null);
  for (const { instructions, state } of promptStates('desktop', [1280, 720], { interactions })) {
    assert.match(instructions, /reveal the menu on pointer entry/i);
    assert.deepEqual(state.controlResponses.hoverDisclosure, {
      role: 'button', trigger: 'pointer-enter', release: 'pointer-leave',
      before: 'closed', held: 'open', returned: 'closed',
    });
  }
  await page.addStyleTag({content:'body::after { content:""; position:fixed; inset:0; background:white; pointer-events:none }'});
  const invisible = await interactionProbes(page, 'desktop', [1280, 720], async () => null);
  assert.equal(invisible.interactions.hover.after.controlledVisible, true);
  for (const { state } of promptStates('desktop', [1280, 720], invisible)) {
    assert.equal(state.controlResponses?.hoverDisclosure, undefined);
  }
  for (const onFocus of [true, false]) {
    await page.goto('about:blank');
    await page.setContent(`<button ${onFocus ? 'onfocus="setTimeout(()=>panel.hidden=false,650)"' :
      'tabindex="-1" onclick="panel.hidden=false"'}>Menu</button>
      <nav id="panel" hidden><a href="#item">Item</a>
        <button onmouseenter="setTimeout(()=>panel.hidden=true,500)">Close menu</button>
      </nav><script>window.clicks=0; document.onclick=()=>window.clicks++</script>`);
    const timed = await observeNamedNavigation(page, async () => null);
    assert.equal(await page.evaluate(() => window.clicks), onFocus ? 0 : 1);
    assert.equal(await page.locator('nav').isVisible(), onFocus);
    for (const prompt of prompts('desktop', [1280, 720], { navigation: timed })) assert.ok(!prompt.includes(navigationClaim));
  }
});

test('a panel can open on focus or replace another choice on hover before activation', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<style>button { outline:none }</style>
    <button aria-controls="panel" onfocus="panel.hidden=false" onblur="panel.hidden=true">Menu</button>
    <nav id="panel" hidden><a href="#item">Item</a></nav>`);
  const observations = await interactionProbes(page, 'desktop', [1280, 720], async () => null);
  for (const { instructions, state } of promptStates('desktop', [1280, 720], observations)) {
    assert.match(instructions, /reveal the menu on focus and hide it on blur/);
    assert.equal(state.controlResponses.focusDisclosure.trigger, 'programmatic-focus');
    assert.equal(state.controlResponses.hoverDisclosure, undefined);
  }
  await page.goto('about:blank');
  await page.setContent(`<button tabindex="-1" aria-controls="panel" aria-expanded="false"
    onmouseenter="prior.hidden=true;panel.hidden=false" onclick="window.pinned=true;this.ariaExpanded='true'">Menu</button>
    <a id="prior" href="#old">Old</a><nav id="panel" hidden><a href="#new">New</a></nav>`);
  const navigation = await observeNamedNavigation(page, async () => null);
  assert.equal(await page.evaluate(() => !panel.hidden && !window.pinned), true);
  assert.equal(navigationFact(navigation), undefined);
  assert.ok(!JSON.stringify(navigation).includes('#old'));
  await page.goto('about:blank');
  await page.mouse.move(0, 0);
  await page.setContent(`<button tabindex="-1" aria-controls="panel" aria-expanded="false"
    onmouseenter="item.style.color='blue';panel.style.transform='translateX(100px)'" onclick="this.ariaExpanded=String(this.ariaExpanded!=='true');
      item.style.color=this.ariaExpanded==='true'?'red':'transparent';window.clicked=true">Menu</button>
    <nav id="panel"><a id="item" href="#item" style="color:transparent">Item</a></nav>`);
  const preview = await observeNamedNavigation(page, async () => null);
  assert.equal(await page.evaluate(() => item.style.color === 'blue' && !window.clicked), true);
  for (const prompt of prompts('desktop', [1280, 720], { navigation: preview })) assert.ok(!prompt.includes(navigationClaim));
  await page.goto('about:blank');
  await page.setContent(`<style>button { outline:none } a { color:transparent }
    button[aria-expanded=true]:not(:hover) + nav a { color:blue }</style>
    <button aria-controls="panel" aria-expanded="false"
      onclick="this.ariaExpanded=String(this.ariaExpanded!=='true')">Menu</button>
    <nav id="panel"><a href="#item">Item</a></nav>`);
  const hiddenOnHover = await observeNamedNavigation(page, async () => null);
  assert.equal(await page.locator('button').getAttribute('aria-expanded'), 'true');
  for (const prompt of prompts('desktop', [1280, 720], { navigation: hiddenOnHover })) assert.ok(!prompt.includes(navigationClaim));
  await page.goto('about:blank');
  await page.setContent(`<style>a { color:transparent } a:focus { outline:4px solid blue; outline-offset:-4px }</style>
    <button id="toggle" aria-expanded="false" onclick="this.ariaExpanded='true';item.focus()">Menu</button>
    <nav><a id="item" href="#item" onkeydown="if(event.key==='Escape'){toggle.ariaExpanded='false';toggle.focus()}">Item</a></nav>`);
  const outlineOnly = await observeNamedNavigation(page, async () => null);
  assert.equal(outlineOnly.controls.open, 'keyboard');
  for (const prompt of prompts('desktop', [1280, 720], { navigation: outlineOnly })) assert.ok(!prompt.includes(navigationClaim));
});

test('a focusable pointer-only navigation toggle gets a mouse replay after an inert Enter', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<button type="button" aria-expanded="false" aria-controls="panel"
    onpointerdown="panel.hidden=!panel.hidden;this.ariaExpanded=String(!panel.hidden)">Menu</button>
    <nav id="panel" hidden><a href="#item">Item</a></nav>`);
  const navigation = await observeNamedNavigation(page, async () => null);
  for (const { instructions } of promptStates('desktop', [1280, 720], { navigation })) {
    assert.match(instructions, /mouse click.*mouse click/);
    assert.doesNotMatch(instructions, /Enter on the focused trigger/);
  }
});

test('first-view control feedback uses painted changes and separate cursor evidence in both prompts', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const viewport = [500, 300];
  const page = await browser.newPage({ viewport: { width: 500, height: 300 } });
  const replay = async (css, markup = '<button>Private label</button>') => {
    await page.setContent(`<!doctype html><style>
      button { appearance:none; width:240px; height:60px; color:black; border:none; background:white; outline:none; cursor:auto }
      ${css}</style>${markup}`);
    const { interactions } = await interactionProbes(page, 'desktop', viewport, async label => `private-${label}.png`);
    return interactions;
  };
  const interactions = await replay(`
    button:focus { outline: 3px solid lime }
    button:hover { background: blue; cursor: grab }
  `);
  assert.deepEqual(await pixel(page, 40), [255, 255, 255]);
  for (const { instructions, state } of promptStates('desktop', viewport, { interactions })) {
    const { hover, cursor, focus } = state.controlResponses;
    assert.match(instructions, /pointer leave/);
    assert.match(instructions, /Programmatic focus does not establish Tab/);
    assert.match(instructions, /CSS cursor/);
    assert.deepEqual([hover.trigger, hover.release], ['pointer-enter', 'pointer-leave']);
    assert.deepEqual([hover.before, ...hover.samples, hover.returned].map(s => s.styles.backgroundColor),
      ['rgb(255, 255, 255)', 'rgb(0, 0, 255)', 'rgb(0, 0, 255)', 'rgb(255, 255, 255)']);
    assert.deepEqual([cursor.before, ...cursor.samples.map(s => s.cursor), cursor.returned], ['auto', 'grab', 'grab', 'auto']);
    assert.deepEqual([focus.trigger, focus.release], ['programmatic-focus', 'blur']);
    assert.deepEqual([focus.before, ...focus.samples, focus.returned].map(s => s.styles.outlineWidth), ['0px', '3px', '3px', '0px']);
    for (const trace of [focus, hover]) {
      assert.deepEqual(trace.samples.map(s => s.phase), ['early', 'held']);
      assert.equal(trace.returned.paint, 'baseline');
      assert.doesNotMatch(JSON.stringify(trace), /private-|Private label|duration|easing/);
    }
  }
  const cursorOnly = await replay('button { cursor: pointer }');
  for (const { instructions, state } of promptStates('desktop', viewport, { interactions: cursorOnly })) {
    assert.deepEqual(Object.keys(state.controlResponses), ['cursor']);
    assert.doesNotMatch(instructions, /hover feedback|focus treatment/);
  }
  const defaultCursor = await replay('html { cursor: grab } button { cursor: default }');
  for (const { state } of promptStates('desktop', viewport, { interactions: defaultCursor })) {
    const cursor = state.controlResponses.cursor;
    assert.deepEqual([cursor.before, cursor.samples[1].cursor, cursor.returned], ['grab', 'default', 'grab']);
  }
  const clipped = await replay('div { width:90px; overflow:hidden } button { cursor:pointer } main { cursor:help }',
    '<main><div><button>Clipped</button></div></main>');
  for (const { state } of promptStates('desktop', viewport, { interactions: clipped })) {
    assert.equal(state.controlResponses.cursor.samples[1].cursor, 'pointer');
  }
  const delayed = await replay(`nav { opacity:0; color:transparent; transition:color 1s 60s }
    button:focus + nav { opacity:1; color:red }`,
    '<button aria-controls="choices">Menu</button><nav id="choices">Delayed</nav>');
  assert.equal(delayed.focus.after.controlledVisible, true);
  for (const { state } of promptStates('desktop', viewport, { interactions: delayed })) {
    assert.equal(state.controlResponses?.focusDisclosure, undefined);
  }
  const covered = await replay(`
    button:focus, button:hover { background: red; cursor:url("data:,private-cursor"),pointer }
    aside { position:fixed; inset:0; background:white; pointer-events:none }
  `, '<button>Private</button><aside></aside>');
  assert.equal(covered.focus.after.focused, true);
  assert.equal(covered.hover.after.hovered, true);
  for (const { instructions, state } of promptStates('desktop', viewport, { interactions: covered })) {
    assert.equal(state.controlResponses, undefined);
    assert.doesNotMatch(instructions, /controlResponses|CSS cursor|hover feedback|focus treatment/);
  }
  const sticky = await replay('', '<button onmouseenter="this.style.background=\'red\'">Persistent</button>');
  for (const { state } of promptStates('desktop', viewport, { interactions: sticky })) {
    assert.equal(state.controlResponses.hover.returned.paint, 'changed');
  }
});

test('control replay never activates unsafe disclosures or form-associated controls', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const markup of [
    '<form><button>Menu</button></form>',
    '<div role="button" aria-label="Menu"><form><button>Submit</button></form></div>',
    '<label role="button" for="send">Menu</label><form><button id="send" aria-label="Submit">Submit</button></form>',
    `<button type="button" aria-expanded="false" aria-controls="panel" style="height:19px">
       <label for="send">Menu</label></button><nav id="panel" hidden></nav>
       <form><button id="send" aria-label="Submit">Submit</button></form>`,
    '<form id="form"></form><button form="form">Menu</button>',
    '<a role="button" href="#delete">Menu</a>',
    '<button type="button" aria-controls="links" aria-expanded="false">Delete account</button><nav id="links" hidden></nav>',
  ]) {
    await page.setContent(`<!doctype html>${markup}<script>window.actions = 0; window.submissions = 0;
      document.addEventListener('click', () => window.actions++);
      document.addEventListener('submit', event => { event.preventDefault(); window.submissions++; });
    </script>`);
    if (markup.includes('for="send"')) assert.equal(await page.getByRole('button', {name:'Menu', exact:true}).count(), 1);
    const { interactions } = await interactionProbes(page, 'desktop', [1280, 720], async () => null);
    const navigation = await observeNamedNavigation(page, async () => null);
    assert.deepEqual(await page.evaluate(() => [window.actions, window.submissions]), [0, 0]);
    assert.equal(navigation.status, 'unavailable');
    if (markup.includes('<form')) assert.equal(interactions.focus.status, 'unavailable');
    for (const prompt of prompts('desktop', [1280, 720], { interactions, navigation })) {
      assert.ok(!prompt.includes(navigationClaim));
    }
  }
});

test('ancestor blend is captured and actual paint distinguishes isolated mix',async()=>{
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage({viewport:{width:500,height:300}});
    const markup=isolated=>`<style>body{background:#f0e8cd;margin:0}.layer{position:relative;${isolated?'isolation:isolate;':''}} .ink{mix-blend-mode:difference;color:#fff}h1{margin:0;font:48px sans-serif}</style><div class="layer"><div class="ink"><h1>Painted letters</h1></div></div>`;
    await page.setContent(markup(false));
    const facts=compositingFacts(await page.evaluate(inspect));
    assert.ok(facts.some(r=>r.role==='heading'&&r.modes.includes('difference')));
    const good=portablePaintedContrast(await measureHeading(page));
    await page.setContent(markup(true));
    const bad=portablePaintedContrast(await measureHeading(page));
    assert.ok(good.highestTileP90>5);
    assert.ok(bad.highestTileP90<2);
  } finally {await browser.close();}
});

test('central samples track changing paint independently of the peripheral surface',()=>{
  const png=new PNG({width:120,height:120});
  const render=width=>{for(let y=0;y<png.height;y++)for(let x=0;x<png.width;x++)png.data.set(Math.abs(x-60)<width?[225,135,22,255]:[25,30,20,255],(y*png.width+x)*4);return centralPaint(png);};
  const before=render(12),after=render(35);
  const share=rows=>rows.find(r=>r.rgb[0]>200)?.share??0;
  assert.ok(share(after)>share(before));
  assert.deepEqual(render(12),before);
});
