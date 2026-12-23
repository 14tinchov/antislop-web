import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pngjs from 'pngjs';
import { analyzeMediaAddon, appendMediaAddon } from '../src/media-addon.mjs';
import { analyzeMotionRecording } from '../src/motion-video-analysis.mjs';
import { appendNarrativeScenes, citedEffects, sceneWindows } from '../src/narrative-scenes.mjs';
import { selectNarrativeWindows } from '../src/narrative-windows.mjs';
import { buildOpeningMap } from '../src/opening-map.mjs';
import { planValidation } from '../src/validation-agents.mjs';
import { appendOrderedScroll } from '../src/ordered-scroll-analysis.mjs';

async function savedFrames(t, files) {
  const directory = await mkdtemp(join(tmpdir(), 'optional-specialists-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bytes = pngjs.PNG.sync.write(new pngjs.PNG({ width: 8, height: 6 }));
  for (const file of files) await writeFile(join(directory, file), bytes);
  return directory;
}

test('responsive media notes cite both supplied openings and reject incomplete comparisons', async t => {
  const runs = {};
  const evidence = ['desktop-initial.png', 'mobile-initial.png'];
  for (const screenshot of evidence) {
    runs[screenshot.split('-')[0]] = {
      status: 'captured', viewport: [8, 6], samples: [{ tag: 'canvas', viewportBox: [0, 0, 8, 6] }],
      checkpoints: [{ action: 'initial', screenshot }],
    };
  }
  const directory = await savedFrames(t, evidence);
  const note = { profile: 'responsive', kind: 'responsive', evidence,
    detail: 'The amber ring fills the mobile viewport but leaves space on desktop.' };
  const result = await analyzeMediaAddon({ capture: { runs }, directory, baselinePrompt: 'Base',
    run: async ({ prompt }) => {
      assert.match(prompt, /in English/);
      return JSON.stringify({ notes: [{ ...note, detail: 'A smaller circle appears on mobile.', evidence: [evidence[1]] }, note] });
    },
  });
  assert.deepEqual(result.notes, [note]);
  const prompt = appendMediaAddon('Base', result);
  assert.match(prompt, /Additional media observations.*follow the baseline brief/s);
  assert.ok(prompt.includes(`Desktop and mobile · Comparison (${evidence.join(', ')}): ${note.detail}`));
  assert.equal(appendMediaAddon(prompt, result), prompt);
});

test('narrative windows keep measured anchors but request distinct encoded frames', () => {
  for (const [coordinate, ms] of [['native', 10], ['visual-regions', 9]]) {
    const recording = { coverage: { complete: true, coordinate }, samples: [
      { ms, y: 0 }, { ms: 1000, y: 100, max: 100 },
    ] };
    const first = selectNarrativeWindows(recording)[0];
    assert.equal(first.anchorMs, ms);
    assert.deepEqual(first.times, [0, 480]);
    recording.samples[1].ms = 39;
    assert.deepEqual(selectNarrativeWindows(recording), []);
  }
});

test('scene windows exclude single-frame regions and preserve exact frame boundaries', () => {
  const a = { id: 1, visible: true }, b = { id: 2, visible: true };
  const samples = [{ ms: 10, regions: [a, b] }, { ms: 39, regions: [a] }, { ms: 40, regions: [b] }];
  assert.deepEqual(sceneWindows({ samples }), [{ id: 2, times: [0, 40] }]);
});

test('video scenes retain local frame citations and exclude unsupported effects', () => {
  const effect = { scene: 42, role: 'panel', initial: 'compact', intermediate: 'half open', final: 'full width',
    requirement: 'Keep the panel visible', verification: 'Check the middle state', limitations: 'Sampled only', frames: [0, 2] };
  const effects = citedEffects(JSON.stringify({ effects: [effect, { ...effect, frames: [0, 3] }] }),
    [{ id: 42, times: [100, 200, 300] }]);
  const prompt = appendNarrativeScenes('Base', { status: 'partial', effects });
  assert.match(prompt, /Motion by video scene.*partial.*not spatial progress/s);
  assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)), [effect]);
  assert.equal(appendNarrativeScenes('Base', { effects: [] }), 'Base');
});

test('motion and stage guidance accompanies only observed windows with valid frame IDs', async t => {
  const frames = [7, 9].map(id => ({ id, image: `mobile-motion-frame-00${id}.png`, timeMs: id * 100 }));
  const directory = await savedFrames(t, frames.map(f => f.image));
  const observation = { detail: 'The ring grows between samples.', frames: [7, 9] };
  const motionVideo = await analyzeMotionRecording({ recording: { status: 'captured', frames },
    profile: 'mobile', directory, scratch: directory, run: async ({ prompt }) => {
      assert.match(prompt, /limitations in English/);
      return JSON.stringify({ observations: [observation, { ...observation, frames: [0, 1] }], limitations: [] });
    },
  });
  const mobile = { measurements: {}, groups: [] };
  const render = () => appendOrderedScroll('Base', { profiles: { mobile } });
  assert.doesNotMatch(render(), /Video windows|CSS font families|Programmatic focus|observed horizontal movement/);
  mobile.measurements.stageMeasurements = { regions: [] };
  const observed = { status: 'observed' };
  mobile.measurements.details = {
    portableDetails: observed,
    temporalDetails: { gestures: { records: [{ changes: ['opacity'] }] }, scrollPaint: observed },
  };
  mobile.measurements.architecture = { portableTranslation: observed, roleTrajectories: observed };
  mobile.motionVideo = motionVideo;
  const prompt = render();
  assert.match(prompt, /Video windows sample the journey.*CSS font families are requests/s);
  for (const guidance of ['Programmatic focus', 'decorative details', 'relative letter spacing',
    'observed horizontal movement', 'Track each visual layer']) {
    assert.ok(prompt.includes(guidance), guidance);
  }
  const data = JSON.parse(prompt.split('```json\n')[1].split('```')[0]);
  assert.deepEqual(data.mobile.motionVideo.windows[0].findings.observations, [observation]);
});

test('opening map keeps each profile’s English traits attached to its own viewport', async () => {
  const { prompt } = await buildOpeningMap({ baseline: Buffer.from('Base'), host: 'example.test',
    images: { desktop: 'wide.png', mobile: 'narrow.png' }, run: async ({ image, prompt }) => {
      assert.match(prompt, /in English/);
      return JSON.stringify([
        { role: 'background', box: [0, 0, 100, 100], traits: 'solid cream' },
        { role: 'artwork', box: [30, 20, 60, 60], traits: 'violet circle' },
        { role: 'display type', box: [10, 25, 80, 50], traits: image === 'wide.png' ? 'one bold line' : 'three bold lines' },
      ]);
    },
  });
  assert.match(prompt.toString(), /^Base.*Desktop.*one bold line.*Mobile.*three bold lines/s);
});

test('English validation checks retain profile IDs and exclude consent dialogs', async t => {
  const screenshot = 'desktop-initial.png';
  const directory = await savedFrames(t, [screenshot]);
  const desktop = { status: 'captured', viewport: [8, 6], checkpoints: [{ action: 'initial', screenshot, late: { scrollY: 0 } }] };
  const check = { location: 'Upper left heading', trait: 'Wide bold lettering' };
  const article = { input: 'focus', target: 'Article about cookies', observation: 'Outline' };
  const plan = await planValidation({ capture: { version: 1, runs: { desktop } }, directory,
    run: async ({ prompt }) => {
      assert.match(prompt, /in English/);
      const dialogs = ['Cookie banner', 'Consentimiento', 'Témoins'];
      return JSON.stringify({
        opening: 'useful',
        visualChecks: [check, ...dialogs.map(location => ({ location, trait: 'Blue border' }))],
        suggestedActions: [article, { ...article, target: 'Fixed cookie preferences region' }],
      });
    },
  });
  assert.deepEqual(plan.profiles.desktop.visualChecks, [{ id: 'desktop-1', ...check }]);
  assert.deepEqual(plan.profiles.desktop.suggestedActions, [{ ...article, status: 'untested' }]);
  assert.equal(plan.profiles.mobile.reason, 'profile-not-captured');
  const custom = await planValidation({ capture: { version: 1, runs: { desktop } }, directory,
    run: async () => JSON.stringify({
      opening: 'useful',
      visualChecks: [check, { ...check, location: 'Fixed cookie popup' }],
      suggestedActions: [{ ...article, target: 'Allow cookies button' }],
    }),
  });
  assert.deepEqual(custom.profiles.desktop.visualChecks, [{ id: 'desktop-1', ...check }]);
  assert.deepEqual(custom.profiles.desktop.suggestedActions, []);
});
