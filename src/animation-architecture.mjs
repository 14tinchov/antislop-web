// Portable temporal observations. No source selectors, code, asset references or class names.
const round = n => Math.round(n*1000)/1000;
const numbers = value => (String(value??'').match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)??[]).map(Number);
export function matrixMotion(row) {
  const raw=String(row.transform??'none'),m=numbers(raw.slice(raw.indexOf('(')+1));
  const [a,b,c,d]=m.length===6?m.slice(0,4):m.length===16?[m[0],m[1],m[4],m[5]]:[1,0,0,1];
  const rotation=String(row.rotate??'none'), angle=rotation.match(/^(-?[\d.]+)deg$/)?.[1];
  const individual=numbers(row.scale);
  // 2D projected rotation/scale; 3D axes, skew and perspective are not fully decomposed.
  return {rotation:round(Math.atan2(b,a)*180/Math.PI+Number(angle??0)),scale:round(Math.hypot(a,b)*(individual[0]??1)),
    scaleY:round(Math.hypot(c,d)*(individual[1]??individual[0]??1)),matrix3d:m.length===16};
}
export function strokeCoverage(row){
  const length=row.pathLengthAttribute||row.pathLength;
  const dash=String(row.dash??''),offset=String(row.dashOffset??'');
  if(!(length>0)||dash.includes('%')||offset.includes('%'))return null;
  const d=numbers(dash),o=numbers(offset);
  if(!d.length||!o.length)return null;
  if(Math.abs(o[0])<.01&&d.length===2&&d[0]+d[1]>=length*.98)return round(Math.min(1,Math.max(0,d[0]/length)));
  if(d[0]>=length*.98&&(d.length===1||d.length===2&&d[1]>=length*.98))return round(Math.min(1,Math.max(0,1-Math.abs(o[0])/length)));
  return null;
}
const metric=(a,b,kind)=>kind==='rotation'?Math.abs(((b-a+180)%360+360)%360-180):typeof a==='number'&&typeof b==='number'?Math.abs(a-b):Number(a!==b);
const threshold={rotation:2,scale:.025,scaleY:.025,strokeCoverage:.025,opacity:.04};
const safeRole=role=>['text','media','layer'].includes(role)?role:'layer';
const safeTag=tag=>['path','svg','canvas','img','video','div','span','custom-element'].includes(tag)?tag:'other';
const compactValue=(kind,value)=>typeof value==='number'?value:kind==='clip'&&/^inset\([\d.\s%px-]+\)$/.test(value)?value:kind==='clip'&&value==='none'?'none':undefined;
const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)];};
function depthTracks(frames){
  const rows=new Map(),events=new Map();
  for(const f of frames){rows.set(f.id,new Map(f.rows.map(r=>[r.id,r])));}
  for(let i=1;i<frames.length;i++){
    const a=frames[i-1],b=frames[i],ds=b.y-a.y;
    if(b.id!==a.id+1||Math.abs(ds)<20)continue;
    for(const r of b.rows){
      const prev=rows.get(a.id).get(r.id);if(!prev)continue;
      const dy=r.box[1]-prev.box[1],rate=-dy/ds;
      if(!Number.isFinite(rate)||Math.abs(dy)>b.viewport[1]*1.5)continue;
      const p=rows.get(a.id).get(r.parent),q=rows.get(b.id).get(r.parent);
      const event={rate,frame:b.id,y:b.y,parentDifference:p&&q?Math.abs(rate+(q.box[1]-p.box[1])/ds):null};
      const track=events.get(r.id)??{role:safeRole(r.kind),group:r.group,node:r.id,parent:r.parent,events:[]};
      track.events.push(event);events.set(r.id,track);
    }
  }
  const groups=new Map();
  for(const track of events.values()){
    if(track.events.length<3)continue;
    const rate=median(track.events.map(e=>e.rate));if(Math.abs(rate-1)<.18)continue;
    const parents=track.events.map(e=>e.parentDifference).filter(Number.isFinite);
    const relation=parents.length<3?'parent-unmeasured':median(parents)<.12?'inherited-or-coordinated':'independent-candidate';
    const extent=(Math.max(...track.events.map(e=>e.y))-Math.min(...track.events.map(e=>e.y)))/Math.max(1,frames.at(-1).max);
    const item={role:track.role,node:track.node,parent:Number.isSafeInteger(track.parent)?track.parent:null,rate:round(rate),relation,scope:extent>.65&&Math.abs(rate)<.1?'persistent-viewport-anchoring':'local-track',samples:track.events.length,frames:[track.events[0].frame,track.events.at(-1).frame]};
    const key=String(track.group)+'/'+Math.round(rate*5);if(!groups.has(key)||groups.get(key).samples<item.samples)groups.set(key,item);
  }
  return [...groups.values()].sort((a,b)=>Number(a.scope!=='local-track')-Number(b.scope!=='local-track')||b.samples-a.samples).slice(0,16);
}
export function summarizeAnimationArchitecture(frames,trace={}){
  if(!frames.some(f=>Number.isFinite(f.clock)||Array.isArray(f.animations)))return {status:'unavailable',reason:'legacy trace lacks architecture measurements'};
  const height=frames[0].viewport[1],series=new Map(),animations=new Map();
  for(const f of frames){
    for(const r of f.rows){
      if(!Number.isSafeInteger(r.id))continue;
      const m=matrixMotion(r);
      const values={rotation:m.rotation,scale:m.scale,scaleY:m.scaleY,opacity:r.opacity,strokeCoverage:strokeCoverage(r),
        clip:r.clip,mask:JSON.stringify([r.mask,r.maskPosition,r.maskSize]),filter:r.filter,backgroundPosition:r.backgroundPosition,
        stroke:JSON.stringify([r.dash,r.dashOffset,r.strokeOpacity]),transform3d:m.matrix3d?r.transform:undefined};
      for(const [kind,value] of Object.entries(values)){
        if(value==null||typeof value==='number'&&!Number.isFinite(value))continue;
        const k=`${r.id}/${kind}`,arr=series.get(k)??[];
        arr.push({f,r,value,kind});series.set(k,arr);
      }
    }
    for(const a of (f.animations??[]).slice(0,250)){
      const timeline=['DocumentTimeline','ScrollTimeline','ViewTimeline'].includes(a.timeline)?a.timeline:'other';
      const properties=(a.properties??[]).filter(x=>/^(opacity|transform|rotate|scale|translate|clipPath|strokeDasharray|strokeDashoffset|filter|custom-property)$/.test(x));
      const key=JSON.stringify([Number.isSafeInteger(a.target)?a.target:null,timeline,properties]);
      const track=animations.get(key)??{timeline,properties,samples:[]};
      track.samples.push({frame:f.id,scrollScreens:round(f.y/height),progress:Number.isFinite(a.progress)?round(a.progress):null});animations.set(key,track);
    }
  }
  const tracks=[];
  for(const track of series.values()){
    const kind=track[0].kind,min=threshold[kind]??.5;
    const adjacent=track.slice(1).map((b,i)=>[track[i],b]).filter(([a,b])=>b.f.id===a.f.id+1);
    const changes=adjacent.filter(([a,b])=>metric(a.value,b.value,kind)>min);
    if(!changes.length)continue;
    const start=track.indexOf(changes[0][0]),end=track.indexOf(changes.at(-1)[1]),focus=track.slice(start,end+1);
    const indexes=new Set([0,Math.floor(focus.length/2),focus.length-1]);
    for(const phase of ['hold','reverse','return']){const i=focus.findIndex(t=>t.f.phase===phase);if(i>=0)indexes.add(i);}
    const stationary=adjacent.filter(([a,b])=>Math.abs(b.f.y-a.f.y)<3);
    const matchedReturns=[];
    for(let i=1;i<focus.length;i++){
      const b=focus[i];if(!['reverse','return'].includes(b.f.phase))continue;
      const matches=focus.slice(0,i).filter(a=>['opening','forward','settled','hold'].includes(a.f.phase)&&Math.abs(a.f.y-b.f.y)<=height*.035).sort((a,c)=>Math.abs(a.f.y-b.f.y)-Math.abs(c.f.y-b.f.y));
      if(matches.length){const a=matches[0];matchedReturns.push({forwardFrame:a.f.id,returnFrame:b.f.id,scrollErrorPx:round(Math.abs(a.f.y-b.f.y)),propertyDifference:round(metric(a.value,b.value,kind))});}
    }
    const r=track[0].r;
    tracks.push({kind,role:safeRole(r.kind),tag:safeTag(r.tag),node:r.id,parent:Number.isSafeInteger(r.parent)?r.parent:null,
      changes:changes.length,forward:changes.filter(([a,b])=>b.f.y-a.f.y>3).length,reverse:changes.filter(([a,b])=>b.f.y-a.f.y< -3).length,
      matchedReturns:matchedReturns.slice(0,6),stationaryPairs:stationary.length,stationaryChanges:stationary.filter(([a,b])=>metric(a.value,b.value,kind)>min).length,
      samples:[...indexes].sort((a,b)=>a-b).map(i=>{const {f,value}=focus[i];return {frame:f.id,phase:f.phase,scrollScreens:round(f.y/height),value:compactValue(kind,value)};}),
      confidence:changes.length>1?'observed-property-change':'single-change'});
  }
  // Keep bounded groups per property, so numerous glyphs cannot hide strokes or rotation.
  const selected=[];for(const kind of [...new Set(tracks.map(t=>t.kind))])selected.push(...tracks.filter(t=>t.kind===kind).sort((a,b)=>b.changes-a.changes).slice(0,5));
  const hints=trace.cssHints??{};
  const cssHints=Object.fromEntries(['stylesheets','readable','unreadable','keyframes','scrollDrivenDeclarations','maskOrClip','transforms','transitions','startingStyles','rulesVisited'].filter(k=>Number.isSafeInteger(hints[k])).map(k=>[k,hints[k]]));
  const paintedInteractions=(trace.paintedInteractions??[]).slice(0,2).map(p=>({status:['measured','partial','unavailable'].includes(p.status)?p.status:'unavailable',atFrame:Number.isSafeInteger(p.atFrame)?p.atFrame:null,samples:(p.samples??[]).filter(s=>['initial','hold','hover','forward-active','forward-settled','reverse-active','reverse-settled'].includes(s.phase)).map(s=>({phase:s.phase,comparable:s.comparable===true,changedFraction:Number.isFinite(s.changedFraction)&&s.changedFraction>=0&&s.changedFraction<=1?s.changedFraction:null}))}));
  return {status:'sampled',tracks:selected,depthTracks:depthTracks(frames),waapi:[...animations.values()].slice(0,16).map(a=>({...a,samples:a.samples.filter((_,i)=>i===0||i===a.samples.length-1||i===Math.floor(a.samples.length/2))})),cssHints,runtimeHints:Object.fromEntries(['gsap','scrollTrigger','lenis'].map(k=>[k,frames.some(f=>f.runtimeHints?.[k]===true)])),paintedInteractions,
    limitations:'Projected matrix values and dash coverage are approximations; observed changes are not causal attribution. Phase overlap does not establish dependency. No renderer or easing inferred.'};
}
export function paintedDrag(trace, profile) {
  const probe = trace?.paintedInteractions?.[0];
  if (!probe) return { status: 'unverified', missing: 'painted target probe' };
  const phases = ['initial', 'hold', ...(profile === 'mobile' ? [] : ['hover']),
    'forward-active', 'forward-settled', 'reverse-active', 'reverse-settled'];
  const values = {};
  for (const [index, phase] of phases.entries()) {
    const sample = probe.samples?.[index];
    const value = sample?.changedFraction;
    if (sample?.phase !== phase || sample.comparable !== true || !Number.isFinite(value) || value < 0 || value > 1)
      return { status: 'unverified', missing: phase };
    values[phase] = value;
  }
  if (probe.status !== 'measured') return { status: 'unverified', missing: 'complete probe' };
  const idle = Math.max(values.initial, values.hold, values.hover ?? 0);
  if (idle > .01) return { status: 'unverified', missing: 'stable idle or hover control' };
  const forward = Math.min(values['forward-active'], values['forward-settled']);
  const reverse = Math.max(values['reverse-active'], values['reverse-settled']);
  const reversible = forward >= .03 && reverse <= .05 && reverse < forward - .01;
  const frozen = Math.max(...Object.values(values)) <= .01;
  return { status: reversible ? 'reversible' : frozen ? 'frozen' : 'different', values };
}

export function comparePaintedInteractions(reference, candidate, profile) {
  const a = paintedDrag(reference, profile);
  if (a.status !== 'reversible') return { status: 'not-established' };
  const b = paintedDrag(candidate, profile);
  if (b.status === 'unverified') return { status: 'unverified', reference: a.values, missing: b.missing };
  return { status: b.status === 'reversible' ? 'observed' : 'different', reference: a.values,
    candidate: b.values, limitations: 'Behavior only, not equal angular intensity or artwork.' };
}
