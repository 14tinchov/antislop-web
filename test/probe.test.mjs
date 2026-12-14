import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { touchProbe, wheelProbe } from '../src/probe.mjs';
import { singleScreenFact } from '../src/editorial-state.mjs';

test('the browser records the frame immediately before a trusted gesture as well as its result', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [name, probe, touch] of [['wheel', wheelProbe, false], ['touch-swipe', touchProbe, true]]) {
    const viewport = { width: 390, height: 844 };
    const page = await browser.newPage({ viewport, hasTouch: touch });
    try {
      await page.setContent(`<style>body{margin:0}main{height:3000px}</style><main><h1>Beginning</h1></main>`);
      const frames = [];
      const evidence = await probe(page, [390, 844], async name => {
        frames.push({ name, scrollY: await page.evaluate(() => scrollY) });
        return `${name}.png`;
      }, { recordBefore: true });
      assert.equal(evidence.event.trusted, true);
      assert.equal(evidence.beforeScreenshot, `before-${name}.png`);
      assert.equal(evidence.screenshot, `${name}.png`);
      assert.deepEqual(frames.map(frame => frame.name), [`before-${name}`, name]);
      assert.equal(frames[0].scrollY, 0);
      assert.ok(frames[1].scrollY > 0);
      await page.setContent(`<style>body{margin:0}main{height:100vh}aside{position:fixed;inset:0 10px 0 auto;width:110px;overflow:auto}p{height:1600px}</style><main>Fixed stage</main><aside><p>Scrollable sidebar</p></aside>`);
      const sidebar = await probe(page, [390, 844], async()=>null);
      assert.equal(sidebar.context.maxScrollY, 0);
      assert.equal(sidebar.context.nestedMaxScrollY, null);
      assert.equal(sidebar.context.visibleScrollRegion, true);
      await page.evaluate(() => {
        const aside = document.querySelector('aside');
        const host = document.createElement('div');
        host.attachShadow({mode:'open'}).innerHTML = `<style>aside{position:fixed;inset:0 10px 0 auto;width:110px;overflow:auto}p{height:1600px}</style>${aside.outerHTML}`;
        aside.replaceWith(host);
      });
      assert.equal((await probe(page,[390,844],async()=>null)).context.visibleScrollRegion,true);
      if (!touch) {
        await page.setContent(`<style>html,body{margin:0;overflow:hidden}main,.scene{height:100vh}.scene{background:lightblue}</style>
          <main><div class="scene">Opening</div></main>
          <script>addEventListener('wheel',()=>{document.querySelector('.scene').style.transform='translateY(-300px)'})</script>`);
        const wheel = await probe(page,[390,844],async()=>null);
        assert.equal(wheel.context.maxScrollY,0);
        assert.deepEqual(wheel.samples.at(-1).anchors,wheel.samples[0].anchors);
        assert.equal(singleScreenFact({height:844,viewport:[390,844],wheel},'desktop'),undefined);
      }
    } finally {
      await page.close();
    }
  }
});
