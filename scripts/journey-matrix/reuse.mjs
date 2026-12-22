import { join } from 'node:path';

export async function restoreTrace(pkg, mode, trace, dir, browser) {
  const profile = mode === 'mobile' ? 'mobile' : 'desktop';
  const options = { fullScroll: true, gestureFrames: false, motionVideo: mode === 'narrative' };
  const target = 'https://journey.test/';
  const source = join(dir, 'checkpoint');
  const attempt = await pkg.startAttempt(target, source, options, null, `${profile}=600x400`);
  const viewport = attempt.options.profiles[profile];
  const run = { ...opening(viewport), orderedScroll: trace };
  if (options.motionVideo) {
    run.narrativeVideo = trace;
    run.orderedScroll = {
      status: 'captured', termination: 'bottom', motionVideo: { status: 'captured' },
      frames: [
        { id: 0, phase: 'opening', root: 'document', viewport, y: 0, max: 40 },
        { id: 1, phase: 'end', root: 'document', viewport, y: 40, max: 40 },
      ],
    };
  }
  await attempt.checkpoint(profile, run, browser.version());
  const next = await pkg.startAttempt(target, join(dir, 'resume'), options, source);
  return Boolean(await next.restore(profile));
}

export function opening(viewport) {
  const frame = { viewport, scroll: [0, 0], ready: 'complete', cover: 0, paintedCover: 0, paintTransition: 0 };
  return {
    status: 'captured', viewport, scrollOffset: frame.scroll, samples: [{ inViewport: true }],
    entryAvailability: { status: 'available-candidate', selected: 0, samples: [
      { id: 0, phase: 'content-candidate', comparable: true, before: frame, after: frame, delta: 0 },
    ] },
  };
}
