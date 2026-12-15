import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pngjs from 'pngjs';
import { paintChange } from './narrative-windows.mjs';
const {PNG}=pngjs;
const near=(a,b,tolerance=2)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tolerance;
const sameBox=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===4&&b.length===4&&a.every((v,i)=>near(v,b[i]));
const changed = paint => paint.changedPct > 0 || paint.tiles.some(pct => pct > 0);
function stationaryPair(a, b) {
  return a.phase === 'settled' && b.phase === 'hold' && a.stability !== false &&
    near(a.y, b.y) && near(a.y, a.afterY) && near(b.y, b.afterY) &&
    a.root === b.root && a.viewport.every((v, k) => v === b.viewport[k]);
}
function visibleCrop([x,y,w,h], [vw,vh]) {
  const x0 = Math.max(0, Math.ceil(x)), y0 = Math.max(0, Math.ceil(y));
  const width = Math.min(vw, Math.floor(x+w)) - x0, height = Math.min(vh, Math.floor(y+h)) - y0;
  if (width >= 24 && height >= 24) return [x0, y0, width, height];
}
export function stationaryPaintContract(a,b,first,last) {
  if(!a||!b||a.id!==b.id||a.parent!==b.parent||!sameBox(a.box,b.box))return {status:'incomparable'};
  const paint=paintChange(first,last);
  if(paint.status!=='sampled')return paint;
  return {...paint,observation:changed(paint)?'paint-changed-at-comparable-box':'no-change-detected'};
}
export async function sampleStationaryPaint(frames,directory,profile) {
  const result=[];
  for(let i=1;i<frames.length&&result.length<12;i++){
    const a=frames[i-1],b=frames[i];
    if(!stationaryPair(a,b))continue;
    const valid=f=>f.image===profile+'-ordered-scroll-'+String(f.id).padStart(3,'0')+'.png';
    if(!valid(a)||!valid(b))continue;
    const before=new Map(a.rows.map(r=>[r.id,r]));
    let first,last;
    for(const r of b.rows){
      if(!['canvas','video','svg'].includes(r.tag)||result.length>=12)continue;
      const p=before.get(r.id);
      if(!p||p.parent!==r.parent||!sameBox(p.box,r.box))continue;
      const bounds = visibleCrop(r.box, b.viewport);
      if (!bounds) continue;
      const [x0,y0,width,height] = bounds, [vw,vh] = b.viewport;
      try{
        first??=PNG.sync.read(await readFile(join(directory,a.image)));last??=PNG.sync.read(await readFile(join(directory,b.image)));
        if(first.width!==vw||first.height!==vh||last.width!==vw||last.height!==vh)continue;
        const crop=png=>{const out=new PNG({width,height});PNG.bitblt(png,out,x0,y0,out.width,out.height,0,0);return out;};
        const measured=stationaryPaintContract(p,r,crop(first),crop(last));
        result.push({node:r.id,role:r.tag,frames:[a.id,b.id],...measured});
      }catch{ /* a cropped sample can be unavailable without invalidating other evidence */ }
    }
  }
  return {status:result.length?'sampled':'unavailable',samples:result,limitations:'Comparable viewport and layer box, stationary scroll. Raster includes overlapping layers; no proof of renderer, internal identity or causal driver.'};
}

export function portableStationaryPaint(recording){
  if(recording?.status!=='sampled'||!Array.isArray(recording.samples))return undefined;
  const percent = v => Number.isFinite(v) && v >= 0 && v <= 100;
  const samples = recording.samples.slice(0, 12).filter(s =>
    Number.isSafeInteger(s?.node) && (s.status === undefined || s.status === 'sampled') && ['canvas','video','svg'].includes(s.role) &&
    Array.isArray(s.frames) && s.frames.length === 2 && s.frames.every(Number.isSafeInteger) &&
    percent(s.changedPct) && Array.isArray(s.tiles) && s.tiles.length === 9 && s.tiles.every(percent)
  ).map(({node, role, frames, changedPct, tiles}) => ({node, role, frames, changedPct, tiles}));
  return samples.length?{status:'sampled',samples,limitations:'Paint change at comparable geometry; overlapping layers may contribute. No causal or renderer attribution.'}:undefined;
}

const markers = {three:'THREE', gsap:'GSAP', scrollTrigger:'ScrollTrigger', lenis:'Lenis'};
const regions = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];

function validClock(frame) {
  return Number.isFinite(frame.clock) && frame.clock >= 0 &&
    (frame.afterClock === undefined || Number.isFinite(frame.afterClock) && frame.afterClock >= frame.clock);
}

export function complexGraphics(frames, stationaryPaint) {
  const elements = ['canvas','svg'].filter(tag => frames.some(f => f.rows.some(r => r.tag === tag)));
  const runtimeMarkers = Object.entries(markers).filter(([key]) => frames.some(f => f.runtimeHints?.[key] === true))
    .map(([, label]) => label);
  const samples = [];
  for (const sample of stationaryPaint?.samples ?? []) {
    const {node, role, frames:ids, changedPct, tiles} = sample;
    if (!elements.includes(role)) continue;
    const index = frames.findIndex(f => f.id === ids[0]);
    const a = frames[index], b = frames[index + 1];
    if (!a || !b || b.id !== ids[1] || b.id !== a.id + 1 || !stationaryPair(a, b)) continue;
    if (!validClock(a) || !validClock(b) || b.clock <= (a.afterClock ?? a.clock)) continue;
    const before = a.rows.find(r => r.id === node && r.tag === role);
    const after = b.rows.find(r => r.id === node && r.tag === role);
    if (!before || !after || before.parent !== after.parent || !sameBox(before.box, after.box)) continue;
    const crop = visibleCrop(after.box, b.viewport);
    if (!crop) continue;
    samples.push({
      node, role, frames:ids, scrollScreens:Number((b.y / b.viewport[1]).toFixed(3)),
      sampleIntervalMs:Number((b.clock - a.clock).toFixed(2)),
      cropViewportPct:crop.map((value,i) => Number((100 * value / b.viewport[i % 2]).toFixed(2))),
      status:changed(sample) ? 'changed' : 'no-change-sampled', changedPct,
      changedRegions:regions.filter((_, i) => tiles[i] > 0),
    });
  }
  const hasChange = samples.some(s => s.status === 'changed');
  const status = hasChange ? 'changed' : samples.length ? 'no-change-sampled' : 'unverified';
  const checks = {
    changed:'Compare the crop at the same scroll position over each sample interval. Match the changed regions of its 3 by 3 grid and approximate changed area. Keep the other regions steady.',
    'no-change-sampled':'Compare an original still at the sampled hold. Check that the crop stays steady over the same interval. Do not assume it stays still at other positions.',
    unverified:'Compare framing and contrast with an original still. Do not add motion from element or library presence alone.',
  };
  return {
    experimental:true,
    technicalSignals:{elements, runtimeMarkers},
    visibleEffects:{status, samples},
    mechanismHypotheses:hasChange ? ['Redraw within the graphic', 'Change in an overlapping layer'] : [],
    limitations:'Page markers are clues only. Crops can include overlapping layers and cannot establish WebGL, a driver or 3D geometry. Percentages are rounded. Sample intervals do not measure animation duration. An unchanged hold does not prove stillness elsewhere.',
    ...(elements.length && {alternative:{
      approach:'Original SVG or Canvas 2D layers. Do not copy source code, paths, shaders or assets. Make no claim of 3D parity.',
      visualCheck:checks[status],
    }}),
  };
}
