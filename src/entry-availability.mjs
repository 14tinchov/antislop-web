import { PNG } from 'pngjs';

export function entryGeometry(fixedScene = false, verifiedTile = null) {
  const area = innerWidth * innerHeight;
  const hits = new Map();
  const modalSelector = ':modal,[aria-modal="true" i]';
  let blockingModal = false;
  for (const y of [.1,.3,.5,.7,.9]) for (const x of [.1,.3,.5,.7,.9]) {
    for (let e = document.elementFromPoint(innerWidth*x,innerHeight*y); e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      blockingModal ||= e.matches(modalSelector) && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
      if (s.position === 'fixed' && r.width*r.height >= area*.8) hits.set(e,(hits.get(e) ?? 0)+1);
    }
  }
  const ownsHit = e => {
    const r=e.getBoundingClientRect(), x=Math.min(innerWidth,r.right), y=Math.min(innerHeight,r.bottom);
    if(r.width<3||r.height<3||r.right<=0||r.bottom<=0||r.left>=innerWidth||r.top>=innerHeight||!e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
    return e.contains(document.elementFromPoint((Math.max(0,r.left)+x)/2,(Math.max(0,r.top)+y)/2));
  };
  const exposed = [...document.querySelectorAll('a[href],button,input,select,textarea,[role=button],main,[role=main],h1')].filter(ownsHit);
  blockingModal ||= [...document.querySelectorAll(modalSelector)].some(e =>
    ownsHit(e) || exposed.some(control => e.contains(control)));
  const narrativeCarrier = e => {
    const main = e.closest('main,[role=main]');
    if (!main || main.getBoundingClientRect().height < innerHeight * 1.5) return false;
    const sections = [...e.querySelectorAll('section,article,[role=region]')];
    if (sections.length < 2) return false;
    return sections.some(section => {
      const r = section.getBoundingClientRect();
      const x = (Math.max(0,r.left)+Math.min(innerWidth,r.right))/2;
      const y = (Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
      return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight
        && section.contains(document.elementFromPoint(x,y))
        && section.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
        && section.innerText.trim().length > 0;
    });
  };
  const covers = [...hits].filter(([e,count])=>count>=20&&!exposed.some(control=>e.contains(control))&&!narrativeCarrier(e));
  const cover = covers.length;
  const painted=[...document.querySelectorAll('body *')].filter(e=>{
    const s=getComputedStyle(e), r=e.getBoundingClientRect();
    const layer = fixedScene ? ['fixed', 'absolute'].includes(s.position) : s.position === 'fixed' && Number(s.zIndex) > 0;
    if (!layer || s.pointerEvents !== 'none' || !e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
    const intersection=Math.max(0,Math.min(innerWidth,r.right)-Math.max(0,r.left))*Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top));
    const color=s.backgroundColor.match(/^rgba?\(([^)]+)\)/)?.[1].split(',').map(Number);
    const alpha=color?.length===4?color[3]:color?.length===3?1:0;
    const paint = fixedScene && (s.backgroundImage !== 'none' || e.matches('img,video,canvas,svg')) ? 1 : alpha;
    return intersection>=area*.8&&paint*Number(s.opacity)>=.6&&!exposed.some(control=>e.contains(control));
  });
  const paintedCover = painted.length;
  const paintTransition=document.getAnimations().filter(animation=>{
    const e=animation.effect?.target;
    if(!(e instanceof Element)||!['running','pending'].includes(animation.playState))return false;
    const timing=animation.effect.getComputedTiming(), r=e.getBoundingClientRect(), s=getComputedStyle(e);
    const intersection=Math.max(0,Math.min(innerWidth,r.right)-Math.max(0,r.left))*Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top));
    if(!Number.isFinite(timing.endTime)||intersection<area*.65||!['absolute','fixed'].includes(s.position)||s.pointerEvents!=='none')return false;
    return animation.effect.getKeyframes().some(frame=>['opacity','visibility','clipPath','backgroundColor'].some(key=>key in frame));
  }).length;
  const frame = {blockingModal,paintedCover,paintTransition,clock:performance.now(),timeOrigin:performance.timeOrigin,viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY],ready:document.readyState,cover,exposed:exposed.length,height:(document.scrollingElement??document.documentElement).scrollHeight};
  if (fixedScene && cover === 1) {
    const [[stage]] = covers;
    const box = el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    };
    frame.stage = {
      box: box(stage), tag: stage.localName,
      centered: stage.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)),
      desktop: matchMedia('(pointer:fine) and (hover:hover)').matches && navigator.maxTouchPoints === 0,
      scale: visualViewport.scale,
      landmarks: exposed.filter(el => !el.matches('main,[role=main]'))
        .map(el => [el.localName, box(el), (el.innerText || el.ariaLabel || '').slice(0, 512)]),
    };
    if (paintedCover === 1 && frame.stage.centered && frame.stage.landmarks.length) {
      const [layer] = painted;
      const style = getComputedStyle(layer);
      const url = style.backgroundImage.match(/^url\("(blob:[^"]+)"\)$/)?.[1];
      const size = style.backgroundSize;
      if (url && location.origin !== 'null' && new URL(url).origin === location.origin && style.position === 'absolute' &&
          style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundRepeat === 'repeat' &&
          (size === 'auto' || /^\d+(?:\.\d+)?px$/.test(size)) && unscaled(layer) &&
          style.boxShadow === 'none' && style.borderImageSource === 'none' &&
          ['Top','Right','Bottom','Left'].every(side => style[`border${side}Width`] === '0px') &&
          layer.matches('div,span,i,b,em,strong') && !layer.shadowRoot && !layer.childNodes.length &&
          ['::before','::after'].every(pseudo => getComputedStyle(layer, pseudo).content === 'none')) {
        if (verifiedTile?.url === url && verifiedTile.size === size) frame.paintedCover = 0;
        else if (!verifiedTile) return sparseTile(url, size).then(ok => ok ? entryGeometry(true, { url, size }) : frame);
      }
    }
  }
  return frame;

  function unscaled(layer) {
    for (let el = layer; el; el = el.parentElement) {
      const css = getComputedStyle(el);
      if (css.scale !== 'none' || css.rotate !== 'none' || css.zoom !== '1' ||
          css.filter !== 'none' || css.backdropFilter !== 'none' || css.perspective !== 'none') return false;
      if (css.transform === 'none') continue;
      const matrix = new DOMMatrixReadOnly(css.transform);
      if (!matrix.is2D || matrix.a !== 1 || matrix.d !== 1 || matrix.b || matrix.c) return false;
    }
    return true;
  }

  async function sparseTile(url, size) {
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const { naturalWidth: width, naturalHeight: height } = image;
      if (!width || !height || width > 4096 || height > 4096 || width * height > area * 4) return false;
      const scale = size === 'auto' ? 1 : parseFloat(size) / width;
      if (scale < .5 || scale > 2) return false;
      const ctx = new OffscreenCanvas(width, height).getContext('2d');
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, width, height);
      let painted = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]) painted++;
      return painted <= width * height * .001;
    } catch {
      return false;
    }
  }
}

export function visualDelta(a,b) {
  if(!a||a.width!==b.width||a.height!==b.height)return 1;
  let changed=0,total=0;
  for(let y=4;y<b.height;y+=12)for(let x=4;x<b.width;x+=12){
    const i=(y*b.width+x)*4;
    changed+=Math.abs(a.data[i]-b.data[i])+Math.abs(a.data[i+1]-b.data[i+1])+Math.abs(a.data[i+2]-b.data[i+2])>90;
    total++;
  }
  return changed/total;
}

export const covered = frame => frame.blockingModal === true || frame.cover > 0 || frame.paintedCover > 0;

export function privateOpeningPair(entry) {
  const { identity, samples, recovery } = entry;
  if (entry.status !== 'unresolved' || entry.selected !== null || entry.sawCover !== true ||
      recovery?.termination !== 'exhausted' || recovery.rejectedFrame || !Array.isArray(samples) ||
      !Array.isArray(recovery.attempts) || recovery.attempts.length !== recovery.maxAttempts) return null;
  let offset = 0;
  for (const window of recovery.attempts) {
    if (window.status !== 'unresolved' || window.selected !== null || window.firstSample !== offset ||
        !Number.isInteger(window.sampleCount) || window.sampleCount < 0) return null;
    offset += window.sampleCount;
  }
  if (offset !== samples.length || recovery.attempts.at(-1)?.sampleCount < 2) return null;

  const pair = samples.slice(-2);
  const delta = pair[1].delta;
  if (!Number.isFinite(delta) || delta < 0 || delta >= .15) return null;
  let clock = 0;
  for (const [index, sample] of pair.entries()) {
    if (sample.id !== samples.length - 2 + index || sample.comparable !== true ||
        sample.phase !== 'loading-candidate') return null;
    if (index && sample.before.clock <= clock) return null;
    for (const frame of [sample.before, sample.after]) {
      if (frame.url !== identity.openingUrl || frame.timeOrigin !== identity.timeOrigin ||
          !Number.isFinite(frame.clock) || frame.clock < clock ||
          !Array.isArray(frame.viewport) || frame.viewport.length !== 2 ||
          !frame.viewport.every((n, i) => n === identity.viewport[i]) ||
          !Array.isArray(frame.scroll) || frame.scroll.length !== 2 || !frame.scroll.every(n => n === 0) ||
          !['interactive', 'complete'].includes(frame.ready) || frame.paintTransition !== 0 ||
          frame.blockingModal !== false || frame.paintedCover !== 0 || !Number.isInteger(frame.cover) || frame.cover < 1 ||
          !Number.isInteger(frame.exposed) || frame.exposed < 1) return null;
      clock = frame.clock;
    }
  }
  return pair;
}

export const openingClock = {
  now: () => performance.now(),
  wait: (page, ms) => page.waitForTimeout(ms),
};

export async function observeEntry(page, {save=async()=>{}, maxMs=18000, intervalMs=300, samples=[], compatible=()=>true}={}) {
  const start=openingClock.now();
  let previous, stable=0, sawCover=false;
  while(openingClock.now()-start<maxMs){
    const before=await page.evaluate(entryGeometry);
    if (!compatible(before)) return {status:'incompatible',sawCover,samples,selected:null};
    const png=await page.screenshot({timeout:2500});
    const after=await page.evaluate(entryGeometry);
    if (!compatible(after)) return {status:'incompatible',sawCover,samples,selected:null};
    const pixel=PNG.sync.read(png), delta=visualDelta(previous,pixel);
    const comparable=JSON.stringify(before.viewport)===JSON.stringify(after.viewport)&&JSON.stringify(before.scroll)===JSON.stringify(after.scroll);
    const blocked=covered(before)||covered(after);
    const transitioning=before.paintTransition>0||after.paintTransition>0;
    sawCover ||= blocked;
    stable= !blocked&&!transitioning&&comparable&&after.ready!=='loading'&&delta<.15 ? stable+1 : 0;
    const phase=blocked&&!transitioning?'loading-candidate':stable>=2?'content-candidate':'entry-transition-candidate';
    const sample={id:samples.length,phase,before,after,delta,comparable};
    samples.push(sample);
    await save(sample,png);
    if(stable>=2)return {status:'available-candidate',sawCover,samples,selected:sample.id};
    previous=pixel;
    await openingClock.wait(page, intervalMs);
  }
  return {status:'unresolved',sawCover,samples,selected:null};
}

export async function observeProfileOpening(page, { compatible, maxAttempts = 1, save }) {
  const samples = [], attempts = [];
  let sawCover = false;
  while (true) {
    const firstSample = samples.length;
    const maxMs = attempts.length ? 6000 : 18000;
    let entry;
    try {
      entry = await observeEntry(page, { save, maxMs, samples, compatible });
    } catch (error) {
      entry = { status: 'failed', reason: error.message, selected: null,
        sawCover: samples.some(s => covered(s.before) || covered(s.after)) };
    }
    const { status, selected } = entry;
    sawCover ||= entry.sawCover === true;
    attempts.push({ status, maxMs, firstSample, sampleCount: samples.length - firstSample, selected });
    let termination = status;
    if (status === 'available-candidate') termination = attempts.length === 1 ? 'ready' : 'recovered';
    if (status === 'unresolved' && (sawCover || samples.some(s => s.before.paintTransition || s.after.paintTransition))) {
      if (attempts.length < maxAttempts) continue;
      termination = 'exhausted';
    }
    return { status, sawCover, samples, selected, ...(entry.reason && { reason: entry.reason }),
      recovery: { maxAttempts, attempts, termination } };
  }
}

export function classifyViewportRecovery(portrait, landscape, returned) {
  return portrait === 'unresolved' && landscape === 'available-candidate' && returned === 'unresolved'
    ? 'reversible-viewport-gate-candidate' : 'inconclusive';
}

export async function probeViewportRecovery(page, { save, initial }) {
  const original = page.viewportSize();
  if (!original || original.width >= original.height) return { status: 'inconclusive' };
  const alternate = { width: original.height, height: original.width };
  let landscape;
  try {
    await page.setViewportSize(alternate);
    landscape = await observeEntry(page, { save: (sample, png) => save('landscape', sample, png) });
  } finally {
    await page.setViewportSize(original);
  }
  const returned = await observeEntry(page, { save: (sample, png) => save('return', sample, png) });
  return { status: classifyViewportRecovery(initial.status, landscape.status, returned.status),
    original, alternate, landscape, returned, limitation: 'Viewport resize changes width and orientation together; the exact gate condition is unknown.' };
}
