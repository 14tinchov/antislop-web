import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pngjs from 'pngjs';
import { verifyFixedFrames } from './fixed-scene.mjs';
import { portableTypography } from './typography.mjs';

const { PNG } = pngjs;
export const profiles = ['desktop', 'tablet', 'mobile'];
export const agentProfiles = ['desktop', 'mobile'];
export const scope = (profile, scene, state, semanticRole) => ({ profile, scene, state, semanticRole });
const mediaKinds = ['img', 'svg', 'video', 'canvas', 'css-image', 'gradient'];
const n = x => Number.isFinite(x) ? x : null;
const pct = x => Number.isFinite(x) && x >= 0 && x <= 100 ? x : null;
const pick = (x, values) => values.includes(x) ? x : null;
const px = x => typeof x === 'string' && /^-?\d+(?:\.\d+)?px$/.test(x) ? n(Number(x.slice(0, -2))) : null;

export async function loadFixedOpening(capture, directory) {
  const run = capture.runs?.desktop;
  if (!directory || run?.status !== 'captured' || !run.fixedScene ||
      run.checkpoints?.length !== 1 || run.checkpoints[0]?.action !== 'initial') return null;
  const bytes = await verifyFixedFrames({ ...capture, runs: { ...capture.runs } }, directory);
  if (!bytes) return null;
  const file = run.checkpoints[0].screenshot;
  try {
    const png = PNG.sync.read(bytes);
    if (png.width !== run.viewport[0] || png.height !== run.viewport[1]) return null;
    return { id: 'desktop-initial', file, png, profile: 'desktop', state: 'initial', timeMs: null, scrollY: 0 };
  } catch {
    return null;
  }
}

export async function loadFrames(capture, directory) {
  return (await Promise.all(agentProfiles.flatMap(profile => {
    const run = capture.runs?.[profile];
    if (run?.status !== 'captured') return [];
    if (run.fixedScene) return profile === 'desktop' ? [loadFixedOpening(capture, directory)] : [];
    return ['arrival', 'initial'].map(async state => {
      const source = state === 'arrival' ? run.arrival : run.checkpoints?.find(point => point.action === state);
      const id = `${profile}-${state}`, file = `${id}.png`;
      if (source?.screenshot !== file || !directory) return null;
      try {
        const png = PNG.sync.read(await readFile(join(directory, file)));
        return { id, file, png, profile, state, timeMs: n((source.late ?? source).time),
          scrollY: n((source.late ?? source).scrollY) };
      } catch {
        return null;
      }
    });
  }))).filter(Boolean);
}

export async function writeSheet(path, frames) {
  if (!frames.length) return undefined;
  const width = 650, height = 465, cols = Math.min(2, frames.length);
  const sheet = new PNG({ width: width * cols, height: height * Math.ceil(frames.length / cols) });
  sheet.data.fill(224);
  for (const [i, { png }] of frames.entries()) {
    const scale = Math.min((width - 16) / png.width, (height - 16) / png.height, 1);
    const w = Math.max(1, Math.floor(scale * png.width)), h = Math.max(1, Math.floor(scale * png.height));
    const x0 = (i % cols) * width + Math.floor((width - w) / 2);
    const y0 = Math.floor(i / cols) * height + Math.floor((height - h) / 2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = 4 * (Math.floor(y / scale) * png.width + Math.floor(x / scale));
      const b = 4 * ((y + y0) * sheet.width + x + x0);
      png.data.copy(sheet.data, b, a, a + 4);
    }
  }
  await writeFile(path, PNG.sync.write(sheet));
  return path;
}

export function atlas(frames) {
  const cells = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  return frames.map(({ id, profile, state, timeMs, scrollY }, i) =>
    ({ cell: cells[i], id, profile, checkpoint: state, timeMs, scrollY }));
}

function box(value) {
  return { centerX: pick(value.centerX, ['left', 'center', 'right']), topPct: pct(value.topPct),
    widthPct: pct(value.widthPct), heightPct: pct(value.heightPct), boxAreaPct: pct(value.boxAreaPct) };
}

export function collectMeasurements(capture, measured, index) {
  const readings = [];
  for (const profile of profiles) {
    const run = capture.runs?.[profile];
    if (run?.status !== 'captured') continue;
    const c = `/runs/${profile}`, m = `/profiles/${profile}`;
    const put = (suffix, role, property, value, pointer, method, scene = 'opening', state = 'initial') => {
      const id = `${profile}.${suffix}`, ref = `measurement:${id}`, traitScope = scope(profile, scene, state, role);
      index[ref] = { kind: 'measurement', file: pointer.startsWith(c) ? 'evidence.json.gz' : 'style.json', pointer, method, scope: traitScope };
      readings.push({ id, scope: traitScope, property, confidence: 'measured', value, evidence: [ref] });
    };
    const style = measured?.profiles?.[profile];
    const primary = style?.visual?.initial ?? run.visual?.initial;
    const visual = `${style?.visual?.initial ? m : c}/visual/initial`;
    const viewport = run.viewport;
    if (viewport?.length === 2 && viewport.every(x => Number.isFinite(x) && x > 0)) {
      put('viewport', 'page', 'viewportPx', viewport.slice(), `${c}/viewport`, 'browser-viewport');
      if (n(run.height) !== null) put('depth', 'page', 'pageHeightInScreens',
        Math.round(run.height / viewport[1] * 10) / 10, `${c}/height`, 'document-scroll-height-over-viewport');
    }
    const { composition, rendered } = primary ?? {};
    if (composition?.headline) put('headline-box', 'headline', 'visibleTextBox', {
      ...box(composition.headline), fontPx: n(composition.headline.fontPx),
    }, `${visual}/composition/headline`, 'clipped-text-dom-box');
    if (mediaKinds.includes(composition?.dominantMediaBox?.kind)) {
      const b = composition.dominantMediaBox;
      put('media-box', 'primary-media', 'visibleMediaBox', {
        ...box(b), kind: b.kind, clipPathDeclared: b.clipped === true, filterDeclared: b.filtered === true,
        fit: pick(b.fit, ['fill', 'contain', 'cover', 'none', 'scale-down']),
      }, `${visual}/composition/dominantMediaBox`, 'clipped-dom-box-not-painted-subject');
    }
    if (rendered?.tonePct) put('opening-pixels', 'page', 'screenshotTone', {
      tonePct: Object.fromEntries(['dark', 'mid', 'light'].map(key => [key, pct(rendered.tonePct[key])])),
      swatches: (rendered.swatches ?? []).slice(0, 3).filter(({ rgb }) => rgb?.length === 3 &&
        rgb.every(x => Number.isInteger(x) && x >= 0 && x <= 255)).map(({ rgb, areaPct }) => ({ rgb, areaPct: pct(areaPct) })),
      contrastAgainstGround: rendered.contrastAgainstGround ? {
        ...box(rendered.contrastAgainstGround), pixelAreaPct: pct(rendered.contrastAgainstGround.pixelAreaPct),
      } : null,
    }, `${visual}/rendered`, 'screenshot-pixels-not-role-segmented');

    let type;
    try { type = portableTypography(run); } catch { type = { status: 'unavailable' }; }
    if (type.status === 'sampled') {
      if (type.declaredFaces.length) put('declared-faces', 'typography', 'declaredFontFaces',
        type.declaredFaces.slice(0, 8), `${c}/typography/faces`, 'css-font-face-set-not-rendered');
      for (const role of ['headline', 'body', 'control']) {
        for (const [i, { rendered: used, geometry, ...css }] of type.roles[role].samples.slice(0, 2).entries()) {
          const path = `${c}/typography/roles/${role}/samples/${i}`;
          put(`${role}-type-${i + 1}-css`, role, 'computedTypography', css, `${path}/css`, 'computed-css-stack-and-metrics');
          put(`${role}-type-${i + 1}-cdp`, role, 'renderedTypography', used, `${path}/rendered`, 'CDP.CSS.getPlatformFontsForNode');
        }
      }
    } else {
      for (const role of ['display', 'heading', 'body', 'control']) {
        const row = style?.typography?.[role]?.styles?.[0];
        if (!row || typeof row !== 'object') continue;
        const family = typeof row.family === 'string' && /^[\p{L}\p{M}\p{N} _-]{1,80}$/u.test(row.family) ? row.family : null;
        put(`${role}-legacy-type`, role, 'legacyComputedTypography', {
          family, sizePx: px(row.size), lineHeightPx: px(row.lineHeight), lineHeightNormal: row.lineHeight === 'normal',
          trackingPx: row.tracking === 'normal' ? 0 : px(row.tracking),
          weight: typeof row.weight === 'string' && /^\d{1,4}$/.test(row.weight) ? Number(row.weight) : n(row.weight),
        }, `${m}/typography/${role}/styles/0`, 'legacy-css-recipe-not-rendered');
      }
    }
    for (const [i, point] of (run.checkpoints ?? []).entries()) {
      const y = n(point.late?.scrollY);
      if (y === null || !['initial', 'after-one-screen', 'middle', 'bottom'].includes(point.action)) continue;
      put(`scroll-${point.action}`, 'page', 'checkpointScrollYPx', y, `${c}/checkpoints/${i}/late/scrollY`,
        'window-scroll-to-not-user-input', point.action === 'initial' ? 'opening' : 'scroll', point.action);
    }
    for (const [key, input] of [['wheel', 'mouse-wheel'], ['touch', 'touch-swipe']]) {
      const probe = run[key];
      const initial = probe?.samples?.[0], last = probe?.samples?.at(-1);
      if (probe?.status !== 'sampled' || probe.samples?.length < 2 || !Number.isFinite(initial?.scrollY) ||
          !Number.isFinite(last?.scrollY)) continue;
      put(key, 'page', 'scrollInput', {
        input, inputPx: n(probe.input?.deltaY), trusted: probe.event?.trusted === true,
        prevented: typeof probe.event?.defaultPrevented === 'boolean' ? probe.event.defaultPrevented : null,
        documentDeltaPx: last.scrollY - initial.scrollY,
        nestedDeltaPx: Number.isFinite(last.nestedY) && Number.isFinite(initial.nestedY) ? last.nestedY - initial.nestedY : null,
      }, `${c}/${key}`, 'browser-input-probe', 'opening', 'probed');
    }
    for (const role of ['hover', 'focus', 'menu']) {
      const probe = run.interactions?.[role];
      if (probe?.status !== 'sampled') continue;
      const flags = sample => Object.fromEntries(['focused', 'focusVisible', 'hovered', 'expanded', 'controlledVisible']
        .filter(key => typeof sample?.[key] === 'boolean').map(key => [key, sample[key]]));
      const before = flags(probe.before), after = flags(probe.after);
      if (!Object.keys(before).length || !Object.keys(after).length) continue;
      put(role, role, 'controlProbe', {
        method: pick(probe.method, ['locator-focus', 'hover', 'navigation-disclosure-click', 'native-disclosure-property',
          'keyboard-tab', 'mouse-hover', 'touch-tap']), before, after,
      }, `${c}/interactions/${role}`, 'browser-control-probe', 'opening', 'probed');
    }
  }
  return readings;
}

export function visualSignals(capture, measurements) {
  return agentProfiles.flatMap(profile => {
    const run = capture.runs?.[profile];
    if (run?.status !== 'captured') return [];
    const box = measurements.find(t => t.id === `${profile}.media-box`), pixels = measurements.find(t => t.id === `${profile}.opening-pixels`);
    const [w, h] = run.viewport ?? [];
    const surfaces = (run.samples ?? []).flatMap((sample, i) => {
      if (!['canvas', 'video', 'svg'].includes(sample.tag) || !sample.viewportBox || !(w > 0 && h > 0)) return [];
      const [, , width, height] = sample.viewportBox;
      const boxAreaPct = Math.round(width * height / (w * h) * 100);
      return boxAreaPct >= 25 ? [{ kind: sample.tag, boxAreaPct, pointer: `/runs/${profile}/samples/${i}/viewportBox` }] : [];
    }).sort((a, b) => b.boxAreaPct - a.boxAreaPct).slice(0, 2);
    const area = box?.value.boxAreaPct, contrast = pixels?.value.contrastAgainstGround?.pixelAreaPct;
    const large = Number.isFinite(area) && area >= 35;
    const flags = [surfaces.length || (large && ['canvas', 'video', 'svg'].includes(box?.value.kind)) ? 'large-complex-media' : null,
      large && Number.isFinite(contrast) && contrast <= area / 3 ? 'box-and-contrasting-pixels-diverge' : null,
      large && (box?.value.clipPathDeclared || box?.value.filterDeclared) ? 'large-clipped-or-filtered-media' : null].filter(Boolean);
    return [{ profile, flags, box, pixels, surfaces }];
  });
}
