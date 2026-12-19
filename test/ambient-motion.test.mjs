import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { ambientMotion } from '../src/ambient-motion.mjs';
import { ambientEvidence, captureReducedAmbient } from '../src/hero-visual.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';
import { specialistPrompt } from '../src/specialists.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';
import { reusePrompt } from '../src/compose.mjs';

function scene(offsets, grain = false) {
  const width = 320, height = 200;
  let seed = 97;
  const random = limit => Math.floor((seed = seed * 16807 % 2147483647) * limit / 2147483647);
  const streaks = Array.from({ length: 160 }, () => [random(width), random(height)]);
  return offsets.map((offset, i) => {
    const image = new PNG({ width, height });
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const moon = (x - 220) ** 2 + (y - 60) ** 2 < 40 ** 2;
        const shade = moon ? 170 : y > 90 + Math.abs(x - 110) / 2 ? 24 : 65;
        const value = shade + (grain ? random(41) - 20 : 0);
        image.data.set([value, value, value + 30, 255], 4 * (y * width + x));
      }
    }
    if (offset !== null) {
      for (const [x, top] of streaks) {
        for (let j = 0; j < 10; j++) {
          const y = (top + offset + j + height) % height;
          image.data.writeUInt32BE(0xffffffff, 4 * (y * width + x));
        }
      }
    }
    const before = { ms: i * 500, y: 0, viewport: [width, height] };
    return { before, after: { ...before }, png: PNG.sync.write(image) };
  });
}

const falling = scene([0, 4, 8, 12, 16, 20, 24, 28, 32]);
const times = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6500, 8000, 10000, 12000];

test('thin streaks descend across a fixed illustration', () => {
  assert.deepEqual(ambientMotion(falling), {
    presence: 'moving', continuity: 'smooth', direction: 'down',
    distribution: 'spread', occlusion: 'unverified',
  });
});

test('stops and jumps are stepped despite the same net displacement', () => {
  const motion = ambientMotion(scene([0, 0, 8, 8, 16, 16, 24, 24, 32]));
  assert.equal(motion.presence, 'moving');
  assert.equal(motion.continuity, 'stepped');
});

test('alternating speeds and reversals cannot average out to smooth descent', () => {
  const uneven = ambientMotion(scene([0, 9, 10, 19, 20, 29, 30, 39, 40]));
  assert.equal(uneven.continuity, 'stepped');
  assert.equal(ambientMotion(scene([0, 16, 24, 40, 48, 64, 72, 88, 96])).continuity, 'stepped');
  const reversing = ambientMotion(scene([0, 17, 10, 27, 20, 37, 30, 47, 40]));
  assert.notEqual(reversing.continuity, 'smooth');
  assert.notEqual(reversing.direction, 'down');
});

test('late descent establishes presence but sparse samples cannot establish continuity', () => {
  function observe(offsets) {
    const frames = scene(offsets);
    for (const [i, frame] of frames.entries()) {
      frame.before.ms = frame.after.ms = times[i];
      frame.origin = 1;
    }
    return ambientEvidence(frames);
  }
  const startingAt = start => observe(times.map(ms => Math.max(0, ms - start) / 100));
  for (const start of [500, 1000, 2000, 2500]) {
    assert.equal(startingAt(start).ambient.continuity, 'smooth');
    const delayed = scene(times.map(ms => Math.max(0, ms + 100 - start) / 100));
    for (const [i, frame] of delayed.entries()) frame.before.ms = frame.after.ms = times[i] + 100;
    assert.equal(ambientEvidence(delayed).ambient.continuity, 'smooth');
  }
  const { ambient, ambientTimes } = startingAt(4000);
  assert.equal(ambient.presence, 'moving');
  assert.equal(ambient.direction, 'down');
  assert.equal(ambient.continuity, 'unverified');
  assert.deepEqual(ambientTimes, times);
  assert.equal(startingAt(8000).ambient.presence, 'unverified');
  assert.equal(startingAt(12000).ambient.presence, 'stationary');
  const reversal = observe([0, 5, 10, 15, 20, 25, 30, 35, 40, 30, 15, 0, -20, -40]);
  assert.equal(reversal.ambient.direction, 'unverified');
  assert.equal(reversal.ambient.continuity, 'unverified');
  for (const tail of [[40, 80, 80, 120, 120], [50, 65, 80, 80, 80], [70, 115, 160, 220, 280]]) {
    const interrupted = observe([0, 5, 10, 15, 20, 25, 30, 35, 40, ...tail]);
    assert.equal(interrupted.ambient.continuity, 'unverified');
  }
});

test('neither still artwork nor independent grain establishes falling motion', () => {
  const absent = Array(9).fill(null);
  assert.equal(ambientMotion(scene(absent)).presence, 'stationary');
  const noisy = scene(absent, true);
  const still = noisy.map(frame => ({ ...frame, png: noisy[0].png }));
  assert.equal(ambientMotion(still).presence, 'stationary');
  const grain = ambientMotion(noisy);
  assert.notEqual(grain.presence, 'moving');
  assert.equal(grain.direction, 'unverified');
  assert.notEqual(grain.continuity, 'smooth');
});

test('reduced motion is still observed when it starts after the early window', async () => {
  const frames = scene(times.map(ms => Math.max(0, ms - 4000) / 100));
  let index = -1;
  const page = {
    waitForTimeout() { index++; },
    evaluate() { return { x: 0, y: 0, origin: 1, ms: times[index], viewport: [320, 200] }; },
    screenshot() { return frames[index].png; },
  };
  const { ambient } = await captureReducedAmbient(page);
  assert.equal(ambient.presence, 'moving');
  assert.equal(ambient.continuity, 'unverified');
});

test('sparse timestamps cannot establish smoothness', () => {
  const sparse = falling.map(({ before, png }, i) => {
    const sample = { ...before, ms: i * 3000 };
    return { before: sample, after: { ...sample }, png };
  });
  assert.equal(ambientMotion(sparse).continuity, 'unverified');
});

test('a truncated idle window cannot prove absence and pixel rounding cannot prove jumps', () => {
  assert.equal(ambientEvidence(scene(Array(9).fill(null))).ambient.presence, 'unverified');
  const jitter = times.map((ms, i) => ms + (i % 2 ? 130 : 120));
  const frames = scene(jitter.map(ms => Math.round(ms / 250)));
  for (const [i, frame] of frames.entries()) frame.before.ms = frame.after.ms = jitter[i];
  assert.equal(ambientEvidence(frames).ambient.continuity, 'smooth');
  const slow = times.map((ms, i) => ms + (i % 2 ? 255 : 245));
  const rounded = scene(slow.map(ms => Math.round(ms / 500)));
  for (const [i, frame] of rounded.entries()) frame.before.ms = frame.after.ms = slow[i];
  assert.notEqual(ambientEvidence(rounded).ambient.continuity, 'stepped');
  const blocks = scene([0, 1, 2, 6, 10, 11, 12, 16, 20, 25, 33, 40, 50, 60]);
  for (const [i, frame] of blocks.entries()) frame.before.ms = frame.after.ms = times[i];
  assert.equal(ambientEvidence(blocks).ambient.continuity, 'stepped');
});

test('scroll or resize during capture invalidates the motion evidence', () => {
  for (const change of [{ y: 60 }, { viewport: [300, 200] }]) {
    const unstable = falling.map(frame => ({ ...frame, after: { ...frame.after, ...change } }));
    assert.equal(ambientMotion(unstable).presence, 'unverified');
  }
});

test('only the observed desktop role reaches both prompts and the reusable design', () => {
  const desktop = {
    status: 'captured', viewport: [320, 200], samples: [], background: [], checkpoints: [],
    failures: [], css: {}, hover: {},
    heroVisual: { ambient: { ...ambientMotion(falling), source: 'PRIVATE' } },
    reduced: { ambient: ambientMotion(scene(Array(9).fill(null))) },
  };
  const brief = portableBrief(fingerprint({ runs: { desktop } }));
  const spec = validateSpec(buildSpec(brief));
  const role = spec.profiles.desktop.ambient;
  assert.equal(role.direction, 'down');
  assert.equal(role.reducedMotion.presence, 'stationary');
  const facts = { profiles: { desktop: { status: 'captured' } }, libraries: { entries: [] } };
  for (const prompt of [promptFor(brief), specialistPrompt(brief, { version: 2, roles: {}, facts }), reusePrompt(spec, 'Sell watches.')]) {
    assert.match(prompt, /"direction":\s*"down"/);
    assert.doesNotMatch(prompt, /PRIVATE/);
  }
  role.trigger = 'scroll';
  assert.throws(() => validateSpec(spec), /Invalid portable spec/);
  desktop.heroVisual = desktop.reduced;
  assert.equal(buildSpec(portableBrief(fingerprint({ runs: { desktop } }))).profiles.desktop.ambient, undefined);
});
