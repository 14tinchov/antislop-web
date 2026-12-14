import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { observeConsent, observeNamedNavigation, navigationFact, singleScreenFact } from '../src/editorial-state.mjs';
import { wheelProbe, touchProbe } from '../src/probe.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';
import { specialistFacts } from '../src/specialist-facts.mjs';
import { specialistPrompt } from '../src/specialists.mjs';
import { inspect } from '../src/capture.mjs';
import { compositingFacts } from '../src/optical-compositing.mjs';
import { measureHeading, portablePaintedContrast } from '../src/painted-text-contrast.mjs';
import { centralPaint } from '../src/painted-trajectory.mjs';
import pngjs from 'pngjs';
const { PNG } = pngjs;

function prompts(profile, viewport, observations) {
  const capture = { runs: { [profile]: {
    status: 'captured', viewport, height: viewport[1], samples: [], checkpoints: [], background: [],
    failures: [], css: { unreadable: 0 }, hover: { status: 'unavailable' }, ...observations,
  } } };
  const measured = fingerprint(capture);
  const brief = portableBrief(measured);
  const facts = specialistFacts(capture, measured);
  return [promptFor(brief), specialistPrompt(brief, { facts, roles: {} })];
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
        assert.match(prompt, /Se observó navegación discreta reversible/);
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
          assert.doesNotMatch(prompt, /Se observó navegación discreta reversible/);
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
          assert.equal(prompt.includes('Se observó navegación discreta reversible'), visible);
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
        assert.doesNotMatch(prompt, /Se observó navegación discreta reversible/);
      }
    });
    await t.test('an existing link becomes painted when its panel opens', async () => {
      await page.setContent(`${meta}<style>
        body{margin:0}nav{position:fixed;top:0;left:0}nav a{color:transparent}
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
        assert.match(prompt, /Se observó navegación discreta reversible/);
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
          prompt.includes('Se observó navegación discreta reversible'), /"fullViewportPanel":\s*true/.test(prompt),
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
          prompt.includes('Documento de una sola pantalla'), /"singleScreen":\s*true/.test(prompt),
        ]);
        const fixed = singleScreenFact({ height: 844, viewport, ...observations }, profile);
        assert.deepEqual([!!fixed, ...claims], [!moving, [!moving, !moving], [!moving, !moving]]);
      });
    }
  });
}

test('consent rejection is scoped to a named visible dialog and preserves geometry', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<main style="height:1200px">Editorial</main><div role="dialog" style="position:fixed;bottom:0;background:white">Cookies<button onclick="this.parentElement.remove()">Decline</button></div>');
    const phases=[];
    const result=await observeConsent(page,phase=>{phases.push(phase);return phase+'.png';});
    assert.equal(result.status,'dismissed-comparable');
    assert.deepEqual(phases,['consent-before','consent-after']);
    await page.setContent('<div role="dialog">Delete account<button onclick="this.parentElement.remove()">Decline</button></div>');
    assert.equal((await observeConsent(page)).status,'not-observed');
    assert.equal(await page.getByRole('dialog').count(),1);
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
    const localizedMarkup = `<header>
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
    await page.setContent(localizedMarkup);
    const localized = await observeNamedNavigation(page, async () => null);
    assert.equal(localized.status, 'observed-reversible');
    assert.deepEqual(navigationFact(localized).controls, { open: 'keyboard', close: 'escape', focusReturned: true });
    const mobile = await browser.newPage({hasTouch:true, isMobile:true});
    await mobile.setContent(localizedMarkup);
    const tapped = await observeNamedNavigation(mobile,async()=>null,true);
    assert.equal(navigationFact(tapped)?.controls.open,'tap');
    assert.deepEqual(await mobile.evaluate(() => window.inputs[0]), ['pointerdown','touch']);
    await page.setContent(`<button onclick="this.textContent = this.textContent === 'Open menu' ? 'Close menu' : 'Open menu'">Open menu</button>`);
    assert.equal((await observeNamedNavigation(page,async()=>null)).status,'inconclusive');
    await page.setContent(`<button onclick="document.querySelector('nav').hidden=false;document.querySelector('#close').hidden=false">Open menu</button>
      <button id="close" hidden>Close menu</button><nav hidden style="position:fixed;inset:0;clip-path:inset(50%)"><a href="#x">Hidden choice</a></nav>`);
    assert.equal((await observeNamedNavigation(page,async()=>null)).status,'inconclusive');
  } finally {await browser.close();}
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
