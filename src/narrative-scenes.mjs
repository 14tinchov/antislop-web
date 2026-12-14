import { chromium } from 'playwright';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import pngjs from 'pngjs';
import { runVisualAgent } from './agent-runner.mjs';

export function sceneWindows(recording, limit = 24) {
  const regions = new Map();
  for (const sample of recording?.samples ?? []) {
    if (!Number.isFinite(sample.ms)) continue;
    for (const region of sample.regions ?? []) {
      if (!region.visible || !Number.isInteger(region.id)) continue;
      const times = regions.get(region.id) ?? [];
      times.push(sample.ms);
      regions.set(region.id, times);
    }
  }
  return [...regions].filter(([, times]) => times.length >= 2).slice(0, limit).map(([id, times]) => ({
    id, times: [...new Set(Array.from({length:5}, (_, i) => Math.round(times[0]+(times.at(-1)-times[0])*i/4)))],
  })).filter(w => w.times.length >= 2);
}

export function citedEffects(response, windows) {
  const parsed = JSON.parse(response.replace(/^```(?:json)?\s*|\s*```$/g,'').trim());
  if (!Array.isArray(parsed.effects)) throw Error('Missing effects');
  const safe = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 600 && !/https?:\/\/|file:\/\/|\/Users\/|\/home\//i.test(value);
  return parsed.effects.slice(0, 40).flatMap(e => {
    if (!e || typeof e !== 'object') return [];
    const window = windows.find(w => w.id === e.scene);
    const fields = ['role','initial','intermediate','final','requirement','verification','limitations'];
    if (!window || !fields.every(k => safe(e[k])) || !Array.isArray(e.frames) ||
      new Set(e.frames).size < 2 || !e.frames.every(i => Number.isInteger(i) && i >= 0 && i < window.times.length)) return [];
    return [{scene:e.scene, ...Object.fromEntries(fields.map(k=>[k,e[k]])), frames:[...new Set(e.frames)]}];
  });
}

export async function analyzeNarrativeScenes({recording,directory,model,run=runVisualAgent}) {
  const windows = sceneWindows(recording);
  if (!windows.length || recording.video !== 'desktop-narrative.webm') return {status:'unavailable',effects:[]};
  const scratch = await mkdtemp(join(tmpdir(),'narrative-scenes-'));
  let browser;
  const effects=[], failures=[];
  try {
    browser=await chromium.launch({channel:'chromium'});
    const context=await browser.newContext({viewport:{width:640,height:480},serviceWorkers:'block'});
    const url=pathToFileURL(resolve(directory,recording.video)).href;
    await context.setOffline(true);
    await context.route('**/*',r=>r.request().url()===url?r.continue():r.abort());
    await context.routeWebSocket('**/*',s=>s.close());
    const page=await context.newPage();
    await page.goto(url,{timeout:10000});
    const video=page.locator('video');
    await video.evaluate(async v=>{
      v.pause();v.controls=false;v.style.cssText='display:block;width:640px;height:auto;max-height:480px;margin:0';
      if(v.readyState<2)await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('video not ready')),5000);v.addEventListener('loadeddata',()=>{clearTimeout(t);resolve()},{once:true});});
    });
    for(let offset=0;offset<windows.length;offset+=3){
      const group=windows.slice(offset,offset+3), frames=[];
      try {
        for(const window of group){
          const row=[];
          for(const ms of window.times){
            await video.evaluate(async(v,ms)=>{
              const t=Math.min(ms/1000,Math.max(0,v.duration-.05));
              if(Math.abs(v.currentTime-t)<.015)return;
              await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('seek timeout')),4000);v.addEventListener('seeked',()=>{clearTimeout(timer);resolve()},{once:true});v.currentTime=t;});
            },ms);
            row.push(pngjs.PNG.sync.read(await video.screenshot({timeout:5000})));
          }
          frames.push(row);
        }
        const width=frames[0][0].width,height=frames[0][0].height;
        const sheet=new pngjs.PNG({width:width*5,height:height*frames.length});
        sheet.data.fill(255);
        frames.forEach((row,y)=>row.forEach((frame,x)=>pngjs.PNG.bitblt(frame,sheet,0,0,width,height,x*width,y*height)));
        const image=join(scratch,`group-${offset}.png`);
        await writeFile(image,pngjs.PNG.sync.write(sheet));
        const prompt=`Extract portable motion observations from chronological video frames, rows ${JSON.stringify(group)}. Each row starts at frame zero. Distinguish projected 3D viewpoint, persistent media, masks, text and autonomous playback; do not infer exact angles, causal mechanisms, controls or curves from visual correlation. Track the same subject across initial, intermediate and final states: relative visible area, independent layer displacement, occlusion direction and order, panel persistence, thumbnail-to-dominant continuity, and local letter illumination at stable text geometry. Distinguish movement within a medium from translation of its container. Describe the actual intermediate state and an observable verification criterion, not just an effect label. Exclude consent overlays, branding and source assets. Return JSON {effects:[{scene,role,initial,intermediate,final,requirement,verification,limitations,frames:[0,1]}]}. Each string must be at most 600 characters. Cite at least two distinct frame indices per effect. Describe original-design requirements, not source reproduction.`;
        const schemaPrompt = `${prompt}\nStrict JSON schema: scene MUST be an integer from [${group.map(w=>w.id).join(', ')}], never a row label or description. Use the actual scene ID, not its position in this sheet. Example: {"effects":[{"scene":${group[0].id},"role":"media","initial":"state A","intermediate":"state B","final":"state C","requirement":"portable relationship","verification":"observable check","limitations":"sampled only","frames":[0,2,4]}]}.`;
        const findings=citedEffects(await run({prompt:schemaPrompt,image,model,timeoutMs:240000}),group);
        effects.push(...findings);
        const missing=group.filter(w=>!findings.some(e=>e.scene===w.id)).map(w=>w.id);
        if(missing.length) failures.push(missing);
      } catch { failures.push(group.map(w=>w.id)); }
    }
  } catch { return {status:'unavailable',effects:[],reason:'Video decode failed'}; }
  finally { await browser?.close();await rm(scratch,{recursive:true,force:true}); }
  return {status:effects.length?(failures.length||!recording.coverage?.complete?'partial':'observed'):'unavailable',windows,effects,failures};
}

export function appendNarrativeScenes(prompt, report) {
  if (!report.effects.length) return prompt;
  const effects=report.effects.map(({frames,...effect})=>effect);
  return `${prompt}\n\n## Movimiento por escenas de video\nEvidencia ${report.status}; las ventanas son temporales, no progreso espacial ni prueba de interacción. Implementa por familias, conserva estados intermedios y verifica cada requisito. Distingue el eje del gesto del eje de desplazamiento visual por perfil; conserva el orden de capítulos y las capas de interfaz persistentes observadas. Prioriza composiciones intermedias reconocibles y su extensión relativa antes de añadir efectos. Mantén la identidad del mismo medio desde miniatura hasta expansión, con una etapa compacta y oclusión por capas cuando se observaron; no sustituyas cambio de cámara por traslación plana. Conserva la dirección y el orden de ocultación de capas, paneles independientes y cambios de iluminación local sin mover la geometría del texto cuando se observaron. Si el énfasis de medios es selectivo por panel, conserva su jerarquía y alternancia sin iluminar simultáneamente todos los vecinos. Separa desplazamiento del contenedor, cobertura y reproducción interna. No añadas animaciones genéricas como sustituto de una trayectoria. No copies identidad ni recursos.\n${JSON.stringify(effects)}`;
}
