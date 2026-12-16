import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import pngjs from 'pngjs';
import { captureOrderedScroll,surfacePalette,sampleChoreography } from '../src/ordered-scroll.mjs';
import { captureNarrativeVideo } from '../src/narrative-recording.mjs';
import { summarizeOrderedScroll,compareOrderedScroll,analyzeOrderedScroll,appendOrderedScroll } from '../src/ordered-scroll-analysis.mjs';
import { sampleStationaryPaint } from '../src/stationary-paint.mjs';
import { promptFor } from '../src/style.mjs';
const {PNG}=pngjs;
const row=(id,group,box,color,extra={})=>({id,group,kind:'text',box,color,fontSize:42,opacity:1,position:'static',clip:'none',translate:'none',scale:'none',...extra});
const frame=(id,y,phase,rows)=>({id,y,max:1800,viewport:[1440,900],root:'nested',phase,rows,regions:[]});
const trace=(frames)=>({status:'captured',termination:'bottom',frames});
test('zero native range cannot establish full ordered coverage',()=>{
 const result=summarizeOrderedScroll(trace([0,1,2].map(i=>({...frame(i,0,'forward',[]),max:0}))));
 assert.equal(result.coverage,'partial');
 assert.equal(result.status,'partial');
 assert.equal(result.termination,'stalled');
});
test('surface palette does not confuse central artwork with peripheral field',()=>{const png=new PNG({width:160,height:80});for(let y=0;y<80;y++)for(let x=0;x<160;x++)png.data.set(x<16||x>=144?[240,220,200,255]:[12,20,50,255],(y*160+x)*4);assert.deepEqual(surfacePalette(png)[0],{rgb:[240,220,200],share:1});});
test('ordered trace separates natural scroll from text paint, relative motion and matched overlays',()=>{
 const build=(id,y,phase,count)=>{const base=Array.from({length:12},(_,i)=>row(i,100,[i*42,400-y,40,40],'rgb(20, 20, 20)'));const overlay=base.slice(0,count).map((r,i)=>row(i+20,200,r.box,'rgb(240, 240, 240)'));return frame(id,y,phase,[...base,...overlay,row(90,90,[0,300-y*.3,60,60],`rgb(${id*60}, ${id*60}, ${id*60})`)]);};
 const result=summarizeOrderedScroll(trace([build(0,100,'forward',3),build(1,200,'forward',9),build(2,100,'reverse',3)]));
 assert.deepEqual(result.paintOverlays[0].map(s=>s.coverage),[.25,.75,.25]);assert.ok(result.effectCandidates.some(x=>x.kind==='text-paint'&&x.reverse));assert.ok(result.effectCandidates.some(x=>x.kind==='relative-motion'));assert.ok(!result.effectCandidates.some(x=>x.kind==='relative-motion'&&x.nodes===12));
 assert.equal(compareOrderedScroll({runs:{desktop:{orderedScroll:trace([])}}},{runs:{}}).desktop.status,'incomplete');
});
test('real Chromium ordered capture tracks nested root and reaches bottom with real gestures',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ordered-scroll-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'fixture.html');await writeFile(file,'<style>html,body{margin:0;overflow:hidden}main{height:100vh;overflow:auto}section{height:450px;padding:12px;background:#eed9c0}section+section{background:#48213a;color:#fff}h2{font-size:54px}</style><main><section><h2>Own fixture</h2></section><section><h2>Second region</h2></section></main>');
 const browser=await chromium.launch({channel:'chromium'});try{const ctx=await browser.newContext({viewport:{width:600,height:400}});const result=await captureOrderedScroll(ctx,pathToFileURL(file),dir,'desktop',{settleMs:0,maxGestures:18,gestureWaitMs:50});assert.equal(result.frames[0].root,'nested');assert.equal(result.termination,'bottom');assert.ok(result.frames.at(-1).y>0);assert.equal(result.frames.at(-1).documentY,0);assert.ok(result.frames[0].surfacePalette.length);assert.ok(result.frames[0].regions.some(r=>r.hasHeading));await ctx.close();}finally{await browser.close();}
});
test('native journeys around a fixed panel', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'native-journey-'));
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(async () => {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  });
  const viewport = { width: 600, height: 400 };
  const sections = '<section><h1>First section</h1></section><section><h2>Final section</h2></section>';
  const content = `<main>${sections}</main>`;
  const panel = '<aside><div>Floating panel</div></aside>';
  const scroller = 'main {height:100vh;overflow:auto}';
  const cases = [
    ['desktop narrative', content + panel],
    ['mobile', content + panel],
    ['consent', content + `<aside role="region">We use cookies
      <button style="margin:8px;font:24px NoticeFont" onfocus="throw Error('notice focused')">Accept</button></aside>`],
    ['blocked', content + panel + panel],
    ['wheel retry', content],
    ['viewport overflow', content, 'body {overflow-x:hidden;overscroll-behavior:contain}'],
    ['viewport height', content, 'body {height:100vh;overflow:auto}'],
    ['native chaining', content, 'section:first-child {overflow:auto} h1 {height:401px}'],
    ['fixed main', content, 'body {margin:8px;height:100vh} main {position:fixed;inset:0;overflow:auto}', 'nested'],
    ['nested', content + panel, scroller, 'nested'],
    ['scrollable panel', content + panel, 'aside div::after {content:"";display:block;height:200vh}'],
    ['visible overflow', content + panel,
      'main {height:100vh} aside div::after {content:"";display:block;height:200vh}'],
    ['text overflow', `<main>${'Line\n'.repeat(39)}Line</main>${panel}<nav>Toolbar</nav>`,
      'main {height:100vh;line-height:20px;white-space:pre} nav {position:fixed;inset:45% 0} aside div::after {content:"";display:block;height:200vh}'],
    ['locked panel', content + panel + '<nav>Toolbar</nav>',
      'body {overflow:hidden} nav {position:fixed;inset:45% 0} aside div::after {content:"";display:block;height:200vh}'],
    ['padded page', content + panel + '<nav>Toolbar</nav>',
      'body {padding-top:90px;overflow:hidden} section {height:200px} nav {position:fixed;inset:45% 0} aside div::after {content:"";display:block;height:200vh}', 'document', 90],
    ['short page', content + panel,
      'section:last-child {height:90px} aside div::after {content:"";display:block;height:200vh}', 'document', 90],
    ['short painted page', '<section>Opening</section><section></section>' + panel,
      'section:nth-child(2) {height:40px;background:navy} aside div::after {content:"";display:block;height:200vh}', 'document', 40],
    ['empty portal inside page', '<section>First section<div id="portal"></div></section>' + panel,
      'section {height:800px} aside div::after {content:"";display:block;height:800px}'],
    ['offset panel above a painted page', '<section>First section</section>' + panel,
      `body {height:400px;padding-bottom:400px} aside {top:48px}
       aside div::after {content:"";display:block;height:800px}`],
    ['padded painted section', '<section><h2>Title</h2></section>' + panel,
      `body {height:400px;padding-bottom:400px} h2 {text-align:right}
       aside div::after {content:"";display:block;height:200vh}`],
    ['fixed app', `<div id="app">${sections}</div>`, '#app {position:fixed;inset:0;overflow:auto}', 'nested'],
    ['fixed app with margins', `<div id="app">${sections}</div>`,
      'body {margin:8px;height:100vh} #app {position:fixed;inset:0;overflow:auto}', 'nested'],
    ['sidebar', `<header><nav>Sidebar</nav></header><div id="app">${sections}</div>`,
      'body {margin:8px;height:100vh} nav {width:72px;height:100vh} #app {position:fixed;inset:0 0 0 80px;overflow:auto}', 'nested'],
    ...['visible', 'hidden'].map(overflow => [`padded sidebar ${overflow}`, `<header><nav>Sidebar</nav></header>${content}`,
      `body {margin:8px;height:100vh;padding-bottom:24px;overflow:${overflow}} nav {width:72px;height:100vh}
       main {position:fixed;inset:0 0 0 80px;overflow:auto}`, 'nested']),
    ['painted sidebar wrapper', `<header><nav>Sidebar</nav></header>${content}`,
      `body {margin:8px;height:100vh;padding-bottom:24px} header {background:white} nav {width:72px;height:100vh}
       main {position:fixed;inset:0 0 0 80px;overflow:auto}`, 'nested'],
    ['branded sidebar', `<header>Brand<nav>Sidebar</nav></header>${content}`,
      `body {margin:8px;height:100vh;padding-bottom:24px;overflow:hidden} nav {width:72px;height:calc(100vh - 24px)}
       main {position:fixed;inset:0 0 0 80px;overflow:auto}`, 'nested'],
    ...['visible', 'hidden'].map(overflow => [`brand above app ${overflow}`, `<header>Application name<nav>Sidebar</nav></header>${content}`,
      `body {margin:8px;height:100vh;padding-bottom:24px;overflow:${overflow}} header {line-height:24px}
       nav {width:72px;height:calc(100vh - 24px)} main {position:fixed;inset:32px 0 0 80px;overflow:auto}`, 'nested', 432]),
    ...['visible', 'hidden'].map(overflow => [`separate brand ${overflow}`, `<header>Brand</header><nav>Sidebar</nav>${content}`,
      `body {margin:8px;height:100vh;padding-bottom:24px;overflow:${overflow}} nav {width:72px;height:calc(100vh - 24px)}
       main {position:fixed;inset:0 0 0 80px;overflow:auto}`, 'nested']),
    ['app below header', `<header>Title</header><div id="app">${sections}</div>`,
      'body {margin:8px;min-height:100vh;padding:48px 0} #app {position:fixed;inset:48px 0 0;overflow:auto}', 'nested', 448],
    ['link over app', `<header><a href="/">Application title</a></header><nav>Menu</nav>${content}`,
      `body {height:100vh;overflow:hidden;padding-bottom:24px} header {height:48px;text-align:center} a {position:relative;z-index:1}
       nav {position:fixed;inset:48px auto 0 0;width:80px} main {position:fixed;inset:0 0 0 80px;overflow:auto;padding-top:48px}`, 'nested', 448],
    ['footer link over app', `<footer><a href="/">Contact us</a></footer>${content}`,
      `body {display:flex;flex-direction:column;justify-content:end;height:100vh;overflow:hidden;padding-bottom:24px}
       footer {height:24px} a {position:relative;z-index:1} main {position:fixed;inset:0;overflow:auto;padding-bottom:24px}`, 'nested', 424],
    ['app above footer', `<footer>Footer</footer><main>${sections}</main>`,
      'body {padding-bottom:24px} footer {position:absolute;bottom:0;height:24px;width:100%} main {position:fixed;inset:0 0 24px;overflow:auto}', 'nested', 424],
    ['locked flex shell', `<footer>Footer</footer><main>${sections}</main>`,
      'body {display:flex;flex-direction:column;justify-content:end;height:100vh;overflow:hidden;padding-bottom:24px} footer {height:24px} main {position:fixed;inset:0 0 24px;overflow:auto}', 'nested', 424],
    ['padding below short content', '<section>Page</section>' + panel,
      'body {height:400px;padding-bottom:240px} section {height:150px} aside div::after {content:"";display:block;height:800px}', 'document', 240],
    ['locked viewport', `<header>Title</header><div id="app">${sections}</div>`,
      'body {min-height:100vh;padding-top:112px;overflow:hidden} #app {position:fixed;inset:112px 0 0;overflow:auto}', 'nested', 512],
    ['dialog', `<main>${sections}<section>Footer</section></main><div role="dialog">${sections}</div>`,
      `${scroller} [role=dialog] {position:fixed;inset:0;overflow:auto}`, 'nested', 800],
    ['wrapped panel', `<main>${sections}<div id="layer">${panel}</div></main>`, `${scroller}
      #layer {position:fixed;inset:0;pointer-events:none}
      aside {position:absolute;pointer-events:auto}
      aside div::after {content:"";display:block;height:200vh}`, 'nested'],
  ];
  for (const wrapped of [false, true]) {
    const bar = tag => wrapped ? `<div><${tag}>Title</${tag}></div>` : `<${tag}>Title</${tag}>`;
    const prefix = wrapped ? 'wrapped ' : '';
    cases.push(
      [`${prefix}header over app`, `${bar('header')}<nav>Menu</nav>${content}`,
        `body {height:100vh;overflow:hidden;padding-bottom:24px} header {height:48px;position:relative;z-index:1}
         nav {position:fixed;inset:48px auto 0 0;width:80px} main {position:fixed;inset:0 0 0 80px;overflow:auto;padding-top:48px}`, 'nested', 448],
      [`${prefix}footer over app`, bar('footer') + content,
        `body {display:flex;flex-direction:column;justify-content:end;height:100vh;overflow:hidden;padding-bottom:24px}
         footer {height:24px;position:relative;z-index:1} main {position:fixed;inset:0;overflow:auto;padding-bottom:24px}`, 'nested', 424],
    );
  }
  const recorders = ['desktop', 'desktop narrative', 'mobile'];
  const shell = `<header>Application title</header><nav>Sidebar</nav>${content}`;
  const shellStyle = `body {margin:8px;height:100vh;padding-bottom:24px}
    header {height:48px} nav {width:72px;height:calc(100vh - 48px)}
    main {position:fixed;inset:48px 0 0 80px;overflow:auto}`;
  const appStart = { document: [0, 40], main: [0, 448], lastVisible: false };
  const appEnd = { document: [0, 40], main: [448, 448], lastVisible: true };
  const panelStyle = 'aside div {line-height:20px} aside div::after {content:"";display:block;height:800px}';
  for (const recorder of recorders) {
    for (const overflow of ['visible', 'hidden']) {
      cases.push([`combined shell ${overflow} ${recorder}`, shell,
        `${shellStyle} body {overflow:${overflow}}`, 'nested', 448, { recorder, end: appEnd }]);
    }
    cases.push([`40px page ${recorder}`, content + panel,
      `${panelStyle} section:last-child {height:40px}`, 'document', 40, { recorder }]);
    cases.push([`ambiguous layers ${recorder}`, '<section>Page</section>' + panel,
      `${panelStyle} section {height:800px;pointer-events:none}`, null, 0, { recorder }]);
    cases.push([`unexplained document range ${recorder}`, panel,
      `${panelStyle} body {height:800px}`, null, 0, { recorder }]);
    if (recorder === 'mobile') continue;
    for (const [name, onWheel, end] of [
      ['detached', "document.querySelector('main')?.remove()", { ...appStart, main: null }],
      ['competing only', 'window.scrollBy(0, innerHeight)', { ...appStart, document: [40, 40] }],
    ]) {
      cases.push([`${name} ${recorder}`, content, shellStyle, 'nested', 448, { recorder, onWheel, end }]);
    }
  }
  for (const [layout, body, style, extra = '', panelMax = 420] of [
    ['direct text', 'Line\n'.repeat(39) + 'Line', 'line-height:20px;white-space:pre'],
    ['bottom padding', '<section>First section</section>', 'height:400px;padding-bottom:400px'],
    ['exposed footer', '<section>First section</section><footer>Read the last section</footer>',
      'height:400px;padding-bottom:400px', 'footer {width:max-content;margin-left:auto}'],
    ['transparent section behind offset panel', '<section>First section</section>',
      'height:400px;padding-bottom:400px', 'aside {top:48px} section {background:none}', 468],
    ['empty portal after page', '<section>First section</section><div id="portal"></div>', 'height:400px;padding-bottom:400px'],
    ['out-of-flow footer', '<section>First section</section><footer style="position:absolute;right:0;bottom:0">Copyright</footer>', 'height:400px;padding-bottom:400px'],
    ['boxless wrapper', '<main style="display:contents"><section>First section</section></main>', 'height:400px;padding-bottom:400px'],
    ['wrapped text with padding', '<section><span>First section</span></section>', 'height:400px;padding-bottom:400px'],
    ['right aligned text with padding', '<section style="text-align:right"><span>First section</span></section>', 'height:400px;padding-bottom:400px'],
  ]) {
    for (const locked of [false, true]) for (const recorder of recorders) {
      const name = `${layout} ${locked ? 'locked' : 'unlocked'} ${recorder}`;
      const css = `body {${style};overflow:${locked ? 'hidden' : 'visible'}} ${panelStyle} ${extra}`;
      cases.push([name, body + panel, css, 'document', 400, { recorder, locked, panelMax }]);
    }
  }
  for (const [name, markup, css = '', root = 'document', max = 400, journey] of cases) {
    await t.test(name, async t => {
      const recorder = journey?.recorder ?? name;
      const mobile = recorder === 'mobile', narrative = recorder === 'desktop narrative';
      const context = await browser.newContext({
        viewport, isMobile: mobile, hasTouch: mobile, ...(narrative && { recordVideo: { dir, size: viewport } }),
      });
      t.after(() => context.close());
      const file = join(dir, 'journey.html');
      await writeFile(file, `<!doctype html><meta name="viewport" content="width=device-width">
        <style>
          body,h1,h2 {margin:0}
          section {height:400px;background:#eee}
          aside {position:fixed;inset:0 35% 0 0}
          aside + aside {inset:0 0 0 65%}
          aside div {height:100%;overflow:auto;overscroll-behavior:contain}
          ${css}
        </style>
        ${markup}<script>
          const panel = document.querySelector('aside');
          function readOffsets() {
            const position = el => [el.scrollTop, el.scrollHeight - el.clientHeight];
            const offsets = { document: position(document.scrollingElement) };
            if (panel) return { ...offsets, panel: position(panel.firstElementChild) };
            const main = document.querySelector('main');
            const hit = document.elementFromPoint(innerWidth / 2, innerHeight - 1);
            return { ...offsets, main: main && position(main), lastVisible: !!hit.closest('main section:last-child') };
          }
          if (window.reportOffsets) {
            const report = () => reportOffsets(readOffsets());
            addEventListener('load', report);
            addEventListener('scroll', report, true);
            ${!journey?.onWheel ? '' : `addEventListener('wheel', event => {
              event.preventDefault();
              ${journey.onWheel};
              report();
            }, { passive: false });`}
          }
          addEventListener('scroll', () => {
            if (panel && (!panel.isConnected || !panel.checkVisibility() || panel.offsetWidth !== 390))
              throw Error('Panel changed');
          }, true);
          ${name !== 'wheel retry' ? '' : `addEventListener('wheel', event => {
            if (Math.abs(event.clientX - 300) < 40) event.preventDefault();
          }, { passive: false });`}
        </script>`);
      const errors = [];
      context.on('weberror', error => errors.push(error.error().message));
      const url = journey ? new URL('https://journey.test/') : pathToFileURL(file);
      let opening, offsets;
      if (journey) {
        await context.route(url.href, route => route.fulfill({ path: file }));
        if (markup === shell && recorder === 'desktop') {
          const page = await context.newPage();
          await page.goto(url.href);
          await page.mouse.move(300, 200);
          await page.mouse.wheel(0, 600);
          await page.waitForFunction(() => document.querySelector('main').scrollTop > 0);
          assert.deepEqual(await page.evaluate(() => readOffsets()), appEnd);
          await page.close();
        }
        await context.exposeFunction('reportOffsets', value => { opening ??= value; offsets = value; });
      }
      const result = narrative
        ? await captureNarrativeVideo(context, url, dir, { maxDurationMs: 6000, targetDurationMs: 1200 })
        : await captureOrderedScroll(context, url, dir, mobile ? 'mobile' : 'desktop',
          { settleMs: 0, maxGestures: 16, gestureWaitMs: 200 });
      const samples = narrative ? result.samples : result.frames;
      const last = samples.at(-1);
      assert.deepEqual(errors, []);
      if (root === null) {
        assert.equal(result.status, 'partial');
        assert.ok(result.reason);
        assert.deepEqual(offsets, { document: [0, 400], panel: [0, 420] });
        if (narrative) assert.equal(result.coverage.complete, false);
        return;
      }
      assert.ok(last, result.reason);
      if (journey) {
        assert.equal(samples[0].y, 0);
        if (root === 'nested') assert.deepEqual(opening, appStart);
        assert.deepEqual(offsets, journey.end ?? { document: [journey.locked ? 0 : max, max], panel: [0, journey.panelMax ?? 420] });
      }
      if (journey?.onWheel) {
        assert.equal(samples[0].root, root);
        assert.notEqual(result.termination, 'bottom');
      } else {
        assert.equal(last.max, max);
        assert.ok(samples.every(s => s.root === root));
      }
      if (name === 'nested' || name === 'wrapped panel') assert.ok(samples.every(s => s.documentY === 0));
      if (journey?.onWheel || journey?.locked || ['blocked', 'dialog', 'locked panel', 'padded page'].includes(name)) {
        assert.equal(result.status, 'partial');
        if (!journey?.onWheel) {
          assert.equal(result.termination, 'stalled');
          assert.equal(last.y, 0);
        }
        assert.ok(result.reason);
        if (narrative) assert.equal(result.coverage.complete, false);
        else assert.equal(summarizeOrderedScroll(result).coverage, 'partial');
        return;
      }
      assert.equal(result.termination, 'bottom');
      assert.equal(last.y, last.max);
      assert.equal(result.status, 'captured');
      if (name === 'consent') {
        assert.equal(result.consent.status, 'changed-or-inconclusive');
        assert.ok(samples.every(s => !s.regions.some(r => r.tag === 'aside')));
        assert.doesNotMatch(JSON.stringify(samples), /NoticeFont/);
      }
      if (narrative) assert.equal(result.coverage.complete, true);
      else {
        assert.equal(result.inputMethod, mobile ? 'touch' : 'wheel');
        assert.equal(summarizeOrderedScroll(result).coverage, 'complete-sampled');
      }
    });
  }
});
test('ordered analyst uses saved images and only cited portable findings; prompt integrates them',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ordered-analysis-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));const png=new PNG({width:10,height:10});png.data.fill(255);const f=frame(0,0,'opening',[]);f.image='desktop-ordered-scroll-000.png';f.surfacePalette=[{rgb:[255,255,255],share:1}];await writeFile(join(dir,f.image),PNG.sync.write(png));
 let called=0;const a=await analyzeOrderedScroll({capture:{runs:{desktop:{orderedScroll:trace([f])}}},directory:dir,model:'offline/test',run:async ({prompt})=>{called++;assert.match(prompt,/different original design/i);assert.match(prompt,/traversal order.*relative durations.*repeated frames/);return JSON.stringify({sections:[{detail:'A sparse editorial introduction',frames:[0]},{detail:'Invalid citation',frames:[99]}],palette:[],motion:[{detail:'Unverified movement',frames:[0]}],limitations:[]});}});
 assert.equal(called,1);assert.equal(a.profiles.desktop.groups[0].findings.sections.length,1);assert.deepEqual(a.profiles.desktop.groups[0].findings.motion,[]);assert.match(appendOrderedScroll('base',a),/letter painting/);assert.match(appendOrderedScroll('base',a),/A sparse editorial/);assert.match(appendOrderedScroll('base',a),/hue, lightness and saturation families.*different family/);assert.match(appendOrderedScroll('base',a),/ordered chapter inventory.*do not invent chapters beyond the observed range/);assert.match(appendOrderedScroll('base',a),/signed direction.*sign of each trajectory/s);assert.doesNotMatch(appendOrderedScroll('base',a),/Invalid citation/);
});

test('new evidence invokes conditional architecture specialist and includes only cited observations',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ordered-architecture-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const png=new PNG({width:10,height:10});png.data.fill(255);
 const frames=[0,1].map(i=>({...frame(i,i*100,i?'forward':'opening',[]),clock:i*100,animations:[],image:`desktop-ordered-scroll-00${i}.png`}));
 for(const f of frames)await writeFile(join(dir,f.image),PNG.sync.write(png));
 let calls=0;const result=await analyzeOrderedScroll({capture:{runs:{desktop:{orderedScroll:trace(frames)}}},directory:dir,model:'offline/test',run:async({prompt})=>{
  calls++;return JSON.stringify({sections:[],palette:[],motion:prompt.includes('animation architecture specialist')?[{detail:'Observed reversible-style progression; return not sampled',frames:[0,1]},{detail:'Invalid cite',frames:[0,88]}]:[],limitations:[]});
 }});
 assert.equal(calls,2);assert.equal(result.profiles.desktop.architecture.status,'observed');
 assert.equal(result.profiles.desktop.architecture.findings.motion.length,1);
 assert.match(appendOrderedScroll('base',result),/Observed reversible-style progression/);
});

test('detail evidence invokes native-scale observer and preserves cited fine-detail findings',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'detail-analysis-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const png=new PNG({width:12,height:12});png.data.fill(255);
 const f={...frame(0,0,'opening',[]),detailRows:[],image:'desktop-ordered-scroll-000.png'};
 await writeFile(join(dir,f.image),PNG.sync.write(png));
 let calls=0;const a=await analyzeOrderedScroll({capture:{runs:{desktop:{orderedScroll:trace([f])}}},directory:dir,model:'offline/test',run:async({prompt})=>{
  calls++;return JSON.stringify(prompt.includes('native pixel scale')?{details:[{detail:'Thin broken guide alongside fine marker',frames:[0]},{detail:'Bad citation',frames:[99]}],limitations:[]}:{sections:[],palette:[],motion:[],limitations:[]});
 }});
 assert.equal(calls,2);assert.equal(a.profiles.desktop.details.status,'observed');assert.match(appendOrderedScroll('base',a),/Thin broken guide/);assert.doesNotMatch(appendOrderedScroll('base',a),/Bad citation/);
});


test('untransformed aperture container remains sampled through opening, hold, reverse and unclipped return', async () => {
  const browser = await chromium.launch({ channel: 'chromium' });
  try {
    const page = await browser.newPage({ viewport: { width: 600, height: 400 } });
    await page.setContent(`<style>body{margin:0;min-height:1200px} .window{width:300px;height:290px;margin-left:10px;clip-path:inset(20%)} .static{width:120px;height:80px;clip-path:inset(10%)} .art{width:100%;height:100%;background:green}</style>
      <div class="window"><div class="art"></div></div><div class="static"><div class="art"></div></div>
      <script>const w=document.querySelector('.window');addEventListener('scroll',()=>{const p=Math.min(1,scrollY/100);w.style.clipPath=p===1?'none':'inset('+20*(1-p)+'%)';});</script>`);
    const frames = [];
    for (const [phase, y] of [['opening',0],['forward',50],['forward',100],['hold',100],['reverse',50],['return',100]]) {
      await page.evaluate(async y => {
        window.scrollTo(0, y);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, y);
      const sample = await page.evaluate(sampleChoreography);
      frames.push({ ...sample, id: frames.length, phase });
    }
    const first = frames[0].rows.find(row => row.clip === 'inset(20%)');
    assert.ok(first, 'clip-only wrapper must be sampled');
    assert.equal(first.transform, 'none');
    assert.deepEqual(frames.map(frame => frame.rows.find(row => row.id === first.id)?.clip),
      ['inset(20%)','inset(10%)','none','none','inset(10%)','none']);
    const tracks = summarizeOrderedScroll(trace(frames)).architecture.tracks.filter(track => track.kind === 'clip');
    assert.equal(tracks.length, 1, 'static clipping is not an animated track');
    assert.equal(tracks[0].node, first.id);
    assert.equal(tracks[0].stationaryChanges, 0);
    assert.ok(tracks[0].reverse > 0);
    assert.ok(tracks[0].matchedReturns.some(match => match.propertyDifference === 0));
    assert.ok(frames.every(frame => frame.supplementalMotion.count <= frame.supplementalMotion.limit));
  } finally {
    await browser.close();
  }
});

test('central paint samples preserve comparable positions and reject drift',()=>{
 const frames=[0,1,2].map(i=>({...frame(i,i*900,i===0?'opening':'forward',[]),image:'frame.png',afterY:i*900+(i===2?30:0),centralPaint:[{rgb:[200,100,20],share:.2+i*.2}]}));
 const summary=summarizeOrderedScroll(trace(frames));
 assert.deepEqual(summary.centralPaintSequence.map(f=>[f.at,f.palette[0].share]),[[0,.2],[1,.4]]);
 const prompt=appendOrderedScroll('base',{profiles:{desktop:{status:'observed',measurements:summary,groups:[]}}});
 assert.match(prompt,/multi-viewport/);
 assert.match(prompt,/release opacity and transform/);
});

test('idle library markers and marker-free canvas and SVG changes stay separate in both prompts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ordered-graphics-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const browser = await chromium.launch({channel:'chromium'});
  t.after(() => browser.close());
  const runs = {};
  for (const profile of ['desktop', 'mobile']) {
    const page = await browser.newPage({viewport:{width:240, height:120}});
    await page.setContent(`<style>body{margin:0;display:flex;align-items:start}</style>
      <canvas width="90" height="90"></canvas><svg width="90" height="90"><rect x="30" y="30" width="30" height="30"/></svg>`);
    if (profile === 'desktop') await page.evaluate(() => {
      window.THREE = window.gsap = window.Lenis = {privateName:'private-marker'};
    });
    const frames = [];
    for (const phase of ['settled', 'hold']) {
      if (phase === 'hold' && profile === 'mobile') await page.evaluate(() => {
        document.querySelector('canvas').getContext('2d').fillRect(0, 0, 30, 30);
        document.querySelector('rect').setAttribute('fill', 'white');
      });
      const id = frames.length, image = `${profile}-ordered-scroll-00${id}.png`;
      const sample = await page.evaluate(sampleChoreography);
      await page.screenshot({path:join(directory, image)});
      frames.push({...sample, id, phase, image, afterY:await page.evaluate(() => scrollY)});
    }
    runs[profile] = {orderedScroll:{...trace(frames), stationaryPaint:await sampleStationaryPaint(frames, directory, profile)}};
    await page.close();
  }
  const orderedScroll = Object.fromEntries(Object.entries(runs).map(([p,run]) => [p, summarizeOrderedScroll(run.orderedScroll)]));
  const idle = orderedScroll.desktop.architecture.complexGraphics;
  assert.deepEqual(idle.technicalSignals.runtimeMarkers, ['THREE','GSAP','Lenis']);
  assert.equal(idle.visibleEffects.status, 'no-change-sampled');
  assert.deepEqual(idle.mechanismHypotheses, []);
  assert.match(idle.alternative.visualCheck, /original still/);
  const active = orderedScroll.mobile.architecture.complexGraphics;
  assert.deepEqual(active.technicalSignals, {elements:['canvas','svg'], runtimeMarkers:[]});
  assert.equal(active.visibleEffects.status, 'changed');
  assert.deepEqual(active.visibleEffects.samples.map(s => [s.role, s.frames, s.changedPct, s.changedRegions]), [
    ['canvas', [0,1], 11, ['top-left']], ['svg', [0,1], 11, ['center']],
  ]);
  assert.deepEqual(active.visibleEffects.samples.map(s => s.cropViewportPct), [[0,0,37.5,75],[37.5,0,37.5,75]]);
  assert.ok(active.visibleEffects.samples.every(s => s.sampleIntervalMs > 0));
  assert.match(active.mechanismHypotheses.join(' '), /overlapping layer/);
  const report = await analyzeOrderedScroll({capture:{runs}, directory, model:'offline/test', run:async ({prompt}) => {
    if (prompt.includes('animation architecture specialist')) assert.match(prompt, /alternative is not an observation/);
    return JSON.stringify({sections:[], palette:[], motion:[], details:[], limitations:[]});
  }});
  for (const result of Object.values(report.profiles)) assert.equal(result.architecture.status, 'observed');
  const basic = promptFor({profiles:{}, orderedScroll});
  const analyzed = appendOrderedScroll('base', report);
  for (const prompt of [basic, analyzed]) {
    const data = JSON.parse(prompt.split('```json\n')[1].split('```')[0]);
    assert.deepEqual((data.orderedScroll?.desktop ?? data.desktop.measurements).architecture.complexGraphics, idle);
    assert.deepEqual((data.orderedScroll?.mobile ?? data.mobile.measurements).architecture.complexGraphics, active);
    assert.match(prompt, /Original SVG or Canvas 2D layers/);
    assert.match(prompt, /sample interval.*changed regions/);
    assert.match(prompt, /no claim of 3D parity/);
    assert.doesNotMatch(prompt, /private-marker/);
  }
});

test('missing, unrelated or invalid paint pairs do not establish graphics motion or stillness', () => {
  const frames = ['settled','hold'].map((phase,id) => ({
    ...frame(id, 100, phase, [row(4, 1, [0,0,90,90], null, {kind:'media', tag:'canvas', parent:1})]),
    clock:id * 612.5, afterY:100, runtimeHints:{three:'private-marker', custom:true},
  }));
  const sample = {node:4, role:'canvas', frames:[0,1], changedPct:0, tiles:[0,0,0,0,1,0,0,0,0], source:'private-marker'};
  const capture = {...trace(frames), stationaryPaint:{status:'sampled', samples:[sample]}};
  const graphics = input => summarizeOrderedScroll(input).architecture.complexGraphics;
  const valid = graphics(capture);
  assert.equal(valid.visibleEffects.status, 'changed', 'a small local change can round to zero over the full crop');
  assert.equal(valid.visibleEffects.samples[0].sampleIntervalMs, 612.5);
  assert.equal(valid.visibleEffects.samples[0].scrollScreens, .111);
  assert.deepEqual(valid.technicalSignals.runtimeMarkers, []);
  assert.doesNotMatch(JSON.stringify(valid), /private-marker/);
  assert.equal(graphics().visibleEffects.status, 'unverified');
  const markerOnly = graphics(trace([{...frames[0], rows:[], runtimeHints:{three:true}}]));
  assert.deepEqual(markerOnly.technicalSignals, {elements:[], runtimeMarkers:['THREE']});
  assert.equal(markerOnly.alternative, undefined);
  assert.equal(markerOnly.visibleEffects.status, 'unverified');
  for (const mutate of [
    t => delete t.stationaryPaint,
    t => t.stationaryPaint.samples = [null, {...sample, tiles:'untrusted'}],
    t => t.stationaryPaint.samples[0].frames = [0, 2],
    t => t.stationaryPaint.samples[0].status = 'incomparable',
    t => t.stationaryPaint.samples[0].role = 'video',
    t => t.stationaryPaint.samples[0].node = 5,
    t => delete t.frames[0].clock,
    t => t.frames[1].clock = 0,
    t => t.frames[0].clock = -1,
    t => t.frames[0].afterClock = 700,
    t => t.frames[1].afterClock = 100,
    t => t.frames[1].afterY = 120,
    t => t.frames[1].phase = 'forward',
    t => t.frames[1].rows[0].box[0] = 40,
    t => t.frames.forEach(f => f.rows[0].box[0] = -120),
    t => t.frames[1].rows[0].parent = 2,
  ]) {
    const input = structuredClone(capture);
    mutate(input);
    const result = graphics(input);
    assert.deepEqual(result.visibleEffects, {status:'unverified', samples:[]}, String(mutate));
    assert.deepEqual(result.mechanismHypotheses, []);
    assert.match(result.alternative.visualCheck, /Do not add motion/);
  }
});
