// Separate measured local gestures from scroll-correlated paint. No source identifiers or CSS.
const round=n=>Math.round(n*1000)/1000;
const rgb=value=>/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)$/.exec(value??'')?.slice(1,4).map(Number);
const distance=(a,b)=>{const x=rgb(a),y=rgb(b);return x&&y?Math.max(...x.map((n,i)=>Math.abs(n-y[i]))):null;};
const tone=(a,b)=>{const x=rgb(a),y=rgb(b);if(!x||!y)return 'unknown';const delta=y.reduce((n,v,i)=>n+(v-x[i])*[.2126,.7152,.0722][i],0);return Math.abs(delta)<5?'similar-lightness':delta>0?'lighter':'darker';};
const unknown=reason=>({status:'unverified',records:[],reason});
const safeFrames=(frames,trace)=>frames?.length&&!trace.viewportDrift&&frames.every(f=>f.root===frames[0].root&&Array.isArray(f.viewport)&&f.viewport.length===2&&f.viewport.every((v,i)=>Number.isFinite(v)&&v>0&&Math.abs(v-frames[0].viewport[i])<=1));

function gestures(frames){
  const records=[];let measured=0,unverified=0;
  for(const f of frames)for(const r of f.interactions??[]){
    if(r.status!=='sampled'||!['hover','programmatic-focus-keyboard-modality'].includes(r.method)||!['button','link'].includes(r.role)){
      unverified++;continue;
    }
    const a=r.before?.styles,b=r.after?.styles;
    if(!a||!b||!Number.isFinite(r.scroll)||Math.abs(r.scroll-f.y)>3){unverified++;continue;}
    measured++;
    const changes=[];
    for(const property of ['opacity','color','backgroundColor','outlineColor','outlineWidth','borderTopColor','transform','textDecorationLine','boxShadow']){
      if(!r.changedStyles?.includes(property)||typeof a[property]!=='string'||typeof b[property]!=='string'||a[property]===b[property])continue;
      if(property==='opacity'){
        const before=Number(a[property]),after=Number(b[property]);
        if([before,after].every(n=>Number.isFinite(n)&&n>=0&&n<=1))changes.push({property,before:round(before),after:round(after),direction:after>before?'increase':'decrease'});
      }else if(property.endsWith('Color')||property==='color'){
        const d=distance(a[property],b[property]);if(d!==null)changes.push({property,lightness:tone(a[property],b[property]),channelDeltaApprox:round(d/255)});
      }else if(property==='outlineWidth'){
        const x=parseFloat(a[property]),y=parseFloat(b[property]);if(Number.isFinite(x)&&Number.isFinite(y))changes.push({property,direction:y>x?'increase':'decrease',deltaPx:round(y-x)});
      }else changes.push({property,change:'observed',magnitude:'unverified'});
    }
    const context=frames.filter(other=>other.image&&Math.abs(other.y-f.y)<=3&&other.root===f.root&&(!Number.isFinite(other.afterY)||Math.abs(other.afterY-other.y)<=12)).sort((a,b)=>Math.abs(a.y-f.y)-Math.abs(b.y-f.y))[0];
    records.push({frame:f.id,...(context&&{contextFrame:context.id}),stage:Math.floor(f.y/f.viewport[1]),scrollScreens:round(f.y/f.viewport[1]),role:r.role,
      method:r.method,scope:'post-traversal-replay-measurement-not-gesture-image',changes,focusVisible:r.after.focusVisible===true,restored:r.restored===true});
  }
  return {status:measured?'sampled':'unverified',records:records.slice(0,12),measured,unverified,capped:records.length>12,
    targetedChanges:records.filter(r=>r.changes.some(c=>['opacity','color'].includes(c.property))).length,
    limitation:'Hover or programmatic focus with keyboard modality only; no click, touch or Tab navigation established. A sampled unchanged control is not global absence.'};
}
function scrollPaint(frames){
  const tracks=new Map();
  for(const f of frames)for(const r of f.detailRows??[]){
    const b=r.box;if(!Array.isArray(b)||b.length!==4||!b.every(Number.isFinite)||b[2]<=0||b[3]<=0||b[2]>f.viewport[0]*.22||b[3]>f.viewport[1]*.18||
      b[0]<0||b[1]<0||b[0]+b[2]>f.viewport[0]||b[1]+b[3]>f.viewport[1]||!Number.isFinite(r.opacity)||!Number.isSafeInteger(r.id))continue;
    const items=tracks.get(r.id)??[];items.push({f,r});tracks.set(r.id,items);
  }
  const records=[];
  for(const samples of tracks.values()){
    const edges=samples.slice(1).map((b,i)=>({a:samples[i],b})).filter(({a,b})=>b.f.id===a.f.id+1);
    const forward=edges.filter(({a,b})=>b.f.y-a.f.y>3&&b.r.opacity-a.r.opacity>=.035);
    const reverse=edges.filter(({a,b})=>b.f.y-a.f.y< -3&&a.r.opacity-b.r.opacity>=.035);
    const holds=edges.filter(({a,b})=>b.f.phase==='hold'&&Math.abs(b.f.y-a.f.y)<=2);
    const returns=samples.flatMap((b,i)=>['reverse','return'].includes(b.f.phase)?samples.slice(0,i).filter(a=>['opening','forward','hold','settled'].includes(a.f.phase)&&Math.abs(a.f.y-b.f.y)<=30).map(a=>({frames:[a.f.id,b.f.id],positionError:Math.abs(a.f.y-b.f.y),opacityError:Math.abs(a.r.opacity-b.r.opacity),colorError:distance(a.r.background,b.r.background)})):[]);
    const matches=returns.filter(r=>r.opacityError<=.05&&r.colorError!==null&&r.colorError<=8);
    const min=Math.min(...samples.map(s=>s.r.opacity)),max=Math.max(...samples.map(s=>s.r.opacity));
    if(min>.05||max<.5||forward.length<2||!reverse.length||!holds.length||holds.some(({a,b})=>Math.abs(a.r.opacity-b.r.opacity)>.01||!(distance(a.r.background,b.r.background)<=1&&distance(a.r.background,b.r.background)!==null))||!matches.length||
       !forward.some(({a,b})=>(distance(a.r.background,b.r.background)??0)>=2)||!reverse.some(({a,b})=>(distance(a.r.background,b.r.background)??0)>=2))continue;
    const initial=forward[0].a,final=forward.at(-1).b,h=initial.f.viewport[1],span=final.f.y-initial.f.y;
    if(span<=0)continue;
    const minSample=samples.find(s=>s.r.opacity===min),maxSample=samples.find(s=>s.r.opacity===max);
    const selected=new Set([initial.f.id,final.f.id,minSample.f.id,maxSample.f.id,forward[Math.floor(forward.length/2)].b.f.id,...holds.flatMap(e=>[e.a.f.id,e.b.f.id]),...matches.flatMap(r=>r.frames)]);
    records.push({role:'small-decorative-candidate',stage:Math.floor(initial.f.y/h),confidence:'observed-scroll-correlation',exactDriver:'unknown',
      opacityRange:[round(min),round(max)],colorChange:{lightness:tone(initial.r.background,final.r.background),channelDeltaApprox:round((distance(initial.r.background,final.r.background)??0)/255)},
      progressSpanViewportHeights:round(span/h),states:samples.filter(s=>selected.has(s.f.id)).slice(0,20).map(s=>({frame:s.f.id,phase:s.f.phase,progress:round((s.f.y-initial.f.y)/span),opacity:round(s.r.opacity)})),
      hold:{observed:true,frames:[holds[0].a.f.id,holds[0].b.f.id]},return:{observed:true,comparisons:matches.slice(0,6).map(r=>({...r,positionErrorViewportHeight:round(r.positionError/h),opacityError:round(r.opacityError),colorError:round(r.colorError/255)})).map(({positionError,...r})=>r)}});
  }
  return {status:records.length?'observed':'unverified',records:records.slice(0,8),capped:records.length>8,limitation:'Sampled opacity and local color change, not exact color, renderer or causal driver; ordinary flow is not appearance.'};
}
export function portableTemporalDetails(frames,trace={}){
  if(!safeFrames(frames,trace))return {gestures:unknown('No comparable root/viewport'),scrollPaint:unknown('No comparable root/viewport')};
  return {gestures:gestures(frames),scrollPaint:scrollPaint(frames)};
}
export function temporalDetailsForFrames(contract,ids){
  const allowed=new Set(ids);
  return {gestures:(contract?.gestures?.records??[]).filter(r=>allowed.has(r.contextFrame??r.frame)),
    scrollPaint:(contract?.scrollPaint?.records??[]).flatMap(r=>{
      const states=r.states.filter(s=>allowed.has(s.frame));if(!states.length)return [];
      const {hold,return:returned,...local}=r;
      return [{...local,states,hold:hold.frames.every(id=>allowed.has(id))?hold:undefined,return:{comparisons:returned.comparisons.filter(c=>c.frames.every(id=>allowed.has(id)))}}];
    })};
}
export function temporalDetailFrameGroups(contract){
  return [...(contract?.gestures?.records??[]).map(r=>({frames:[r.contextFrame??r.frame]})),
    ...(contract?.scrollPaint?.records??[]).map(r=>({frames:r.states.map(s=>s.frame)}))];
}
export const gestureGuidance='Para los controles con gesto local medido, conserva por etapa el rol, la propiedad que cambia, la intensidad relativa y el retorno al retirar el gesto. Un foco programático con modalidad de teclado no acredita navegación Tab, touch ni clic; no inventes acciones. Conserva el indicador de foco y una alternativa accesible. Los datos de replay no son imágenes del estado interactivo.';
export const scrollPaintGuidance='Para el detalle decorativo con pintura correlacionada con scroll, conserva aparición progresiva, evolución de opacidad y tono, intervalo relativo, pausa y retorno comparable. Usa estado absoluto de progreso y no lo conviertas en hover, clic ni entrada autónoma; la causa exacta no se estableció. Usa una composición original y alternativa reducida.';
