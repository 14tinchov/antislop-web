import { PNG } from 'pngjs';

const unknown = {
  presence: 'unverified', continuity: 'unverified', direction: 'unverified',
  distribution: 'unverified', occlusion: 'unverified'
};

// A translating stroke changes both the pixels it leaves and those it covers.
// Their joint midpoint follows the stroke even when consecutive paints overlap.
function changedLanes(a, b, width, height) {
  const top = new Int32Array(width).fill(height);
  const bottom = new Int32Array(width).fill(-1);
  const brightened = new Uint8Array(width);
  const darkened = new Uint8Array(width);
  let count = 0;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const r = b[i] - a[i], g = b[i+1] - a[i+1], blue = b[i+2] - a[i+2];
      const delta = Math.abs(r) >= 12 ? r : Math.abs(g) >= 12 ? g : blue;
      if (Math.abs(delta) < 12) continue;
      if (delta > 0) brightened[x] = 1;
      else darkened[x] = 1;
      top[x] = Math.min(top[x], y);
      bottom[x] = y;
      count++;
    }
  }

  const lanes = new Map();
  for (let x = 0; x < width;) {
    if (bottom[x] < 0) {
      x++;
      continue;
    }
    const start = x;
    let first = height, last = -1, paired = false;
    while (x < width && bottom[x] >= 0) {
      first = Math.min(first, top[x]);
      if (brightened[x] && darkened[x]) paired = true;
      last = Math.max(last, bottom[x++]);
    }
    const w = x - start, h = last - first + 1;
    if (paired && w <= 12 && h >= Math.max(4, 2 * w) && h <= height * .4) {
      lanes.set(start, (first + last) / 2);
    }
  }
  return { lanes, bottom, count };
}

function track(intervals, x) {
  const moves = intervals.filter(interval => interval.lanes.has(x));
  if (moves.length < 2) return;
  // A broad reveal or a stroke crossing the frame edge breaks correspondence.
  const speeds = [];
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1], b = moves[i];
    if (intervals.slice(a.index + 1, b.index).some(t => t.bottom[x] >= 0)) continue;
    speeds.push((b.lanes.get(x) - a.lanes.get(x)) / (b.ms - a.ms));
  }
  if (!speeds.length) return;
  const direction = speeds.every(v => v > 0) ? 'down' : speeds.every(v => v < 0) ? 'up' : null;
  if (!direction) return;

  const holds = intervals.some(interval => interval.bottom[x] < 0);
  const starts = moves.filter(({ index }) => intervals[index - 1]?.bottom[x] < 0);
  if (speeds.length < 2 && starts.length < 2) return;
  let continuity = 'unverified';
  if (starts.length >= 2) continuity = 'stepped';
  if (!holds && speeds.length >= 3) {
    const rates = speeds.map(Math.abs);
    if (Math.max(...rates) <= 2 * Math.min(...rates)) continuity = 'smooth';
  }
  return { x, direction, continuity };
}

export function ambientMotion(frames) {
  // The opening capture switches to a sparse schedule after nine samples.
  const early = frames.slice(0, 9);
  const [width, height] = early[0]?.before?.viewport ?? [];
  if (early.length < 4 || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > 4096 || height > 4096 ||
      width * height > 4_000_000) return { ...unknown };

  const intervals = [];
  let previous, contiguous = true;
  for (const { before, after, png } of early) {
    if (![before, after].every(s => Number.isFinite(s?.ms) && Number.isFinite(s.y) &&
        s.y === early[0].before.y && s.viewport?.[0] === width && s.viewport[1] === height) ||
        before.ms < 0 || after.ms < before.ms || before.ms <= previous?.end ||
        !Buffer.isBuffer(png) || png.length < 24 ||
        png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) return { ...unknown };
    let data;
    try {
      data = PNG.sync.read(png).data;
    } catch {
      return { ...unknown };
    }
    const ms = (before.ms + after.ms) / 2;
    if (previous) {
      if (ms - previous.ms > 750) contiguous = false;
      const delta = changedLanes(previous.data, data, width, height);
      intervals.push({ ...delta, index: intervals.length, ms: (ms + previous.ms) / 2 });
    }
    previous = { data, ms, end: after.ms };
  }

  const columns = new Set(intervals.flatMap(({ lanes }) => [...lanes.keys()]));
  const tracks = [...columns].map(x => track(intervals, x)).filter(Boolean);
  if (!columns.size && contiguous && intervals.slice(-4).every(({ count }) => !count)) {
    return { ...unknown, presence: 'stationary' };
  }
  if (tracks.length < 2) return { ...unknown };
  const { direction } = tracks[0];
  if (!tracks.every(t => t.direction === direction)) return { ...unknown };
  const timed = tracks.filter(t => t.continuity !== 'unverified');
  const agree = timed.length >= 2 && timed.every(t => t.continuity === timed[0].continuity);
  const xs = tracks.map(t => t.x);
  return {
    ...unknown, presence: 'moving', direction,
    continuity: contiguous && agree ? timed[0].continuity : 'unverified',
    distribution: Math.max(...xs) - Math.min(...xs) >= width / 3 ? 'spread' : 'localized'
  };
}
