import pngjs from 'pngjs';

const pct = ratio => Math.round(ratio * 100);
const luminance = [0.2126, 0.7152, 0.0722];
const linear = Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});

export function renderedTone(buffer) {
  const { data, width, height } = pngjs.PNG.sync.read(buffer);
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
  return { tonePct, swatches, ...(focal && { contrastAgainstGround: focal }) };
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
  const headline = visible.filter(s => s.kind === 'display' || s.kind === 'heading')
    .filter(s => s.text && s.textViewportBox)
    .sort((a, b) => parseFloat(b.type.fontSize) - parseFloat(a.type.fontSize) ||
      area(b.textViewportBox) - area(a.textViewportBox))[0];
  const dominant = visible.flatMap(sample => {
    const kind = mediaKind(sample);
    return kind && area(sample.viewportBox) >= width * height * 0.015 ? [{ kind, sample }] : [];
  }).sort((a, b) => area(b.sample.viewportBox) - area(a.sample.viewportBox) ||
    Number(['css-image', 'gradient'].includes(a.kind)) - Number(['css-image', 'gradient'].includes(b.kind)))[0];
  return { headline, dominant };
}

export function firstViewComposition({ viewport, samples, capped, scrollOffset }) {
  if (!scrollOffset || scrollOffset.some(offset => offset !== 0) || capped) return null;
  const { headline, dominant } = compositionSources({ viewport, samples });
  const media = dominant ? {
    kind: dominant.kind,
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
