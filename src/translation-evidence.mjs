// Independent diagnostic: horizontal matrix translation, not projected bounding-box movement.
export function matrixX(value) {
  if(value==='none')return 0;
  const match=/^matrix\(([^)]+)\)$/.exec(value??'');
  if(!match)return null;
  const values=match[1].split(',').map(Number);
  return values.length===6&&values.every(Number.isFinite)?values[4]:null;
}

export function translationEvidence(trace,{positionPx=20,valuePx=5,holdPositionPx=2,holdValuePx=1}={}) {
  const tracks=new Map();
  for(const frame of trace?.frames??[]){
    for(const row of frame.rows??[]){
      const x=matrixX(row.transform);
      if(x==null||!Number.isSafeInteger(row.id))continue;
      const samples=tracks.get(row.id)??[];
      samples.push({frame:frame.id,phase:frame.phase,y:frame.y,x});
      tracks.set(row.id,samples);
    }
  }
  const results=[];
  for(const [node,samples] of tracks){
    const adjacent=samples.slice(1).map((b,i)=>({a:samples[i],b})).filter(({a,b})=>b.frame===a.frame+1);
    const forward=adjacent.filter(({a,b})=>b.y-a.y>3&&Math.abs(b.x-a.x)>1);
    const reverse=adjacent.filter(({a,b})=>b.y-a.y< -3&&Math.abs(b.x-a.x)>1);
    if(!forward.length||!reverse.length)continue;
    if(!forward.some(f=>reverse.some(r=>Math.sign(f.b.x-f.a.x)!==Math.sign(r.b.x-r.a.x))))continue;
    const holds=adjacent.filter(({a,b})=>b.phase==='hold'&&Math.abs(b.y-a.y)<=holdPositionPx).map(({a,b})=>({frames:[a.frame,b.frame],positionError:Math.abs(a.y-b.y),valueError:Math.abs(a.x-b.x)}));
    const returns=samples.flatMap((b,i)=>{
      if(!['reverse','return'].includes(b.phase))return [];
      const a=samples.slice(0,i).filter(s=>['opening','forward','settled','hold'].includes(s.phase)&&Math.abs(s.y-b.y)<=positionPx)
        .sort((p,q)=>Math.abs(p.y-b.y)-Math.abs(q.y-b.y))[0];
      return a?[{frames:[a.frame,b.frame],positionError:Math.abs(a.y-b.y),valueError:Math.abs(a.x-b.x)}]:[];
    });
    results.push({node,forward:forward.length,reverse:reverse.length,holds,returns,
      confirmed:holds.length>0&&holds.every(h=>h.valueError<=holdValuePx)&&returns.some(r=>r.valueError<=valuePx)});
  }
  return {status:results.some(r=>r.confirmed)?'observed':'unverified',tolerances:{positionPx,valuePx,holdPositionPx,holdValuePx},tracks:results,
    limitation:'Matrix translation of a stable anonymous node. Correlation with sampled scroll positions, not proof of causal driver, exact timing or easing.'};
}
