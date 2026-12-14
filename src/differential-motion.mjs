const close = (a,b,tolerance) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<=tolerance;
const comparable = (a,b) => a.root===b.root && a.viewport?.length===2 && b.viewport?.length===2 && a.viewport.every((v,i)=>close(v,b.viewport[i],1));
const identity=[1,0,0,1,0,0];
function matrix(value) {
  if(value==='none')return identity;
  const match=/^matrix(3d)?\(([\d.eE+,\s-]+)\)$/.exec(value??'');
  if(!match)return null;
  const values=match[2].split(',').map(Number);
  if(values.length!==(match[1]?16:6)||!values.every(Number.isFinite))return null;
  if(values.length===16&&[0,1,4,5,12,13].every(i=>Number.isFinite(values[i]))&&[2,3,6,7,8,9,11,14].every(i=>values[i]===0)&&values[10]===1&&values[15]===1)return [values[0],values[1],values[4],values[5],values[12],values[13]];
  return values;
}
const sameArray=(a,b,tol)=>a?.length===b?.length&&a?.every((v,i)=>close(v,b[i],tol));
const role=r=>['text','media','layer'].includes(r.kind)?r.kind:'layer';
const canonical=(property,value)=>property==='translate'&&/^(?:0(?:px|%)?(?:\s+0(?:px|%)?){0,2})$/.test(value)||property==='rotate'&&/^0deg$/.test(value)||property==='scale'&&/^1(?:\s+1){0,2}$/.test(value)?'none':value;
function verticalTranslation(row, transform) {
  if (transform?.length !== 6) return null;
  const y = typeof row.translate === 'string' ? row.translate.trim().split(/\s+/)[1] : undefined;
  if (!y || y === '0%') return transform[5];
  if (!y.endsWith('px')) return null;
  const px = Number(y.slice(0,-2));
  return Number.isFinite(px) ? transform[5] + px : null;
}
function changes(a,b,tol) {
  const result=[],m=matrix(a.transform),n=matrix(b.transform);
  if(m&&n&&!sameArray(m,n,.02))result.push('transform');
  for(const prop of ['translate','rotate','scale','clip','mask','maskPosition','maskSize'])if(typeof a[prop]==='string'&&typeof b[prop]==='string'&&canonical(prop,a[prop])!==canonical(prop,b[prop]))result.push(prop);
  if(Number.isFinite(a.opacity)&&Number.isFinite(b.opacity)&&!close(a.opacity,b.opacity,.02))result.push('opacity');
  if(a.box&&b.box&&(!close(a.box[2],b.box[2],tol)||!close(a.box[3],b.box[3],tol)))result.push('projected-size');
  const start=verticalTranslation(a,m), end=verticalTranslation(b,n);
  return {properties:result, translationDy:start!==null&&end!==null?end-start:null};
}
export function differentialPair(a,b,tolerance=2) {
  if(!comparable(a,b)||!Number.isFinite(a.y)||!Number.isFinite(b.y))return {status:'incomparable',tracks:[]};
  const dy=b.y-a.y,previous=new Map(a.rows.map(r=>[r.id,r])),tracks=[];
  for(const r of b.rows){
    const p=previous.get(r.id);
    if(!p||p.parent!==r.parent||p.kind!==r.kind||!Number.isSafeInteger(r.id)||p.box?.length!==4||r.box?.length!==4||!p.box.every(Number.isFinite)||!r.box.every(Number.isFinite))continue;
    const dx=r.box[0]-p.box[0],sy=r.box[1]-p.box[1],residual=sy+dy;
    const stationary=Math.abs(dx)<=tolerance&&Math.abs(sy)<=tolerance;
    const geometry=Math.abs(dy)<=tolerance?(stationary?'stationary':'motion-at-fixed-scroll'):Math.abs(dx)<=tolerance&&Math.abs(residual)<=tolerance?'scroll-following':stationary?'viewport-stationary':'relative-motion';
    tracks.push({node:r.id,role:role(r),geometry,...changes(p,r,tolerance),
      dx,screenDy:sy,scrollDy:dy,residual,position:r.position,
      ...([p.opacity,r.opacity].every(Number.isFinite)&&{opacity:[p.opacity,r.opacity]})});
  }
  return {status:'sampled',tracks};
}
export const unchanged=t=>t?.geometry==='stationary'&&!t.properties.length;
export function summarizeDifferentialMotion(frames) {
  const counts={},nodes={},cycles=[];
  let pairs=0;
  for(let i=1;i<frames.length;i++){
    const a=frames[i-1],b=frames[i];
    if(b.id!==a.id+1)continue;
    const pair=differentialPair(a,b);
    if(pair.status!=='sampled')continue;
    pairs++;
    for(const t of pair.tracks)for(const property of t.properties){
      counts[property]=(counts[property]??0)+1;
      (nodes[property]??=new Set()).add(t.node);
    }
    if(a.phase!=='hold'||b.phase!=='reverse'||frames[i+1]?.phase!=='return')continue;
    const settled=frames[i-2],returned=frames[i+1];
    if(settled?.phase!=='settled'||!comparable(settled,a)||!comparable(a,returned)||!close(settled.y,a.y,2)||!close(a.y,returned.y,2))continue;
    const stable=differentialPair(settled,a),back=differentialPair(a,returned);
    const holdMap=new Map(stable.tracks.map(t=>[t.node,t])),returnMap=new Map(back.tracks.map(t=>[t.node,t]));
    for(const t of pair.tracks)if(t.properties.length&&unchanged(holdMap.get(t.node))&&unchanged(returnMap.get(t.node)))cycles.push({node:t.node,role:t.role,properties:t.properties,holdFrame:a.id,reverseFrame:b.id,returnFrame:returned.id});
  }
  return {status:pairs?'sampled':'unavailable',pairs,changes:counts,uniqueLayers:Object.fromEntries(Object.entries(nodes).map(([k,v])=>[k,v.size])),reversibleCycles:cycles.slice(0,24),limitations:'Anonymous comparable geometry and computed properties only. Individual CSS channels are distinct from transform matrices. Counts depend on sample coverage; no causal, painted, or semantic equivalence claim.'};
}
