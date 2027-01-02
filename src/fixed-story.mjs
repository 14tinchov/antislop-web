import { PNG } from 'pngjs';
import { paintedDifference } from './animation-painted-probe.mjs';
import { digest, verifyFixedFrames } from './fixed-scene.mjs';
import { readRegular } from './video-evidence.mjs';

function openingPalette({ data }) {
  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    let bin = bins.get(key);
    if (!bin) {
      bin = { count: 0, rgb: [0, 0, 0] };
      bins.set(key, bin);
    }
    bin.count++;
    bin.rgb[0] += r;
    bin.rgb[1] += g;
    bin.rgb[2] += b;
  }
  return [...bins.values()].sort((a, b) => b.count - a.count).slice(0, 8)
    .map(({ rgb, count }) => '#' + Buffer.from(rgb.map(sum => Math.round(sum / count))).toString('hex'));
}

async function loadImage(directory, file, paint, viewport) {
  const bytes = await readRegular(directory, file);
  if (digest(bytes) !== paint) throw new Error('Fixed scene image changed.');
  const png = PNG.sync.read(bytes);
  if (png.width !== viewport[0] || png.height !== viewport[1]) throw new Error('Fixed scene viewport changed.');
  return png;
}

export async function loadFixedStory(capture, directory) {
  const run = capture.runs.desktop;
  const trace = run?.fixedScene;
  const follow = trace?.continuation;
  if (trace?.version !== 4 || !follow?.visit || follow.status !== 'review-only' ||
      !Array.isArray(follow.steps) || follow.steps.length > 16 || trace.recordings?.repeat !== 'saved' ||
      !capture.settings.motionVideo || !capture.settings.fullScroll || run.status !== 'captured') return null;
  const initial = await verifyFixedFrames({ ...capture, runs: { ...capture.runs } }, directory);
  if (!initial) return null;
  const { id, after } = trace.trials[2];
  if (follow.visit !== id) return null;
  const frames = [{ id: 'desktop-initial', png: PNG.sync.read(initial) }];
  const viewport = run.viewport;
  let previous = await loadImage(directory, after.image, after.paint, viewport);
  frames.push({ id: 'desktop-step-1', png: previous });
  let clock = after.endMs;
  for (const [i, step] of follow.steps.entries()) {
    if (!step?.paint && i === follow.steps.length - 1) break;
    if (step?.trusted !== true || step.deltaY !== 600 || !Number.isFinite(step.ms) ||
        step.ms <= clock || !Number.isFinite(step.endMs) || step.endMs <= step.ms) return null;
    const png = await loadImage(directory, `desktop-fixed-step-${i + 1}.png`, step.paint, viewport);
    const difference = paintedDifference(previous, png, [0, 0, ...viewport], viewport);
    if (difference !== step.difference) return null;
    if (difference >= .02) frames.push({ id: `desktop-step-${frames.length}`, png });
    previous = png;
    clock = step.endMs;
  }
  const fixedOpening = { response: 'fixed-scene-changed', palette: openingPalette(frames[0].png), steps: frames.length - 1 };
  return { frames, fixedOpening };
}
