import { portableRoleTrajectories } from './portable-role-trajectories.mjs';

export function motionCoverage(trace) {
  const limitation = 'Anonymous geometry in scroll intervals, not semantic chapters, painted motion or temporal easing. Empty effects are unverified. Relative-vertical movement alone is excluded.';
  if (trace?.status !== 'captured' || trace.termination !== 'bottom' || trace.viewportDrift ||
      !trace.frames?.length || trace.expectedViewport?.length !== 2 || !trace.expectedViewport.every(v => Number.isFinite(v) && v > 0))
    return { status: 'unverified', intervals: [], limitation };
  const height = trace.expectedViewport[1];
  const frames = trace.frames;
  if (frames.some(f => !Number.isFinite(f.y) || f.viewport?.length !== 2 || !f.viewport.every((v, i) => Math.abs(v - trace.expectedViewport[i]) <= 1) || !Array.isArray(f.rows)))
    return { status: 'unverified', intervals: [], limitation };
  const max = Math.max(...frames.map(f => f.y)) / height;
  if (!(max > 0)) return { status: 'unverified', intervals: [], limitation };
  const width = Math.max(2, Math.ceil(max / 64));
  const intervals = [];
  for (let start = 0; start < max; start += width) {
    const end = Math.min(start + width, max);
    const candidates = frames.filter(f => f.y / height >= Math.max(0, start - .5) && f.y / height <= end + .5);
    const report = portableRoleTrajectories(candidates, trace);
    const effects = report.tracks.filter(t => t.channels.some(c => c !== 'relative-vertical') &&
      t.states.some(s => s.frame >= t.frames[0] && s.frame <= t.frames[1] && s.scrollScreens >= start && s.scrollScreens <= end))
      .map(t => ({
        role: t.role, channels: t.channels, frames: t.frames,
        states: t.states.map(s => ({
          frame: s.frame, scrollScreens: s.scrollScreens, phase: s.phase,
          centerDelta: s.center.map((v, i) => Math.round((v - t.states[0].center[i]) * 100) / 100),
          scale: s.scale, rotationDegrees: s.rotationDegrees, opacity: s.opacity
        })),
        holds: t.holds, returns: t.returns
      }));
    intervals.push({ range: [start, end], samples: candidates.length, effects });
  }
  return { status: 'sampled', intervals, limitation };
}

export function motionGrammar(evidence) {
  return { status: 'experimental-diagnostic', profiles: Object.fromEntries(
    ['desktop', 'mobile'].map(profile => [profile, motionCoverage(evidence.runs?.[profile]?.orderedScroll)])
  ) };
}
