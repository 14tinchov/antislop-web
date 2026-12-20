import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { cases } from './cases.mjs';
import { observe } from './observe.mjs';
import { workspace } from './packages.mjs';
import { opening } from './reuse.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const load = name => import(resolve(process.argv[2], `src/${name}.mjs`));
const { captureOrderedScroll } = await load('ordered-scroll');
const { captureNarrativeVideo } = await load('narrative-recording');
const { assessCoverage } = await load('coverage');
const { captureGaps, startJourneyAttempt } = await load('attempt');
const pkg = { captureOrderedScroll, captureNarrativeVideo };
const root = await workspace();
console.log('Private evidence:', root);
const browser = await chromium.launch({ channel: 'chromium' });
const viewport = [600, 400];
const modes = ['desktop', 'mobile', 'narrative'];

async function record(fixture, mode) {
  const dir = join(root, `${fixture.name}-${mode}`);
  await mkdir(dir);
  const row = await observe(browser, pkg, fixture, mode, dir, { allowProbes: true });
  await writeFile(join(dir, 'result.json'), JSON.stringify(row));
  return row;
}

function verify(fixture, mode, row, ordered) {
  const { trace, offsets, reached, continuous, visible } = row;
  const narrative = mode === 'narrative';
  const profile = mode === 'mobile' ? 'mobile' : 'desktop';
  const settings = { profiles: { [profile]: viewport }, fullScroll: true, motionVideo: narrative };
  const run = { ...opening(viewport), orderedScroll: trace };
  if (narrative) {
    run.orderedScroll = { ...ordered, motionVideo: { status: 'captured' } };
    run.narrativeVideo = trace;
  }
  const coverage = assessCoverage({ settings, runs: { [profile]: run } }).profiles[profile];
  const phase = narrative ? 'narrativeVideo' : 'orderedScroll';
  const complete = fixture.expected !== 'partial';
  assert.equal(trace.status, complete ? 'captured' : 'partial');
  assert.equal(coverage[phase].status, complete ? 'measured' : 'unverified');
  assert.equal(captureGaps(profile, run, settings).length === 0, complete);
  if (!complete) {
    assert.ok(trace.reason);
    return;
  }
  assert.equal(trace.termination, 'bottom');
  assert.equal(reached, fixture.expected);
  assert.ok(visible && continuous);
  assert.equal((trace.frames ?? trace.samples)[0].y, 0);
  if (fixture.expected === 'main' && fixture.name !== 'nested-shell') {
    assert.deepEqual(offsets.document, [0, 40]);
    assert.deepEqual(offsets.main, [448, 448]);
  }
  if (offsets.panel) assert.equal(offsets.panel[0], 0);
}

async function recovery(orderedScroll) {
  const url = 'https://journey.test/';
  const source = join(root, 'source');
  const retry = join(root, 'retry');
  const options = { gestureFrames: false, motionVideo: false, fullScroll: true };
  const first = await startJourneyAttempt(url, source, options, null, 'desktop=600x400');
  const desktop = { ...opening(viewport), orderedScroll };
  await first.checkpoint('desktop', desktop, browser.version());
  await first.checkpoint('tablet', opening(first.options.profiles.tablet), browser.version());
  const manifestPath = join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath));
  assert.ok(manifest.profiles.desktop.eligible);
  const file = 'desktop-run.json';
  const snapshot = JSON.parse(await readFile(join(source, file)));
  // Reproduce a validly hashed flow-v9 success on the 40 px shell.
  snapshot.run.orderedScroll = {
    targetSelection: 'flow-v9', status: 'captured', termination: 'bottom', expectedViewport: viewport,
    frames: [0, 40].map((y, id) => ({ id, phase: id ? 'end' : 'opening', root: 'document', viewport, y, max: 40 })),
  };
  const bytes = JSON.stringify(snapshot);
  await writeFile(join(source, file), bytes);
  manifest.profiles.desktop.artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(manifestPath, JSON.stringify(manifest));
  const next = await startJourneyAttempt(url, retry, options, source);
  assert.equal(await next.restore('desktop'), null);
  assert.ok(await next.restore('tablet'));
  const fixture = cases.find(f => f.name === 'combined-shell-visible');
  const corrected = await record({ ...fixture, name: 'retry-shell' }, 'desktop');
  verify(fixture, 'desktop', corrected);
  await next.checkpoint('desktop', { ...desktop, orderedScroll: corrected.trace }, browser.version());
  await browser.close();
  const offline = await startJourneyAttempt(url, join(root, 'offline'), options, retry);
  assert.ok(await offline.restore('desktop'));
  assert.ok(await offline.restore('tablet'));
  console.log('Rejected flow-v9, retained tablet and reused the corrected profile offline.');
}

let shell;
try {
  for (const fixture of cases) {
    const rows = await Promise.all(modes.map(mode => record(fixture, mode)));
    if (fixture.name === 'combined-shell-visible') shell = rows[0].trace;
    for (const [i, mode] of modes.entries()) {
      const { trace, offsets, visible } = rows[i];
      console.log(fixture.name, mode, trace.status, offsets, visible);
      verify(fixture, mode, rows[i], rows[0].trace);
    }
  }
  await recovery(shell);
} finally {
  await browser.close();
}
