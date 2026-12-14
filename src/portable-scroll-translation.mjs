// Portable interpretation, kept distinct from measured CSS matrix values and model findings.
import { matrixX, translationEvidence } from './translation-evidence.mjs';
const round = n => Math.round(n * 1000) / 1000;
const unavailable = reason => ({status:'unverified',tracks:[],reason});
export function portableScrollTranslation(frames, trace) {
  if (!frames?.length) return unavailable('No temporal samples');
  const viewport=frames[0].viewport, root=frames[0].root;
  if (!Array.isArray(viewport) || viewport.some(v=>!Number.isFinite(v)||v<=0) || trace?.viewportDrift ||
      frames.some(f=>f.root!==root||!Array.isArray(f.viewport)||f.viewport.length!==2||f.viewport.some((v,i)=>!Number.isFinite(v)||Math.abs(v-viewport[i])>1))) {
    return unavailable('Viewport or scroll root changed');
  }
  const evidence=translationEvidence({frames});
  const tracks=[];
  for (const track of evidence.tracks) {
    if (!track.confirmed || track.returns.some(r=>r.valueError>evidence.tolerances.valuePx)) continue;
    const series=frames.flatMap(f=>{
      const row=f.rows.find(r=>r.id===track.node);
      const x=matrixX(row?.transform);
      return x===null?[]:[{frame:f, row, x}];
    });
    const moving=series.slice(1).map((b,i)=>({a:series[i],b})).filter(({a,b})=>b.frame.id===a.frame.id+1&&b.frame.y-a.frame.y>3&&Math.abs(b.x-a.x)>1);
    if(!moving.length)continue;
    const signs=new Set(moving.map(({a,b})=>Math.sign(b.x-a.x)));
    if(signs.size!==1)continue;
    const direction=[...signs][0]>0?'right':'left';
    const initial=moving[0].a, final=moving.at(-1).b;
    const extent=final.frame.y-initial.frame.y;
    if(extent<=0)continue;
    const selected=new Set([initial.frame.id,moving[Math.floor(moving.length/2)].b.frame.id,final.frame.id,
      ...track.holds.flatMap(h=>h.frames),...track.returns.flatMap(r=>r.frames)]);
    const states=series.filter(s=>selected.has(s.frame.id)).slice(0,16).map(s=>({
      frame:s.frame.id,phase:s.frame.phase,scrollProgress:round((s.frame.y-initial.frame.y)/extent),
      offsetViewportWidthPct:round((s.x-initial.x)/viewport[0]*100)
    }));
    const role=['text','media','layer'].includes(initial.row.kind)?initial.row.kind:'layer';
    const positioning=['fixed','sticky'].includes(initial.row.position)?initial.row.position:'flow-or-other';
    tracks.push({role,positioning,axis:'x',direction,confidence:'observed-scroll-correlated-reversible',
      scrollDriver:'observed-correlation',exactDriver:'unknown',easing:'unknown',coverage:'sampled-interval',
      displacementViewportWidthPct:round((final.x-initial.x)/viewport[0]*100),
      progressSpanViewportHeights:round(extent/viewport[1]),states,
      hold: {observed:true,maxDeltaViewportWidthPct:round(Math.max(...track.holds.map(h=>h.valueError))/viewport[0]*100),frames:track.holds[0].frames},
      return:{observed:true,comparisons:track.returns.slice(0,6).map(r=>({frames:r.frames,positionErrorViewportHeightPct:round(r.positionError/viewport[1]*100),propertyErrorViewportWidthPct:round(r.valueError/viewport[0]*100)}))}});
  }
  return {status:tracks.length?'observed':'unverified',tracks:tracks.slice(0,8),capped:tracks.length>8||frames.some(f=>f.supplementalMotion?.capped===true),
    limitations:'Sampled horizontal 2D matrix translation only. No causal driver, exact easing or exhaustive coverage established. Static fixed elements and ordinary flow are not translation effects.'};
}
export const translationGuidance = 'Para cada perfil con traslación horizontal observada, conserva el rol de la capa, el sentido firmado al avanzar, la intensidad relativa al ancho de su viewport y el progreso relativo al recorrido. Mantén el estado cuando se pausa y recupera un estado comparable al invertir el scroll; usa estado absoluto respecto del progreso, no incrementos acumulados por evento. No conviertas la traslación en fade, rotación ni escala. Si la evidencia es parcial o no está verificada, no inventes un efecto. El driver causal, la librería y la curva exacta son desconocidos. Diseña contenido, geometría y recursos originales; conserva el scroll nativo y una alternativa con movimiento reducido.';
