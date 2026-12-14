import { writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const frameLimit = 240;
const telemetryLimit = 1800;
const intervalMs = 300;

// Same page and same input as the ordered screenshot/geometry capture. The
// WebM is private; bounded screencast PNGs are the model-compatible samples.
export async function startMotionRecording(context, page, directory, profile) {
  const start = performance.now(), frames = [], telemetry = [], events = [];
  const pending = new Set();
  const video = page.video();
  let cdp, timer, busy = false, stopping = false, lastFrame = -Infinity, capped = false, sampleError = false;
  const elapsed = () => Math.round(performance.now() - start);
  const event = (kind, facts = {}) => {
    if (events.length < 1000) events.push({ timeMs: elapsed(), kind, ...facts });
  };
  async function sample() {
    if (busy || stopping) return;
    if (telemetry.length >= telemetryLimit) { capped = true; return; }
    busy = true;
    try {
      const data = await page.evaluate(() => {
        const doc = document.scrollingElement;
        let root = window.__antislopOrderedScroll?.root;
        if (!root?.isConnected) {
          root = doc;
          for (let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); el && el !== doc; el = el.parentElement) {
            if (/^(auto|scroll)$/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + innerHeight * .25) {
              root = el; break;
            }
          }
        }
        return { pageClock: Math.round(performance.now()), y: root?.scrollTop ?? 0,
          max: Math.max(0,(root?.scrollHeight ?? 0)-(root?.clientHeight ?? 0)), root: root === doc ? 'document' : 'nested',
          viewport: [innerWidth, innerHeight] };
      });
      telemetry.push({timeMs:elapsed(),...data});
    } catch { /* navigation may interrupt a sample */ }
    finally { busy = false; }
  }
  try {
    cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', message => {
      const timeMs = elapsed();
      void cdp.send('Page.screencastFrameAck', {sessionId:message.sessionId}).catch(()=>{});
      if (stopping || timeMs-lastFrame < intervalMs) return;
      if (frames.length >= frameLimit) { capped=true; return; }
      lastFrame=timeMs;
      const id=frames.length, image=profile+'-motion-frame-'+String(id).padStart(3,'0')+'.png';
      frames.push({id,timeMs,image});
      const task=writeFile(join(directory,image),Buffer.from(message.data,'base64'),{mode:0o600})
        .catch(()=>{sampleError=true;frames[id].unavailable=true;}).finally(()=>pending.delete(task));
      pending.add(task);
    });
    await cdp.send('Page.startScreencast',{format:'png',maxWidth:640,maxHeight:844,everyNthFrame:1});
  } catch { sampleError=true; }
  timer=setInterval(()=>void sample(),100);
  return {
    event,
    async stop() {
      stopping=true;clearInterval(timer);
      await cdp?.send('Page.stopScreencast').catch(()=>{});
      await Promise.allSettled([...pending]);
      await cdp?.detach().catch(()=>{});
      return elapsed();
    },
    async finish(durationMs) {
      const filename=profile+'-motion.webm';
      let saved=false;
      try {
        if(video){await video.saveAs(join(directory,filename));await video.delete().catch(()=>{});saved=(await stat(join(directory,filename))).size>0;}
      }catch{/* capture remains useful without video */}
      const available=frames.filter(f=>!f.unavailable);
      const status=saved&&available.length>=2&&telemetry.length>=2&&!capped&&!sampleError?'captured':saved||available.length?'partial':'unavailable';
      return {version:1,status,...(saved&&{video:filename}),durationMs,frames:available,telemetry,events,
        sampleIntervalMs:intervalMs,frameLimit,capped,clock:'monotonic elapsed from recording setup; video PTS and input are approximately aligned, not frame-exact',
        limitations:'Screencast frames can be sparse when paint is static; viewport and scroll metrics are sampled, not exact video PTS. No causal attribution.'};
    }
  };
}
