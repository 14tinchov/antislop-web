import { PNG } from 'pngjs';

const unknown = {
  presence: 'unverified', continuity: 'unverified', direction: 'unverified',
  distribution: 'unverified', occlusion: 'unverified'
};

function differs(pixels, i, other, j) {
  return Math.abs(pixels[i] - other[j]) >= 12 ||
    Math.abs(pixels[i+1] - other[j+1]) >= 12 ||
    Math.abs(pixels[i+2] - other[j+2]) >= 12;
}

// The columns outside a narrow lane approximate the background in each frame.
function stroke(pixels, width, start, end, top, bottom) {
  let first, last;
  for (let y = top; y <= bottom; y++) {
    const i = 4 * (y * width + start);
    if (start > 0 && !differs(pixels, i, pixels, i - 4)) continue;
    if (end < width && !differs(pixels, i, pixels, 4 * (y * width + end))) continue;
    first ??= y;
    last = y;
  }
  if (last > first) return { center: (first + last) / 2, height: last - first + 1 };
}

function changedLanes(a, b, width, height) {
  const top = new Int32Array(width).fill(height);
  const bottom = new Int32Array(width).fill(-1);
  let count = 0;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!differs(a, i, b, i)) continue;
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
    let first = height, last = -1;
    while (x < width && bottom[x] >= 0) {
      first = Math.min(first, top[x]);
      last = Math.max(last, bottom[x++]);
    }
    const w = x - start, h = last - first + 1;
    if (w > 12 || h < Math.max(4, 2 * w) || h > height * .4) continue;
    const from = stroke(a, width, start, x, top[start], bottom[start]);
    const to = stroke(b, width, start, x, top[start], bottom[start]);
    if (from && to && Math.abs(from.height - to.height) <= 1 && from.center !== to.center) {
      lanes.set(start, to.center - from.center);
    }
  }
  return { lanes, bottom, count };
}

function track(intervals, x) {
  const moves = intervals.filter(interval => interval.lanes.has(x));
  const starts = moves.filter(({ index }) => intervals[index - 1]?.bottom[x] < 0);
  if (moves.length < 3 && starts.length < 2) return;
  const speeds = moves.map(move => move.lanes.get(x) / move.duration);
  const direction = speeds.every(v => v > 0) ? 'down' : speeds.every(v => v < 0) ? 'up' : null;
  let continuity = 'unverified';
  if (starts.length >= 2) continuity = 'stepped';
  if (moves.length === intervals.length) {
    // Rounding both endpoints to pixels can shift the displacement by one pixel.
    const rates = speeds.map((speed, i) => {
      const error = 1 / moves[i].duration;
      return { low: Math.abs(speed) - error, high: Math.abs(speed) + error };
    });
    const jumps = rates.slice(1).filter((rate, i) =>
      rate.low > 1.5 * rates[i].high || rates[i].low > 1.5 * rate.high);
    if (Math.max(...rates.map(r => r.low)) <= 1.5 * Math.min(...rates.map(r => r.high))) continuity = 'smooth';
    else if (jumps.length >= 2) continuity = 'stepped';
  }
  return { x, direction, continuity };
}

export function ambientMotion(frames, denseCount = frames.length) {
  const [width, height] = frames[0]?.before?.viewport ?? [];
  if (frames.length < 4 || frames.length > 14 || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > 4096 || height > 4096 ||
      width * height > 4_000_000) return { ...unknown };

  const intervals = [];
  let previous;
  for (const { before, after, png } of frames) {
    if (![before, after].every(s => Number.isFinite(s?.ms) && Number.isFinite(s.y) &&
        s.y === frames[0].before.y && s.viewport?.[0] === width && s.viewport[1] === height) ||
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
      const delta = changedLanes(previous.data, data, width, height);
      intervals.push({ ...delta, index: intervals.length, duration: ms - previous.ms });
    }
    previous = { data, ms, end: after.ms };
  }

  const dense = intervals.slice(0, denseCount - 1);
  const early = describe(dense, width);
  if (dense.some(step => step.duration > 750)) early.continuity = 'unverified';
  if (dense.length === intervals.length) return early;

  const full = describe(intervals, width);
  if (early.presence !== 'moving') {
    if (full.presence === 'stationary' && intervals.slice(dense.length).some(step => step.count)) return { ...unknown };
    return { ...full, continuity: 'unverified' };
  }
  if (full.direction !== early.direction) return { ...early, direction: 'unverified', continuity: 'unverified' };
  if (early.continuity === 'smooth' && full.continuity !== 'smooth') early.continuity = 'unverified';
  return early;
}

function describe(intervals, width) {
  const columns = new Set(intervals.flatMap(({ lanes }) => [...lanes.keys()]));
  const tracks = [...columns].map(x => track(intervals, x)).filter(Boolean);
  if (!columns.size && intervals.slice(-4).every(({ count }) => !count)) {
    return { ...unknown, presence: 'stationary' };
  }
  if (tracks.length < 2) return { ...unknown };
  const { direction } = tracks[0];
  if (!direction || !tracks.every(t => t.direction === direction)) return { ...unknown };
  const timed = tracks.filter(t => t.continuity !== 'unverified');
  const agree = timed.length >= 2 && timed.every(t => t.continuity === timed[0].continuity);
  const xs = tracks.map(t => t.x);
  return {
    ...unknown, presence: 'moving', direction,
    continuity: agree ? timed[0].continuity : 'unverified',
    distribution: Math.max(...xs) - Math.min(...xs) >= width / 3 ? 'spread' : 'localized'
  };
}
