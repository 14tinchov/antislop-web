const blendModes = new Set('multiply screen overlay darken lighten color-dodge color-burn hard-light soft-light difference exclusion hue saturation color luminosity plus-lighter plus-darker'.split(' '));
const roles = new Set(['heading','display','body','control','media','surface']);

export function compositingFacts(run) {
  if (!Array.isArray(run?.viewport) || run.viewport.length !== 2 || run.viewport.some(n => !Number.isFinite(n) || n <= 0)) return [];
  const [width,height] = run.viewport;
  return (run.samples ?? []).flatMap(row => {
    if (!row.inViewport || !roles.has(row.kind) || !Array.isArray(row.viewportBox) || row.viewportBox.length !== 4) return [];
    const [, ,w,h] = row.viewportBox;
    if (![w,h].every(n => Number.isFinite(n) && n > 0)) return [];
    const modes = [...new Set([row.paint?.mixBlendMode,...(Array.isArray(row.ancestorBlend) ? row.ancestorBlend : [])].filter(m => blendModes.has(m)))];
    if (!modes.length) return [];
    return [{ role:row.kind, modes, visibleWidth:Math.round(w/width*100)/100, visibleHeight:Math.round(h/height*100)/100 }];
  }).slice(0,20);
}
