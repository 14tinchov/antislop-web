import { sampleStationaryPaint } from './stationary-paint.mjs';
import { consentPanels, observeConsent } from './editorial-state.mjs';
import { centralPaint } from './painted-trajectory.mjs';
import { probeLateControls } from './late-detail-probe.mjs';
import { join } from 'node:path';
import pngjs from 'pngjs';
import { sampleCSSHints } from './animation-css-hints.mjs';
import { probePaintedInteraction } from './animation-painted-probe.mjs';
import { sceneTarget, stalledInput } from './scene-input.mjs';
import { finishOwnership } from './scene-ownership.mjs';
import { sceneSession, trackNavigation } from './scene-session.mjs';
import { journeyTiming } from './scroll-journey.mjs';
import { startMotionRecording } from './motion-recording.mjs';
import { observeEntry } from './entry-availability.mjs';
const { PNG } = pngjs;

export function sampleChoreography(surface, { panels = [], read } = {}) {
  const editorial = el => !panels.some(panel => panel.contains(el));
  const round = n => Math.round(n * 100) / 100;
  const root = document.scrollingElement ?? document.documentElement;
  const state = window.__antislopOrderedScroll ??= { ids: new WeakMap(), next: 0, root: null };
  state.root = surface ?? root;
  const classes = state.classes ??= new Map();
  const apertureCandidates = state.apertureCandidates ??= new WeakSet();
  const backgrounds = state.backgrounds ??= new WeakMap();
  const classIds = el => [...el.classList].slice(0, 20).map(name => { if (!classes.has(name)) classes.set(name, classes.size + 1); return classes.get(name); });
  const id = el => { if (!state.ids.has(el)) state.ids.set(el, ++state.next); return state.ids.get(el); };
  const bounds = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(round); };
  function clippedImage(img) {
    const crop = img.parentElement, scene = crop?.parentElement;
    if (!scene || !state.root.contains(scene)) return;
    const css = getComputedStyle(crop);
    if (![css.overflowX, css.overflowY].every(value => value === 'hidden' || value === 'clip')) return;
    const box = bounds(crop);
    const aperture = { box, parent: id(scene), opacity: Number(css.opacity) };
    if (scene.childElementCount > 128) return aperture;
    let background;
    for (const sibling of scene.children) {
      if (sibling === crop || sibling.localName !== 'div' || !editorial(sibling) || sibling.textContent.trim()) continue;
      const [x, y, w, h] = bounds(sibling);
      const bound = backgrounds.get(crop) === sibling;
      if (w <= 0 || h <= 0) continue;
      if (!bound && (w <= innerWidth * .2 || h <= innerHeight * .12 || x + w <= box[0] || y + h <= box[1] ||
          x >= box[0] + box[2] || y >= box[1] + box[3])) continue;
      const style = getComputedStyle(sibling);
      const z = (Number(style.zIndex) || 0) - (Number(css.zIndex) || 0);
      if (style.visibility === 'hidden' || (!bound && Number(style.opacity) <= .01) || z > 0 ||
          (!z && !(sibling.compareDocumentPosition(crop) & Node.DOCUMENT_POSITION_FOLLOWING))) continue;
      if (background) return aperture;
      background = sibling;
    }
    if (!background) return;
    backgrounds.set(crop, background);
    return { ...aperture, background: { id: id(background), box: bounds(background), opacity: Number(getComputedStyle(background).opacity) } };
  }
  const rows = [], detailRows = [], supplementalRows = [];
  const stageFacts = new Map();
  const supplementalLimit = 160; let supplementalCapped = false;
  const safe = value => String(value ?? '').replace(/url\([^)]*\)/gi, '[resource]').slice(0, 240);
  const animations = document.getAnimations().filter(a => editorial(a.effect?.target)).slice(0, 250).map(a => ({
    target: a.effect?.target instanceof Element ? id(a.effect.target) : null,
    timeline: a.timeline?.constructor?.name ?? null,
    time: typeof a.currentTime === 'number' ? round(a.currentTime) : String(a.currentTime),
    progress: a.effect?.getComputedTiming()?.progress ?? null,
    state: a.playState,
    properties: [...new Set((a.effect?.getKeyframes?.() ?? []).flatMap(k => Object.keys(k)))].filter(k => !['offset','computedOffset','easing','composite'].includes(k)).map(k => k.startsWith('--') ? 'custom-property' : k)
  }));
  const runtimeHints = { three: !!window.THREE, gsap: !!window.gsap, scrollTrigger: !!window.ScrollTrigger, lenis: !!window.Lenis };
  let inspected = 0, truncated = false;
  for (const el of document.querySelectorAll('body *')) {
    if (!editorial(el)) continue;
    if (++inspected > 12000) { supplementalCapped = true; break; }
    const b = bounds(el);
    const vector = el instanceof SVGGeometryElement;
    if ((!vector && (b[2] <= 0 || b[3] <= 0)) || b[0] > innerWidth || b[0] + b[2] < 0 || b[1] > innerHeight * 1.3 || b[1] + b[3] < -innerHeight * .3) continue;
    const css = getComputedStyle(el);
    if (css.visibility === 'hidden' || css.display === 'none') continue;
    // Separate fine-detail inventory: preserve anonymous roles, not source text or selectors.
    const borderWidths=['Top','Right','Bottom','Left'].map(side=>parseFloat(css['border'+side+'Width'])||0);
    const borderStyles=['Top','Right','Bottom','Left'].map(side=>css['border'+side+'Style']);
    const small=b[2]<=innerWidth*.22&&b[3]<=innerHeight*.18;
    const rule=Math.min(b[2],b[3])<=4&&Math.max(b[2],b[3])>=12;
    const pseudo=['::before','::after'].map(type=>{const p=getComputedStyle(el,type);return {type,painted:p.content!=='none'&&p.content!=='normal',width:p.width,height:p.height,border:p.borderTopStyle,background:p.backgroundColor};}).filter(p=>p.painted);
    if(detailRows.length<1000&&(vector||small||rule||borderWidths.some(w=>w>0)||pseudo.length)){
      const stroke=parseFloat(css.strokeWidth);
      let projectedStroke=null;
      if(vector&&css.stroke!=='none'&&Number.isFinite(stroke)){
        const m=el.getScreenCTM();
        projectedStroke=css.vectorEffect==='non-scaling-stroke'?stroke:m?stroke*Math.sqrt(Math.abs(m.a*m.d-m.b*m.c)):null;
      }
      detailRows.push({id:id(el),parent:id(el.parentElement||el),tag:el.localName.includes('-')?'custom-element':el.localName,box:b,role:rule?'rule':vector?'vector':small?'small':'edge',borderWidths,borderStyles,borderRadius:css.borderRadius,background:css.backgroundColor,opacity:Number(css.opacity),fontSize:parseFloat(css.fontSize),
        // Anonymous, bounded optical facts. Never preserve URL-bearing background layers.
        ...(() => {
          const hasDirectText=[...el.childNodes].some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim());
          const gradientKinds=[...new Set((css.backgroundImage.match(/(?:repeating-)?(?:linear|radial|conic)-gradient(?=\()/g)??[]))];
          const backgroundImage=gradientKinds.length?gradientKinds.map(kind=>kind+'()').join(', '):css.backgroundImage==='none'?'none':'other-paint';
          const gradientRecipe=gradientKinds.length&&/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/.test(css.backgroundImage)&&!/(?:url|image-set|image|element|paint|var)\s*\(/i.test(css.backgroundImage)&&!/[<>"'\\]/.test(css.backgroundImage)&&css.backgroundImage.length<=240?css.backgroundImage:undefined;
          const zIndex=/^-?\d+$/.test(css.zIndex)?Number(css.zIndex):null;
          const shadow=css.boxShadow==='none'?'none':css.boxShadow.length<=240&&/^[\w\s.,()+%\-]+$/.test(css.boxShadow)?css.boxShadow:'unverified';
          return {hasDirectText, ...(hasDirectText&&{letterSpacing:css.letterSpacing,lineHeight:css.lineHeight,fontWeight:css.fontWeight,fontStyle:css.fontStyle}),
            backgroundImage, ...(gradientRecipe&&{gradientRecipe}), boxShadow:shadow, position:css.position,
            ...(Number.isSafeInteger(zIndex)&&{zIndex}), borderColors:['Top','Right','Bottom','Left'].map(side=>css['border'+side+'Color'])};
        })(),stroke:css.stroke==='none'?'none':'painted',strokeWidth:Number.isFinite(stroke)?stroke:null,projectedStroke:projectedStroke===null?null:round(projectedStroke),dash:css.strokeDasharray,dashOffset:css.strokeDashoffset,cap:css.strokeLinecap,join:css.strokeLinejoin,markerStart:css.markerStart!=='none',markerMid:css.markerMid!=='none',markerEnd:css.markerEnd!=='none',pseudo});
    }
    if(!vector&&(b[2]<2||b[3]<2))continue;
    const directText = [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    const control=el.matches('a[href],button,[role="button"],[role="link"]');
    const paintedRole=el.getAttribute('data-motion-role')==='interactive-sphere';
    const media=paintedRole || /^(IMG|VIDEO|CANVAS|SVG|PICTURE)$/i.test(el.tagName) || css.backgroundImage !== 'none';
    const substantiveMedia=media&&b[2]*b[3]>=innerWidth*innerHeight*.02;
    // Stage-local roles and CSS requests, not source text or rendered font identity.
    if ((directText||control||substantiveMedia)&&b[1]<innerHeight&&b[1]+b[3]>0&&b[0]<innerWidth&&b[0]+b[2]>0&&Number(css.opacity)>.01) {
      const region=el.closest('section,article,footer,[role="region"],[role="contentinfo"]');
      if(region){
        const key=id(region),facts=stageFacts.get(key)??{typography:[],actions:[],media:[]};
        if(stageFacts.size<80||stageFacts.has(key)){
          stageFacts.set(key,facts);
          const role=control?'control':el.closest('h1,h2,h3,h4,h5,h6,[role="heading"]')?'heading':'body';
          if(directText&&facts.typography.length<12){
            const family=safe(css.fontFamily);
            const style={role,...(!/[<>\\]|https?:|file:|\[resource\]/i.test(family)&&{family}),sizePx:round(parseFloat(css.fontSize)||0),
              weight:css.fontWeight,lineHeight:css.lineHeight,tracking:css.letterSpacing,align:css.textAlign,color:safe(css.color)};
            if(!facts.typography.some(t=>JSON.stringify(t)===JSON.stringify(style)))facts.typography.push(style);
          }
          if(control&&facts.actions.length<8)facts.actions.push({role:el.matches('button,[role="button"]')?'button':'link',box:b});
          if(substantiveMedia&&facts.media.length<12){
            const kind=/^(img|video|canvas|svg|picture)$/.test(el.localName)?el.localName:'layer';
            facts.media.push({node:id(el),kind,box:b});
          }
        }
      }
    }
    const large = b[2] > innerWidth * .2 && b[3] > innerHeight * .12;
    const primary = vector || directText || media || css.animationName !== 'none' || css.rotate !== 'none' || large && (css.transform !== 'none' || css.translate !== 'none' || css.scale !== 'none' || css.position === 'sticky' || css.position === 'fixed');
    // Untransformed clipping containers can animate independently of their media children.
    // Keep a previously seen aperture eligible when it reaches the unclipped state.
    if (css.clipPath !== 'none' || css.maskImage !== 'none') apertureCandidates.add(el);
    const temporalCandidate = apertureCandidates.has(el) || css.position === 'fixed' || css.position === 'sticky' || css.transform !== 'none' || css.translate !== 'none' || css.scale !== 'none' || animations.some(a=>a.target===id(el));
    const kind = directText ? 'text' : media ? 'media' : 'layer';
    // Ignore ordinary small visual text, retain glyph spans of one large statement.
    const ordinarySmallText = kind === 'text' && parseFloat(css.fontSize) < 20 && css.rotate === 'none' && css.animationName === 'none' && !animations.some(a => a.target === id(el));
    const primaryEligible = primary && !ordinarySmallText;
    const supplemental = !primaryEligible && temporalCandidate;
    if (!primaryEligible && !supplemental) continue;
    if (primaryEligible && rows.length >= 1200) { truncated = true; continue; }
    if (supplemental && supplementalRows.length >= supplementalLimit) { supplementalCapped = true; continue; }
    const effectiveColor = css.webkitTextFillColor || css.color;
    let ancestor = el.parentElement, group = id(el.parentElement || el);
    // Cluster split letters by a nearby common container, without using source selectors.
    for (let depth = 0; ancestor && depth < 3; depth++, ancestor = ancestor.parentElement) {
      if (ancestor === state.root || ancestor === document.body) break;
      const br = ancestor.getBoundingClientRect();
      if (br.width > b[2] * 1.5 && br.height < innerHeight * 1.25) group = id(ancestor);
    }
    (supplemental ? supplementalRows : rows).push({ id: id(el), parent: id(el.parentElement || el), group, kind, tag: el.localName.includes('-') ? 'custom-element' : el.localName, classes: classIds(el), paintedRole, box: b,
      ...(el.localName === 'img' && { crop: clippedImage(el) }),
      rotate: css.rotate, origin: css.transformOrigin, perspective: css.perspective,
      dash: css.strokeDasharray, dashOffset: css.strokeDashoffset, strokeOpacity: css.strokeOpacity,
      backgroundPosition: css.backgroundPosition,
      mask: safe(css.maskImage), maskPosition: css.maskPosition, maskSize: css.maskSize,
      filter: safe(css.filter), animationTimeline: css.animationTimeline === 'auto' ? 'auto' : css.animationTimeline === 'none' ? 'none' : 'declared', cssAnimation: css.animationName !== 'none', transitionProperty: safe(css.transitionProperty).replace(/--[\w-]+/g,'custom-property'),
      pathLengthAttribute: vector && el.hasAttribute('pathLength') ? Number(el.getAttribute('pathLength')) : null,
      pathLength: vector ? (() => { try { return round(el.getTotalLength()); } catch { return null; } })() : null, color: effectiveColor, opacity: Number(css.opacity), transform: css.transform, translate: css.translate, scale: css.scale, position: css.position, fontSize: round(parseFloat(css.fontSize) || 0), clip: safe(css.clipPath), backgroundSize: css.backgroundSize });
  }
  const regions = [...document.querySelectorAll('main,section,article,footer,[role="region"],[role="contentinfo"]')].filter(editorial).slice(0, 80)
    .map(el => ({ id: id(el), tag: el.localName, box: bounds(el), hasHeading: !!el.querySelector('h1,h2,h3,h4,[role="heading"]'),
      textLength: Math.min(10000, el.innerText?.trim().length ?? 0), artCount: Math.min(100, el.querySelectorAll('img,svg,canvas,video').length),
      ...(stageFacts.get(id(el))??{}) }))
    .filter(row => row.box[2] > 0 && row.box[3] > 0);
  return { observation: read?.(), regions, truncated, y: round(state.root.scrollTop), max: round(state.root.scrollHeight - state.root.clientHeight), documentY: round(scrollY), viewport: [innerWidth,innerHeight], layoutViewport:[document.documentElement.clientWidth,document.documentElement.clientHeight], visualViewport:window.visualViewport?[visualViewport.width,visualViewport.height,visualViewport.scale]:null, scrollWidth:document.documentElement.scrollWidth, root: state.root === root ? 'document' : 'nested', clock: round(performance.now()), animations, runtimeHints, rows: [...rows, ...supplementalRows], detailRows, supplementalMotion: {count:supplementalRows.length, limit:supplementalLimit, capped:supplementalCapped} };
}

// Peripheral color fields are a heuristic, not an exact semantic palette.
export function surfacePalette(png) {
  const bins = new Map(); let count = 0;
  for (let y = 4; y < png.height; y += 8) for (let x = 4; x < png.width; x += 8) {
    if (x >= png.width * .1 && x <= png.width * .9) continue;
    const i = (y * png.width + x) * 4;
    if (png.data[i+3] < 230) continue;
    const color = [png.data[i], png.data[i+1], png.data[i+2]];
    const key = color.map(v => Math.floor(v / 24)).join(',');
    const bin = bins.get(key) ?? { count: 0, sum: [0,0,0] };
    bin.count++; count++; color.forEach((v,j) => { bin.sum[j] += v; }); bins.set(key,bin);
  }
  return [...bins.values()].sort((a,b) => b.count-a.count).slice(0,3).map(b => ({
    rgb:b.sum.map(v => Math.round(v/b.count)), share:Math.round(b.count/count*1000)/1000,
  }));
}

// Detect newly overlapping large text groups to sample a narrow reveal interval.
function apparentPaintGroups(frame) {
  const groups = new Map();
  for (const r of frame.rows) if (r.kind === 'text' && r.fontSize >= 28) {
    const rows = groups.get(r.group) ?? []; rows.push(r); groups.set(r.group, rows);
  }
  const result = [];
  for (const [id, base] of groups) {
    if (base.length < 12) continue;
    const boxes = new Set(base.map(r => r.box.map(Math.round).join(',')));
    for (const [other, overlay] of groups) {
      if (id === other || overlay.length < 2 || base[0].color === overlay[0].color) continue;
      const overlap = overlay.filter(r => boxes.has(r.box.map(Math.round).join(','))).length;
      if (overlap >= 2 && overlap / overlay.length >= .6) result.push([id,other].sort((a,b) => a-b).join('/'));
    }
  }
  return [...new Set(result)];
}

function paintedTarget(frame, [width, height]) {
  return frame.rows.find(({tag, paintedRole, box: [, y, w, h]}) =>
    (tag === 'canvas' || paintedRole) && w >= width * .35 && h >= height * .25 &&
    y >= -height * .2 && y + h <= height * 1.2);
}

export async function captureOrderedScroll(context, target, out, profile, { settleMs = 2900, screenshotTimeoutMs = 8000, maxGestures = 64, gestureWaitMs = journeyTiming.gestureMs, recordMotion = false, bindRoot } = {}) {
  const page = await context.newPage();
  const recording = recordMotion ? startMotionRecording(page, out, profile) : null;
  const frames = [];
  const paintedInteractions = [];
  let surface, expectedViewport, cssHints, lateInteractionReplay, consent;
  let termination = 'limit';
  let cdp, failure, motionVideo, inputMethod, navigated;
  try {
    const response = await page.goto(target.href, { waitUntil:'domcontentloaded', timeout:25000 });
    if (response && !response.ok()) throw Error(`HTTP ${response.status()}`);
    navigated = trackNavigation(page);
    await page.waitForTimeout(settleMs);
    if ((await observeEntry(page)).status !== 'available-candidate') throw Error('Entry availability unresolved');
    consent = await observeConsent(page, async label => {
      const name = `${profile}-ordered-${label}.png`;
      await page.screenshot({ path: join(out, name), timeout: screenshotTimeoutMs });
      return name;
    }).catch(() => ({status:'changed-or-inconclusive'}));
    const { width, height } = page.viewportSize();
    expectedViewport = [width,height];
    cssHints = await page.evaluate(sampleCSSHints);
    cdp = profile === 'mobile' ? await context.newCDPSession(page) : null;
    surface = await sceneTarget(page, Math.round(width / 2), height / 2, bindRoot);
    const session = sceneSession(page, surface, { cdp, navigated, touch: !!cdp, onInput(delta) {
      inputMethod = cdp ? 'touch' : 'wheel';
      recording?.event('input',{delta,method:inputMethod});
    } });
    const panels = await page.evaluateHandle(consentPanels);
    const sample = async (phase, input, screenshot = false) => {
      if (navigated()) throw Error('URL changed during ordered scroll');
      const { observation, ...data } = await surface.root.evaluate(sampleChoreography, { panels, read: surface.read });
      surface.ownership.observations.push(observation);
      session.observe(observation);
      if (phase === 'opening' && !surface.ownership.reason) await recording?.bind(surface, session);
      const frame = { id:frames.length, phase, input, ...data, horizontalOverflow:Math.max(0,data.scrollWidth-width) };
      if (screenshot) {
        const name = `${profile}-ordered-scroll-${String(frame.id).padStart(3,'0')}.png`;
        const bytes = await page.screenshot({ path:join(out,name), timeout:screenshotTimeoutMs });
        frame.image = name;
        const png = PNG.sync.read(bytes);
        frame.surfacePalette = surfacePalette(png);
        frame.centralPaint = centralPaint(png);
        const after = await surface.root.evaluate(sampleChoreography, { panels, read: surface.read });
        session.observe(after.observation);
        frame.afterY = after.y; frame.afterClock = after.clock;
      }
      frames.push(frame); recording?.event('ordered-sample',{frame:frame.id,phase,y:frame.y,max:frame.max}); return frame;
    };
    const gesture = async (delta, retry = false) => {
      const action = await session.dispatch(delta, retry);
      if (action !== 'sent') { termination = action; return false; }
      await page.waitForTimeout(gestureWaitMs);
      if (cdp) {
        const pending = await session.preflight();
        if (pending.action === 'stalled') { termination = pending.action; return false; }
      }
      return true;
    };
    const settle = async () => {
      recording?.event('settle-start');
      let last = null, stable = 0;
      for (let n=0;n<16;n++) {
        const row = await surface.read.evaluate(read => read());
        if (session.observe(row) === 'stalled') return false;
        const y = row.y;
        stable=last!==null && Math.abs(y-last)<1?stable+1:0;last=y;
        if(stable>=journeyTiming.stableSamples)return true;
        await page.waitForTimeout(journeyTiming.settleMs);
      }
      return false;
    };
    let current = await sample('opening',0,true), stalls = 0;
    const paintProbes = new Set();
    for (let i=0;i<maxGestures;i++) {
      const previous = current;
      const delta = Math.round(height * (i < 5 ? .10 : cdp ? .20 : .30));
      if (!await gesture(delta, stalls > 0 && current.y < current.max - 4)) break;
      current = await sample('forward',delta,i<5||i%3===0);
      if (current.root !== previous.root) { termination='root-changed'; break; }
      const { action } = await session.preflight();
      if (action !== 'advance') { termination = action; break; }
      stalls = Math.abs(current.y-previous.y)<2 ? stalls+1 : 0;
      if (stalls>=2) { termination='stalled'; break; }
      if (!recordMotion && !paintedInteractions.length) {
        const candidate=paintedTarget(current,expectedViewport);
        if(candidate){
          await settle();
          const result=await probePaintedInteraction(page,cdp,candidate.id,profile,out,expectedViewport);
          paintedInteractions.push({...result,atFrame:current.id,provenance:'inline'});
          current=await sample('return',0,true);
        }
      }
      const newPaint = apparentPaintGroups(current).find(key => !paintProbes.has(key));
      const targeted = newPaint && paintProbes.size < 6;
      if (targeted) paintProbes.add(newPaint);
      if ((targeted || i%5===4) && current.y>height*.3 && current.y<current.max-height*.2) {
        const stable=await settle(); const settled=await sample('settled',0,true); settled.stability=stable;
        recording?.event('hold-start',{durationMs:journeyTiming.holdMs});
        await page.waitForTimeout(journeyTiming.holdMs); current=await sample('hold',0,true);
        const back=-Math.round(targeted ? Math.max(height*.08,delta*.5) : height*.12);
        if (!await gesture(back)) break;
        await sample('reverse',back,true);
        if (!await gesture(-back)) break;
        current=await sample('return',-back);
      }
    }
    await sample('end',0,true);
    // Separate replay after the original temporal trace; only local fixture captures.
    if(!recordMotion && target.protocol==='file:') lateInteractionReplay=await probeLateControls(page,frames,profile,{panels});
  } catch (error) {
    failure=String(error.message).split('\n')[0]; termination='error';
  } finally {
    motionVideo = await recording?.stop(termination);
    if (navigated?.()) { failure = 'Navigation changed during ordered scroll'; termination = 'error'; }
    if (motionVideo?.status === 'captured' && (termination !== 'bottom' || surface.ownership.reason))
      motionVideo.status = 'partial';
    if (!failure && termination === 'bottom' && !surface.ownership.reason && !paintedInteractions.length) {
      for (const frame of frames) {
        const candidate = paintedTarget(frame, expectedViewport);
        if (!candidate) continue;
        const replay = { root: surface.root, y: frame.y, max: frame.max, box: candidate.box };
        const result = await probePaintedInteraction(page, cdp, candidate.id, profile, out, expectedViewport, replay);
        if (navigated()) {
          paintedInteractions.push({ status: 'unavailable', reason: 'navigation during painted replay', atFrame: frame.id });
          break;
        }
        paintedInteractions.push({ ...result, atFrame: frame.id, provenance: recording ? 'post-recording' : 'post-traversal' });
        break;
      }
    }
    await cdp?.detach().catch(()=>{}); await page.close().catch(()=>{});
  }
  if(failure)return { status:frames.length?'partial':'unavailable',termination,inputMethod,reason:failure,expectedViewport,cssHints,consent,paintedInteractions,frames,...(motionVideo&&{motionVideo}),...(lateInteractionReplay&&{lateInteractionReplay}) };
  const stationaryPaint=await sampleStationaryPaint(frames,out,profile);
  const viewportDrift=frames.some(f=>f.horizontalOverflow>1||f.viewport.some((v,i)=>Math.abs(v-expectedViewport[i])>1));
  const { targetSelection } = surface;
  const ownership = finishOwnership({ ownership:surface.ownership, frames, targetSelection, inputMethod, expectedViewport, viewportDrift });
  const supported = ownership.verdict === 'supported';
  return { ownership, status:supported&&termination==='bottom'&&!viewportDrift?'captured':'partial', termination, ...(!supported&&{reason:termination==='stalled'?stalledInput:ownership.reason}), targetSelection, inputMethod, expectedViewport, viewportDrift, cssHints, consent, paintedInteractions, frames, stationaryPaint, ...(motionVideo&&{motionVideo}), ...(lateInteractionReplay&&{lateInteractionReplay}) };
}
