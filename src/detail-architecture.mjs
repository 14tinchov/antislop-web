// Bounded portable micro-detail measurements; anonymous node relationships only.
import { strokeCoverage } from './animation-architecture.mjs';
const round=n=>Math.round(n*1000)/1000;
const nums=v=>(String(v??'').match(/-?\d+(?:\.\d+)?/g)??[]).map(Number);
export function pairedDetailTracks(frames){
  const tracks=new Map();
  for(const f of frames){
    const paths=f.rows.filter(r=>['path','line','polyline'].includes(r.tag)&&r.pathLength>20).slice(0,180);
    const detail=new Map((f.detailRows??[]).map(r=>[r.id,r]));
    for(const guide of paths){
      if(detail.get(guide.id)?.stroke==='none'||detail.get(guide.id)?.opacity<.05)continue;
      const dash=nums(guide.dash),length=guide.pathLength;
      if(dash.length<2||Math.max(...dash)>length*.1||Math.min(...dash)<=0)continue;
      for(const overlay of paths){
        if(detail.get(overlay.id)?.stroke==='none'||detail.get(overlay.id)?.opacity<.05)continue;
        if(guide.id===overlay.id||Math.abs(length-overlay.pathLength)>Math.max(1,length*.01)||guide.box.some((v,i)=>Math.abs(v-overlay.box[i])>2))continue;
        const coverage=strokeCoverage(overlay);
        if(coverage===null)continue;
        const key=guide.id+'/'+overlay.id,series=tracks.get(key)??[];
        series.push({frame:f.id,phase:f.phase,scroll:f.y,coverage:round(coverage),dashGap:dash.slice(0,8),guideWidth:detail.get(guide.id)?.projectedStroke??null,overlayWidth:detail.get(overlay.id)?.projectedStroke??null});
        tracks.set(key,series);
      }
    }
  }
  const output=[];
  for(const series of tracks.values()){
    if(series.length<2||series.some(s=>s.dashGap.length!==series[0].dashGap.length||s.dashGap.some((v,i)=>Math.abs(v-series[0].dashGap[i])>.05)))continue;
    const coverage=series.map(x=>x.coverage),range=[Math.min(...coverage),Math.max(...coverage)];
    if(range[1]-range[0]<.1)continue;
    const adjacent=series.slice(1).map((b,i)=>[series[i],b]).filter(([a,b])=>b.frame===a.frame+1);
    const selected=[series[0],series[Math.floor(series.length/2)],series.at(-1),...series.filter(s=>['hold','reverse'].includes(s.phase)).slice(0,4)];
    output.push({coverageRange:range,forwardChanges:adjacent.filter(([a,b])=>b.scroll>a.scroll+3&&b.coverage>a.coverage+.01).length,reverseChanges:adjacent.filter(([a,b])=>b.scroll<a.scroll-3&&b.coverage<a.coverage-.01).length,stationaryPairs:adjacent.filter(([a,b])=>Math.abs(b.scroll-a.scroll)<=2).length,stationaryChanges:adjacent.filter(([a,b])=>Math.abs(b.scroll-a.scroll)<=2&&Math.abs(b.coverage-a.coverage)>.01).length,samples:[...new Map(selected.map(x=>[x.frame,x])).values()]});
  }
  return output.slice(0,20);
}
export function summarizeDetails(frames){
  const eligible=frames.filter(f=>Array.isArray(f.detailRows));
  if(!eligible.length)return {status:'unavailable',pairedTracks:pairedDetailTracks(frames),limitations:'Legacy evidence lacks projected fine-detail widths and inventory.'};
  const groups=new Map();
  for(const f of eligible){
    const stage=Math.floor(f.y/f.viewport[1]);
    for(const r of f.detailRows){
      if(!Array.isArray(r.box)||r.opacity<.05)continue;
      const [x,y,w,h]=r.box;if(x+w<=0||x>=f.viewport[0]||y+h<=0||y>=f.viewport[1])continue;
      const types=[];
      if(r.stroke==='painted'&&Number.isFinite(r.projectedStroke))types.push('vector-stroke');
      if(r.role==='rule')types.push('thin-rule');
      if(r.borderWidths?.some(v=>v>0))types.push('border');
      if(r.role==='small')types.push('small-element');
      if(r.pseudo?.length)types.push('pseudo-ornament');
      if(r.markerStart||r.markerMid||r.markerEnd)types.push('svg-marker');
      if(r.role==='small'&&r.fontSize<=18)types.push('micro-label-candidate');
      for(const type of types){const key=stage+'/'+type,g=groups.get(key)??{stage,type,items:new Map()};g.items.set(r.id,{frame:f.id,width:r.projectedStroke});groups.set(key,g);}
    }
  }
  return {status:'sampled',pairedTracks:pairedDetailTracks(frames),groups:[...groups.values()].slice(0,96).map(g=>{const items=[...g.items.values()],widths=items.map(x=>x.width).filter(x=>Number.isFinite(x)&&x>0);return {stage:g.stage,type:g.type,candidates:items.length,strokeRange:widths.length?[Math.min(...widths),Math.max(...widths)]:null,frames:[...new Set(items.map(x=>x.frame))].slice(0,8)};}),limitations:'Candidate groups and paired bounds/length do not prove semantic identity or paint. Projected widths approximate anisotropic transforms. Bounded sampling is not exhaustive.'};
}
export function compareDetailTracks(reference,candidate){
  const established=(reference?.pairedTracks??[]).filter(t=>t.coverageRange[1]-t.coverageRange[0]>.5&&t.reverseChanges>0&&t.stationaryPairs>0&&t.stationaryChanges===0);
  if(!established.length)return {status:'not-established'};
  const comparable=(candidate?.pairedTracks??[]).filter(t=>t.coverageRange[1]-t.coverageRange[0]>.5&&t.reverseChanges>0&&t.stationaryPairs>0&&t.stationaryChanges===0);
  const median=values=>{const s=values.filter(n=>Number.isFinite(n)&&n>0).sort((a,b)=>a-b);return s.length?s[Math.floor(s.length/2)]:null;};
  const width=(pairs,key)=>median(pairs.flatMap(t=>t.samples??[]).map(s=>s[key]));
  const referenceWidth={guide:width(established,'guideWidth'),overlay:width(established,'overlayWidth')};
  const candidateWidth={guide:width(comparable,'guideWidth'),overlay:width(comparable,'overlayWidth')};
  const ratios=Object.fromEntries(['guide','overlay'].map(k=>[k,referenceWidth[k]&&candidateWidth[k]?round(candidateWidth[k]/referenceWidth[k]):null]));
  const widthStatus=Object.values(ratios).some(v=>v===null)?'unverified':Object.values(ratios).every(v=>v>=.5&&v<=2)?'within-relative-range':'different';
  return {status:comparable.length>=established.length?(widthStatus==='different'?'different-width':'observed'):'unverified-or-different',referencePairs:established.length,candidatePairs:comparable.length,opticalWidth:{status:widthStatus,referenceWidth,candidateWidth,ratios},limitations:'SVG heuristic; broad projected width ratio not visual fidelity; other rendering mechanisms require visual verification.'};
}
