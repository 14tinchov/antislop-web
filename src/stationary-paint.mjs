import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pngjs from 'pngjs';
import { paintChange } from './narrative-windows.mjs';
const {PNG}=pngjs;
const near=(a,b,tolerance=2)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tolerance;
const sameBox=(a,b)=>a?.length===4&&b?.length===4&&a.every((v,i)=>near(v,b[i]));
export function stationaryPaintContract(a,b,first,last) {
  if(!a||!b||a.id!==b.id||a.parent!==b.parent||!sameBox(a.box,b.box))return {status:'incomparable'};
  const paint=paintChange(first,last);
  if(paint.status!=='sampled')return paint;
  return {...paint,observation:paint.changedPct>0?'paint-changed-at-comparable-box':'no-change-detected'};
}
export async function sampleStationaryPaint(frames,directory,profile) {
  const result=[];
  for(let i=1;i<frames.length&&result.length<12;i++){
    const a=frames[i-1],b=frames[i];
    if(a.phase!=='settled'||b.phase!=='hold'||!near(a.y,b.y)||!near(a.y,a.afterY)||!near(b.y,b.afterY)||a.root!==b.root||
      !a.viewport.every((v,k)=>v===b.viewport[k]))continue;
    const valid=f=>f.image===profile+'-ordered-scroll-'+String(f.id).padStart(3,'0')+'.png';
    if(!valid(a)||!valid(b))continue;
    const before=new Map(a.rows.map(r=>[r.id,r]));
    let first,last;
    for(const r of b.rows){
      if(!['canvas','video','svg'].includes(r.tag)||result.length>=12)continue;
      const p=before.get(r.id);
      if(!p||p.parent!==r.parent||!sameBox(p.box,r.box))continue;
      const [x,y,w,h]=r.box, [vw,vh]=b.viewport;
      const x0=Math.max(0,Math.ceil(x)),y0=Math.max(0,Math.ceil(y)),x1=Math.min(vw,Math.floor(x+w)),y1=Math.min(vh,Math.floor(y+h));
      if(x1-x0<24||y1-y0<24)continue;
      try{
        first??=PNG.sync.read(await readFile(join(directory,a.image)));last??=PNG.sync.read(await readFile(join(directory,b.image)));
        if(first.width!==vw||first.height!==vh||last.width!==vw||last.height!==vh)continue;
        const crop=png=>{const out=new PNG({width:x1-x0,height:y1-y0});PNG.bitblt(png,out,x0,y0,out.width,out.height,0,0);return out;};
        const measured=stationaryPaintContract(p,r,crop(first),crop(last));
        result.push({node:r.id,role:r.tag,frames:[a.id,b.id],...measured});
      }catch{ /* a cropped sample can be unavailable without invalidating other evidence */ }
    }
  }
  return {status:result.length?'sampled':'unavailable',samples:result,limitations:'Comparable viewport and layer box, stationary scroll. Raster includes overlapping layers; no proof of renderer, internal identity or causal driver.'};
}

export function portableStationaryPaint(recording){
  if(recording?.status!=='sampled')return undefined;
  const samples=(recording.samples??[]).slice(0,12).filter(s=>Number.isSafeInteger(s.node)&&['canvas','video','svg'].includes(s.role)&&s.frames?.length===2&&s.frames.every(Number.isSafeInteger)&&Number.isFinite(s.changedPct)&&s.changedPct>=0&&s.changedPct<=100&&s.tiles?.length===9&&s.tiles.every(v=>Number.isFinite(v)&&v>=0&&v<=100)).map(({node,role,frames,changedPct,tiles})=>({node,role,frames,changedPct,tiles}));
  return samples.length?{status:'sampled',samples,limitations:'Paint change at comparable geometry; overlapping layers may contribute. No causal or renderer attribution.'}:undefined;
}
