import assert from 'node:assert/strict';
import { documentTravel } from '../scripts/journey-matrix/evidence.mjs';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { repair } from '../src/repair.mjs';
import { visualPlan } from '../src/visual-checks.mjs';

function html(delay, width = 200, duration = 300) {
  return `<style>
    @keyframes enter { from { opacity: 0 } to { opacity: 1 } }
    h1 { width: ${width}px; animation: enter ${duration}ms linear ${delay}ms both paused }
  </style><h1>Title</h1>`;
}

async function capture(page, artifact) {
  await page.setContent(artifact);
  const { opening, box } = await page.evaluate(() => {
    const title = document.querySelector('h1');
    const [animation] = title.getAnimations();
    const { x, y, width, height } = title.getBoundingClientRect();
    const box = [x, y, width, height];
    const opening = [];
    for (let ms = 0; ms <= 1000; ms += 50) {
      animation.currentTime = ms;
      const opacity = Number(getComputedStyle(title).opacity);
      opening.push({ ms, viewport: [innerWidth, innerHeight], x: 0, y: 0,
        targets: [{ role: 'text', id: 1, visible: true, opacity, box }] });
    }
    return { opening, box };
  });
  const viewport = opening[0].viewport;
  return {
    version: 1, browser: 'chromium', target: 'synthetic',
    settings: { profiles: { desktop: viewport }, channel: 'chromium', deviceScaleFactor: 1,
      firstViewWaitMs: 0, checkScrollDelayMs: 100 },
    runs: { desktop: {
      viewport, captureId: randomUUID(), status: 'captured', capped: false, fontsReady: true,
      entryAvailability: { status: 'available-candidate' }, consent: { status: 'not-observed' },
      scrollOffset: [0, 0], checkpoints: [{ action: 'initial', early: { scrollY: 0 }, late: { scrollY: 0 } }],
      samples: [{ inViewport: true, tag: 'h1', state: {}, box }],
      heroVisual: { status: 'sampled', dom: { opening } },
    } },
  };
}

test('correct a late CSS entrance while protecting the original title width', async t => {
  const root = await mkdtemp(join(tmpdir(), 'repair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const reference = await capture(page, html(100));
  const reserved = await capture(page, html(100));
  const plan = visualPlan(reference, reserved);
  const anchors = [
    { profile: 'desktop', state: 'initial', role: 'h1', property: 'width' },
    { profile: 'desktop', phase: 'entry', role: 'text', property: 'opacity.onsetMs' },
  ];
  const trace = { reference: 100, capture: 100, measurement: 100, analysis: 100,
    composition: 400, generation: 400, rendering: 400 };
  const baseline = { trace, artifact: html(400), evidence: await capture(page, html(400)) };
  const run = (name, width, { duration, ...overrides } = {}) => repair({
    plan, anchors, baseline, out: join(root, name), budget: 2,
    stages: {
      composition: ({ trace, artifact }) => ({ artifact, trace: { ...trace, composition: trace.analysis } }),
      generation: ({ trace }) => ({ trace: { ...trace, generation: trace.composition },
        artifact: html(trace.composition, width, duration) }),
      rendering: ({ trace, artifact }) => ({ trace: { ...trace, rendering: trace.generation }, artifact }),
    },
    observe: ({ artifact }) => capture(page, artifact),
    ...overrides,
  });
  const fixed = await run('fixed', 200);
  assert.equal(fixed.status, 'needs-human-review');
  assert.equal(fixed.attempts, 1);
  await assert.rejects(run('fixed', 200), { code: 'EEXIST' });
  const broken = await run('narrow', 160);
  assert.equal(broken.status, 'regression');
  assert.equal(broken.attempts, 1);
  for (const name of ['fixed', 'narrow']) {
    const directory = join(root, name);
    const files = (await readdir(directory)).filter(file => file !== 'summary.json').sort();
    assert.equal(files.length, 2);
    const [before, after] = await Promise.all(files.map(async file =>
      JSON.parse(await readFile(join(directory, file), 'utf8'))));
    assert.equal(before.artifact, html(400));
    assert.equal(before.diagnosis, 'composition');
    assert.deepEqual(after.stages, ['composition', 'generation', 'rendering']);
    assert.equal(after.artifact, html(100, name === 'fixed' ? 200 : 160));
    const timing = attempt => attempt.report.journeys.find(row => row.property === 'opacity.onsetMs');
    assert.equal(timing(before).status, 'failed');
    assert.equal(timing(after).status, 'passed');
  }
  const missing = await run('missing', 200, { observe: () => reserved });
  assert.equal(missing.status, 'insufficient-evidence');
  const stale = await run('stale', 200, { observe: () => baseline.evidence });
  assert.equal(stale.status, 'insufficient-evidence');
  const slower = await run('slower', 200, { duration: 600 });
  assert.equal(slower.status, 'regression');
  function withPair(evidence, delays) {
    const copy = structuredClone(evidence);
    for (const { ms, targets } of copy.runs.desktop.heroVisual.dom.opening) {
      delays.forEach((delay, i) => targets.push({
        id: i + 2, role: 'visual', visible: true, box: [10, 150 + i * 100, 80, 80],
        opacity: delay === null ? 1 : Math.min(1, Math.max(0, (ms - delay) / 300)),
      }));
    }
    return copy;
  }
  for (const delay of [null, 400]) {
    const swapped = await run(`swapped-${delay}`, 200, {
      plan: visualPlan(reference, withPair(reserved, [100, 100])),
      baseline: { ...baseline, evidence: withPair(baseline.evidence, [100, delay]) },
      observe: async ({ artifact }) => withPair(await capture(page, artifact), [delay, 100]),
    });
    assert.equal(swapped.status, 'regression');
    assert.equal(swapped.attempts, 1);
  }
  const switched = await run('switched', 200, {
    anchors: [anchors[0], { ...anchors[1], role: 'visual' }],
    plan: visualPlan(reference, withPair(reserved, [100, 100])),
    baseline: { ...baseline, evidence: withPair(baseline.evidence, [400, null]) },
    observe: async ({ artifact }) => withPair(await capture(page, artifact), [null, 100]),
  });
  assert.equal(switched.status, 'insufficient-evidence');

  function withFocus(evidence, outline) {
    const copy = structuredClone(evidence);
    const state = (focused, phase) => ({
      focused, phase, position: [...copy.runs.desktop.viewport, 0, 0], paint: 'baseline',
      styles: { outlineWidth: focused ? outline : '0px' },
    });
    copy.runs.desktop.interactions = { focus: {
      status: 'sampled', method: 'locator-focus', role: 'button', trigger: 'programmatic-focus', release: 'blur',
      box: { x: 50, y: 10, width: 80, height: 40 }, before: state(false), returned: state(false),
      samples: [state(true, 'early'), state(true, 'held')],
    } };
    return copy;
  }
  const restored = await run('outline', 200, {
    plan: visualPlan(reference, withFocus(reserved, '0px')),
    anchors: [...anchors, { profile: 'desktop', phase: 'focus', role: 'button', property: 'focus.held.outlineWidth' }],
    baseline: { ...baseline, evidence: withFocus(baseline.evidence, '3px') },
    observe: async ({ artifact }) => withFocus(await capture(page, artifact), '0px'),
  });
  assert.equal(restored.status, 'needs-human-review');
  const stationary = structuredClone(baseline.evidence);
  for (const frame of stationary.runs.desktop.heroVisual.dom.opening) frame.targets[0].opacity = 1;
  const fade = await run('fade', 200, {
    anchors: [anchors[0], { ...anchors[1], property: 'opacity' }],
    baseline: { ...baseline, evidence: stationary },
  });
  assert.equal(fade.status, 'needs-human-review');
  function slide(evidence, start) {
    const copy = structuredClone(evidence);
    for (const { ms, targets } of copy.runs.desktop.heroVisual.dom.opening) {
      targets[0].box = [...targets[0].box];
      targets[0].box[0] += Math.min(60, Math.max(0, (ms - start) / 5));
    }
    return copy;
  }
  for (const [start, end] of [[600, 500], [600, 1000], [100, 500], [100, 1000]]) {
    let round = 0;
    const removed = await run(`extra-${start}-${end}`, 200, {
      anchors: [anchors[0], { ...anchors[1], property: 'x' }],
      baseline: { ...baseline, evidence: slide(baseline.evidence, start) },
      stages: { composition: x => x, generation: x => x, rendering: x => x },
      observe: async ({ artifact }) => {
        const evidence = await capture(page, artifact);
        if (start === 100 && ++round === 1) return slide(evidence, 600);
        const dom = evidence.runs.desktop.heroVisual.dom;
        dom.opening = dom.opening.filter(frame => frame.ms <= end);
        return evidence;
      },
    });
    assert.equal(removed.status, end === 500 ? 'insufficient-evidence' : 'needs-human-review');
    assert.equal(removed.attempts, start === 100 ? 2 : 1);
  }

  function withScroll(evidence, excursion) {
    const copy = structuredClone(evidence);
    const run = copy.runs.desktop;
    const frames = [
      ['opening', 0, 0], ['forward', 240, 240], ['settled', 240, 0], ['hold', 240, 0],
      ['reverse', 80, -160], ['return', 240, 160], ['forward', 480, 240], ['end', 480, 0],
    ].map(([phase, y, input], id) => ({
      id, phase, input, y, max: 480, root: 'document', viewport: run.viewport,
      rows: [
        { id: 1, parent: 0, kind: 'media', box: [y / 2, 400 - y, 100, 80], opacity: 1 },
        { id: 2, parent: 0, kind: 'text', box: [phase === 'reverse' ? excursion : 0, 300 - y, 90, 40], opacity: 1 },
      ],
    }));
    run.orderedScroll = { status: 'captured', termination: 'bottom', inputMethod: 'wheel',
      consent: { status: 'not-observed' }, frames, ...documentTravel(frames) };
    return copy;
  }
  const scroll = await run('scroll', 200, {
    plan: visualPlan(reference, withScroll(reserved, 0)),
    anchors: [...anchors, { profile: 'desktop', phase: 'scroll', role: 'text', property: 'cycle1.reverse.dx' }],
    baseline: { ...baseline, evidence: withScroll(baseline.evidence, 80) },
    observe: async ({ artifact }) => withScroll(await capture(page, artifact), 0),
  });
  assert.equal(scroll.status, 'needs-human-review');
  const unknown = await run('unknown', 200, {
    baseline: { ...baseline, trace: { ...trace, measurement: null } },
  });
  assert.equal(unknown.status, 'insufficient-evidence');
  assert.equal(unknown.attempts, 0);
  const manual = await run('manual', 200, {
    kind: 'manual-demo',
    baseline: { ...baseline, trace: { ...trace, composition: 100 } },
  });
  assert.equal(manual.status, 'needs-human-review');
  const summary = JSON.parse(await readFile(join(root, 'manual', 'summary.json'), 'utf8'));
  assert.equal(summary.kind, 'manual-demo');
  const exhausted = await run('budget', 200, {
    budget: 1, stages: { composition: x => x, generation: x => x, rendering: x => x },
  });
  assert.equal(exhausted.status, 'budget-exhausted');
  assert.equal(exhausted.attempts, 1);
});
