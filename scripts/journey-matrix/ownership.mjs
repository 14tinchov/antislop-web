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

async function record(fixture, mode, allowProbes = true) {
  const dir = join(root, `${fixture.name}-${mode}`);
  await mkdir(dir);
  const row = await observe(browser, pkg, fixture, mode, dir, { allowProbes });
  await writeFile(join(dir, 'result.json'), JSON.stringify(row));
  assert.ok(row.probes <= 3);
  if (!allowProbes) assert.equal(row.probes, 0);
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
  if (fixture.bordered) {
    const max = fixture.documentRange;
    assert.deepEqual(offsets.document, [complete ? max : 0, max]);
    assert.deepEqual(offsets.panel, [0, 468]);
  }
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
    assert.ok(row.probes > 0);
    assert.deepEqual(offsets.document, [0, fixture.documentRange ?? 40]);
    const range = fixture.range ?? 448;
    assert.deepEqual(offsets.main, [range, range]);
  }
  if (offsets.panel) assert.equal(offsets.panel[0], 0);
}

async function checkBinding(mode) {
  const wrapper = cases.find(f => f.name === 'transparent-wrapper');
  const changed = await record({
    name: 'changed-opening', probeHtml: wrapper.html,
    html: wrapper.html.replace('Application title', 'Changed title'),
  }, mode);
  assert.ok(changed.probes > 0);
  assert.equal(changed.trace.status, 'partial');
  assert.equal(changed.offsets.main[0], 0);
  assert.equal(changed.offsets.document[0], 0);
  await record({ ...wrapper, name: 'no-probes' }, mode, false);
}

async function recovery(orderedScroll, locked, ambiguous) {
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
  async function replaceTrace(trace) {
    snapshot.run.orderedScroll = trace;
    const bytes = JSON.stringify(snapshot);
    await writeFile(join(source, file), bytes);
    manifest.profiles.desktop.artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
    await writeFile(manifestPath, JSON.stringify(manifest));
  }
  const contradicted = structuredClone(orderedScroll);
  contradicted.ownership.inventory = locked.ownership.inventory;
  await replaceTrace(contradicted);
  const blocked = await startJourneyAttempt(url, join(root, 'locked'), options, source);
  assert.equal(await blocked.restore('desktop'), null);
  await replaceTrace({ ...ambiguous, status: 'captured', termination: 'bottom' });
  const uncertain = await startJourneyAttempt(url, join(root, 'ambiguous'), options, source);
  assert.equal(await uncertain.restore('desktop'), null);
  await replaceTrace({
    targetSelection: 'flow-v9', status: 'captured', termination: 'bottom', expectedViewport: viewport,
    frames: [0, 40].map((y, id) => ({ id, phase: id ? 'end' : 'opening', root: 'document', viewport, y, max: 40 })),
  });
  const next = await startJourneyAttempt(url, retry, options, source);
  assert.equal(await next.restore('desktop'), null);
  assert.ok(await next.restore('tablet'));
  const fixture = borderedPanels[0];
  const corrected = await record({ ...fixture, name: 'retry-shell' }, 'desktop');
  verify(fixture, 'desktop', corrected);
  await next.checkpoint('desktop', { ...desktop, orderedScroll: corrected.trace }, browser.version());
  await browser.close();
  const offline = await startJourneyAttempt(url, join(root, 'offline'), options, retry);
  assert.ok(await offline.restore('desktop'));
  assert.ok(await offline.restore('tablet'));
  console.log('Rejected flow-v9, retained tablet and reused the corrected profile offline.');
}

const wrapper = cases.find(f => f.name === 'transparent-wrapper');
const sidebars = cases.filter(f => f.name.startsWith('combined-shell-')).map(f => ({
  ...f, name: `adjacent-${f.name}`,
  html: f.html.replace('<nav>Sidebar</nav>',
    '<div style="width:72px;height:calc(100vh - 48px);display:flex;align-items:end">Sidebar</div>'),
}));
const overlapping = {
  name: 'overlapping-sidebar', expected: 'partial',
  html: sidebars[0].html.replace('width:72px;height:calc(100vh - 48px);display:flex',
    'width:72px;margin-left:100px;height:calc(100vh - 48px);display:flex'),
};
const spanShell = {
  name: 'block-span-shell', expected: 'main',
  html: wrapper.html.replace('<header>', '<span style="display:block;height:48px;position:relative;z-index:1">')
    .replace('</header>', '</span>'),
};
const inlineShell = {
  name: 'inline-title-shell', expected: 'main',
  html: spanShell.html.replace('display:block;height:48px;', ''),
};
const plainTitle = {
  name: 'plain-title', expected: 'main',
  html: wrapper.html.replace('<header>Application title</header><nav>Sidebar</nav>', '<span>Application title</span>'),
};
const footerShell = {
  name: 'wrapped-footer', expected: 'main', range: 424, documentRange: 24,
  html: `<!doctype html><meta name="viewport" content="width=device-width"><style>
    body {margin:0;display:flex;flex-direction:column;justify-content:end;height:100vh;overflow:hidden;padding-bottom:24px}
    footer {height:24px;position:relative;z-index:1}
    main {position:fixed;inset:0 0 0 80px;overflow:auto;padding-bottom:24px}
    section {height:400px}
    </style><div><footer>Title</footer></div><main data-root="main">
    <section>First</section><section id="terminal">Last</section></main>`,
};
const divShell = {
  name: 'generic-content',
  expected: 'main',
  html: wrapper.html.replace('Application title', '<p style="margin:0">Application title</p>')
    .replaceAll('<section', '<div style="height:400px"').replaceAll('</section>', '</div>'),
};
const emptyShell = {
  name: 'unproven-competitor',
  expected: 'partial',
  html: divShell.html.replace('First section', '').replace('Final section', ''),
};
const tallShell = {
  name: 'tall-shell',
  expected: 'main',
  range: 496,
  html: wrapper.html.replaceAll('48px', '96px')
    .replace('<header>Application title</header>', '<div style="height:96px">Application title</div>'),
};
const panels = ['bottom-padding', 'bottom-padding-locked'].map(name => {
  const fixture = cases.find(f => f.name === name);
  return {
    ...fixture, name: `generic-panel-${name}`,
    html: fixture.html.replace('<aside>', '<div class="panel">').replace('</aside>', '</div>')
      .replaceAll('aside', '.panel')
      .replace('Floating panel', '<section>Start</section><section>End</section>')
      .replace('height:800px', 'height:20px'),
  };
});
const alignedPanel = {
  name: 'generic-panel-aligned', expected: 'partial',
  html: panels[1].html.replace('First section', '<span style="float:right">First section</span>'),
};
const offsetPanel = {
  name: 'generic-panel-offset', expected: 'document',
  html: panels[0].html.replace('inset:0 35%', 'inset:48px 35%'),
};
const wrappedPanels = panels.map(({ name, expected, html }) => ({
  name: `wrapped-${name}`, expected,
  html: html.replace('inset:0 35%', 'inset:48px 35%')
    .replace('height:400px;padding-bottom:400px;', '')
    .replace('<section>First section</section>',
      '<div id="terminal" style="height:400px;padding-bottom:400px"><section>First section</section></div>'),
}));
const splitPanel = {
  name: 'split-terminal-padding', expected: 'document',
  html: wrappedPanels[0].html.replace('id="terminal"', '').replace('body {overflow:visible}', 'body {overflow:visible;padding-bottom:200px}')
    .replace('height:400px;padding-bottom:400px', 'height:400px;padding-bottom:200px'),
};
function withBorder(padding) {
  return wrappedPanels.map(fixture => ({
    ...fixture, name: `bordered-${padding}-${fixture.name}`, bordered: true, documentRange: padding + 1,
    html: fixture.html.replace('id="terminal" style="', 'id="terminal" style="border-bottom:1px solid;')
      .replace('padding-bottom:400px', `padding-bottom:${padding}px`),
  }));
}
const borderedPanels = withBorder(398);
const borderOnly = withBorder(0).map(fixture => ({ ...fixture, expected: 'partial' }));
const spacedPanels = borderedPanels.map(fixture => ({
  ...fixture, name: `spaced-${fixture.name}`, documentRange: 400,
  html: fixture.html.replace('border-bottom:1px solid;', 'margin-bottom:1px;border-bottom:1px solid;'),
}));
const controls = [
  ...sidebars, overlapping,
  ...borderedPanels, ...withBorder(400), ...withBorder(40), ...spacedPanels, ...borderOnly, ...wrappedPanels, splitPanel,
  plainTitle, spanShell, inlineShell, footerShell, tallShell, ...panels,
  alignedPanel, offsetPanel, divShell, emptyShell, ...cases,
];
const bordered = [];
let ambiguous;
try {
  for (const fixture of controls) {
    const rows = await Promise.all(modes.map(mode => record(fixture, mode)));
    if (borderedPanels.includes(fixture)) bordered.push(rows[0].trace);
    if (fixture === overlapping) ambiguous = rows[0].trace;
    for (const [i, mode] of modes.entries()) {
      const { trace, offsets, visible } = rows[i];
      console.log(fixture.name, mode, trace.status, offsets, visible);
      verify(fixture, mode, rows[i], rows[0].trace);
    }
  }
  await Promise.all(modes.map(checkBinding));
  await recovery(...bordered, ambiguous);
} finally {
  await browser.close();
}
