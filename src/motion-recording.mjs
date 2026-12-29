import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PNG } from 'pngjs';
import { startJourneyVideo } from './journey-video.mjs';

const frameLimit = 240;
const telemetryLimit = 1800;
const intervalMs = 300;

function resizeFrame(png) {
  const source = PNG.sync.read(png);
  const scale = Math.min(1, 640 / source.width, 844 / source.height);
  if (scale === 1) return png;
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const frame = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y + 0.5) * source.height / height) * source.width;
    for (let x = 0; x < width; x++) {
      const column = Math.floor((x + 0.5) * source.width / width);
      frame.data.writeUInt32LE(source.data.readUInt32LE((row + column) * 4), (y * width + x) * 4);
    }
  }
  return PNG.sync.write(frame);
}

export function startMotionRecording(page, directory, profile) {
  const frames = [], telemetry = [], events = [];
  const filename = `${profile}-motion.webm`;
  let start, video;
  let timer, pending, surface, session, capped = false, sampleError = false;
  const elapsed = () => start === undefined ? 0 : performance.now() - start;
  function event(kind, facts = {}) {
    if (events.length < 1000) events.push({ timeMs: elapsed(), kind, ...facts });
    else capped = true;
  }

  async function sample(endpoint = false) {
    if (telemetry.length >= telemetryLimit) { capped = true; return; }
    try {
      const { observation, ...data } = await surface.root.evaluate((root, read) => {
        if (!root.isConnected) throw Error('Lost recording root');
        const doc = document.scrollingElement ?? document.documentElement;
        return { observation: read(), pageClock: performance.now(), y: root.scrollTop,
          max: root.scrollHeight - root.clientHeight, root: root === doc ? 'document' : 'nested',
          documentY: scrollY, viewport: [innerWidth, innerHeight] };
      }, surface.read);
      if (session.observe(observation) === 'stalled') sampleError = true;
      const timeMs = elapsed();
      telemetry.push({ timeMs, ...data, connected: observation.connected, mixed: observation.mixed });
      if (!endpoint && timeMs - frames.at(-1)?.timeMs < intervalMs) return;
      if (frames.length >= frameLimit) { capped = true; return; }
      const id = frames.length, image = `${profile}-motion-frame-${String(id).padStart(3, '0')}.png`;
      const png = await page.screenshot({ type: 'png' });
      await writeFile(join(directory, image), resizeFrame(png), { mode: 0o600 });
      frames.push({ id, timeMs, image });
    } catch {
      sampleError = true;
    }
  }

  return {
    event,
    async bind(selected, observer) {
      surface = selected;
      session = observer;
      start = performance.now();
      event('recording-start');
      video = await startJourneyVideo(page, join(directory, filename));
      await sample(true);
      timer = setInterval(() => {
        if (!pending) pending = sample().finally(() => { pending = undefined; });
      }, 100);
    },
    async stop(termination) {
      clearInterval(timer);
      await pending;
      if (surface) await sample(true);
      event('traversal-end', { termination });
      const durationMs = elapsed();
      const videoTiming = await video?.stop();
      const saved = videoTiming?.encoder === 'saved';
      const complete = saved && frames.length >= 2 && telemetry.length >= 2 && !capped && !sampleError;
      const status = complete ? 'captured' : saved || frames.length ? 'partial' : 'unavailable';
      return { version: 1, status, ...(saved && { video: filename }), videoTiming, durationMs, frames, telemetry, events,
        sampleIntervalMs: intervalMs, frameLimit, capped,
        clock: 'Monotonic elapsed from recording setup. Video PTS and input are approximately aligned.',
        limitations: 'Viewport PNGs and scroll metrics are sampled, not exact video PTS. No causal attribution.' };
    },
  };
}
