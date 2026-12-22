import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { observeNamedNavigation, navigationFact, singleScreenFact } from '../src/editorial-state.mjs';
import { wheelProbe, touchProbe } from '../src/probe.mjs';
import { navigationClaim, prompts, pixel } from '../scripts/journey-matrix/editorial.mjs';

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
