import { scrollChecksum } from './capture-scope.mjs';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { compositionSources, firstViewComposition, mediaRole, openingImageCrop, structuredLuma } from './visual.mjs';
import { entryPlan, compareEntry } from './entry-checks.mjs';
import { scrollPlan, compareScroll } from './scroll-checks.mjs';
import { controlPlan, compareControls } from './control-checks.mjs';
import { ambientObservation, portableLettering } from './portable-spec.mjs';
import { classifyWheelReveal, portableReveal, revealVersion } from './wheel-reveal.mjs';
import { fixedResponse } from './fixed-scene.mjs';
import { classifyPointer, commonPointer, comparePointer, portablePointer } from './pointer-follow.mjs';

const roles = new Set(['h1', 'h2', 'header', 'nav', 'main', 'button', 'p', 'img', 'video']);
const geometry = ['x', 'y', 'width', 'height'];
const typography = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'color'];

function stableFrame(point, viewport, offset) {
  const scene = point.scene;
  return point.early?.scrollY === offset && point.late?.scrollY === offset &&
    (!scene || (isDeepStrictEqual(scene.viewport, viewport) &&
      isDeepStrictEqual(scene.scrollOffset, [0, offset])));
}

function conditions(evidence, profile) {
  const run = evidence.runs?.[profile];
  const settings = evidence.settings;
  const initial = run?.checkpoints?.filter(point => point.action === 'initial');
  const fixed = profile === 'desktop' && run?.fixedScene && fixedResponse(evidence) === 'responded';
  if (evidence.version !== 1 || !evidence.browser || !settings?.profiles?.[profile] ||
      !settings.channel || !Number.isFinite(settings.deviceScaleFactor) ||
      !Number.isFinite(settings.firstViewWaitMs) || !settings.checkScrollDelayMs ||
      run?.status !== 'captured' || run.capped !== false || run.fontsReady !== true ||
      (!fixed && run.entryAvailability?.status !== 'available-candidate') ||
      !['not-observed', 'dismissed-comparable'].includes(run.consent?.status) ||
      !run.samples?.some(sample => sample.inViewport) || run.viewport?.length !== 2 ||
      !isDeepStrictEqual(run.viewport, settings.profiles[profile]) ||
      !isDeepStrictEqual(run.scrollOffset, [0, 0]) || initial?.length !== 1 ||
      (!fixed && !stableFrame(initial[0], run.viewport, 0))) return null;
  const { channel, deviceScaleFactor, firstViewWaitMs, checkScrollDelayMs } = settings;
  return structuredClone({
    browser: evidence.browser, channel, deviceScaleFactor, firstViewWaitMs, checkScrollDelayMs,
    ...(settings.fullScroll && profile !== 'tablet' && { orderedScroll: run.orderedScroll?.status ?? 'missing' }),
    requested: settings.profiles[profile], viewport: run.viewport, scrollOffset: run.scrollOffset,
    consent: run.consent.status,
  });
}

function validCadence(times) {
  return Array.isArray(times) && times.length >= 4 && times.length <= 9 &&
    times.every((ms, i) => Number.isFinite(ms) && ms >= 0 &&
      (!i || (ms > times[i - 1] && ms - times[i - 1] <= 750)));
}

function ambientSample(trace) {
  const { presence, continuity } = ambientObservation(trace?.ambient);
  const times = trace?.ambientTimes;
  return { presence, continuity, times: validCadence(times) ? [...times] : null };
}

function comparableCadence(left, right) {
  if (!validCadence(left) || !right || left.length !== right.length) return false;
  return left.every((ms, i) => {
    if (!i) return true;
    const a = ms - left[i - 1], b = right[i] - right[i - 1];
    return Math.abs(a - b) <= .25 * Math.min(a, b);
  });
}

function compareAmbient(expected, actual, unavailable) {
  const checks = [];
  for (const mode of ['normal', 'reducedMotion']) {
    const left = expected?.[mode], right = actual?.[mode];
    const reference = ambientObservation(left), candidate = ambientObservation(right);
    for (const key of ['presence', 'continuity']) {
      const property = mode === 'normal' ? key : `${mode}.${key}`;
      const check = { phase: 'ambient', role: 'ambient', property, expected: reference[key], actual: candidate[key] };
      let reason = unavailable;
      if (!reason && [check.expected, check.actual].includes('unverified')) reason = 'Missing ambient motion evidence';
      if (!reason && key === 'continuity' && !comparableCadence(left.times, right.times)) {
        reason = 'Ambient sample cadence differs or is missing';
      }
      checks.push(reason ? { ...check, status: 'unverified', reason }
        : { ...check, status: check.expected === check.actual ? 'passed' : 'failed' });
    }
  }
  return checks;
}

function journey(run, profile) {
  const scroll = scrollPlan(run, profile);
  return {
    entry: entryPlan(run, profile),
    ...(profile === 'desktop' && { ambient: {
      normal: ambientSample(run.heroVisual), reducedMotion: ambientSample(run.reduced),
    } }),
    scroll, ...(scroll && { scrollReceipt: scrollChecksum(profile, scroll.viewport, scroll) }),
    controls: controlPlan(run, profile),
  };
}

function provenance(run) {
  const source = run.captureId ?? [run.heroVisual?.dom?.opening, run.orderedScroll?.frames, run.interactions, run.navigation];
  return createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

function reserveReveal(reference, holdout) {
  if (reference.runs.desktop.fixedScene) {
    if (![reference, holdout].every(e => fixedResponse(e) === 'responded')) return null;
    const scheduleVersion = reference.runs.desktop.fixedScene.version;
    if (holdout.runs.desktop.fixedScene.version !== scheduleVersion) return null;
    const visits = [reference, holdout].flatMap(e => e.runs.desktop.fixedScene.trials.map(t => t.id));
    return new Set(visits).size === 6 ? { kind: 'fixed', scheduleVersion, visits } : null;
  }
  const expected = classifyWheelReveal(holdout);
  if (!portableReveal(expected) || !isDeepStrictEqual(expected, classifyWheelReveal(reference))) return null;
  const visits = [reference, holdout].flatMap(e => e.runs.desktop.wheelReveal.trials.map(t => t.id));
  return new Set(visits).size === 6 ? { version: revealVersion, expected, visits } : null;
}

function compareFixed(plan, evidence, contextGap) {
  const { visits, scheduleVersion } = plan.journeys.wheelReveal;
  const { desktop } = evidence.runs;
  const context = plan.contexts.desktop;
  const actual = fixedResponse(evidence);
  const check = { profile: 'desktop', phase: 'wheelReveal', role: 'fixed-opening',
    dimension: 'visual', property: 'response', expected: 'responded' };
  if (!context || !plan.journeys.profiles.desktop || !Array.isArray(visits) ||
      visits.length !== 6 || new Set(visits).size !== 6 || !actual ||
      desktop.fixedScene.version !== scheduleVersion ||
      (actual === 'responded' && contextGap) ||
      desktop.fixedScene.trials.some(t => visits.includes(t.id)) ||
      plan.journeys.profiles.desktop.sources.includes(provenance(desktop)) ||
      context.browser !== evidence.browser || context.channel !== evidence.settings.channel ||
      context.deviceScaleFactor !== evidence.settings.deviceScaleFactor ||
      context.firstViewWaitMs !== evidence.settings.firstViewWaitMs ||
      !isDeepStrictEqual(context.checkScrollDelayMs, evidence.settings.checkScrollDelayMs) ||
      !isDeepStrictEqual(context.viewport, evidence.settings.profiles.desktop))
    return { ...check, status: 'unverified', reason: 'Missing independent matched desktop trials' };
  return { ...check, actual, status: actual === 'responded' ? 'passed' : 'failed',
    ...(actual === 'no-response' && { reason: 'Input response missing on desktop' }) };
}

function compareReveal(plan, evidence, reason) {
  const effect = classifyWheelReveal(evidence);
  const trials = evidence.runs.desktop?.wheelReveal?.trials;
  if (plan?.version !== revealVersion || !portableReveal(plan.expected) || !Array.isArray(plan.visits) ||
      plan.visits.length !== 6 || new Set(plan.visits).size !== 6) reason ??= 'Missing independent wheel reveal';
  else if (Array.isArray(trials) && trials.some(t => plan.visits.includes(t?.id)))
    reason ??= 'Reused opening trial';
  return ['trigger', 'response', 'documentTravelPx'].map(property => {
    const expected = plan?.expected?.[property] ?? null;
    const actual = reason ? null : effect[property];
    const check = { profile: 'desktop', phase: 'wheelReveal', role: 'opening-panel',
      dimension: property === 'response' ? 'visual' : 'functional', property, expected, actual };
    if (reason || actual === null || actual === 'unverified')
      return { ...check, status: 'unverified', reason: reason ?? 'No comparable wheel observation' };
    return { ...check, status: actual === expected ? 'passed' : 'failed' };
  });
}

function reserveJourneys(reference, holdout, contexts) {
  if (!reference.target || reference.target !== holdout.target || isDeepStrictEqual(reference.runs, holdout.runs)) {
    throw new Error('Use a separate capture of the same reference for --holdout');
  }
  const profiles = {};
  for (const [profile, context] of Object.entries(contexts)) {
    const run = holdout.runs[profile];
    if (!context || !isDeepStrictEqual(context, conditions(holdout, profile))) continue;
    const sources = [provenance(reference.runs[profile]), provenance(run)];
    if (sources[0] !== sources[1]) profiles[profile] = { sources, ...journey(run, profile) };
  }
  const pointer = portablePointer(classifyPointer(reference));
  return { profiles, ...(pointer && {
    pointerFollow: profiles.desktop ? commonPointer(pointer, classifyPointer(holdout)) : null,
  }), ...(reference.settings?.wheelReveal && {
    wheelReveal: profiles.desktop ? reserveReveal(reference, holdout) : null,
  }) };
}

function compareJourneys(plan, evidence, contexts) {
  const rows = [];
  for (const [profile, context] of Object.entries(plan.contexts)) {
    const expected = plan.journeys.profiles[profile];
    let reason;
    if (!expected) reason = 'Missing, reused or incompatible holdout';
    else if (!context || !isDeepStrictEqual(context, contexts[profile])) reason = 'Capture conditions differ';
    else if (expected.sources.includes(provenance(evidence.runs[profile]))) reason = 'Reused reference profile';
    const actual = reason ? null : journey(evidence.runs[profile], profile);
    if (profile === 'desktop') {
      if (Object.hasOwn(plan.journeys, 'pointerFollow'))
        rows.push(...comparePointer(plan.journeys.pointerFollow, evidence, reason));
      if (plan.journeys.wheelReveal?.kind === 'fixed')
        rows.push(compareFixed(plan, evidence, reason));
      else if (Object.hasOwn(plan.journeys, 'wheelReveal'))
        rows.push(...compareReveal(plan.journeys.wheelReveal, evidence, reason));
      for (const check of compareAmbient(expected?.ambient, actual?.ambient, reason)) {
        rows.push({ profile, dimension: 'visual', ...check });
      }
    }
    if (reason) {
      for (const phase of ['entry', 'scroll', 'focus', 'controls']) {
        rows.push({ profile, phase, status: 'unverified', reason });
      }
      continue;
    }
    const checks = [
      ...compareEntry(expected.entry, actual.entry, profile),
      ...compareScroll(expected.scroll, actual.scroll, profile),
      ...compareControls(expected.controls, actual.controls, profile),
    ];
    for (const check of checks) rows.push({ profile, dimension: 'visual', ...check });
  }
  return rows;
}

function comparableSubject(reference, candidate) {
  if (!structuredLuma(reference)) return false;
  if (candidate === 'flat') return true;
  if (!structuredLuma(candidate)) return false;
  const mean = cells => cells.reduce((sum, n) => sum + n, 0) / cells.length;
  const shift = mean(candidate) - mean(reference);
  return reference.every((n, i) => Math.abs(candidate[i] - n - shift) <= 2);
}

function advancing({ pauseState, presentations }) {
  if (pauseState !== 'not-paused' || !Array.isArray(presentations) || presentations.length !== 2) return false;
  const [a, b] = presentations;
  return presentations.every(frame =>
    Number.isSafeInteger(frame?.presentedFrames) && frame.presentedFrames > 0 &&
    Number.isFinite(frame.mediaTime) && frame.mediaTime >= 0) &&
    b.presentedFrames > a.presentedFrames && b.mediaTime > a.mediaTime;
}

function videoDelivery(role, fallback, desktop) {
  const delivered = role?.kind ?? null;
  const medium = !delivered ? 'unverified' : delivered === 'video' ? 'matched' : 'substituted';
  const unknown = medium === 'substituted' ? 'not-applicable' : 'unverified';
  const { video, replacedMedia, viewportBox } = delivered === 'video' ? role.sample : {};
  const decoded = video?.readiness === 'decoded-frame' && replacedMedia?.source === 'decoded-video' &&
    replacedMedia.intrinsic?.length === 2 && replacedMedia.intrinsic.every(n => Number.isFinite(n) && n > 0);
  const still = viewportBox && fallback?.kind === 'decoded-image' && fallback.viewportBox?.length === 4 &&
    fallback.viewportBox.every((n, i) => Number.isFinite(n) && Math.abs(n - viewportBox[i]) <= 1);
  return {
    requested: 'video', delivered, medium, availability: decoded ? 'decoded' : 'unverified',
    playback: decoded && advancing(video) ? 'advancing' : unknown,
    poster: typeof video?.hasPoster === 'boolean' ? (video.hasPoster ? 'present' : 'absent') : unknown,
    reducedMotion: !desktop ? 'not-applicable' : still ? 'decoded-image' : unknown,
  };
}

function letteringPlan(run, heading, add) {
  const type = run.typography;
  const pair = portableLettering(type.lettering);
  if (!pair) return;
  const nodeState = heading?.state && type.status === 'sampled' && !type.scanCapped &&
    isDeepStrictEqual(run.viewport, type.viewport) && Number.isFinite(type.viewportScale)
    ? { ...heading.state, viewportScale: type.viewportScale } : null;
  const { status, hierarchy, placement, primary, accent } = pair;
  add('lettering', 'hierarchy', hierarchy, 0, nodeState);
  add('lettering', 'wrap', placement && `${primary.lines}/${accent.lines} ${placement}`, 0, nodeState);
  const { primary: first, accent: second } = type.lettering;
  function position({ left, right, anchor }) {
    return anchor === 'center' ? (left + right) / 2 : anchor === 'right' ? right : left;
  }
  if (placement === 'inline') {
    add('lettering', 'inlineX', position({ anchor: type.lettering.anchor, left: Math.min(first.left, second.left),
      right: Math.max(first.right, second.right) }), 1, nodeState);
    if (first.lines === 1 && second.lines === 1) {
      add('lettering', 'gapPx', Math.max(second.left - first.right, first.left - second.right), 1, nodeState);
    }
  } else if (placement === 'stacked') {
    add('lettering', 'primaryX', position(first), 1, nodeState);
    add('lettering', 'accentX', position(second), 1, nodeState);
  }
  const plan = { status, nodeState };
  for (const role of ['primary', 'accent']) {
    const { medium, color, sizePx, style, weight } = pair[role];
    add('lettering', `${role}Color`, color, 0, nodeState);
    add('lettering', `${role}SizePx`, sizePx, 1, nodeState);
    add('lettering', `${role}Style`, style, 0, nodeState);
    add('lettering', `${role}Weight`, weight, 0, nodeState);
    plan[role] = { medium, face: type.lettering[role].face ?? null, color };
  }
  return plan;
}

function letteringDelivery(expected, actual) {
  const comparable = expected.nodeState && isDeepStrictEqual(expected.nodeState, actual?.nodeState);
  const outcome = (a, b) => !a || !b ? 'unverified' : a === b ? 'matched' : 'substituted';
  const result = { humanReview: !comparable || expected.status !== 'measured' || actual.status !== 'measured' };
  for (const role of ['primary', 'accent']) {
    const requested = expected[role].medium;
    const delivered = comparable ? actual[role].medium : null;
    if (!expected[role].color || !actual?.[role].color) result.humanReview = true;
    result[role] = { requested, delivered, medium: outcome(requested, delivered),
      face: outcome(expected[role].face, comparable && actual[role].face) };
  }
  return result;
}

function visibleImage(run) {
  const subject = run?.visibleSubject;
  if (!subject || !run.captureId || !run.visual?.initial?.rendered ||
      run.visual.initial.composition?.dominantMediaBox?.kind !== 'img') return null;
  const role = mediaRole(compositionSources(run));
  if (role?.kind !== 'img' || role.sample.replacedMedia?.source !== 'image' || !role.sample.state ||
      !isDeepStrictEqual(subject.viewportBox, role.sample.viewportBox)) return null;
  const { viewportBox, changed, total } = subject;
  const [x, y, width, height] = viewportBox;
  if (!Number.isSafeInteger(total) || total <= 0 ||
      total !== (Math.floor(x + width) - Math.ceil(x)) * (Math.floor(y + height) - Math.ceil(y)) ||
      !Number.isSafeInteger(changed) || changed < 0 || changed > total) return null;
  const expected = changed === 0 ? 'missing' : changed >= total * .01 ? 'painted' : null;
  return { expected, nodeState: { viewportBox, state: role.sample.state }, changed, total };
}

export function visualPlan(evidence, holdout) {
  const checks = [];
  const contexts = {};
  const media = {};
  const canvasSubjects = {};
  const imageProfiles = [];
  const lettering = {};
  for (const profile of ['desktop', 'tablet', 'mobile']) {
    const run = evidence.runs?.[profile];
    if (!run && !evidence.settings?.profiles?.[profile]) continue;
    contexts[profile] = conditions(evidence, profile);
    function add(role, property, value, tolerance = 0, nodeState = {}, state = 'initial') {
      const expected = Number.isFinite(value) || (typeof value === 'string' && value.trim()) ? value : null;
      checks.push({ profile, state, role, property, expected, tolerance, nodeState });
    }
    add('html', 'backgroundColor', run?.background?.[0]);
    add('body', 'backgroundColor', run?.background?.[1]);
    const saved = run?.visual?.initial?.composition;
    const sources = (saved || run?.fixedScene) && contexts[profile] ? compositionSources(run) : null;
    const composition = sources ? firstViewComposition(run, sources) : saved;
    if (composition?.dominantMediaBox?.kind === 'img') imageProfiles.push(profile);
    if (composition?.dominantMediaBox?.kind === 'video') {
      media[profile] = { requested: 'video', ...(!mediaRole(sources) && { ambiguous: true }) };
    }
    const crop = openingImageCrop(sources);
    if (crop) {
      const state = structuredClone(sources.dominant.sample.state ?? null);
      add('img', crop.axis === 'x' ? 'cropXPercent' : 'cropYPercent', crop.percent, 0, state);
    }
    const visible = run?.samples?.filter(sample => sample.inViewport) ?? [];
    const headings = visible.filter(sample => sample.tag === 'h1');
    if (headings.length === 1 && run.typography?.lettering) {
      const pair = letteringPlan(run, headings[0], add);
      if (pair) lettering[profile] = pair;
    }
    for (const role of ['headline', 'dominantMediaBox']) {
      if (!composition?.[role]) continue;
      const source = role === 'headline' ? sources?.headline : sources?.dominant?.sample;
      const state = source?.state ? { tag: source.tag, ...source.state } : null;
      if (role === 'dominantMediaBox' && composition[role].kind === 'canvas') {
        const subject = run.canvasSubject;
        const unique = mediaRole(sources);
        const luma = unique && run.visual?.initial?.rendered && isDeepStrictEqual(subject?.viewportBox, source.viewportBox)
          ? subject?.luma : null;
        const value = luma === 'flat' ? 'flat' : structuredLuma(luma) ? 'structured' : null;
        if (value) canvasSubjects[profile] = structuredClone(luma);
        add(role, 'subjectPresence', value, 0, unique ? state : null);
      }
      const variableCopy = role === 'headline' && lettering[profile] &&
        (source === headings[0] || run.typography.lettering.children?.includes(source?.node));
      if (!variableCopy) {
        add(role, 'centerX', composition[role].centerX, 0, state);
        add(role, 'widthPct', composition[role].widthPct, 1, state);
      }
      for (const key of ['topPct', 'heightPct']) add(role, key, composition[role][key], 1, state);
    }
    const state = 'after-one-screen';
    const points = run?.checkpoints?.filter(point => point.action === state) ?? [];
    const offset = points[0]?.late?.scrollY;
    const rendered = run?.visual?.[state]?.rendered;
    if (offset > 0 || rendered) {
      const stable = points.length === 1 && offset > 0 && stableFrame(points[0], run.viewport, offset);
      for (const tone of ['dark', 'mid', 'light']) {
        add('viewport', `${tone}Pct`, rendered?.tonePct?.[tone], 1, stable ? { scrollY: offset } : null, state);
      }
    }
    for (const role of roles) {
      const matches = visible.filter(sample => (sample.role === 'button' ? 'button' : sample.tag) === role);
      if (!matches.length) continue;
      const node = matches.length === 1 ? matches[0] : null;
      const state = structuredClone(node?.state ?? null);
      const variableCopy = role === 'h1' && lettering[profile];
      geometry.forEach((key, i) => add(role, key, node?.box?.[i], 1, state));
      add(role, 'backgroundColor', node?.paint?.backgroundColor, 0, state);
      if (role === 'img' || role === 'video') {
        add(role, 'objectFit', node?.paint?.objectFit, 0, state);
        continue;
      }
      for (const key of typography) {
        if (variableCopy && key === 'fontFamily') continue;
        const value = node?.type?.[key];
        const px = /^-?\d+(?:\.\d+)?px$/.test(value);
        add(role, key, px ? parseFloat(value) : value, px ? 1 : 0, state);
      }
      if (role === 'h1' || role === 'h2') {
        geometry.forEach((key, i) => {
          if (variableCopy && (key === 'x' || key === 'width')) return;
          add(role, `text.${key}`, node?.textViewportBox?.[i], 1, state);
        });
      }
    }
  }
  const plan = { version: 1, contexts, checks };
  if (Object.keys(canvasSubjects).length) plan.canvasSubjects = canvasSubjects;
  if (Object.keys(lettering).length) plan.lettering = lettering;
  if (Object.keys(media).length) plan.media = media;
  if (holdout) {
    plan.journeys = reserveJourneys(evidence, holdout, contexts);
    for (const profile of imageProfiles) {
      const run = evidence.runs?.[profile];
      const first = contexts[profile] && visibleImage(run);
      const second = plan.journeys.profiles[profile] && visibleImage(holdout.runs[profile]);
      const agreed = first?.expected === 'painted' && second?.expected === 'painted' &&
        isDeepStrictEqual(first.nodeState, second.nodeState);
      checks.push({ profile, state: 'initial', role: 'dominantMediaBox', property: 'visibleSubject',
        tolerance: 0, expected: agreed ? 'painted' : null, nodeState: agreed ? first.nodeState : null,
        ...(agreed && { referencePixels: [first.changed, second.changed], total: first.total }) });
    }
  }
  return plan;
}

const identity = check => [check.profile, check.state, check.role, check.property].join('/');

export function compareVisual(plan, candidateEvidence) {
  if (plan.version !== 1 || !Array.isArray(plan.checks) || !plan.checks.length) {
    throw new Error('Expected a version 1 visual plan with checks');
  }
  const candidate = visualPlan(candidateEvidence);
  const observations = new Map(candidate.checks.map(check => [identity(check), check]));
  const checks = [], excluded = [];
  for (const check of plan.checks) {
    if (Object.hasOwn(check, 'excludeReason')) {
      if (typeof check.excludeReason !== 'string' || !check.excludeReason.trim()) {
        throw new Error('excludeReason must be a nonblank string');
      }
      excluded.push(check);
      continue;
    }
    const { profile, expected, tolerance } = check;
    if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('Invalid visual tolerance');
    const context = plan.contexts?.[profile];
    const subject = check.property === 'visibleSubject';
    const observation = subject ? candidate.contexts[profile] && visibleImage(candidateEvidence.runs[profile])
      : observations.get(identity(check));
    const actual = observation?.expected ?? null;
    let reason;
    if (!context || !candidate.contexts[profile]) reason = 'Incomplete initial capture';
    else if (!isDeepStrictEqual(context, candidate.contexts[profile])) reason = 'Capture conditions differ';
    else if (subject && (!plan.journeys?.profiles?.[profile]?.sources || expected !== 'painted'))
      reason = 'Missing independent agreement on visible artwork';
    else if (subject && plan.journeys.profiles[profile].sources.includes(provenance(candidateEvidence.runs[profile])))
      reason = 'Reused reference profile';
    else if (!check.nodeState || !observation?.nodeState) reason = 'Missing or ambiguous role or state';
    else if (!isDeepStrictEqual(check.nodeState, observation.nodeState)) reason = 'Node state differs';
    else if (expected == null || actual == null) reason = 'Missing measurement';
    else if (check.property === 'subjectPresence' &&
        !comparableSubject(plan.canvasSubjects?.[profile], candidate.canvasSubjects?.[profile])) {
      reason = 'Missing reference structure or unsupported canvas change';
    }
    if (reason) {
      checks.push({ ...check, actual, status: 'unverified', reason });
      continue;
    }
    const passed = typeof expected === 'number' && typeof actual === 'number'
      ? Math.abs(actual - expected) <= tolerance : actual === expected;
    checks.push({ ...check, actual, status: passed ? 'passed' : 'failed',
      ...(subject && { actualPixels: observation.changed, ...(!passed && { reason: 'Subject missing' }) }) });
  }
  const report = { version: 1, checks, excluded };
  if (plan.lettering) {
    report.lettering = {};
    for (const [profile, expected] of Object.entries(plan.lettering)) {
      const comparable = candidate.contexts[profile] && isDeepStrictEqual(plan.contexts[profile], candidate.contexts[profile]);
      report.lettering[profile] = letteringDelivery(expected, comparable ? candidate.lettering?.[profile] : null);
    }
  }
  if (plan.media) {
    report.media = {};
    for (const [profile, request] of Object.entries(plan.media)) {
      if (request.requested !== 'video') continue;
      const run = candidateEvidence.runs?.[profile];
      const comparable = !request.ambiguous && candidate.contexts[profile] &&
        isDeepStrictEqual(plan.contexts[profile], candidate.contexts[profile]);
      const role = comparable && run.visual?.initial?.composition ? mediaRole(compositionSources(run)) : null;
      const fallback = candidateEvidence.settings?.reducedMotionProfile === profile ? run?.reduced?.fallback : null;
      report.media[profile] = videoDelivery(role, fallback, profile === 'desktop');
    }
  }
  if (plan.journeys) report.journeys = compareJourneys(plan, candidateEvidence, candidate.contexts);
  return report;
}
