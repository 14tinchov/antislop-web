import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import pngjs from 'pngjs';
import { captureOrderedScroll,surfacePalette,sampleChoreography } from '../src/ordered-scroll.mjs';
import { summarizeOrderedScroll,compareOrderedScroll,analyzeOrderedScroll,appendOrderedScroll } from '../src/ordered-scroll-analysis.mjs';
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
test('ordered analyst uses saved images and only cited portable findings; prompt integrates them',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ordered-analysis-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));const png=new PNG({width:10,height:10});png.data.fill(255);const f=frame(0,0,'opening',[]);f.image='desktop-ordered-scroll-000.png';f.surfacePalette=[{rgb:[255,255,255],share:1}];await writeFile(join(dir,f.image),PNG.sync.write(png));
 let called=0;const a=await analyzeOrderedScroll({capture:{runs:{desktop:{orderedScroll:trace([f])}}},directory:dir,model:'offline/test',run:async ({prompt})=>{called++;assert.match(prompt,/different original design/i);assert.match(prompt,/traversal order.*relative durations.*repeated frames/);return JSON.stringify({sections:[{detail:'A sparse editorial introduction',frames:[0]},{detail:'Invalid citation',frames:[99]}],palette:[],motion:[{detail:'Unverified movement',frames:[0]}],limitations:[]});}});
 assert.equal(called,1);assert.equal(a.profiles.desktop.groups[0].findings.sections.length,1);assert.deepEqual(a.profiles.desktop.groups[0].findings.motion,[]);assert.match(appendOrderedScroll('base',a),/pintura de letras/);assert.match(appendOrderedScroll('base',a),/A sparse editorial/);assert.match(appendOrderedScroll('base',a),/familias de matiz, luminosidad y saturación.*familia diferente/);assert.match(appendOrderedScroll('base',a),/inventario ordenado de capítulos.*no inventes capítulos fuera de ella/);assert.match(appendOrderedScroll('base',a),/dirección firmada.*signo de cada trayectoria/);assert.doesNotMatch(appendOrderedScroll('base',a),/Invalid citation/);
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
 assert.match(prompt,/liberar opacity y transform/);
});
