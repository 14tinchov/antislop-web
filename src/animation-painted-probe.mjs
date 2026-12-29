import { join } from 'node:path';
import pngjs from 'pngjs';
import { journeyTiming } from './scroll-journey.mjs';
const { PNG } = pngjs;

// Compare painted output, not a WebGL buffer or inferred angle.
export function paintedDifference(a,b,box,viewport,withoutPanel) {
  const [x,y,w,h]=box, sx=a.width/viewport[0], sy=a.height/viewport[1];
  const x0=Math.max(0,Math.ceil((x+w*.25)*sx)),x1=Math.min(a.width,Math.floor((x+w*.75)*sx));
  const y0=Math.max(0,Math.ceil((y+h*.15)*sy)),y1=Math.min(a.height,Math.floor((y+h*.85)*sy));
  return paintedFraction(a,b,[x0,y0,x1,y1],withoutPanel);
}
export function paintedFraction(a,b,[x0,y0,x1,y1]=[0,0,a.width,a.height],withoutPanel) {
  if(a.width!==b.width||a.height!==b.height)return null;
  if(withoutPanel && (withoutPanel.width!==b.width || withoutPanel.height!==b.height))return null;
  const differs = (image,i) => Math.max(Math.abs(image.data[i]-b.data[i]),
    Math.abs(image.data[i+1]-b.data[i+1]),Math.abs(image.data[i+2]-b.data[i+2]))>18;
  let count=0,changed=0;
  for(let iy=y0;iy<y1;iy++)for(let ix=x0;ix<x1;ix++){
    const i=(iy*a.width+ix)*4;
    if(differs(a,i) && (!withoutPanel || differs(withoutPanel,i)))changed++;
    count++;
  }
  return count?Math.round(changed/count*10000)/10000:null;
}
export async function probePaintedInteraction(page,cdp,id,profile,out,expected,replay) {
  const samples=[];
  let baseline;
  const initialUrl=page.url();
  const state=()=>page.evaluate(({node,replay})=>{
    const s=window.__antislopOrderedScroll;
    const el=[...document.querySelectorAll('canvas,[data-motion-role="interactive-sphere"]')].find(e=>s?.ids.get(e)===node);
    if(!el)return null;
    const r=el.getBoundingClientRect();
    const box=[r.x,r.y,r.width,r.height];
    if(replay){
      const { root, y, max } = replay;
      if(!root.isConnected || s.root!==root || root.scrollHeight-root.clientHeight!==max ||
          Math.abs(root.scrollTop-y)>1 || box.some((v,i)=>Math.abs(v-replay.box[i])>2))return null;
    }
    return {box,y:s.root.scrollTop,viewport:[innerWidth,innerHeight],clock:performance.now()};
  },{node:id,replay});
  try{
    let first;
    if(replay){
      await replay.root.evaluate((root,top)=>root.scrollTo({top,behavior:'instant'}),replay.y);
      for(let i=0;i<journeyTiming.stableSamples;i++){
        await page.waitForTimeout(journeyTiming.settleMs);
        first=await state();
        if(!first)return {status:'unavailable',reason:'painted target or scroll position not restored'};
      }
    }else first=await state();
    if(!first||first.viewport.some((v,i)=>Math.abs(v-expected[i])>1))return {status:'unavailable',reason:'viewport or target unavailable'};
    const [x,y,w,h]=first.box;
    const left=Math.round(Math.max(5,x+w*.28)),right=Math.round(Math.min(expected[0]-5,x+w*.72)),center=Math.round(y+h*.5);
    if(right-left<50||center<5||center>expected[1]-5)return {status:'unavailable',reason:'insufficient visible region'};
    const hit=()=>page.evaluate(({id,left,right,center})=>{
      const s=window.__antislopOrderedScroll;
      const target=[...document.querySelectorAll('canvas,[data-motion-role="interactive-sphere"]')].find(e=>s?.ids.get(e)===id);
      return !!target&&[left,right].every(x=>target.contains(document.elementFromPoint(x,center)));
    },{id,left,right,center});
    if(!await hit())return {status:'unavailable',reason:'painted target not hit at both gesture endpoints'};
    const sample=async phase=>{
      if(page.url()!==initialUrl)throw Error('navigation during painted probe');
      const current=await state();
      if(!current)throw Error('painted target disappeared');
      let comparable=current.viewport.every((v,i)=>Math.abs(v-expected[i])<=1)&&Math.abs(current.y-first.y)<=2&&current.box.every((v,i)=>Math.abs(v-first.box[i])<=2);
      const image=`${profile}-painted-${phase}.png`;
      const png=PNG.sync.read(await page.screenshot({path:join(out,image),timeout:8000}));
      const after=await state();
      comparable=comparable&&!!after&&Math.abs(after.y-current.y)<=2&&after.box.every((v,i)=>Math.abs(v-current.box[i])<=2)&&after.viewport.every((v,i)=>Math.abs(v-current.viewport[i])<=1);
      if(!baseline)baseline=png;
      samples.push({phase,image,scroll:current.y,clock:current.clock,comparable,changedFraction:comparable?paintedDifference(baseline,png,first.box,expected):null});
    };
    const drag=async(start,end,phase)=>{
      if(replay && (!samples.at(-1).comparable || !await hit()))throw Error('painted target changed before drag');
      if(cdp){
        const send=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
        await send('touchStart',[{x:start,y:center}]);
        try{for(let i=1;i<=16;i++){await send('touchMove',[{x:Math.round(start+(end-start)*i/16),y:center}]);await page.waitForTimeout(18);}await sample(phase);}
        finally{await send('touchEnd',[]);}
      }else{
        await page.mouse.move(start,center);await page.mouse.down();
        try{await page.mouse.move(end,center,{steps:16});await sample(phase);}
        finally{await page.mouse.up();}
      }
    };
    await sample('initial');await page.waitForTimeout(750);await sample('hold');
    if(!cdp){await page.mouse.move(right,center);await page.waitForTimeout(250);await sample('hover');}
    await drag(left,right,'forward-active');await page.waitForTimeout(750);await sample('forward-settled');
    await drag(right,left,'reverse-active');await page.waitForTimeout(750);await sample('reverse-settled');
    return {status:samples.every(s=>s.comparable)?'measured':'partial',samples,limitations:'Painted region difference only; no renderer, angle or exact timing established.'};
  }catch(error){return {status:'partial',reason:String(error.message).slice(0,160),samples};}
}
