import { differentialPair, unchanged } from './differential-motion.mjs';
import { unverifiedTarget } from './scene-ownership.mjs';
import { layerGuidance } from './layer-paths.mjs';

export const journeyTiming = Object.freeze({ gestureMs: 450, holdMs: 500, settleMs: 120, stableSamples: 3 });

const progress = frame => Number((frame.y / frame.max).toFixed(5));
const byNode = (a, b) => new Map(differentialPair(a, b).tracks.map(track => [track.node, track]));
const reverses = (a, b, threshold) => Math.abs(a) > threshold && Math.abs(b) > threshold && a * b < 0;

export function traversalGap(trace, { frames = trace?.frames, viewportDrift = trace?.viewportDrift, requestedViewport } = {}) {
  if (!Array.isArray(frames) || !frames.length) return 'missing';
  if (viewportDrift) return 'viewport-drift';
  if (trace.termination !== 'bottom') {
    return ['limit', 'stalled', 'root-changed'].includes(trace.termination) ? trace.termination : 'error';
  }
  const first = frames[0], last = frames.at(-1);
  if (unverifiedTarget(trace, requestedViewport)) return 'unverified-target';
  if (trace.frames.length !== frames.length || trace.truncated) return 'truncated';
  if (trace.status !== 'captured' || first?.phase !== 'opening' || Math.abs(first.y) > 4 ||
      last?.phase !== 'end' || !(last.max > 0) || Math.abs(last.y - last.max) > 4) return 'incomplete';
  for (const [i, frame] of frames.entries()) {
    if (!Number.isFinite(frame?.y) || !Array.isArray(frame.viewport)) return 'incomplete';
    if (frame.root !== first.root) return 'root-changed';
    if (frame.horizontalOverflow > 1 || frame.viewport.some((v, axis) => Math.abs(v - first.viewport[axis]) > 1)) return 'viewport-drift';
    if (frame.id !== i || (i && Math.abs(frame.y - frames[i - 1].y) > first.viewport[1])) return 'discontinuity';
  }
}

function interruption(trace, frames, viewportDrift) {
  const gap = traversalGap(trace, { frames, viewportDrift });
  if (gap) return gap;
  for (const frame of frames) {
    if (frame.supplementalMotion?.capped || frame.truncated) return 'truncated';
    if (Math.abs(frame.afterY - frame.y) > 2 || frame.stability === false) return 'unstable';
  }
}

function matchesVerticalTranslation(track) {
  return track.translationDy !== null && Math.abs(track.translationDy - track.residual) <= 2;
}

function effects(back, forward, movingSticky) {
  const kinds = [];
  const resized = back.properties.includes('projected-size') || forward.properties.includes('projected-size');
  if (!resized && reverses(back.dx, forward.dx, 2)) kinds.push('horizontal');
  if (forward.opacity && back.opacity && reverses(back.opacity[1] - back.opacity[0], forward.opacity[1] - forward.opacity[0], .02)) {
    kinds.push('opacity');
  }
  if (!resized && forward.position !== 'fixed' && back.position !== 'fixed' && reverses(back.residual, forward.residual, 2)) {
    const translated = matchesVerticalTranslation(back) && matchesVerticalTranslation(forward);
    const sticky = forward.position === 'sticky' && back.position === 'sticky' && movingSticky.has(forward.node);
    if (Math.abs(forward.screenDy) <= 2 && Math.abs(back.screenDy) <= 2) {
      if (sticky || translated) kinds.push('pin');
    } else if (translated && forward.position !== 'sticky' && back.position !== 'sticky' && reverses(back.screenDy, forward.screenDy, 2)) {
      kinds.push('vertical-parallax');
    }
  }
  return kinds;
}

export function scrollJourney(trace, frames, viewportDrift) {
  const inputMethod = ['touch', 'wheel'].includes(trace?.inputMethod) ? trace.inputMethod : 'unknown';
  const reason = interruption(trace, frames, viewportDrift);
  const limitations = 'Sampled boxes and computed opacity only. Correlation does not establish a driver, easing, painted visibility or exact boundaries.';
  if (reason) return {status:'unverified', inputMethod, interruption:reason, tracks:[], limitations};

  const tracks = new Map();
  const firstSticky = new Map(), movingSticky = new Set();
  for (const frame of frames) for (const row of frame.rows) {
    if (row.position !== 'sticky' || !Number.isFinite(row.box?.[1])) continue;
    const first = firstSticky.get(row.id);
    if (!first) firstSticky.set(row.id, {scroll:frame.y, top:row.box[1], parent:row.parent});
    else if (first.parent === row.parent && Math.abs(frame.y-first.scroll) > 2 && Math.abs(row.box[1]-first.top) > 2) movingSticky.add(row.id);
  }
  const counts = {text:0, media:0, layer:0};
  let capped = false, unmatchedReturns = 0;
  for (let i = 0; i + 3 < frames.length; i++) {
    const [settled, hold, reverse, returned] = frames.slice(i, i + 4);
    if (settled.phase !== 'settled' || hold.phase !== 'hold' || reverse.phase !== 'reverse' || returned.phase !== 'return') continue;
    if (Math.abs(returned.y - hold.y) > 2) {
      unmatchedReturns++;
      continue;
    }
    if (hold.y - reverse.y <= 4 || returned.y - reverse.y <= 4 ||
        [settled, hold, reverse, returned].some(f => f.max !== hold.max || f.y < 0 || f.y > f.max)) continue;
    const pause = byNode(settled, hold), back = byNode(hold, reverse), restored = byNode(hold, returned);
    for (const forward of differentialPair(reverse, returned).tracks) {
      const {node, role, dx, screenDy, scrollDy, residual, opacity} = forward;
      const retreat = back.get(node);
      if (!retreat || !unchanged(pause.get(node)) || !unchanged(restored.get(node))) continue;
      const kinds = effects(retreat, forward, movingSticky);
      if (!kinds.length) continue;
      const track = tracks.get(node) ?? {node, role, intervals:[]};
      if (track.intervals.length >= 6 || (!tracks.has(node) && counts[role] >= 8)) {
        capped = true;
        continue;
      }
      track.intervals.push({
        kinds, progress:[progress(reverse), progress(returned)], dx, screenDy, scrollDy, residual,
        ...(kinds.includes('pin') && {positioning:forward.position === 'sticky' ? 'sticky' : 'transformed'}),
        ...(kinds.includes('opacity') && {opacity}),
        holdFrames:[settled.id, hold.id], reversalFrames:[hold.id, reverse.id, returned.id],
        returnErrorPx:returned.y - hold.y,
      });
      if (!tracks.has(node)) {
        counts[role]++;
        tracks.set(node, track);
      }
    }
  }
  return {status:tracks.size ? 'observed' : 'unverified', inputMethod, tracks:[...tracks.values()], unmatchedReturns, capped, limitations};
}

export function journeyGuidance(summaries) {
  const guidance = [];
  if (summaries.some(s => s?.architecture?.scrollJourney?.status === 'observed')) {
    guidance.push('Use only observed scrollJourney intervals for each profile and role. Preserve the measured channels and their signs at the sampled scroll progress. Hold the state on pause and retrace it on reversal. The vertical residual is screenDy + scrollDy in pixels. Do not animate ordinary document displacement or extrapolate across interruptions. Keep native wheel and touch input and respect reduced motion.');
  }
  if (summaries.some(s => s?.architecture?.layerPaths)) guidance.push(layerGuidance);
  return guidance;
}
