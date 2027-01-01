import { scrollChecksum } from './capture-scope.mjs';
import { validLayerPaths } from './layer-paths.mjs';
import { isDeepStrictEqual } from 'node:util';
import { portableReveal } from './wheel-reveal.mjs';
import { portablePointer } from './pointer-follow.mjs';

const profiles = ['desktop', 'tablet', 'mobile'];
const typeRoles = ['display', 'heading', 'body', 'control'];
const regionRoles = ['headline', 'media', 'control'];
const record = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const only = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const oneOf = (...values) => value => values.includes(value);
const finite = Number.isFinite;
const nonnegative = value => finite(value) && value >= 0;
const ratio = value => nonnegative(value) && value <= 1;
const positive = value => finite(value) && value > 0;
const pair = (value, valid) => Array.isArray(value) && value.length === 2 && valid(value[0]) && valid(value[1]);
const box = value => Array.isArray(value) && value.length === 4 &&
  finite(value[0]) && finite(value[1]) && positive(value[2]) && positive(value[3]);
const tracks = value => Array.isArray(value) && value.length > 0 && value.length <= 12 && value.every(nonnegative);
const px = value => typeof value === 'string' && /^-?\d+(?:\.\d+)?px$/.test(value) ? Number(value.slice(0, -2)) : null;

function color(value) {
  if (typeof value !== 'string') return false;
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return true;
  const match = /^rgb(a?)\((\d{1,3}), *(\d{1,3}), *(\d{1,3})(?:, *(0(?:\.\d+)?|1))?\)$/.exec(value);
  return !!match && !!match[1] === !!match[5] && match.slice(2, 5).every(n => Number(n) <= 255);
}

const type = {
  genericFamily: ['keyword', oneOf('serif', 'sans-serif', 'monospace', 'system-ui', 'cursive', 'fantasy')],
  fontSize: ['px', nonnegative], lineHeight: ['px', nonnegative], letterSpacing: ['px', finite],
  fontWeight: ['number', value => positive(value) && value <= 1000],
  fontStyle: ['keyword', oneOf('normal', 'italic', 'oblique')],
  textTransform: ['keyword', oneOf('none', 'uppercase', 'lowercase', 'capitalize', 'full-width', 'full-size-kana')],
  color: ['css-color', color], backgroundColor: ['css-color', color],
};

export function portableLettering(source) {
  if (!['measured', 'ambiguous'].includes(source?.status)) return;
  const { status, hierarchy, placement } = source;
  const measured = status === 'measured';
  function role(part) {
    if (!['text', 'svg'].includes(part?.medium)) return;
    const paint = { medium: part.medium, ...(color(part.color) && { color: part.color }) };
    if (!measured) return paint;
    const { sizePx, lines, style, weight, trackingPx, lineHeightPx } = part;
    if (part.medium !== 'text' || !positive(sizePx) || !Number.isSafeInteger(lines) || lines < 1 ||
        !type.fontStyle[1](style) || !type.fontWeight[1](weight)) return;
    return { ...paint, sizePx, lines, style, weight, ...(finite(trackingPx) && { trackingPx }),
      ...(nonnegative(lineHeightPx) && { lineHeightPx }) };
  }
  const primary = role(source.primary), accent = role(source.accent);
  if (!primary || !accent) return;
  if (measured && (!['primary-larger', 'equal', 'accent-larger'].includes(hierarchy) ||
      !['inline', 'stacked'].includes(placement))) return;
  return { status, primary, accent, ...(measured && { hierarchy, placement }) };
}

const region = {
  box: ['px', box], clipped: ['px', box], viewportPct: ['%', box],
  textAlign: ['keyword', oneOf('left', 'right', 'center', 'start', 'end', 'justify')],
  candidates: ['count', value => Number.isSafeInteger(value) && value > 1],
};
const properties = {
  display: type, heading: type, body: type, control: { ...type, ...region }, headline: { ...region, ...type },
  media: { kind: ['keyword', oneOf('video')], box: region.box, clipped: region.clipped, viewportPct: region.viewportPct,
    headlineOverlap: ['keyword', oneOf('image-in-front')],
    imageDifferencePct: ['%', value => nonnegative(value) && value <= 100],
    cropAlignment: ['%', value => only(value, ['axis', 'percent']) && ['x', 'y'].includes(value.axis) &&
      nonnegative(value.percent) && value.percent <= 100],
    candidates: region.candidates, sharedWith: ['role', oneOf('headline', 'control')] },
  grid: { box: region.box, columns: ['px', tracks], rows: ['px', tracks], rowGap: ['px', nonnegative], columnGap: ['px', nonnegative] },
  page: { gap: ['px', nonnegative], radius: ['px', nonnegative], backgroundColor: type.backgroundColor },
  surface: { backgroundColor: type.backgroundColor }, text: { color: type.color },
};
const changed = { propertyChanged: ['keyword', oneOf('transform', 'opacity', 'clipPath', 'borderRadius', 'backgroundPosition')] };

const ambientTraits = {
  presence: ['moving', 'stationary'], continuity: ['smooth', 'stepped'],
  direction: ['down', 'up'], distribution: ['spread', 'localized'], occlusion: [],
};

export function ambientObservation(source) {
  return Object.fromEntries(Object.entries(ambientTraits).map(([key, values]) => {
    const value = source?.[key];
    const applicable = key === 'presence' || source?.presence === 'moving';
    return [key, applicable && values.includes(value) ? value : 'unverified'];
  }));
}

export function ambientRole(normal) {
  if (normal?.presence !== 'moving') return;
  return { role: 'ambient', ...ambientObservation(normal), reducedMotion: ambientObservation(normal.reducedMotion) };
}

function measurementSchema(role, state) {
  if (state === 'checkpoints' && role === 'page') return changed;
  if (state === 'sampled' && typeRoles.includes(role)) return type;
  if (state === 'initial' && typeof role === 'string' && Object.hasOwn(properties, role)) return properties[role];
}

const motion = {
  x: ['px', finite], y: ['px', finite], width: ['px', nonnegative], height: ['px', nonnegative],
  opacity: ['ratio', ratio],
};
for (const side of ['top', 'right', 'bottom', 'left']) {
  for (const unit of ['px', '%']) motion[`inset-${side}-${unit}`] = [unit, finite];
}

export const subjectPoses = ['left', 'center', 'right', 'front', 'side', 'back', 'open', 'closed'];
export const accentColors = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'magenta', 'black', 'white'];

export function validSubjectPair(value) {
  return pair(value, item => only(item, ['pose', 'emphasis']) &&
    subjectPoses.includes(item.pose) && accentColors.includes(item.emphasis)) &&
    value[0].pose !== value[1].pose && value[0].emphasis !== value[1].emphasis;
}

export const mediaTraits = {
  framing: ['wide-shot', 'medium-shot', 'close-up', 'extreme-close-up'],
  crop: ['contained', 'edge-bleed', 'masked', 'crop-left', 'crop-right', 'crop-both-sides', 'crop-top', 'crop-bottom'],
  perspective: ['front-view', 'side-view', 'three-quarter-view', 'low-angle', 'high-angle', 'overhead'],
  lighting: ['soft-light', 'hard-light', 'side-light', 'light-from-left', 'light-from-right', 'front-light', 'backlight', 'rim-light'],
  'painted scale': ['small', 'partial', 'dominant'],
  contrast: ['low-contrast', 'medium-contrast', 'high-contrast'],
  'text clearance': ['clear-left', 'clear-right', 'clear-above', 'clear-below', 'clear-center'],
  'headline stacking': ['text-overlay', 'subject-over-headline'],
  'focal color': [...accentColors, 'teal', 'brown', 'gray', 'pink'].map(color => `${color}-fill`),
};

export const detailTraits = {
  typography: { field: 'fineTypography', labels: ['fine-strokes-on-captions', 'wide-tracking-on-header-labels'],
    legacy: ['fine-strokes', 'thin-strokes'] },
  rules: { field: 'rulesAndBorders', labels: ['hairline-rule-below-header', 'vertical-rule-between-columns'],
    legacy: ['hairline', 'hairline-rule'] },
  borders: { field: 'rulesAndBorders', labels: ['thin-border-around-header-action', 'thin-border-around-media'],
    legacy: ['rounded', 'square'] },
  shadows: { field: 'localTreatments', labels: ['soft-shadow-below-header', 'soft-shadow-under-card'] },
  textures: { field: 'localTreatments', labels: ['fine-grain-on-background', 'striped-texture-on-panel'] },
  controls: { field: 'smallControls', labels: ['thin-progress-indicator-below-header', 'small-button-at-header-right'] },
  iconography: { field: 'smallControls', labels: ['arrow-after-button-label', 'menu-icon-at-header-right'] },
};

export const artDirection = {
  typography: ['serif', 'sans-serif', 'monospace', 'condensed-bold-uppercase', 'tiny-utility-type',
    'wide-light-uppercase', 'high-contrast-serif', 'rounded-geometric-type', 'hand-lettered-display'],
  palette: ['muted-cool-pastel', 'warm-dark-type', 'muted-warm-pastel', 'bright-primary-colors',
    'earth-tones', 'monochrome-grays', 'light-type-on-dark', 'neon-accents'],
  surfaces: ['watercolor-washes', 'broken-translucent-brushwork', 'paper-grain', 'scattered-flecks',
    'atmospheric-depth', 'layered-full-bleed', 'flat-vector-shapes', 'crisp-line-art', 'photographic-texture',
    'glossy-render', 'hard-edged-collage', 'smooth-gradient'],
};

export const sceneTraits = [
  ...mediaTraits.framing, ...mediaTraits.perspective,
  'camera-still', 'camera-push-in', 'camera-pull-back', 'camera-rotation', 'rise-to-overhead',
  'pan-left', 'pan-right', 'tilt-up', 'tilt-down', 'depth-parallax',
  'same-subject', 'subject-enters', 'subject-exits', 'subject-changes', 'subject-turns',
  'floating-particles', 'background-shifts', 'scene-cut', 'cross-fade',
  'light-brightens', 'light-dims', 'colors-warm', 'colors-cool', 'subject-grows', 'subject-shrinks',
  'title-center', 'title-top', 'title-bottom', 'title-left', 'title-right', 'title-exits',
  'caption-center', 'caption-left', 'caption-right', 'caption-bottom', 'caption-exits',
  'action-panel', 'action-panel-exits', 'clear-view',
];

export function validSceneTraits(traits) {
  return Array.isArray(traits) && traits.length > 0 && traits.length <= sceneTraits.length &&
    new Set(traits).size === traits.length && Array.from(traits).every(label => sceneTraits.includes(label));
}

function validFixedOpening(opening) {
  if (!only(opening, ['response', 'palette', 'steps', 'scenes'])) return false;
  const { response, palette, steps, scenes } = opening;
  return response === 'fixed-scene-changed' && Number.isSafeInteger(steps) && steps >= 1 && steps <= 17 &&
    Array.isArray(palette) && palette.length >= 1 && palette.length <= 8 &&
    Array.from(palette).every(value => typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)) &&
    (!('scenes' in opening) || (Array.isArray(scenes) && scenes.length >= 1 && scenes.length <= steps &&
      Array.from(scenes).every((scene, index) => only(scene, ['ordinal', 'traits']) &&
        scene.ordinal === index + 1 && validSceneTraits(scene.traits))));
}

const observations = {
  structure: { opening: ['one-column', 'two-column', 'centered', 'asymmetric', 'centered-headline', 'aligned-groups'] },
  art: { ...artDirection, media: Object.values(mediaTraits).flat() },
  typography: { classification: ['serif', 'sans-serif', 'monospace'] },
  openingReveal: { visualReveal: ['fade-in', 'scale-up', 'scale-down'] },
  openingScroll: { typographicExit: ['text-moves-left', 'text-moves-right', 'text-moves-up', 'text-moves-down'] },
};
const phaseFor = role => role === 'openingReveal' ? 'entry' : role === 'openingScroll' ? 'scroll' : undefined;

export const observationLabel = detail => detail.trim().toLowerCase().replace(/\.$/, '').replaceAll(' ', '-');
export const isMediaDetail = detail => observations.art.media.includes(observationLabel(detail));
export const requiresVisiblePaint = label => label === 'subject-over-headline' || mediaTraits['focal color'].includes(label);

function validDetail(field, value, state) {
  if (state !== undefined && state !== 'initial') return false;
  return Object.values(detailTraits).some(trait => trait.field === field &&
    (trait.legacy?.includes(value) || (state === 'initial' && trait.labels.includes(value))));
}

export function misplacedDetail(field, detail) {
  const value = observationLabel(detail);
  return Object.values(detailTraits).some(trait => trait.field !== field && trait.labels.includes(value));
}

function validObservation(item, measured) {
  if (!record(item)) return false;
  const { role, field, profile, phase, confidence, value, state } = item;
  const scope = role === 'details' ? ['state'] : phaseFor(role) ? ['phase'] : [];
  if (!only(item, ['role', 'field', 'profile', 'confidence', 'value', ...scope]) ||
      !profiles.includes(profile) || measured[profile]?.status !== 'observed' ||
      !['observed', 'inferred'].includes(confidence) || phase !== phaseFor(role)) return false;
  if (role === 'details') return validDetail(field, value, state);
  if (role === 'art' && field === 'media' && requiresVisiblePaint(value) && confidence !== 'observed') return false;
  return typeof role === 'string' && Object.hasOwn(observations, role) &&
    typeof field === 'string' && Object.hasOwn(observations[role], field) && observations[role][field].includes(value);
}

function projectProfile(run, architecture, name) {
  if (run.status === 'unavailable') return { status: 'unavailable' };
  const { scrollJourney: journey, layerPaths } = architecture ?? {};
  const measurements = [];
  function add(role, values, state = 'initial') {
    const schema = measurementSchema(role, state);
    const entries = Object.entries(schema).flatMap(([key, [unit, valid]]) => {
      const value = values[key];
      return valid(value) ? [[key, { value, unit }]] : [];
    });
    if (entries.length) measurements.push({ role, state, properties: Object.fromEntries(entries) });
  }
  for (const role of regionRoles) {
    if (run.layout?.roles?.[role]) add(role, run.layout.roles[role]);
  }
  for (const grid of run.layout?.grids ?? []) add('grid', grid);
  for (const role of typeRoles) {
    for (const style of run.typography?.[role] ?? []) {
      add(role, {
        fontSize: px(style.size), lineHeight: px(style.lineHeight), letterSpacing: px(style.tracking),
        fontWeight: typeof style.weight === 'string' && /^\d+(?:\.\d+)?$/.test(style.weight) ? Number(style.weight) : null,
        fontStyle: style.fontStyle, textTransform: style.transform, color: style.color, backgroundColor: style.backgroundColor,
      }, 'sampled');
    }
  }
  for (const role of ['headline', 'body', 'control']) {
    for (const style of run.openingTypography?.roles?.[role]?.samples ?? []) {
      add(role, { fontSize: style.sizePx, lineHeight: style.lineHeightPx, letterSpacing: style.trackingPx,
        fontWeight: style.weight, fontStyle: style.style, textTransform: style.caseTransform, genericFamily: style.genericHint });
    }
  }
  for (const backgroundColor of run.colors?.page ?? []) add('page', { backgroundColor });
  for (const backgroundColor of run.colors?.surfaces ?? []) add('surface', { backgroundColor });
  for (const color of run.colors?.text ?? []) add('text', { color });
  for (const gap of run.gaps ?? []) add('page', { gap: px(gap) });
  for (const radius of run.radii ?? []) add('page', { radius: px(radius) });
  for (const propertyChanged of run.observedMotionProperties ?? []) add('page', { propertyChanged }, 'checkpoints');

  const targets = new Map();
  const channels = (run.openingSequence?.tracks ?? []).map(track => {
    const { role, id, property, samples, onsetMs, durationMs, staggerMs, easing } = track;
    if (!targets.has(id)) targets.set(id, targets.size + 1);
    return { role, target: targets.get(id), state: 'entry', coverage: run.openingSequence.status,
      property, unit: motion[property]?.[0], timeUnit: 'ms', samples,
      ...(onsetMs && { onsetMs }), ...(durationMs && { durationMs }), ...(staggerMs && { staggerMs }), ...(easing && { easing }) };
  });
  const result = { status: 'observed', viewport: { unit: 'px', value: run.viewport }, measurements };
  const lettering = portableLettering(run.lettering);
  if (lettering) result.lettering = lettering;
  if (channels.length) result.channels = channels;
  const ambient = name === 'desktop' && ambientRole(run.ambient);
  if (ambient) result.ambient = ambient;
  const reveal = name === 'desktop' && portableReveal(run.wheelReveal);
  if (reveal) result.wheelReveal = reveal;
  const pointer = name === 'desktop' && portablePointer(run.pointerFollow);
  if (pointer) result.pointerFollow = pointer;
  if (journey?.status === 'observed') {
    result.scroll = journey.tracks.map(({ role, intervals }) => ({
      role, state: 'scroll', input: journey.inputMethod, unit: 'px',
      intervals: intervals.map(({ kinds, progress, dx, screenDy, scrollDy, residual, opacity, positioning }) => ({
        kinds, progress, dx, screenDy, scrollDy, residual,
        ...(opacity && { opacity }), ...(positioning && { positioning }),
      })),
    }));
  }
  if (layerPaths) result.layerPaths = layerPaths;
  if (result.scroll || layerPaths) {
    result.scrollReceipt = scrollChecksum(name, run.viewport, result.scroll, layerPaths);
  }
  return result;
}

export function projectObservation({ role, field, profile, phase, state, confidence, detail }, measured) {
  if (typeof detail !== 'string') return null;
  const value = observationLabel(detail);
  const item = { role, field, profile, confidence, value, ...(phase !== undefined && { phase }),
    ...(state !== undefined && { state }) };
  return validObservation(item, measured) ? item : null;
}

export function buildSpec(brief, interpretations = [], fixedOpening) {
  if (brief?.version !== 1) throw new Error('Unsupported portable brief version. Expected version 1.');
  if (!only(brief.profiles, profiles)) throw new Error('Invalid portable brief profiles.');
  const measured = Object.fromEntries(Object.entries(brief.profiles).map(([name, run]) =>
    [name, projectProfile(run, brief.orderedScroll?.[name]?.architecture, name)]));
  if (fixedOpening !== undefined) {
    if (measured.desktop?.status !== 'observed' || !only(fixedOpening, ['response', 'palette', 'steps'])) {
      throw new Error('Invalid portable spec. Expected a fixed opening for an observed desktop.');
    }
    const scenes = interpretations.filter(item => item.role === 'motion' && item.field === 'scene' &&
      item.profile === 'desktop' && item.confidence === 'observed')
      .map(({ ordinal, detail }) => ({ ordinal, traits: detail }));
    measured.desktop.fixedOpening = { ...fixedOpening, ...(scenes.length && { scenes }) };
  }
  for (const [profile, run] of Object.entries(measured)) {
    const pairs = interpretations.filter(item => item.role === 'art' && item.field === 'samePrimarySubject' &&
      item.profile === profile && item.confidence === 'observed');
    if (run.status === 'observed' && pairs.length === 1 && validSubjectPair(pairs[0].detail)) {
      run.samePrimarySubject = pairs[0].detail;
    }
  }
  const readings = interpretations.map(item => projectObservation(item, measured)).filter(Boolean);
  return validateSpec(structuredClone({ version: 1, profiles: measured, interpretations: readings }));
}

function validMeasurement(item) {
  if (!only(item, ['role', 'state', 'properties'])) return false;
  const { role, state, properties: values } = item;
  const schema = measurementSchema(role, state);
  const image = values?.cropAlignment || values?.imageDifferencePct || values?.headlineOverlap;
  if ((values?.kind || image) && (values.candidates || values.sharedWith)) return false;
  if (values?.kind && image) return false;
  if (values?.headlineOverlap && !values.imageDifferencePct) return false;
  return schema && record(values) && Object.keys(values).length > 0 && Object.entries(values).every(([key, entry]) => {
    if (!Object.hasOwn(schema, key) || !only(entry, ['unit', 'value'])) return false;
    const [unit, valid] = schema[key];
    return entry.unit === unit && valid(entry.value);
  });
}

function validChannel(channel) {
  if (!only(channel, ['role', 'target', 'state', 'coverage', 'property', 'unit', 'timeUnit', 'samples',
    'onsetMs', 'durationMs', 'staggerMs', 'easing'])) return false;
  const { role, target, state, property, unit, timeUnit, samples } = channel;
  if (!['text', 'visual'].includes(role) || !Number.isSafeInteger(target) || target < 1 || state !== 'entry' ||
      !['sampled', 'partial'].includes(channel.coverage) ||
      typeof property !== 'string' || !Object.hasOwn(motion, property) || unit !== motion[property][0] || timeUnit !== 'ms' ||
      !Array.isArray(samples) || samples.length < 2 || samples.length > 34) return false;
  const valid = motion[property][1];
  for (const [index, sample] of samples.entries()) {
    if (!Array.isArray(sample) || sample.length !== 2 || !nonnegative(sample[0]) || !valid(sample[1]) ||
        (index > 0 && sample[0] <= samples[index - 1][0])) return false;
  }
  for (const key of ['onsetMs', 'durationMs', 'staggerMs']) {
    if (key in channel && (!pair(channel[key], nonnegative) || channel[key][0] > channel[key][1])) return false;
  }
  return samples.some(([, value]) => value !== samples[0][1]) &&
    (!('easing' in channel) || ['linear-like', 'ease-in-like', 'ease-out-like'].includes(channel.easing));
}

function validInterval(interval) {
  if (!only(interval, ['kinds', 'progress', 'dx', 'screenDy', 'scrollDy', 'residual', 'opacity', 'positioning'])) return false;
  const { kinds, progress, dx, screenDy, scrollDy, residual } = interval;
  return Array.isArray(kinds) && kinds.length > 0 && kinds.every(oneOf('horizontal', 'opacity', 'pin', 'vertical-parallax')) &&
    pair(progress, ratio) && progress[0] <= progress[1] && finite(dx) && finite(screenDy) && positive(scrollDy) && finite(residual) &&
    (kinds.includes('opacity') ? pair(interval.opacity, ratio) : !('opacity' in interval)) &&
    (kinds.includes('pin') ? ['sticky', 'transformed'].includes(interval.positioning) : !('positioning' in interval));
}

function validScroll(track) {
  return only(track, ['role', 'state', 'input', 'unit', 'intervals']) && track.state === 'scroll' &&
    ['text', 'media', 'layer'].includes(track.role) && ['wheel', 'touch', 'unknown'].includes(track.input) &&
    track.unit === 'px' && Array.isArray(track.intervals) && track.intervals.length > 0 &&
    track.intervals.length <= 6 && track.intervals.every(validInterval);
}

function validProfile([name, run]) {
  if (run?.status === 'unavailable') return only(run, ['status']);
  return only(run, ['status', 'viewport', 'measurements', 'channels', 'scroll', 'scrollReceipt', 'layerPaths', 'ambient', 'wheelReveal', 'pointerFollow', 'lettering', 'samePrimarySubject', 'fixedOpening']) && run.status === 'observed' &&
    (!('fixedOpening' in run) || (name === 'desktop' && validFixedOpening(run.fixedOpening))) &&
    (!('samePrimarySubject' in run) || validSubjectPair(run.samePrimarySubject)) &&
    only(run.viewport, ['unit', 'value']) && run.viewport.unit === 'px' && pair(run.viewport.value, positive) &&
    Array.isArray(run.measurements) && run.measurements.every(validMeasurement) &&
    (!('lettering' in run) || (record(run.lettering) && isDeepStrictEqual(run.lettering, portableLettering(run.lettering)))) &&
    (!('ambient' in run) || (name === 'desktop' && record(run.ambient) && isDeepStrictEqual(run.ambient, ambientRole(run.ambient)))) &&
    (!('pointerFollow' in run) || (name === 'desktop' && record(run.pointerFollow) &&
      isDeepStrictEqual(run.pointerFollow, portablePointer(run.pointerFollow)))) &&
    (!('wheelReveal' in run) || (name === 'desktop' && record(run.wheelReveal) &&
      isDeepStrictEqual(run.wheelReveal, portableReveal(run.wheelReveal)))) &&
    (!('scroll' in run) || (Array.isArray(run.scroll) && run.scroll.length > 0 &&
      run.scroll.length <= 24 && run.scroll.every(validScroll))) &&
    (!('layerPaths' in run) || validLayerPaths(run.layerPaths, run.viewport.value, name)) &&
    (run.scroll || run.layerPaths ? run.scrollReceipt === scrollChecksum(name, run.viewport.value, run.scroll, run.layerPaths)
      : !('scrollReceipt' in run)) &&
    (!('channels' in run) || (Array.isArray(run.channels) && run.channels.length > 0 &&
      run.channels.length <= 32 && run.channels.every(validChannel)));
}

export function validateSpec(spec) {
  if (spec?.version !== 1) throw new Error('Unsupported portable spec version. Expected version 1.');
  if (!only(spec, ['version', 'profiles', 'interpretations']) || !only(spec.profiles, profiles) ||
      !Object.entries(spec.profiles).every(validProfile) || !Object.values(spec.profiles).some(run => run.status === 'observed') ||
      !Array.isArray(spec.interpretations) || !spec.interpretations.every(item => validObservation(item, spec.profiles))) {
    throw new Error('Invalid portable spec. Expected closed profiles, measurements, channels and interpretations.');
  }
  return spec;
}
