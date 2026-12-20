import { consentPanels } from './editorial-state.mjs';

const roles = ['headline', 'body', 'control'];
const sampleLimit = 4;
const faceLimit = 24;
const round = n => Math.round(n * 100) / 100;

function openingTypography({ roleNames, limit, faceCap, withNodes, panels }) {
  const roles = Object.fromEntries(roleNames.map(role => [role, []]));
  const heading = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  const control = 'a[href],button,summary,input,textarea,select,[role="button"],[role="link"],[role="tab"]';
  const px = value => value.endsWith('px') ? parseFloat(value) : null;
  const range = document.createRange();
  const clips = new Map();
  const clipFor = element => {
    if (!clips.has(element)) {
      const css = getComputedStyle(element);
      const box = css.display !== 'inline' && css.display !== 'contents';
      const x = box && css.overflowX !== 'visible', y = box && css.overflowY !== 'visible';
      clips.set(element, x || y ? { x, y, rect: element.getBoundingClientRect() } : null);
    }
    return clips.get(element);
  };
  function visibleWidth(rect, node) {
    let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    for (let el = node; el && el !== document.body && right > left && bottom > top; el = el.parentElement) {
      const clip = clipFor(el);
      if (clip?.x) {
        left = Math.max(left, clip.rect.left);
        right = Math.min(right, clip.rect.right);
      }
      if (clip?.y) {
        top = Math.max(top, clip.rect.top);
        bottom = Math.min(bottom, clip.rect.bottom);
      }
    }
    return right > left && bottom > top ? right - left : 0;
  }
  const elements = document.body?.querySelectorAll('*') ?? [];
  const scanLimit = 12000;
  for (let i = 0; i < Math.min(elements.length, scanLimit); i++) {
    const node = elements[i];
    if (panels.some(panel => panel.contains(node))) continue;
    const direct = [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim());
    const field = node.matches('input:not([type="hidden"]),textarea,select');
    if (!direct.length && !field) continue;
    if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) continue;
    const widths = direct.flatMap(child => {
      range.selectNodeContents(child);
      return [...range.getClientRects()].map(rect => visibleWidth(rect, node));
    }).filter(width => width > 0);
    if (!widths.length && !(field && visibleWidth(node.getBoundingClientRect(), node))) continue;
    const css = getComputedStyle(node);
    const sizePx = px(css.fontSize);
    const semantic = node.closest(heading);
    const role = semantic ? 'headline' : node.closest(control) ? 'control'
      : sizePx >= 26 ? 'headline' : 'body';
    const font = {
      stack: css.fontFamily, sizePx, lineHeight: css.lineHeight, lineHeightPx: px(css.lineHeight),
      trackingPx: css.letterSpacing === 'normal' ? 0 : px(css.letterSpacing), weight: Number(css.fontWeight),
      style: css.fontStyle, stretch: css.fontStretch, variation: css.fontVariationSettings,
      opticalSizing: css.fontOpticalSizing, sizeAdjust: css.fontSizeAdjust, transform: css.textTransform,
    };
    roles[role].push({ node, css: font, mixedDescendants: !!node.firstElementChild,
      geometry: field ? null : { rectsInViewport: widths.length, widestRectPx: Math.round(Math.max(...widths)) },
      rank: role === 'headline' ? sizePx : 0 });
  }
  const nodes = {};
  function lettering() {
    const headings = new Set(roles.headline.map(({ node }) => node.closest('h1')).filter(Boolean));
    if (headings.size !== 1 || elements.length > scanLimit) return;
    const [heading] = headings;
    const parts = [...heading.childNodes].filter(node => node.nodeType === Node.TEXT_NODE
      ? node.textContent.trim() : node instanceof Element && node.localName !== 'br');
    if (parts.length !== 2 || document.fonts.status !== 'loaded') return;
    for (let node = heading; node; node = node.parentElement) {
      if (node.getAnimations({ subtree: node === heading }).some(a => a.playState === 'running' || a.pending)) return;
    }
    function solidColor(element, value) {
      for (let node = element; node; node = node.parentElement) {
        const css = getComputedStyle(node);
        if (css.filter !== 'none' || css.opacity !== '1' || css.mixBlendMode !== 'normal' ||
            css.maskImage !== 'none' || css.clipPath !== 'none') return null;
      }
      return value;
    }
    function alignment({ textAlign, direction }) {
      if (textAlign === 'center') return 'center';
      const fromRight = textAlign === 'right' || (textAlign === 'start' && direction === 'rtl') ||
        (textAlign === 'end' && direction === 'ltr');
      return fromRight ? 'right' : 'left';
    }
    function part(node, id) {
      const svg = node instanceof SVGSVGElement;
      const visibility = { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true };
      if (svg && (!node.checkVisibility(visibility) || !visibleWidth(node.getBoundingClientRect(), node))) return;
      const element = svg ? node.firstElementChild : node instanceof Element ? node : heading;
      const text = node.nodeType === Node.TEXT_NODE ? node : element?.firstChild;
      if (svg && (node.childElementCount !== 1 || element.localName !== 'text' ||
          element.childNodes.length !== 1 || text.nodeType !== Node.TEXT_NODE)) {
        return { medium: 'svg' };
      }
      if (!text || text.nodeType !== Node.TEXT_NODE || !text.textContent.trim() ||
          (element !== heading && element.childNodes.length !== 1) ||
          !element.checkVisibility(visibility)) return;
      range.selectNodeContents(text);
      const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
      if (!rects.length || rects.some(rect => !visibleWidth(rect, element))) return;
      const css = getComputedStyle(element);
      if (svg) return { medium: 'svg', color: css.stroke === 'none' && css.fillOpacity === '1' ? solidColor(element, css.fill) : null };
      if (css.writingMode !== 'horizontal-tb') return;
      nodes[id] = text;
      return { id, medium: 'text', color: solidColor(element, css.webkitTextFillColor), sizePx: px(css.fontSize),
        anchor: alignment(css.display === 'inline' ? getComputedStyle(heading) : css),
        left: Math.min(...rects.map(rect => rect.left)), right: Math.max(...rects.map(rect => rect.right)),
        style: css.fontStyle, weight: Number(css.fontWeight), lineHeightPx: px(css.lineHeight),
        trackingPx: css.letterSpacing === 'normal' ? 0 : px(css.letterSpacing),
        lines: new Set(rects.map(rect => rect.top)).size, height: rects[0].height,
        top: rects[0].top, bottom: rects.at(-1).bottom };
    }
    const primary = part(parts[0], 'primary'), accent = part(parts[1], 'accent');
    if (!primary || !accent) return;
    const children = parts.filter(node => node instanceof Element).map(child => Array.prototype.indexOf.call(elements, child));
    return { primary, accent, anchor: alignment(getComputedStyle(heading)), children };
  }
  const pair = lettering();
  const samples = Object.fromEntries(Object.entries(roles).map(([role, found]) => {
    found.sort((a, b) => b.rank - a.rank);
    const seen = new Set();
    const distinct = [], repeated = [];
    for (const sample of found) {
      const key = JSON.stringify(sample.css);
      (seen.has(key) ? repeated : distinct).push(sample);
      seen.add(key);
    }
    return [role, { eligible: found.length, samples: [...distinct, ...repeated].slice(0, limit).map(
      ({ node, rank, ...sample }, i) => {
        const id = `${role}${i}`;
        nodes[id] = node;
        return { id, ...sample, rendered: { status: 'unavailable' } };
      }) }];
  }));
  const fontFaces = [...document.fonts];
  const unquote = name => name.trim().replace(/^(['"])(.*)\1$/, '$2').toLowerCase();
  const byFamily = new Set(Object.values(samples).flatMap(({ samples }) =>
    samples.flatMap(({ css }) => (css.stack.match(/"[^"]*"|'[^']*'|[^,]+/g) ?? []).map(unquote))));
  const faces = fontFaces.filter(face => byFamily.has(unquote(face.family)));
  const data = { viewport: [innerWidth, innerHeight], viewportScale: visualViewport?.scale, lettering: pair,
    roles: samples, faces: faces.slice(0, faceCap).map(face => ({
    family: face.family, status: face.status, weight: face.weight, style: face.style, stretch: face.stretch,
    sizeAdjust: face.sizeAdjust, ascentOverride: face.ascentOverride, descentOverride: face.descentOverride,
    lineGapOverride: face.lineGapOverride,
  })), facesInFontFaceSet: fontFaces.length, matchingFaces: faces.length, scanCapped: elements.length > scanLimit };
  return withNodes ? { data: JSON.stringify(data), ...nodes } : data;
}

export async function captureTypography(page) {
  const options = { roleNames: roles, limit: sampleLimit, faceCap: faceLimit };
  let cdp;
  let data;
  try {
    cdp = await page.context().newCDPSession(page);
    const { result } = await cdp.send('Runtime.evaluate', {
      expression: `(${openingTypography})({...${JSON.stringify(options)}, withNodes:true, panels:(${consentPanels})()})`,
      objectGroup: 'style-typography',
    });
    const { result: properties } = await cdp.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
    const handles = new Map(properties.map(({ name, value }) => [name, value]));
    data = JSON.parse(handles.get('data').value);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await cdp.send('DOM.getDocument', { depth: 0 });
    const samples = Object.values(data.roles).flatMap(role => role.samples);
    if (data.lettering) samples.push(...[data.lettering.primary, data.lettering.accent].filter(part => part.id));
    await Promise.all(samples.map(async sample => {
      try {
        const { nodeId } = await cdp.send('DOM.requestNode', { objectId: handles.get(sample.id).objectId });
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
        const used = fonts.filter(face => face.glyphCount > 0).sort((a, b) => b.glyphCount - a.glyphCount);
        sample.rendered = used.length ? { status: 'sampled', faces: used } : { status: 'no-glyphs' };
      } catch {
        sample.rendered = { status: 'unavailable' };
      }
    }));
  } catch {
    if (!data) {
      const panels = await page.evaluateHandle(consentPanels);
      data = await page.evaluate(openingTypography, { ...options, panels }).catch(() => null);
    }
  } finally {
    await cdp?.detach().catch(() => {});
  }
  if (data?.lettering) {
    const { primary, accent } = data.lettering;
    for (const part of [primary, accent]) {
      const faces = part.rendered?.faces;
      if (faces?.length === 1) part.face = faces[0].postScriptName;
      delete part.rendered;
      delete part.id;
    }
    data.lettering.status = primary.face && accent.face ? 'measured' : 'ambiguous';
    if (data.lettering.status === 'measured') {
      data.lettering.hierarchy = primary.height === accent.height ? 'equal'
        : primary.height > accent.height ? 'primary-larger' : 'accent-larger';
      const overlap = primary.bottom - accent.top;
      data.lettering.placement = overlap < Math.min(primary.height, accent.height) / 2 ? 'stacked' : 'inline';
    }
  }
  return data ? { status: 'sampled', ...data } : { status: 'unavailable' };
}

const generics = new Set(['serif', 'sans-serif', 'monospace', 'system-ui', 'cursive', 'fantasy', 'math',
  'emoji', 'fangsong', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded']);
const safeFamily = value => {
  const name = typeof value === 'string' ? value.trim().replace(/^(['"])(.*)\1$/, '$2') : '';
  return /^[\p{L}\p{M}\p{N} _-]{1,80}$/u.test(name) ? name : null;
};
const stackNames = stack => (stack.match(/"[^"]*"|'[^']*'|[^,]+/g) ?? []).slice(0, 8).map(safeFamily);
const cssNumber = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : null;
const finite = value => Number.isFinite(value) ? round(value) : null;
const normalized = name => name?.toLowerCase().trim();
const sameName = (a, b) => !!a && !!b && normalized(a) === normalized(b);
const validStatus = status => ['sampled', 'no-glyphs'].includes(status) ? status : 'unavailable';
const fontPercent = /^(?:normal|\d+(?:\.\d+)?%)$/;

export function portableTypography(run) {
  const typography = run?.typography;
  if (typography?.status !== 'sampled') return { status: 'unavailable' };
  const { roles: evidence, faces } = typography;
  const loadedFamilies = faces.filter(face => face.status === 'loaded').map(face => safeFamily(face.family));
  return {
    status: 'sampled', fontWaitCompleted: run.fontsReady === true, scanCapped: typography.scanCapped === true,
    viewport: typography.viewport?.map(finite) ?? null, viewportScale: finite(typography.viewportScale),
    facesInFontFaceSet: finite(typography.facesInFontFaceSet), matchingFaces: finite(typography.matchingFaces),
    declaredFaces: faces.slice(0, faceLimit).map(face => ({
      family: safeFamily(face.family), status: ['loaded', 'unloaded', 'loading', 'error'].includes(face.status) ? face.status : null,
      weight: cssNumber(face.weight, /^(?:normal|bold|\d{1,4}(?: \d{1,4})?)$/),
      weightRange: /^\d{1,4} \d{1,4}$/.test(face.weight),
      stretch: cssNumber(face.stretch, /^(?:normal|\d+(?:\.\d+)?%(?: \d+(?:\.\d+)?%)?)$/),
      style: cssNumber(face.style, /^(?:normal|italic|oblique(?: -?\d+(?:\.\d+)?deg){0,2})$/),
      sizeAdjust: cssNumber(face.sizeAdjust, fontPercent), ascentOverride: cssNumber(face.ascentOverride, fontPercent),
      descentOverride: cssNumber(face.descentOverride, fontPercent), lineGapOverride: cssNumber(face.lineGapOverride, fontPercent),
    })),
    roles: Object.fromEntries(roles.map(role => [role, {
      eligible: finite(evidence[role]?.eligible),
      samples: (evidence[role]?.samples ?? []).slice(0, sampleLimit).map(({ css, rendered, geometry, mixedDescendants }) => {
        const stack = stackNames(css.stack);
        const faces = (rendered.faces ?? []).slice(0, 8).map(face => ({
          family: safeFamily(face.familyName), face: safeFamily(face.postScriptName),
          custom: face.isCustomFont === true, glyphs: finite(face.glyphCount),
        }));
        const status = validStatus(rendered.status);
        const primary = stack[0];
        const primaryNameSeen = status === 'sampled' && primary && !generics.has(normalized(primary))
          ? faces.some(face => sameName(primary, face.family)) : null;
        const secondaryNameSeen = status === 'sampled'
          ? faces.some(face => stack.slice(1).some(name => sameName(name, face.family))) : null;
        const primaryAliasPossible = primaryNameSeen === false && loadedFamilies.some(name => sameName(name, primary));
        return {
          stack, genericHint: stack.find(name => generics.has(normalized(name))) ?? null,
          sizePx: finite(css.sizePx), lineHeightPx: finite(css.lineHeightPx), lineHeightNormal: css.lineHeight === 'normal',
          trackingPx: finite(css.trackingPx), weight: finite(css.weight),
          style: cssNumber(css.style, /^(?:normal|italic|oblique(?: -?\d+(?:\.\d+)?deg)?)$/),
          stretch: cssNumber(css.stretch, fontPercent),
          opticalSizing: cssNumber(css.opticalSizing, /^(?:auto|none)$/),
          sizeAdjust: cssNumber(css.sizeAdjust, /^(?:none|from-font|\d+(?:\.\d+)?)$/),
          caseTransform: cssNumber(css.transform, /^(?:none|uppercase|lowercase|capitalize|full-width|full-size-kana)$/),
          axes: [...(css.variation ?? '').matchAll(/"([A-Za-z0-9]{4})" (-?\d+(?:\.\d+)?)/g)]
            .slice(0, 8).map(([, axis, value]) => [axis, Number(value)]),
          geometry: geometry ? { rectsInViewport: finite(geometry.rectsInViewport), widestRectPx: finite(geometry.widestRectPx) } : null,
          rendered: {
            status, faces, includesDescendants: mixedDescendants === true,
            faceCount: status === 'sampled' ? rendered.faces.length : null,
            mixed: status === 'sampled' ? rendered.faces.length > 1 : null,
            primaryNameSeen, secondaryNameSeen, primaryAliasPossible,
            stackFallbackCandidate: primaryNameSeen !== null && !mixedDescendants && !primaryAliasPossible
              ? !primaryNameSeen && secondaryNameSeen : null,
          },
        };
      }),
    }])),
  };
}

function median(samples, key) {
  const values = samples.map(sample => sample[key]).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return null;
  const m = (values.length - 1) / 2;
  return round((values[Math.floor(m)] + values[Math.ceil(m)]) / 2);
}

function relative(value, size) {
  return Number.isFinite(value) && Number.isFinite(size) && size > 0 ? value / size : null;
}

function cssMetrics({ css }) {
  return { ...css, lineHeightEm: relative(css.lineHeightPx, css.sizePx), trackingEm: relative(css.trackingPx, css.sizePx) };
}

function delta(reference, candidate) {
  return { reference, candidate, delta: reference === null || candidate === null ? null : round(candidate - reference) };
}

function faceUsage(samples) {
  const faces = new Map();
  for (const { rendered, mixedDescendants } of samples) {
    for (const font of rendered.faces ?? []) {
      const key = JSON.stringify([normalized(font.familyName), normalized(font.postScriptName), font.isCustomFont]);
      if (!faces.has(key)) faces.set(key, {
        family: safeFamily(font.familyName), face: safeFamily(font.postScriptName),
        custom: font.isCustomFont === true, glyphsPerNode: [],
      });
      faces.get(key).glyphsPerNode.push({ glyphs: font.glyphCount, includesDescendants: mixedDescendants });
    }
  }
  return { faces, counts: {
    sampled: samples.filter(({ rendered }) => rendered.status === 'sampled').length,
    noGlyphs: samples.filter(({ rendered }) => rendered.status === 'no-glyphs').length,
    unavailable: samples.filter(({ rendered }) => rendered.status === 'unavailable').length,
    mixed: samples.filter(({ rendered }) => rendered.faces?.length > 1).length,
    includesDescendants: samples.filter(sample => sample.mixedDescendants).length,
  } };
}

export function compareTypography(referenceRun, candidateRun) {
  const samplesFor = (run, role) => run?.typography?.roles?.[role]?.samples ?? [];
  const differences = Object.fromEntries(roles.map(role => {
    const reference = samplesFor(referenceRun, role);
    const candidate = samplesFor(candidateRun, role);
    const cssFields = ['sizePx', 'lineHeightPx', 'trackingPx', 'weight', 'lineHeightEm', 'trackingEm'];
    const left = reference.map(cssMetrics);
    const right = candidate.map(cssMetrics);
    const css = Object.fromEntries(cssFields.map(field => [field, delta(median(left, field), median(right, field))]));
    const stacks = samples => [...new Set(samples.map(sample => sample.css.stack))].map(stackNames);
    const x = faceUsage(reference);
    const y = faceUsage(candidate);
    const comparableFaces = x.counts.sampled > 0 && y.counts.sampled > 0;
    const identities = (left, right) => [...left.keys()].filter(key => !right.has(key)).map(key => {
      const { glyphsPerNode, ...identity } = left.get(key);
      return identity;
    });
    return [role, {
      status: reference.length && candidate.length ? 'measured' : 'inconclusive',
      css: { ...css, stacks: { reference: stacks(reference), candidate: stacks(candidate) },
        lineHeightNormal: { reference: reference.filter(s => s.css.lineHeight === 'normal').length,
          candidate: candidate.filter(s => s.css.lineHeight === 'normal').length } },
      rendered: {
        status: comparableFaces ? 'sampled' : 'inconclusive',
        reference: { ...x.counts, faces: [...x.faces.values()] }, candidate: { ...y.counts, faces: [...y.faces.values()] },
        referenceOnly: comparableFaces ? identities(x.faces, y.faces) : null,
        candidateOnly: comparableFaces ? identities(y.faces, x.faces) : null,
      },
    }];
  }));
  const headlineToBody = side => finite(relative(differences.headline.css.sizePx[side], differences.body.css.sizePx[side]));
  return { status: Object.values(differences).some(role => role.status === 'measured') ? 'measured' : 'inconclusive',
    roles: differences,
    hierarchy: { headlineToBody: delta(headlineToBody('reference'), headlineToBody('candidate')) },
    limitation: 'Opening samples only. Glyph counts depend on content and can overlap when one sample contains another.' };
}
