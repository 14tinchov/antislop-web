import pngjs from 'pngjs';

const pct = ratio => Math.round(ratio * 100);
const luminance = [0.2126, 0.7152, 0.0722];
const linear = Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});

export function renderedTone(buffer) {
  return renderedFrame(buffer).rendered;
}

export function renderedFrame(buffer, viewport, sources) {
  const image = pngjs.PNG.sync.read(buffer);
  const { data, width, height } = image;
  const buckets = new Map();
  const tonePct = { dark: 0, mid: 0, light: 0 };
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const bin = buckets.get(key) ?? [0, 0, 0, 0];
    bin[0]++; bin[1] += r; bin[2] += g; bin[3] += b;
    buckets.set(key, bin);
    const luma = linear[r] * luminance[0] + linear[g] * luminance[1] + linear[b] * luminance[2];
    tonePct[luma < 0.1 ? 'dark' : luma < 0.6 ? 'mid' : 'light']++;
  }
  const pixels = width * height;
  for (const tone of Object.keys(tonePct)) tonePct[tone] = pct(tonePct[tone] / pixels);
  const swatches = [...buckets.values()].sort((a, b) => b[0] - a[0]).slice(0, 5)
    .filter(([n]) => n / pixels >= 0.01)
    .map(([n, ...sums]) => ({ rgb: sums.map(sum => Math.round(sum / n)), areaPct: pct(n / pixels) }));
  const focal = swatches[0]?.areaPct >= 75 ? contrastAgainstGround(data, width, height, swatches[0].rgb) : null;
  const rendered = { tonePct, swatches, ...(focal && { contrastAgainstGround: focal }) };
  const role = mediaRole(sources);
  const canvasSubject = role?.kind === 'canvas' && width === viewport[0] && height === viewport[1]
    ? canvasStructure(image, role.sample.viewportBox) : null;
  return { rendered, canvasSubject };
}

function contrastAgainstGround(data, width, height, [r, g, b]) {
  const cols = new Uint32Array(width), rows = new Uint32Array(height);
  let hits = 0;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const d2 = (data[i] - r) ** 2 + (data[i + 1] - g) ** 2 + (data[i + 2] - b) ** 2;
      if (d2 < 48 ** 2) continue;
      cols[x]++; rows[y]++; hits++;
    }
  }
  if (hits / (width * height) < 0.005) return null;
  const limit = (counts, target) => {
    let sum = 0;
    return counts.findIndex(count => (sum += count) > target);
  };
  const x0 = limit(cols, hits * 0.1), x1 = limit(cols, hits * 0.9);
  const y0 = limit(rows, hits * 0.1), y1 = limit(rows, hits * 0.9);
  return {
    pixelAreaPct: pct(hits / (width * height)),
    leftPct: pct(x0 / width),
    ...describe([x0, y0, x1 - x0 + 1, y1 - y0 + 1], [width, height]),
  };
}

const area = box => box[2] * box[3];
const side = (center, width) => center < width * 0.4 ? 'left' : center > width * 0.6 ? 'right' : 'center';

function describe(box, [width, height]) {
  const [x, y, w, h] = box;
  return {
    centerX: side(x + w / 2, width),
    topPct: pct(y / height),
    widthPct: pct(w / width),
    heightPct: pct(h / height),
    boxAreaPct: pct(w * h / (width * height)),
  };
}

function mediaKind({ tag, paint }) {
  if (['img', 'video', 'svg', 'canvas'].includes(tag)) return tag;
  if (/\b(?:url|(?:-webkit-)?image-set)\(/.test(paint.backgroundImage ?? '')) return 'css-image';
  if (/(?:linear|radial|conic)-gradient\(/.test(paint.backgroundImage ?? '')) return 'gradient';
}

export function compositionSources({ viewport, samples }) {
  const [width, height] = viewport;
  const visible = samples.filter(sample => sample.viewportBox);
  const headlines = visible.filter(s => s.kind === 'display' || s.kind === 'heading')
    .filter(s => s.text && s.textViewportBox)
    .sort((a, b) => parseFloat(b.type.fontSize) - parseFloat(a.type.fontSize) ||
      area(b.textViewportBox) - area(a.textViewportBox));
  const media = visible.flatMap(sample => {
    const kind = mediaKind(sample);
    return kind && area(sample.viewportBox) >= width * height * 0.015 ? [{ kind, sample }] : [];
  }).sort((a, b) => area(b.sample.viewportBox) - area(a.sample.viewportBox) ||
    Number(['css-image', 'gradient'].includes(a.kind)) - Number(['css-image', 'gradient'].includes(b.kind)));
  const controls = visible.filter(s => s.kind === 'control').sort((a, b) => area(b.viewportBox) - area(a.viewportBox));
  const artwork = media.filter(({ kind, sample }) =>
    kind !== 'gradient' || !['heading', 'display', 'control'].includes(sample.kind));
  const dominant = artwork[0] ?? media[0];
  const headline = headlines[0], control = controls[0];
  const button = dominant?.sample.role?.toLowerCase().split(/\s+/).includes('button');
  const sharedWith = dominant && (dominant.sample === headline ? 'headline' :
    dominant.sample === control || button ? 'control' : null);
  const counts = { headline: headlines.length, media: artwork.length || media.length, control: controls.length };
  return { headline, control, dominant, sharedWith, counts };
}

const round = value => Math.round(value * 100) / 100;
const validBox = box => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
const pixels = value => /^\d+(?:\.\d+)?px$/.test(value) ? parseFloat(value) : null;

export function mediaRole(sources) {
  return sources?.counts.media === 1 && !sources.sharedWith && sources.dominant.sample.inViewport
    ? sources.dominant : null;
}

const gridSide = 16;

function canvasStructure({ data, width, height }, viewportBox) {
  if (!validBox(viewportBox)) return null;
  const [x, y, w, h] = viewportBox;
  const left = Math.ceil(x), top = Math.ceil(y);
  const right = Math.floor(x + w), bottom = Math.floor(y + h);
  if (left < 0 || top < 0 || right > width || bottom > height ||
      right - left < gridSide || bottom - top < gridSide) return null;
  const sums = new Float64Array(gridSide ** 2);
  const counts = new Uint32Array(sums.length);
  let min = Infinity, max = -Infinity;
  for (let py = top; py < bottom; py++) {
    const row = Math.floor((py - top) * gridSide / (bottom - top));
    for (let px = left; px < right; px++) {
      const i = (py * width + px) * 4;
      // CSS grayscale operates on encoded sRGB channels, unlike the linear tone bands.
      const luma = data[i] * luminance[0] + data[i + 1] * luminance[1] + data[i + 2] * luminance[2];
      min = Math.min(min, luma);
      max = Math.max(max, luma);
      const index = row * gridSide + Math.floor((px - left) * gridSide / (right - left));
      sums[index] += luma;
      counts[index]++;
    }
  }
  const luma = min === max ? 'flat' : Array.from(sums, (sum, i) => Math.round(sum / counts[i]));
  return { viewportBox: [...viewportBox], luma };
}

export function structuredLuma(grid) {
  if (!Array.isArray(grid) || grid.length !== gridSide ** 2 ||
      !grid.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return false;
  const sorted = grid.toSorted((a, b) => a - b);
  return sorted[Math.floor(grid.length * .9)] - sorted[Math.floor(grid.length * .1)] >= 12;
}

export function openingImageCrop(sources) {
  if (sources?.counts.media !== 1 || sources.sharedWith || sources.dominant.kind !== 'img') return;
  const { sample } = sources.dominant;
  const { paint, replacedMedia } = sample;
  if (sample.inViewport === false || paint?.objectFit !== 'cover' || replacedMedia?.source !== 'image') return;
  const position = paint.objectPosition;
  if (typeof position !== 'string' || !/^\d+(?:\.\d+)?% \d+(?:\.\d+)?%$/.test(position)) return;
  const [x, y] = position.split(' ').map(parseFloat);
  if (x > 100 || y > 100) return;
  const { intrinsic, contentSize } = replacedMedia;
  const size = pair => Array.isArray(pair) && pair.length === 2 && pair.every(n => Number.isFinite(n) && n > 0);
  if (!size(intrinsic) || !size(contentSize)) return;
  const [width, height] = contentSize;
  const ratio = intrinsic[0] / intrinsic[1];
  // CSS layout rounds even when one dimension fits the intrinsic ratio exactly.
  if (height * ratio - width >= 1) return { axis: 'x', percent: x };
  if (width / ratio - height >= 1) return { axis: 'y', percent: y };
}

function tracks(value) {
  const sizes = value?.replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/);
  if (!sizes || sizes.length > 12) return null;
  const values = sizes.map(pixels);
  return values.every(Number.isFinite) ? values : null;
}

function gridMeasurement({ layout, box }) {
  if (!['grid', 'inline-grid'].includes(layout?.display)) return [];
  const columns = tracks(layout.gridTemplateColumns);
  const rows = tracks(layout.gridTemplateRows);
  if (!columns && !rows) return [];
  const gap = value => value === 'normal' ? 0 : pixels(value);
  return [{ box, columns, rows, rowGap: gap(layout.rowGap), columnGap: gap(layout.columnGap) }];
}

export function openingLayout({ viewport, samples, capped, scrollOffset, hidden, visibleSubject }, identify) {
  if (capped || scrollOffset?.length !== 2 || scrollOffset.some(n => n !== 0) ||
      viewport?.length !== 2 || !viewport.every(n => Number.isFinite(n) && n > 0) || !samples) return null;
  const visible = samples.filter(s => validBox(s.viewportBox) && validBox(s.box));
  const composition = compositionSources({ viewport, samples: visible });
  const { headline, control, dominant, sharedWith, counts } = composition;
  const cropAlignment = openingImageCrop(composition);
  const sources = { headline, media: dominant?.sample, control };
  const [width, height] = viewport;
  const roles = {};
  for (const [name, sample] of Object.entries(sources)) {
    if (!sample) continue;
    const { box, viewportBox, type } = sample;
    const [x, y, w, h] = box;
    const candidates = counts[name];
    const candidate = candidates === 1 && identify?.(sample);
    const fontPx = name !== 'media' && pixels(type?.fontSize);
    roles[name] = {
      ...(candidate && { candidate }),
      ...(fontPx && { fontPx }),
      box, ...(viewportBox.some((n, i) => n !== box[i]) && { clipped: viewportBox }),
      viewportPct: box.map((n, i) => round(100 * n / viewport[i % 2])),
      insets: { top: y, right: round(width - x - w), bottom: round(height - y - h), left: x },
      center: [round(x + w / 2), round(y + h / 2)],
      ...(name !== 'media' && ['left', 'right', 'center', 'start', 'end', 'justify'].includes(type?.textAlign)
        && { textAlign: type.textAlign }),
      ...(candidates > 1 && { ambiguous: true, candidates }),
      ...(name === 'media' && candidates === 1 && !sharedWith && dominant.kind === 'video' && { kind: 'video' }),
      ...(name === 'media' && cropAlignment && { cropAlignment }),
      ...(name === 'media' && sharedWith && { sharedWith }),
      paintedArea: 'unknown',
    };
  }
  const names = Object.keys(roles);
  if (mediaRole(composition)?.kind === 'img' && visibleSubject &&
      validBox(visibleSubject.viewportBox) && visibleSubject.viewportBox.every((n, i) => n === dominant.sample.viewportBox[i])) {
    const { changed, total, covered, headlineNode } = visibleSubject;
    const [x, y, w, h] = visibleSubject.viewportBox;
    const pixels = (Math.floor(x + w) - Math.ceil(x)) * (Math.floor(y + h) - Math.ceil(y));
    if (total === pixels && Number.isSafeInteger(changed) && changed > 0 && changed <= total &&
        round(100 * changed / (width * height)) > 0) {
      roles.media.paintedViewportPct = round(100 * changed / (width * height));
      if (counts.headline === 1 && headlineNode === headline.node &&
          Number.isSafeInteger(covered) && covered > 1 && covered <= changed) {
        roles.media.headlineOverlap = 'image-in-front';
      }
    }
  }
  const grids = visible.sort((a, b) => area(b.viewportBox) - area(a.viewportBox)).flatMap(gridMeasurement).slice(0, 3);
  if (!names.length && !grids.length && !hidden?.length) return null;
  const order = axis => [...names].sort((a, b) => roles[a].box[axis] - roles[b].box[axis]);
  const overlaps = [];
  for (const [i, a] of names.entries()) {
    for (const b of names.slice(i + 1)) {
      if (sources[a] === sources[b]) continue;
      const [x, y, w, h] = sources[a].viewportBox;
      const [u, v, s, t] = sources[b].viewportBox;
      const width = round(Math.min(x + w, u + s) - Math.max(x, u));
      const height = round(Math.min(y + h, v + t) - Math.max(y, v));
      if (width > 0 && height > 0) overlaps.push({ roles: [a, b], width, height });
    }
  }
  return { roles, grids, order: { x: order(0), y: order(1) }, overlaps };
}

export function firstViewComposition({ viewport, samples, capped, scrollOffset }, sources) {
  if (!scrollOffset || scrollOffset.some(offset => offset !== 0) || capped) return null;
  const { headline, dominant, sharedWith } = sources ?? compositionSources({ viewport, samples });
  const media = dominant ? {
    kind: dominant.kind,
    ...(sharedWith && { sharedWith }),
    ...describe(dominant.sample.viewportBox, viewport),
    ...(dominant.kind === 'img' || dominant.kind === 'video'
      ? { fit: ['fill', 'contain', 'cover', 'none', 'scale-down'].includes(dominant.sample.paint.objectFit)
        ? dominant.sample.paint.objectFit : 'unknown' } : {}),
    filtered: [dominant.sample.paint.filter, dominant.sample.paint.backdropFilter].some(v => v && v !== 'none'),
    clipped: !!dominant.sample.paint.clipPath && dominant.sample.paint.clipPath !== 'none',
  } : null;
  const copy = headline ? { ...describe(headline.textViewportBox, viewport), fontPx: parseFloat(headline.type.fontSize) } : null;
  return { headline: copy, dominantMediaBox: media };
}

const delta = (reference, candidate, keys) => Object.fromEntries(keys.map(key => [key, candidate[key] - reference[key]]));

export function compareVisual(reference, candidate) {
  const bands = Object.fromEntries(['initial', 'after-one-screen'].map(band => {
    const a = reference?.[band]?.rendered;
    const b = candidate?.[band]?.rendered;
    const left = a?.contrastAgainstGround;
    const right = b?.contrastAgainstGround;
    return [band, a && b ? {
      status: 'measured', reference: a, candidate: b, toneDeltaPP: delta(a.tonePct, b.tonePct, ['dark', 'mid', 'light']),
      contrastDeltaPP: left && right ? {
        ...delta(left, right, ['pixelAreaPct', 'topPct', 'widthPct', 'heightPct']),
        ...(Number.isFinite(left.leftPct) && Number.isFinite(right.leftPct) && { leftPct: right.leftPct - left.leftPct }),
      } : null,
    } : { status: 'inconclusive' }];
  }));
  const a = reference?.initial?.composition;
  const b = candidate?.initial?.composition;
  const composition = !a || !b ? { status: 'inconclusive' }
    : Object.fromEntries(['headline', 'dominantMediaBox'].map(role => {
      const left = a[role], right = b[role];
      return [role, {
        status: left && right ? 'measured' : 'inconclusive',
        reference: left, candidate: right,
        ...(left && right && { deltaPP: delta(left, right, ['topPct', 'widthPct', 'heightPct', 'boxAreaPct']) }),
        ...(left && right && role === 'headline' && { deltaFontPx: right.fontPx - left.fontPx }),
      }];
    }));
  return { rendered: bands, composition };
}
