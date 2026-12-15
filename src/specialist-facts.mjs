import { consentFact, navigationFact, singleScreenFact } from './editorial-state.mjs';
import { compositingFacts } from './optical-compositing.mjs';
import { portablePaintedContrast } from './painted-text-contrast.mjs';
import { orderedGraphics } from './ordered-scroll-analysis.mjs';
const tags = new Set('a button input summary details dialog nav header main footer section article h1 h2 h3 p img svg canvas video picture figure'.split(' '));
const tag = value => tags.has(value) ? value : 'other';
const round = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
const notices = new Set(['React', 'Next.js', 'Vue', 'Nuxt', 'Svelte', 'Astro', 'Framer', 'Webflow', 'GSAP',
  'ScrollTrigger', 'Lenis', 'Motion', 'Three.js', 'Swiper', 'jQuery', 'Lottie', 'Barba', 'Locomotive Scroll', 'AOS']);
const safeProp = /^(?:transform|opacity|translate|rotate|scale|clipPath|borderRadius|backgroundPosition|visibility|filter|color|backgroundColor|width|height|maxHeight|left|top)$/;
const safeEasing = /^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|(?:cubic-bezier|linear)\([\d .,%+-]{1,96}\)|steps\(\d+(?:, (?:start|end|jump-start|jump-end|jump-none|jump-both))?\))$/;
const frameworkPaths = { 'Next.js': /^\/_next\/static\//, Nuxt: /^\/_nuxt\//, Astro: /^\/_astro\// };

function technologySignals(capture, measured) {
  const index = new Map();
  const add = (name, source) => {
    if (!notices.has(name)) return;
    const sources = index.get(name) ?? new Set();
    sources.add(source);
    index.set(name, sources);
  };
  for (const signal of measured.technology) add(signal.name, 'filename');
  for (const run of Object.values(capture.runs)) {
    for (const signal of run.runtimeSignals ?? []) {
      const source = { global: 'runtime-global', dom: 'dom-marker', 'framework-path': 'framework-path' }[signal.source];
      if (source) add(signal.library, source);
    }
    for (const asset of run.assets ?? []) {
      if (asset.type !== 'script') continue;
      let pathname;
      try { pathname = new URL(asset.url).pathname; } catch { continue; }
      for (const [name, pattern] of Object.entries(frameworkPaths)) {
        if (pattern.test(pathname)) add(name, 'framework-path');
      }
    }
  }
  return {
    status: index.size ? 'signals-found' : 'undetermined',
    entries: [...index].map(([name, sources]) => ({ name, sources: [...sources] })),
    caveat: 'A signal does not prove that a library caused an effect. No signal does not rule out a library.',
  };
}

function animation(frame) {
  const list = frame?.animations ?? [];
  return {
    total: list.length,
    examples: list.slice(0, 5).map(effect => ({
      target: tag(effect.tag),
      durationMs: ['ScrollTimeline', 'ViewTimeline'].includes(effect.timeline) ? null : round(effect.duration),
      delayMs: ['ScrollTimeline', 'ViewTimeline'].includes(effect.timeline) ? null : round(effect.delay),
      ...(['DocumentTimeline', 'ScrollTimeline', 'ViewTimeline'].includes(effect.timeline) && { timeline: effect.timeline }),
      ...(typeof effect.easing === 'string' && safeEasing.test(effect.easing) && { easing: effect.easing }),
      ...((effect.keyframes ?? []).some(frame => Number.isFinite(frame.computedOffset) && safeEasing.test(frame.easing)) && {
        keyframeCurves: effect.keyframes.filter(frame => Number.isFinite(frame.computedOffset) && safeEasing.test(frame.easing))
          .slice(0, 8).map(frame => ({ at: frame.computedOffset, easing: frame.easing })),
      }),
      iteration: effect.iterations === 'infinite' ? 'infinite' : round(effect.iterations),
      properties: [...new Set((effect.keyframes ?? []).flatMap(keyframe => Object.keys(keyframe).filter(key => safeProp.test(key))))],
    })),
  };
}

export function openingAnimationFacts(run) {
  const animations = run.arrival?.animations?.filter(effect => effect.targetInViewport) ?? [];
  return animation({ animations });
}

export function openingVideoFacts(run) {
  const [width, height] = run.viewport;
  return run.samples.filter(sample => sample.tag === 'video' && sample.viewportBox)
    .sort((a, b) => b.viewportBox[2] * b.viewportBox[3] - a.viewportBox[2] * a.viewportBox[3])
    .slice(0, 4).map(({ viewportBox, video = {}, paint, replacedMedia }) => ({
      boxPct: viewportBox.map((value, i) => round(value / (i % 2 ? height : width) * 100)),
      readiness: replacedMedia?.source === 'decoded-video' ? 'decoded-frame'
        : video.readiness === 'no-decoded-frame' ? 'no-decoded-frame' : 'unverified',
      intrinsicPx: replacedMedia?.source === 'decoded-video' ? replacedMedia.intrinsic.map(round) : null,
      durationSec: round(video.durationSec),
      pauseState: ['not-paused', 'paused'].includes(video.pauseState) ? video.pauseState : 'unverified',
      flags: ['autoplay', 'muted', 'loop', 'hasPoster', 'controls'].filter(name => video[name] === true),
      objectFit: ['contain', 'cover', 'fill', 'none', 'scale-down'].includes(paint?.objectFit) ? paint.objectFit : null,
      driver: 'unverified',
    }));
}

export function videoCheckpoints(run) {
  const checkpoints = ['initial', 'after-one-screen', 'middle', 'bottom'];
  return checkpoints.filter(action => run.checkpoints.some(checkpoint => checkpoint.action === action &&
    checkpoint.scene?.media?.some(media => media.kind === 'video')));
}

function anchors(run) {
  const [width, height] = run.viewport;
  const choose = (filter, rank) => run.samples.filter(sample => sample.viewportBox && filter(sample))
    .sort((a, b) => rank(b) - rank(a)).slice(0, 3).map(sample => ({
      tag: tag(sample.tag),
      boxPct: sample.viewportBox.map((n, i) => round(n / (i % 2 ? height : width) * 100)),
      ...(sample.kind === 'heading' || sample.kind === 'display' ? { fontPx: round(parseFloat(sample.type.fontSize)) } : {}),
    }));
  return {
    text: choose(s => ['heading', 'display'].includes(s.kind) && s.text, s => parseFloat(s.type.fontSize)),
    media: choose(s => s.kind === 'media' && s.tag !== 'picture', s => s.viewportBox[2] * s.viewportBox[3]),
    persistent: choose(s => ['fixed', 'sticky'].includes(s.layout.position), s => s.viewportBox[2] * s.viewportBox[3]),
  };
}

function actionFacts(run) {
  const interactions = Object.fromEntries(['hover', 'focus', 'menu'].map(id => {
    const state = run.interactions?.[id];
    if (state?.status !== 'sampled') return [id, { status: 'not-tested' }];
    const take = sample => Object.fromEntries(['focused', 'focusVisible', 'hovered', 'expanded', 'controlledVisible']
      .filter(key => typeof sample?.[key] === 'boolean').map(key => [key, sample[key]]));
    return [id, { status: 'sampled', method: state.method ?? id, role: state.role ?? null,
      before: take(state.before), after: take(state.after), ...(state.returned && { returned:take(state.returned), reversible:state.reversible === true }) }];
  }));
  function scroll(probe, input) {
    const initial = probe?.samples?.[0];
    if (probe?.status !== 'sampled' || !initial) return { status: 'not-tested' };
    return {
      status: 'sampled', input, inputPx: probe.input.deltaY, event: probe.event,
      scrollSnap: probe.context.scrollSnap, maxScrollY: probe.context.maxScrollY,
      trace: probe.samples.slice(1).map(sample => ({
      ms: sample.ms, documentDeltaPx: sample.scrollY - initial.scrollY,
      nestedDeltaPx: sample.nestedY === null || initial.nestedY === null ? null : sample.nestedY - initial.nestedY,
      anchorDisplacements: sample.anchors.slice(0, 4).map((y, i) =>
        Number.isFinite(y) && Number.isFinite(initial.anchors[i]) ? y - initial.anchors[i] : null),
      })),
    };
  }
  return { interactions, wheel: scroll(run.wheel, 'mouse-wheel'), touch: scroll(run.touch, 'touch-swipe') };
}

export function specialistFacts(capture, measured) {
  const profiles = {};
  for (const [profile, run] of Object.entries(capture.runs)) {
    if (run.status !== 'captured') {
      profiles[profile] = { status: 'unavailable' };
      continue;
    }
    const videos = openingVideoFacts(run);
    const videoScenes = videoCheckpoints(run);
    const openingAnimation = openingAnimationFacts(run);
    const singleScreen = singleScreenFact(run, profile);
    const graphics = run.orderedScroll && orderedGraphics(run.orderedScroll);
    profiles[profile] = {
      status: 'captured', viewport: run.viewport,
      captureDelayMs: capture.settings?.firstViewWaitMs ?? null,
      pageHeightInScreens: round(run.height / run.viewport[1]),
      ...(singleScreen && {singleScreen:true}),
      coverage: { capped: !!run.capped, failedRequests: run.failures.length, pageErrors: run.pageErrors?.length ?? null },
      opening: anchors(run),
      ...(graphics?.technicalSignals.elements.length && { complexGraphics: graphics }),
      consent: consentFact(run.consent),
      compositing: compositingFacts(run),
      paintedContrast: portablePaintedContrast(run.paintedContrast),
      navigation: navigationFact(run.navigation),
      controlResponses: measured.profiles[profile]?.editorialState?.controlResponses,
      ...(videos.length && { videos }),
      ...(videoScenes.length && { videoScenes }),
      ...(openingAnimation.total > 0 && { openingAnimation }),
      scenes: run.checkpoints.map(({ action, early, late, changes, scene }) => ({
        id: `${profile}-${action}`, y: round(late?.scrollY), tMs: round(late?.time),
        changes: Object.fromEntries([...new Set(changes.flatMap(change => Object.keys(change.properties)))]
          .filter(key => safeProp.test(key)).map(key => [key, changes.filter(change => key in change.properties).length])),
        earlyAnimation: animation(early), lateAnimation: animation(late),
        ...(scene && { scene: { viewport: scene.viewport, headings: scene.headings.slice(0, 3),
          media: scene.media.slice(0, 3), regions: scene.regions.slice(0, 3), layout: scene.layout, truncated: scene.truncated } }),
      })),
      hover: run.hover.status === 'sampled'
        ? { status: 'sampled', changes: run.hover.keys.filter((key, i) => safeProp.test(key) && run.hover.before[i] !== run.hover.after[i]) }
        : { status: 'not-tested' },
      reducedMotion: run.reduced ? { status: 'sampled', settled: animation(run.reduced.settled) } : { status: 'not-tested' },
      ...actionFacts(run),
    };
  }
  return { profiles, libraries: technologySignals(capture, measured) };
}

export function compareActionFacts(reference, candidate) {
  if (!reference?.interactions || !candidate?.interactions) return { status: 'inconclusive' };
  const a = actionFacts(reference);
  const b = actionFacts(candidate);
  const pair = (x, y, equivalent) => ({ status: x.status === 'sampled' && y.status === 'sampled' && equivalent ? 'sampled' : 'inconclusive',
    reference: x, candidate: y });
  const matchingInput = (x, y) => x.event?.trusted && y.event?.trusted && x.input === y.input && x.inputPx === y.inputPx;
  return {
    wheel: pair(a.wheel, b.wheel, matchingInput(a.wheel, b.wheel)),
    touch: pair(a.touch, b.touch, matchingInput(a.touch, b.touch)),
    controls: Object.fromEntries(Object.keys(a.interactions).map(key => {
      const x = a.interactions[key], y = b.interactions[key];
      return [key, pair(x, y, x.method === y.method && x.role === y.role)];
    })),
  };
}

export function compareSceneGeometry(reference, candidate) {
  return Object.fromEntries(['initial', 'after-one-screen', 'middle', 'bottom'].map(action => {
    const frame = run => {
      const checkpoint = run?.checkpoints.find(item => item.action === action);
      const scene = checkpoint?.scene;
      if (!scene || scene.truncated || (action !== 'initial' && !scene.scrollOffset[1])) return null;
      const [width, height] = scene.viewport;
      function role(items) {
        return items.slice(0, 3).map(({ box, kind, role, fontSize }) => ({
          ...(kind && { kind }), ...(role && { role }), ...(fontSize && { fontPx: fontSize }),
          boxPct: box.map((value, i) => round(value * 100 / (i % 2 ? height : width))),
        }));
      }
      return { scrollY: scene.scrollOffset[1], viewport: scene.viewport,
        headlines: role(scene.headings), media: role(scene.media), regions: role(scene.regions) };
    };
    const left = frame(reference);
    const right = frame(candidate);
    const status = left && right ? 'sampled' : 'inconclusive';
    return [action, { status, reference: left, candidate: right }];
  }));
}
