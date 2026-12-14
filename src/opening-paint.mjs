export function classifyOpeningPaint(samples) {
  const valid=samples.filter(s=>s.paint?.swatches?.[0]?.rgb?.length===3&&s.paint?.tonePct);
  if(valid.length<3)return {status:'insufficient'};
  const [prior,last]=valid.slice(-2);
  const comparable=(a,b)=>a.scrollY===b.scrollY&&a.afterY===a.scrollY&&b.afterY===b.scrollY&&Array.isArray(a.viewport)&&Array.isArray(b.viewport)&&a.viewport.every((v,i)=>v===b.viewport[i]&&v===(a.afterViewport??a.viewport)[i]&&v===(b.afterViewport??b.viewport)[i]);
  const difference=(a,b)=>({dominantDistance:Math.round(Math.hypot(...a.paint.swatches[0].rgb.map((v,i)=>v-b.paint.swatches[0].rgb[i]))),toneShift:Math.max(...Object.keys(a.paint.tonePct).map(k=>Math.abs(a.paint.tonePct[k]-b.paint.tonePct[k])))});
  const late=difference(prior,last);
  const transitions=valid.slice(0,-2).filter(s=>comparable(s,last)&&s.paint.swatches[0].areaPct>=85&&difference(s,last).dominantDistance>=80).map(s=>s.id);
  return {status:comparable(prior,last)&&late.dominantDistance<=35&&late.toneShift<=12&&transitions.length?'transient-dominant-paint-candidate':'inconclusive',late,transitions,last:last.id,limitation:'Palette change is not proof of a loader, stable composition, or completed entry.'};
}
