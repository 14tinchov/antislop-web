import pngjs from 'pngjs';
const { PNG } = pngjs;

const distance=(a,b)=>Math.hypot(...a.map((n,i)=>n-b[i]));
const luminance=rgb=>rgb.map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
const pixel=(image,x,y)=>Array.from(image.data.subarray((y*image.width+x)*4,(y*image.width+x)*4+3));
export function comparePaintedText(before,hidden,restored,box) {
  const images=[before,hidden,restored];
  if(images.some(i=>i.width!==before.width||i.height!==before.height))return {status:'not-comparable'};
  const [x,y,w,h]=box, tiles=new Map();
  const x0=Math.max(0,Math.floor(x)),y0=Math.max(0,Math.floor(y)),x1=Math.min(before.width,Math.ceil(x+w)),y1=Math.min(before.height,Math.ceil(y+h));
  let stable=0,total=0;
  for(let py=y0;py<y1;py++)for(let px=x0;px<x1;px++){
    const a=pixel(before,px,py),b=pixel(hidden,px,py),c=pixel(restored,px,py);
    total++;
    if(distance(a,c)>10)continue;
    stable++;
    if(distance(a,b)<14)continue;
    const key=Math.floor((py-y0)/32)+'/'+Math.floor((px-x0)/80);
    const ratios=tiles.get(key)??[];ratios.push(contrast(a,b));tiles.set(key,ratios);
  }
  const values=[...tiles.values()].filter(v=>v.length>=30).map(v=>{v.sort((a,b)=>a-b);return Math.round(v[Math.floor((v.length-1)*.9)]*100)/100});
  if(!total||stable/total<.85||!values.length)return {status:'inconclusive',stableFraction:total?stable/total:0,tiles:values.length};
  return {status:'sampled',stableFraction:Math.round(stable/total*1000)/1000,tiles:values.length,lowestTileP90:Math.min(...values),highestTileP90:Math.max(...values),limitation:'Raster proxy for stable changed pixels, not a WCAG conformance judgment; antialiasing and unrelated paint can affect samples.'};
}
export async function measureHeading(page, panels) {
  const heading=page.locator('h1').first();
  if(!await heading.count()||!await heading.isVisible())return {status:'unavailable'};
  if(panels && await heading.evaluate((el, roots) => roots.some(root => root.contains(el)), panels)) return {status:'unavailable'};
  const rect=await heading.boundingBox();
  if(!rect)return {status:'unavailable'};
  const prior=await heading.evaluate(e=>({value:e.style.getPropertyValue('visibility'),priority:e.style.getPropertyPriority('visibility')}));
  const shot=async()=>PNG.sync.read(await page.screenshot({timeout:2500,scale:'css'}));
  const state=()=>page.evaluate(()=>({viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY]}));
  const initial=await state();
  const before=await shot();
  if(before.width!==initial.viewport[0]||before.height!==initial.viewport[1])return {status:'not-comparable'};
  let hidden, hiddenState;
  try{await heading.evaluate(e=>e.style.setProperty('visibility','hidden','important'));hidden=await shot();hiddenState=await state();}
  finally{await heading.evaluate((e,p)=>e.style.setProperty('visibility',p.value,p.priority),prior);}
  const restored=await shot();
  if(JSON.stringify(initial)!==JSON.stringify(hiddenState)||JSON.stringify(initial)!==JSON.stringify(await state()))return {status:'not-comparable'};
  return comparePaintedText(before,hidden,restored,[rect.x,rect.y,rect.width,rect.height]);
}

export function portablePaintedContrast(value) {
  if (value?.status !== 'sampled') return undefined;
  const { stableFraction, tiles, lowestTileP90, highestTileP90 } = value;
  if (!Number.isFinite(stableFraction) || stableFraction < .85 || stableFraction > 1 ||
      !Number.isSafeInteger(tiles) || tiles < 1 || ![lowestTileP90,highestTileP90].every(n=>Number.isFinite(n)&&n>=1&&n<=21) ||
      lowestTileP90 > highestTileP90) return undefined;
  return { status:'sampled',stableFraction,tiles,lowestTileP90,highestTileP90 };
}
