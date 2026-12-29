import { PNG } from 'pngjs';

function sameRegion(a, b, { x, y, width, height }) {
  for (let row = y; row < y + height; row++) {
    const start = (row * a.width + x) * 4;
    const end = start + width * 4;
    if (!a.data.subarray(start, end).equals(b.data.subarray(start, end))) return false;
  }
  return true;
}

export function createMatcher(viewport, regions, references) {
  const boxes = ['anchor', 'subject', 'emphasis', 'overlay'].map(name => {
    const { x, y, width, height } = regions[name];
    if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 1 || height < 1 ||
        x + width > viewport.width || y + height > viewport.height) {
      throw new Error(`Invalid detail region: ${name}`);
    }
    return { x, y, width, height };
  });
  function decode(bytes) {
    const frame = PNG.sync.read(bytes);
    if (frame.width !== viewport.width || frame.height !== viewport.height) throw new Error('Detail viewport mismatch');
    return frame;
  }
  const opening = decode(references.opening);
  const frames = { opening, detail: decode(references.detail), pose: decode(references.pose) };
  if (![frames.detail, frames.pose].every(frame => sameRegion(opening, frame, regions.anchor))) {
    throw new Error('The detail anchor must persist');
  }
  if (sameRegion(opening, frames.detail, regions.subject) || sameRegion(opening, frames.pose, regions.subject) ||
      sameRegion(frames.detail, frames.pose, regions.subject)) {
    throw new Error('Each detail state needs a distinct subject');
  }
  return (bytes, state) => {
    const actual = decode(bytes);
    const expected = state === 'return' ? opening : frames[state];
    return boxes.every(box => sameRegion(actual, expected, box));
  };
}
