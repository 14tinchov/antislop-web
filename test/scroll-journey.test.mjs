import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { sampleChoreography } from '../src/ordered-scroll.mjs';
import { appendOrderedScroll, summarizeOrderedScroll } from '../src/ordered-scroll-analysis.mjs';
import { promptFor } from '../src/style.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';
import { captureGaps } from '../src/attempt.mjs';
import { assessCoverage } from '../src/coverage.mjs';
import { documentTravel } from '../scripts/journey-matrix/evidence.mjs';
import { compareScroll, scrollPlan } from '../src/scroll-checks.mjs';

function capture(rate = 1) {
  const samples = [['opening',0], ['forward',200], ['settled',200], ['hold',200], ['reverse',0], ['return',200], ['forward',400], ['end',400]];
  const frames = samples.map(([phase,y], id) => ({
    id, phase, y, input: phase === 'forward' ? 200 : 0, max:400, root:'document', viewport:[800,600],
    rows:[{id:1, parent:0, kind:'media', box:[0,300-y*rate,120,100], position:'static', opacity:1,
      transform:rate === 1 ? 'none' : `matrix(1,0,0,1,0,${y*(1-rate)})`}],
  }));
  return {status:'captured', termination:'bottom', inputMethod:'wheel', frames, ...documentTravel(frames)};
}

function prompts(measurements) {
  return [
    promptFor({profiles:{}, orderedScroll:{desktop:measurements}}),
    appendOrderedScroll('base', {profiles:{desktop:{measurements, groups:[]}}}),
  ];
}

test('Chromium samples a static aperture separately from an internal zoom and a text-free background', async t => {
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.setContent(`<style>
    body{margin:0;height:1000px}main{position:fixed;inset:0}
    div{position:absolute;inset:0;background:teal}
    figure{position:absolute;inset:100px;width:200px;height:180px;margin:0;overflow:clip}
    img{width:200px;height:180px;background:orange}
    </style><main><div></div><div>Private text</div><figure><img></figure></main>`);
  const frames = [];
  for (const [phase, y] of [['opening', 0], ['forward', 80], ['forward', 200], ['settled', 200],
    ['hold', 200], ['reverse', 80], ['return', 200], ['forward', 400], ['end', 400]]) {
    await page.evaluate(y => {
      scrollTo(0, y);
      const background = document.querySelector('div');
      background.style.width = '100%';
      background.style.left = `${-y / 4}px`;
      document.querySelector('img').style.scale = 1 + Math.max(0, y - 80) / 400;
    }, y);
    const data = await page.evaluate(sampleChoreography);
    frames.push({ ...data, id: frames.length, phase, input: y - (frames.at(-1)?.y ?? 0) });
  }
  const trace = { status: 'captured', termination: 'bottom', frames, inputMethod: 'wheel',
    consent: { status: 'not-observed' }, ...documentTravel(frames) };
  const paths = scrollPlan({ orderedScroll: trace }, 'desktop').layerPaths;
  assert.deepEqual(paths.onset, { foreground: 2, crop: null, background: 1 });
  assert.equal(paths.samples[5].background.dx, -.025);
  assert.equal(paths.samples[4].foreground.scaleX, 1.3);
  assert.equal(paths.samples[4].crop.width, .25);
  assert.deepEqual(summarizeOrderedScroll(trace).architecture.layerPaths, paths);
  const expected = scrollPlan({ orderedScroll: trace }, 'desktop');
  await page.evaluate(() => {
    const background = document.querySelector('div');
    background.style.left = '100px';
    background.style.width = '200px';
    background.style.scale = '.75';
    document.querySelector('img').style.scale = '.75';
  });
  const reverse = frames[5].rows;
  frames[5].rows = (await page.evaluate(sampleChoreography)).rows;
  const candidate = scrollPlan({ orderedScroll: trace }, 'desktop');
  assert.ok(compareScroll(expected, candidate, 'desktop').some(row =>
    row.role === 'background' && row.property.endsWith('reverse.width') && row.status === 'failed'));
  frames[5].rows = reverse;
  await page.evaluate(() => {
    const background = document.querySelector('div');
    background.style.scale = '1';
    background.after(background.cloneNode());
  });
  frames.at(-1).rows = (await page.evaluate(sampleChoreography)).rows;
  assert.equal(summarizeOrderedScroll(trace).architecture.layerPaths, undefined);
});

test('both prompts distinguish a 50px vertical residual from native 200px displacement', () => {
  const native = summarizeOrderedScroll(capture());
  assert.deepEqual(native.architecture.scrollJourney.tracks, []);
  for (const prompt of prompts(native)) assert.doesNotMatch(prompt, /Use only observed scrollJourney/);

  const measured = summarizeOrderedScroll(capture(.75));
  const journey = measured.architecture.scrollJourney;
  assert.equal(journey.inputMethod, 'wheel');
  assert.equal(journey.status, 'observed');
  const design = buildSpec({ version: 1, profiles: { desktop: { viewport: [800, 600] } }, orderedScroll: { desktop: measured } });
  const [track] = validateSpec(JSON.parse(JSON.stringify(design))).profiles.desktop.scroll;
  assert.deepEqual(track.intervals, [{
    kinds: ['vertical-parallax'], progress: [0, .5], dx: 0, screenDy: -150, scrollDy: 200, residual: 50,
  }]);
  assert.ok(!('node' in track));
  const changed = structuredClone(design);
  changed.profiles.desktop.scroll[0].intervals[0].dx = 90;
  assert.throws(() => validateSpec(changed));
  const individual = capture(.75);
  for (const {rows,y} of individual.frames) {
    rows[0].transform = 'none';
    rows[0].translate = `0px ${y/4}px`;
  }
  assert.deepEqual(summarizeOrderedScroll(individual).architecture.scrollJourney, journey);
  assert.deepEqual(journey.tracks, [{node:1, role:'media', intervals:[{
    kinds:['vertical-parallax'], progress:[0,.5], dx:0, screenDy:-150, scrollDy:200, residual:50,
    holdFrames:[2,3], reversalFrames:[3,4,5], returnErrorPx:0,
  }]}]);
  for (const prompt of prompts(measured)) {
    assert.match(prompt, /Use only observed scrollJourney/);
    assert.match(prompt, /"residual":\s*50/);
  }
});

test('touch samples distinguish a pinned layer, fixed decoration and a horizontal fade', () => {
  const trace = capture();
  trace.inputMethod = 'touch';
  for (const {rows,y} of trace.frames) {
    for (const position of ['sticky', 'fixed']) rows.push({...rows[0], id:rows.length+1, position, box:[0,0,100,100]});
    rows[1].box[1] = Math.min(0,300-y);
    rows.push({...rows[0], id:7, parent:3, position:'sticky', box:[0,0,80,40]});
    rows.push({...rows[0], id:4, kind:'text', box:[100-y/4,300-y,100,100], opacity:y/400});
    rows.push({...rows[0], id:5, parent:2, box:[y/4,10,80,40], transform:`matrix(1,0,0,1,${y/4},0)`});
    rows.push({...rows[0], id:6, box:[0,20,80,40], transform:`matrix(1,0,0,1,0,${y})`});
  }
  const {inputMethod, tracks} = summarizeOrderedScroll(trace).architecture.scrollJourney;
  assert.equal(inputMethod, 'touch');
  assert.deepEqual(tracks.map(t => t.node), [2,4,5,6]);
  assert.deepEqual(tracks[2].intervals[0].kinds, ['horizontal']);
  assert.deepEqual(tracks[3].intervals[0].kinds, ['pin']);
  assert.deepEqual(tracks[0].intervals[0].kinds, ['pin']);
  assert.equal(tracks[0].intervals[0].positioning, 'sticky');
  const [reveal] = tracks[1].intervals;
  assert.deepEqual(reveal.kinds, ['horizontal','opacity']);
  assert.equal(reveal.dx, -50);
  assert.deepEqual(reveal.opacity, [0,.5]);
});

test('crossing a sticky threshold is not vertical parallax', () => {
  const trace = capture();
  for (const {rows,y} of trace.frames) {
    rows[0].position = 'sticky';
    rows[0].box[1] = Math.max(0,100-y);
    rows.push({...rows[0], id:2, parent:1, position:'static', box:[0,rows[0].box[1]+10,90,60]});
  }
  const summary = summarizeOrderedScroll(trace);
  assert.deepEqual(summary.architecture.scrollJourney.tracks, []);
  for (const prompt of prompts(summary)) assert.doesNotMatch(prompt, /Use only observed scrollJourney/);
});

test('repeated text nodes do not crowd media out of the bounded journey', () => {
  const trace = capture(.75);
  for (const {rows} of trace.frames) {
    rows.unshift(...Array.from({length:20}, (_,i) => ({...rows[0], id:i+2, kind:'text'})));
  }
  const journey = summarizeOrderedScroll(trace).architecture.scrollJourney;
  assert.equal(journey.capped, true);
  assert.equal(journey.tracks.filter(t => t.role === 'text').length, 8);
  assert.equal(journey.tracks.filter(t => t.role === 'media').length, 1);
});

test('dropping primary rows invalidates the sampled journey', async () => {
  const browser = await chromium.launch({channel:'chromium'});
  try {
    const page = await browser.newPage();
    await page.setContent('<style>div{position:absolute;font-size:32px}</style>' + '<div>Marker</div>'.repeat(1200));
    assert.equal((await page.evaluate(sampleChoreography)).truncated, false);
    await page.evaluate(() => document.body.append(document.querySelector('div').cloneNode(true)));
    const sample = await page.evaluate(sampleChoreography);
    const trace = capture(.75);
    trace.frames[0].truncated = sample.truncated;
    assert.equal(summarizeOrderedScroll(trace).architecture.scrollJourney.interruption, 'truncated');
  } finally {
    await browser.close();
  }
});

test('legacy panel travel and flow-v9 shell travel cannot prove coverage or qualify for resume', () => {
  const viewport = [800, 600];
  const settings = { fullScroll: true, motionVideo: true, profiles: { desktop: viewport } };
  const orderedScroll = { ...capture(), expectedViewport: viewport, motionVideo: { status: 'captured' } };
  for (const root of ['document', 'nested']) {
    const samples = [0, 400].map(y => ({ root, y, ms: y, max: 400 }));
    const narrativeVideo = { status: 'captured', termination: 'bottom', video: 'desktop-narrative.webm',
      coverage: { complete: true }, samples, inputs: [{ ms: 10, delta: 400 }],
      ...(root === 'document' && documentTravel(samples)) };
    const desktop = { status: 'captured', viewport, samples: [{ inViewport: true }], orderedScroll, narrativeVideo };
    const coverage = assessCoverage({ runs: { desktop }, settings });
    assert.equal(coverage.profiles.desktop.narrativeVideo.status, root === 'document' ? 'measured' : 'unverified');
    assert.equal(captureGaps('desktop', desktop, settings, { checkOpening: false }).length, root === 'document' ? 0 : 1);
    narrativeVideo.targetSelection = 'flow-v9';
    desktop.orderedScroll = { ...orderedScroll, targetSelection: 'flow-v9', motionVideo: {
      status: 'captured', video: 'desktop-motion.webm',
      frames: [0, 400].map(timeMs => ({ image: `${timeMs}.png`, timeMs })),
      telemetry: [0, 400].map(y => ({ y, timeMs: y })),
    } };
    const phases = assessCoverage({ runs: { desktop }, settings }).profiles.desktop;
    for (const phase of ['orderedScroll', 'motionVideo', 'narrativeVideo']) {
      assert.equal(phases[phase].status, 'unverified', phase);
    }
    assert.deepEqual(captureGaps('desktop', desktop, settings, { checkOpening: false }),
      ['full scroll unverified-target', 'narrative video unverified-target']);
  }
});

test('missing, interrupted or unproven cycles do not earn scroll guidance', () => {
  assert.equal(summarizeOrderedScroll().architecture.scrollJourney.interruption, 'missing');
  const interrupted = summarizeOrderedScroll({...capture(.75), termination:'limit'}).architecture.scrollJourney;
  assert.equal(interrupted.interruption, 'limit');
  assert.equal(interrupted.inputMethod, 'wheel');
  for (const change of [null, { id: 9 }, { root: 'nested' }, { y: 900 }]) {
    const trace = capture();
    Object.assign(trace.frames[4], change);
    const viewport = trace.frames[0].viewport;
    trace.expectedViewport = viewport;
    const desktop = { status: 'captured', viewport, orderedScroll: trace, samples: [{ inViewport: true }] };
    const settings = { fullScroll: true, profiles: { desktop: viewport } };
    const coverage = assessCoverage({ runs: { desktop }, settings });
    assert.equal(summarizeOrderedScroll(trace).coverage, change ? 'partial' : 'complete-sampled');
    assert.equal(coverage.profiles.desktop.orderedScroll.status, change ? 'unverified' : 'measured');
    assert.equal(captureGaps('desktop', desktop, settings, { checkOpening: false }).length, change ? 1 : 0);
  }
  for (const mutate of [
    t => t.truncated = true,
    t => delete t.ownership,
    t => t.targetSelection = 'probe-v8',
    t => delete t.ownership.binding,
    t => t.ownership.binding = 'unresolved',
    t => t.ownership.inputs[0].before = t.ownership.observations.at(-1),
    t => t.ownership.observations[1].mixed = true,
    t => t.ownership.observations.at(-1).connected = false,
    t => t.ownership.observations.at(-1).exposed = false,
    t => delete t.ownership.observations.at(-1).exposed,
    t => t.ownership.observations.forEach(s => s.tops = [300]),
    t => t.frames.pop(),
    t => t.frames[2].stability = false,
    t => t.frames[3].rows[0].box[1] += 20,
    t => t.frames[4].id++,
    t => t.frames[4].viewport[0] += 2,
    t => t.frames[4].root = 'nested',
    t => t.frames.forEach(frame => frame.root = 'nested'),
    t => t.frames[4].rows[0].parent++,
    t => t.frames[4].y = 200,
    t => t.frames[4].rows[0].box[2] += 30,
    t => t.frames[5].y += 10,
    t => t.frames[5].rows[0].box[1] += 20,
    t => t.frames[5].afterY = 180,
    t => t.frames[5].phase = 'forward',
  ]) {
    const trace = capture(.75);
    mutate(trace);
    const summary = summarizeOrderedScroll(trace);
    assert.equal(summary.architecture.scrollJourney.status, 'unverified', String(mutate));
    for (const prompt of prompts(summary)) assert.doesNotMatch(prompt, /Use only observed scrollJourney/);
  }
});
