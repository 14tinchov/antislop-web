// Convert bounded, anonymous computed detail facts into portable relationships.
// Never export source text, selectors, URLs, exact colors, CSS recipes or numeric z-index.
const round=n=>Math.round(n*1000)/1000;
const px=value=>typeof value==='string'&&/^[-\d.]+px$/.test(value)?Number.parseFloat(value):null;
const visible=(r,f)=>Array.isArray(r.box)&&r.box.length===4&&r.box.every(Number.isFinite)&&r.box[2]>0&&r.box[3]>0&&r.opacity>=.05&&r.box[0]+r.box[2]>0&&r.box[0]<f.viewport[0]&&r.box[1]+r.box[3]>0&&r.box[1]<f.viewport[1];
const gradients=value=>[...new Set((typeof value==='string'?value:'').match(/(?:repeating-)?(?:linear|radial|conic)-gradient(?=\()/g)??[])];
const overlap=(a,b)=>Math.max(0,Math.min(a[0]+a[2],b[0]+b[2])-Math.max(a[0],b[0]))*Math.max(0,Math.min(a[1]+a[3],b[1]+b[3])-Math.max(a[1],b[1]));
function relativeBox(row,viewport){
  return {widthViewportPct:round(row.box[2]/viewport[0]*100),heightViewportPct:round(row.box[3]/viewport[1]*100)};
}
function relativeTone(value){
  const rgb=/^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/.exec(value??'');
  if(!rgb||Number(rgb[4]??1)<.5)return null;
  const channels=rgb.slice(1,4).map(Number);
  if(channels.some(n=>!Number.isFinite(n)||n<0||n>255))return null;
  return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;
}
function shadowFacts(value,row){
  if(typeof value!=='string'||['none','unverified'].includes(value))return null;
  // Split top-level shadow layers, not RGB components.
  const layers=value.split(/,(?![^()]*\))/).slice(0,4);
  const basis=Math.min(row.box[2],row.box[3]);
  const shadows=[];
  for(const layer of layers){
    const nums=[...layer.matchAll(/(-?[\d.]+)px/g)].map(m=>Number(m[1]));
    if(nums.length<2||nums.some(n=>!Number.isFinite(n)))continue;
    const alpha=/rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(layer)?.[1];
    shadows.push({inset:/\binset\b/.test(layer),...(alpha!==undefined&&Number(alpha)>=0&&Number(alpha)<=1&&{opacity:round(Number(alpha))}),offsetXRelative:round(nums[0]/basis),offsetYRelative:round(nums[1]/basis),blurRelative:round((nums[2]??0)/basis),spreadRelative:round((nums[3]??0)/basis)});
  }
  return shadows.length?shadows:null;
}
function patternFacts(row,kinds){
  const repeating=kinds.filter(k=>k.startsWith('repeating-'));
  if(!repeating.length)return null;
  const recipe=typeof row.gradientRecipe==='string'?row.gradientRecipe:'';
  const angle=/^repeating-linear-gradient\((-?[\d.]+)deg,/.exec(recipe)?.[1];
  // A single linear gradient with ordered explicit px stops permits a period estimate.
  const stops=[...recipe.matchAll(/(-?[\d.]+)px(?=\s*[,)])/g)].map(m=>Number(m[1]));
  const period=recipe.startsWith('repeating-linear-gradient(')&&kinds.length===1&&stops.length>=2&&stops.every(Number.isFinite)&&stops.every((n,i)=>!i||n>=stops[i-1])?stops.at(-1)-stops[0]:null;
  return {pattern:repeating,opacity:round(row.opacity),...(angle!==undefined&&{angleDeg:round(Number(angle))}),...(period>0&&{periodRelativeToShortSide:round(period/Math.min(row.box[2],row.box[3]))})};
}
function zValue(row){
  return ['absolute','relative','fixed','sticky'].includes(row.position)&&Number.isSafeInteger(row.zIndex)?row.zIndex:null;
}
const painted=row=>typeof row.background==='string'&&!['transparent','rgba(0, 0, 0, 0)'].includes(row.background);

export function portableDetailContract(frames,trace={}){
  if(!frames?.length)return {status:'unverified',groups:[],coverage:'missing'};
  const viewport=frames[0].viewport,root=frames[0].root;
  if(trace.viewportDrift||!Array.isArray(viewport)||viewport.some(v=>!Number.isFinite(v)||v<=0)||frames.some(f=>f.root!==root||!Array.isArray(f.viewport)||f.viewport.some((v,i)=>Math.abs(v-viewport[i])>1)))
    return {status:'unverified',groups:[],coverage:'viewport-or-root-changed'};
  const inventory=frames.filter(f=>Array.isArray(f.detailRows));
  const coverage=inventory.length===frames.length&&inventory.every(f=>f.detailRows.length<1000)?'sampled':'partial';
  const hasExtended=inventory.some(f=>f.detailRows.some(r=>Object.hasOwn(r,'backgroundImage')||Object.hasOwn(r,'hasDirectText')));
  if(!hasExtended)return {status:'unverified',groups:[],coverage,reason:'Legacy detail fields missing'};
  const groups=new Map();
  function add(category,stage,frame,key,value){
    const id=category+'/'+stage;
    const group=groups.get(id)??{category,stage,frames:new Set(),imageFrames:new Set(),samples:new Map()};
    group.frames.add(frame.id);if(frame.image)group.imageFrames.add(frame.id);
    const sampleKey=String(key)+'/'+JSON.stringify(value);
    const sample=group.samples.get(sampleKey)??{value,frames:new Set(),imageFrames:new Set()};
    sample.frames.add(frame.id);if(frame.image)sample.imageFrames.add(frame.id);
    group.samples.set(sampleKey,sample);
    groups.set(id,group);
  }
  for(const f of inventory){
    const stage=Math.floor(f.y/f.viewport[1]);
    const rows=f.detailRows.filter(r=>visible(r,f));
    for(const r of rows){
      const size=r.fontSize,tracking=px(r.letterSpacing),line=px(r.lineHeight);
      if(r.hasDirectText===true&&Number.isFinite(size)&&size>0&&size<=18&&tracking!==null&&Math.abs(tracking)>.1&&line!==null&&line>0){
        const weight=/^\d+$/.test(String(r.fontWeight))?Number(r.fontWeight):null;
        add('microtype',stage,f,r.id,{role:'small-text-candidate',fontPx:round(size),trackingEm:round(tracking/size),lineHeightRatio:round(line/size),...(weight!==null&&weight>=100&&weight<=1000&&{weight}),fontStyle:['italic','oblique'].includes(r.fontStyle)?r.fontStyle:'normal'});
      }
      const kinds=gradients(r.backgroundImage),pattern=patternFacts(r,kinds);
      if(pattern)add('texture',stage,f,r.id,{role:'local-pattern',...relativeBox(r,viewport),...pattern});
      const shadows=shadowFacts(r.boxShadow,r);
      if(kinds.length&&shadows){
        const angle=/^linear-gradient\((-?[\d.]+)deg,/.exec(r.gradientRecipe??'')?.[1];
        add('graphic-finish',stage,f,r.id,{role:'local-finish',gradientKinds:kinds,...(angle!==undefined&&{gradientAngleDeg:round(Number(angle))}),shadows,...relativeBox(r,viewport)});
      }
    }
    const stack=rows.filter(r=>painted(r)&&zValue(r)!==null&&r.box[2]<=viewport[0]*.25&&r.box[3]<=viewport[1]*.25).slice(0,180);
    for(let i=0;i<stack.length;i++)for(let j=i+1;j<stack.length;j++){
      const a=stack[i],b=stack[j];
      if(a.parent!==b.parent||a.zIndex===b.zIndex)continue;
      const area=overlap(a.box,b.box),smaller=Math.min(a.box[2]*a.box[3],b.box[2]*b.box[3]);
      if(area<4||area/smaller<.08)continue;
      const front=a.zIndex>b.zIndex?a:b,back=front===a?b:a;
      const frontTone=relativeTone(front.background),backTone=relativeTone(back.background);
      add('layer-order',stage,f,[a.id,b.id].sort((x,y)=>x-y).join('/'),{role:'overlapping-sibling-candidates',front:relativeBox(front,viewport),back:relativeBox(back,viewport),
        frontOffsetRelativeToBack:{x:round((front.box[0]-back.box[0])/back.box[2]),y:round((front.box[1]-back.box[1])/back.box[3])},
        ...(frontTone!==null&&backTone!==null&&{relativeTone:Math.abs(frontTone-backTone)<12?'similar':frontTone>backTone?'front-lighter':'front-darker'}),
        overlapOfSmaller:round(area/smaller),confidence:'computed-sibling-order',limitation:'Not proof of painted occlusion or global stacking'});
    }
  }
  const categories=['microtype','texture','layer-order','graphic-finish'];
  const records=[];
  for(const category of categories){
    const selected=[...groups.values()].filter(g=>g.category===category).sort((a,b)=>a.stage-b.stage);
    for(const g of selected.slice(0,12)){
      const samples=[...g.samples.values()].sort((a,b)=>Number(b.imageFrames.size>0)-Number(a.imageFrames.size>0)).slice(0,6)
        .map(s=>({...s.value,frames:[...new Set([...s.imageFrames,...s.frames])].slice(0,12)}));
      const frames=[...new Set([...g.imageFrames,...g.frames])].filter(id=>samples.some(s=>s.frames.includes(id))).slice(0,24);
      records.push({category,stage:g.stage,frames,count:g.samples.size,samples});
    }
  }
  return {status:records.length?'observed':'unverified',coverage,groups:records,capped:groups.size>records.length||[...groups.values()].some(g=>g.samples.size>6),limitations:'Computed local detail candidates, not semantic identity or pixel fidelity. Do not copy original geometry, colors or CSS. Missing observations do not establish absence.'};
}

// Prefer supplied frames covering distinct detail groups, then preserve the ordinary even spread.
export function selectDetailFrames(selected,contract,limit=12){
  const chosen=new Set(),covered=new Set(),groups=contract?.groups??[];
  while(chosen.size<limit){
    let best=null,bestScore=0;
    for(const frame of selected){
      if(chosen.has(frame.id))continue;
      const score=groups.filter((g,i)=>!covered.has(i)&&g.frames.includes(frame.id)).length;
      if(score>bestScore){best=frame;bestScore=score;}
    }
    if(!best)break;
    chosen.add(best.id);groups.forEach((g,i)=>{if(g.frames.includes(best.id))covered.add(i);});
  }
  const even=Array.from({length:Math.min(limit,selected.length)},(_,i)=>selected[Math.round(i*(selected.length-1)/Math.max(1,Math.min(limit,selected.length)-1))]);
  for(const frame of [...even,...selected]){if(chosen.size>=limit)break;chosen.add(frame.id);}
  return selected.filter(f=>chosen.has(f.id)).sort((a,b)=>a.id-b.id);
}
export function detailContractForFrames(contract,ids){
  const allowed=new Set(ids);
  return (contract?.groups??[]).flatMap(g=>{
    const samples=g.samples.map(s=>({...s,frames:s.frames.filter(id=>allowed.has(id))})).filter(s=>s.frames.length);
    if(!samples.length)return [];
    return [{category:g.category,stage:g.stage,frames:[...new Set(samples.flatMap(s=>s.frames))],samples}];
  }).slice(0,16);
}
export const detailGuidance='Para cada perfil y etapa con detalle óptico observado, preserva las relaciones, no el CSS original: microtipografía con tracking relativo al tamaño, interlínea proporcional y peso; patrones repetidos con ritmo, escala local y transparencia; capas hermanas superpuestas con orden frontal/posterior y solapamiento relativo; degradados y sombras con peso, dirección y suavidad proporcionados al elemento. Integra estos detalles como roles locales subordinados a la composición y al texto principal, no como adornos genéricos. Mantén los cambios responsive y el recorrido editorial. Las propiedades computadas y cajas no certifican grano de píxel, oclusión pintada, semántica ni fidelidad exacta. Si un detalle no está respaldado, no lo inventes. Usa recursos, símbolos, contenido y geometría originales.';
