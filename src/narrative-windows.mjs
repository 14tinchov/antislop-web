import { chromium } from 'playwright';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import pngjs from 'pngjs';
import { journeyFrameTimes } from './journey-video.mjs';
const { PNG } = pngjs;

export function selectNarrativeWindows(recording, slices=12, radiusMs=500) {
  const samples=recording?.samples;
  if(recording?.coverage?.complete!==true||!Array.isArray(samples)||samples.length<2||
      samples.some((s,i)=>!Number.isFinite(s?.ms)||s.ms<0||(i&&s.ms<=samples[i-1].ms)))return [];
  const last=samples.at(-1);
  const byTime = recording.coverage.coordinate === 'visual-regions';
  if (!byTime && (!(last.max > 0) || samples.some(s => !Number.isFinite(s.y)))) return [];
  const first = samples[0].ms;
  return Array.from({ length: slices + 1 }, (_, i) => {
    const fraction = i / slices;
    const anchor = byTime
      ? samples.find(s => s.ms >= first + (last.ms - first) * fraction)
      : samples.find(s => s.y >= last.max * fraction);
    if (!anchor) return null;
    const ms = anchor.ms;
    const times = journeyFrameTimes([Math.max(0, ms - radiusMs), ms, Math.min(last.ms, ms + radiusMs)]);
    return { [byTime ? 'timeFraction' : 'progress']: fraction, anchorMs: ms, times };
  }).filter(w => w && w.times.length >= 2);
}
export function paintChange(a,b,threshold=24) {
  if(a.width!==b.width||a.height!==b.height||a.width<1||a.height<1)return {status:'incomparable'};
  const changed=Array(9).fill(0),totals=Array(9).fill(0);
  for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
    const tile=Math.min(2,Math.floor(y*3/a.height))*3+Math.min(2,Math.floor(x*3/a.width)),i=(y*a.width+x)*4;
    totals[tile]++;
    if(Math.max(...[0,1,2].map(c=>Math.abs(a.data[i+c]-b.data[i+c])))>=threshold)changed[tile]++;
  }
  return {status:'sampled',changedPct:Math.round(100*changed.reduce((x,y)=>x+y,0)/(a.width*a.height)),tiles:changed.map((n,i)=>totals[i]?Math.round(100*n/totals[i]):0)};
}
export async function analyzeNarrativeWindows(recording,directory) {
  const windows=selectNarrativeWindows(recording);
  if(windows.length!==13||recording.video!=='desktop-narrative.webm')return {status:'unavailable',reason:'incomplete narrative or unavailable recording'};
  const file=join(directory,recording.video);
  const url=pathToFileURL(file).href;
  let browser;
  try{
    if(!(await lstat(file)).isFile())return {status:'unavailable',reason:'Missing local narrative recording'};
    browser=await chromium.launch({channel:'chromium'});
    const context=await browser.newContext({viewport:{width:640,height:480},deviceScaleFactor:1,serviceWorkers:'block'});
    await context.setOffline(true);
    await context.route('**/*',r=>r.request().url()===url?r.continue():r.abort());
    await context.routeWebSocket('**/*',s=>s.close());
    const page=await context.newPage();
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:10000});
    const video=page.locator('video');
    await video.waitFor({timeout:10000});
    await page.waitForFunction(()=>document.querySelector('video')?.readyState>=2,{},{timeout:10000});
    await video.evaluate(v=>{v.pause();v.controls=false;v.style.cssText='display:block;width:640px;height:auto;max-height:480px;margin:0';});
    const result=[];
    for(const w of windows){
      const paints=[],actualTimes=[];
      for(const ms of w.times){
        const actual=await video.evaluate(async(v,ms)=>{
          const t=Math.min(ms/1000,Math.max(0,v.duration-.05));
          if(Math.abs(v.currentTime-t)>.015)await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('seek timeout')),4000);v.addEventListener('seeked',()=>{clearTimeout(timer);resolve();},{once:true});v.currentTime=t;});
          return Math.round(v.currentTime*1000);
        },ms);
        if(!Number.isFinite(actual)||Math.abs(actual-ms)>100||actual<=actualTimes.at(-1))throw Error('Invalid narrative seek');
        actualTimes.push(actual);paints.push(PNG.sync.read(await video.screenshot({timeout:5000})));
      }
      result.push({...(w.progress!==undefined?{progress:w.progress}:{timeFraction:w.timeFraction}),anchorMs:w.anchorMs,actualTimes,changes:paints.slice(1).map((p,i)=>paintChange(paints[i],p))});
    }
    return {status:'sampled',coordinate:recording.coverage.coordinate??'native',windows:result,limitations:'Local video frames at approximate measured native progress or elapsed traversal time. Time fractions are not spatial progress. Raster change includes normal scroll and media; no object identity, mechanism, causal attribution or animation count.'};
  }catch{return {status:'unavailable',reason:'Local narrative video decoding or seek failed'};}
  finally{await browser?.close().catch(()=>{});}
}
