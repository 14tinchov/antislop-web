import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { cases as historical } from './cases.mjs';
import { observe } from './observe.mjs';
import { workspace } from './packages.mjs';
import { opening } from './reuse.mjs';
import { runPairs } from './run-pairs.mjs';

const automatic = process.argv[3] === '--automatic';
if (!process.argv[2] || process.argv.length > (automatic ? 4 : 3))
  throw Error('Usage: node scripts/journey-matrix/ownership.mjs PACKAGE [--automatic]');
const load = name => import(resolve(process.argv[2], `src/${name}.mjs`));
const { captureOrderedScroll } = await load('ordered-scroll');
const { captureNarrativeVideo } = await load('narrative-recording');
const { assessCoverage } = await load('coverage');
const { captureGaps, startAttempt, startJourneyAttempt } = await load('attempt');
const { unverifiedTarget } = await load('scene-ownership');
const { videoFiles } = await load('video-evidence');
const pkg = { captureOrderedScroll, captureNarrativeVideo };
const root = await workspace();
console.log('Target selection:', automatic ? 'automatic' : 'supplied');
console.log('Private evidence:', root);
const browser = await chromium.launch({ channel: 'chromium' });
const url = 'https://journey.test/';
const viewport = [600, 400];
const modes = ['desktop', 'mobile', 'narrative'];

const documentTarget = '<html data-document-target>';
const markDocument = html => html.replace('<!doctype html>', `<!doctype html>${documentTarget}`);
const cases = historical.map(f => f.html.includes('data-root="panel"')
  ? { ...f, html: markDocument(f.html) } : f);

async function bindRoot(page) {
  const handle = await page.evaluateHandle(() => {
    const targets = document.querySelectorAll('html[data-document-target], [data-root="main"]');
    if (targets.length !== 1) return null;
    return targets[0] === document.documentElement ? document.scrollingElement : targets[0];
  });
  if (handle.asElement()) return handle;
  await handle.dispose();
  return null;
}

async function record(fixture, mode) {
  const dir = join(root, `${fixture.name}-${mode}`);
  await mkdir(dir);
  const row = await observe(browser, pkg, fixture, mode, dir, automatic ? undefined : { bindRoot });
  await writeFile(join(dir, 'result.json'), JSON.stringify(row));
  assert.equal(row.visits, 1);
  return row;
}

async function verify(fixture, mode, row, ordered) {
  const { trace, offsets, reached, continuous, visible } = row;
  const narrative = mode === 'narrative';
  const profile = mode === 'mobile' ? 'mobile' : 'desktop';
  const settings = { profiles: { [profile]: viewport }, fullScroll: true, motionVideo: narrative };
  const run = { ...opening(viewport), orderedScroll: trace };
  if (narrative) {
    run.orderedScroll = ordered;
    run.narrativeVideo = trace;
  }
  const coverage = assessCoverage({ settings, runs: { [profile]: run } }).profiles[profile];
  const phase = narrative ? 'narrativeVideo' : 'orderedScroll';
  const complete = fixture.expected !== 'partial' && !(fixture.allowPartial && trace.status === 'partial');
  assert.equal(trace.status, complete ? 'captured' : 'partial', `${fixture.name} ${mode}: ${trace.reason ?? trace.termination}`);
  const { binding } = trace.ownership;
  if (automatic) {
    assert.ok(binding === 'automatic' || (!complete && binding === 'unresolved'));
  } else {
    assert.equal(binding, fixture.unresolved ? 'unresolved' : 'supplied');
  }
  if (binding === 'unresolved') {
    assert.equal(trace.ownership.inputs.length, 0);
    if (fixture.unresolved && !fixture.bordered) {
      assert.deepEqual(offsets, { document: [0, 40], main: [0, 448] });
      assert.equal(visible, false);
    }
  }
  if (adjacentJourneys.includes(fixture)) {
    assert.equal(trace.ownership.inputs.length, 0);
    assert.deepEqual(offsets, { document: [0, 40], main: [0, 40] });
    assert.equal(visible, false);
  }
  if (fixture.bordered) {
    const max = fixture.documentRange;
    assert.deepEqual(offsets.document, [complete ? max : 0, max]);
    assert.deepEqual(offsets.panel, [0, 468]);
  }
  assert.equal(unverifiedTarget(trace, viewport), !complete);
  if (narrative) {
    assert.equal(trace.coverage.complete, complete);
    assert.equal(coverage.motionVideo.status, 'unverified');
  }
  assert.equal(coverage[phase].status, complete && (!narrative || automatic) ? 'measured' : 'unverified');
  assert.equal(captureGaps(profile, run, settings).length === 0, complete && !narrative);
  if (fixture.offsets) assert.deepEqual(offsets, fixture.offsets);
  if (fixture.name === 'replaced-inner') assert.equal(continuous, false);
  if (!complete) {
    assert.ok(trace.reason);
    assert.equal(trace.ownership.verdict, 'unverified');
    if (fixture.changedTerminal) assert.ok(offsets.main[0] > 0);
    if (fixture.name === 'occluded-terminal') assert.equal(visible, false);
    const dir = join(root, `${fixture.name}-${mode}`);
    const source = join(dir, 'partial');
    const options = { fullScroll: true, motionVideo: narrative, gestureFrames: false };
    const first = await startJourneyAttempt(url, source, options, null, `${profile}=600x400`);
    await first.checkpoint(profile, run, browser.version());
    const manifest = JSON.parse(await readFile(join(source, 'manifest.json')));
    assert.equal(manifest.profiles[profile].eligible, false);
    const retry = await startJourneyAttempt(url, join(dir, 'resume'), options, source);
    assert.equal(await retry.restore(profile), null);
    return;
  }
  assert.equal(trace.termination, 'bottom');
  assert.equal(trace.ownership.root, fixture.expected === 'main' ? 'nested' : 'document');
  assert.equal(reached, fixture.expected);
  assert.ok(visible && continuous);
  assert.equal((trace.frames ?? trace.samples)[0].y, 0);
  if (fixture === shortPage) assert.deepEqual(offsets.document, [40, 40]);
  if (fixture.offsets) {
    assert.equal((trace.frames ?? trace.samples).at(-1).y, fixture.offsets.main[0]);
  } else if (fixture.expected === 'main') {
    assert.deepEqual(offsets.document, [0, fixture.documentRange ?? 40]);
    const range = fixture.range ?? 448;
    assert.deepEqual(offsets.main, [range, range]);
  }
  if (fixture === nested) assert.deepEqual(offsets.panel, [0, 0]);
  if (offsets.panel) assert.equal(offsets.panel[0], 0);
}

async function recordedRun(source, narrativeVideo) {
  const size = { width: viewport[0], height: viewport[1] };
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: source, size } });
  try {
    await context.route('**/*', route => route.request().url() === url
      ? route.fulfill({ contentType: 'text/html', body: wrapper.html }) : route.abort());
    const orderedScroll = await captureOrderedScroll(context, new URL(url), source, 'desktop',
      { settleMs: 0, recordMotion: true });
    const file = 'desktop-narrative.webm';
    await copyFile(join(root, `${wrapper.name}-narrative`, file), join(source, file));
    return { ...opening(viewport), orderedScroll, narrativeVideo };
  } finally {
    await context.close();
  }
}

async function recoverySource(orderedScroll, narrativeVideo) {
  const phase = narrativeVideo ? 'narrativeVideo' : 'orderedScroll';
  const source = join(root, narrativeVideo ? 'narrative-source' : 'source');
  const options = { gestureFrames: false, motionVideo: Boolean(narrativeVideo), fullScroll: true };
  const start = narrativeVideo ? startAttempt : startJourneyAttempt;
  const first = await start(url, source, options, null, 'desktop=600x400');
  const desktop = narrativeVideo ? await recordedRun(source, narrativeVideo) : { ...opening(viewport), orderedScroll };
  if (narrativeVideo) {
    const coverage = assessCoverage({ settings: first.options, runs: { desktop } }).profiles.desktop;
    assert.equal(coverage.motionVideo.status, 'measured');
    assert.equal(coverage.narrativeVideo.status, automatic ? 'measured' : 'unverified');
    assert.equal(captureGaps('desktop', desktop, first.options).length === 0, automatic);
  }
  await first.checkpoint('desktop', desktop, browser.version());
  await first.checkpoint('tablet', opening(first.options.profiles.tablet), browser.version());
  const manifestPath = join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath));
  if (narrativeVideo && !automatic) {
    assert.equal(manifest.profiles.desktop.eligible, false);
    const retry = await start(url, join(root, 'supplied-video'), options, source);
    assert.equal(await retry.restore('desktop'), null);
    assert.ok(await retry.restore('tablet'));
    return;
  }
  assert.ok(manifest.profiles.desktop.eligible);
  const file = 'desktop-run.json';
  const snapshot = JSON.parse(await readFile(join(source, file)));
  async function resume(name, trace) {
    snapshot.run[phase] = trace;
    const bytes = JSON.stringify(snapshot);
    await writeFile(join(source, file), bytes);
    manifest.profiles.desktop.artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
    await writeFile(manifestPath, JSON.stringify(manifest));
    return start(url, join(root, name), options, source);
  }
  async function reject(name, trace) {
    const attempt = await resume(name, trace);
    assert.equal(await attempt.restore('desktop'), null, name);
    if (automatic) assert.ok(await attempt.restore('tablet'), name);
    const { run } = snapshot;
    const coverage = assessCoverage({ settings: first.options, runs: { desktop: run } });
    assert.equal(coverage.profiles.desktop[phase].status, 'unverified', name);
    assert.ok(captureGaps('desktop', run, first.options).length, name);
    return attempt;
  }
  return { options, resume, reject };
}

async function recovery(orderedScroll, shortTrace, appTrace, headerTrace, narrativeTrace) {
  const retry = join(root, 'retry');
  const ordered = await recoverySource(orderedScroll);
  const narrative = await recoverySource(appTrace, narrativeTrace);
  const { options, resume, reject } = ordered;
  for (const binding of ['legacy', 'unresolved']) {
    await reject(binding, { ...orderedScroll, ownership: { ...orderedScroll.ownership, binding } });
  }
  const contradicted = structuredClone(orderedScroll);
  contradicted.ownership.observations.at(-1).y = 0;
  await reject('contradicted', contradicted);
  await reject('stale', { ...orderedScroll, targetSelection: 'flow-v9' });
  const valid = await resume('valid-short', shortTrace);
  assert.deepEqual((await valid.restore('desktop')).orderedScroll, JSON.parse(JSON.stringify(shortTrace)));
  if (automatic) {
    const unseen = structuredClone(headerTrace);
    for (const sample of unseen.ownership.observations) {
      if (sample.lineVisibility === 'visible') sample.lineVisibility = 'covered';
    }
    await reject('unseen-heading', unseen);
    await reject('obsolete-automatic', { ...shortTrace, targetSelection: 'automatic-v1' });
    const missing = structuredClone(shortTrace);
    delete missing.ownership.selection;
    await reject('missing-selection', missing);
    const wrongTarget = structuredClone(shortTrace);
    wrongTarget.ownership.selection = appTrace.ownership.selection;
    await reject('wrong-target', wrongTarget);
    const clipped = structuredClone(appTrace);
    const { candidates, selected } = clipped.ownership.selection;
    candidates[selected].box.bottom = 300;
    await reject('outside-scrollport', clipped);
    function horizontalTrace(left, right) {
      const trace = structuredClone(appTrace);
      const { candidates, selected, terminal } = trace.ownership.selection;
      const app = candidates[selected];
      app.box.right = 800;
      const { line, block } = app.fragments[terminal];
      Object.assign(line, { left, right });
      Object.assign(block, { left, right: 800 });
      return trace;
    }
    const outside = horizontalTrace(650, 730);
    await reject('outside-viewport', outside);
    outside.ownership.selection.candidates[0].box.right = 800;
    for (const frame of outside.frames) frame.viewport[0] = 800;
    await reject('outside-requested-viewport', outside);
    await reject('touching-viewport', horizontalTrace(600, 680));
    await reject('touching-scrollport', horizontalTrace(0, 80));
    const partialWidth = horizontalTrace(560, 640);
    const visible = await resume('visible-strip', partialWidth);
    assert.deepEqual((await visible.restore('desktop')).orderedScroll, JSON.parse(JSON.stringify(partialWidth)));
    for (const [phase, source, trace, declaration, rows] of [
      ['orderedScroll', ordered, appTrace, 'expectedViewport', 'frames'],
      ['narrativeVideo', narrative, narrativeTrace, 'viewport', 'samples'],
    ]) {
      assert.deepEqual(trace[declaration], viewport);
      assert.equal((trace.coverage ?? trace).viewportDrift, false);
      const positive = await source.resume(`${phase}-valid`, trace);
      assert.deepEqual((await positive.restore('desktop'))[phase], JSON.parse(JSON.stringify(trace)));
      const missing = structuredClone(trace);
      delete missing[declaration];
      await source.reject(`${phase}-missing-viewport`, missing);
      const drift = structuredClone(trace);
      (drift.coverage ?? drift).viewportDrift = true;
      await source.reject(`${phase}-stale-drift`, drift);
      const sample = structuredClone(trace);
      sample[rows].at(-1).viewport[0] = 800;
      await source.reject(`${phase}-sample-only`, sample);
      for (const [axis, edge, value] of [[0, 'right', 800], [1, 'bottom', 500]]) {
        const changed = structuredClone(trace);
        changed.ownership.selection.candidates[0].box[edge] = value;
        for (const row of changed[rows]) row.viewport[axis] = value;
        await source.reject(`${phase}-wrong-${edge}`, changed);
        changed[declaration][axis] = value;
        await source.reject(`${phase}-wrong-profile-${edge}`, changed);
      }
    }
  }
  const legacy = { ...shortTrace, targetSelection: 'flow-v9' };
  delete legacy.ownership;
  const next = await reject('retry', legacy);
  if (!automatic) assert.ok(await next.restore('tablet'));
  const fixture = borderedPanels[0];
  const corrected = await record({ ...fixture, name: 'retry-shell' }, 'desktop');
  await verify(fixture, 'desktop', corrected);
  await next.checkpoint('desktop', { ...opening(viewport), orderedScroll: corrected.trace }, browser.version());
  await browser.close();
  if (automatic) {
    const destination = 'offline-video';
    const video = await narrative.resume(destination, narrativeTrace);
    const run = await video.restore('desktop');
    assert.deepEqual(run.narrativeVideo, JSON.parse(JSON.stringify(narrativeTrace)));
    for (const file of videoFiles('desktop', run)) {
      assert.deepEqual(await readFile(join(root, destination, file)), await readFile(join(root, 'narrative-source', file)));
    }
  }
  const offline = await startJourneyAttempt(url, join(root, 'offline'), options, retry);
  const restored = await offline.restore('desktop');
  assert.deepEqual(restored.orderedScroll, JSON.parse(JSON.stringify(corrected.trace)));
  assert.ok(await offline.restore('tablet'));
  console.log('Rejected stale and contradictory evidence, retained tablet and reused the corrected profile offline.');
}

const wrapper = cases.find(f => f.name === 'transparent-wrapper');
const sidebars = cases.filter(f => f.name.startsWith('combined-shell-')).map(f => ({
  ...f, name: `adjacent-${f.name}`,
  html: f.html.replace('<nav>Sidebar</nav>',
    '<div style="width:72px;height:calc(100vh - 48px);display:flex;align-items:end">Sidebar</div>'),
}));
const overlapping = {
  name: 'overlapping-sidebar', expected: 'partial', unresolved: true,
  html: markDocument(sidebars[0].html).replace('width:72px;height:calc(100vh - 48px);display:flex',
    'width:72px;margin-left:100px;height:calc(100vh - 48px);display:flex'),
};
const wrappedSidebar = {
  name: 'wrapped-sidebar', expected: automatic ? 'main' : 'partial', allowPartial: automatic, unresolved: true,
  html: markDocument(sidebars[0].html).replace('<header>', '<section><header>')
    .replace('<main data-root="main">', '</section><div data-root="main">')
    .replace('</main>', '</div>').replace('main {position:fixed', '[data-root="main"] {position:fixed'),
};
const shortPage = cases.find(f => f.name === 'short-page');
const shell = cases.find(f => f.name === 'nested-shell');
const stationary = { document: [0, 0], shell: [0, 200] };
const shellControls = [
  {
    ...shell,
    offsets: { ...stationary, main: [400, 400] },
  },
  {
    name: 'shell-only', expected: 'main', offsets: { document: [0, 0], main: [400, 400] },
    html: shell.html.replace('<div data-root="shell"><main data-root="main">', '<div data-root="main"><main>')
      .replace('main {height:400px;overflow:auto}', '')
      .replace('<div>Shell footer</div>', ''),
  },
  ...[
    ['blocked-inner', `
      for (const type of ['wheel', 'touchstart'])
        main.addEventListener(type, event => event.preventDefault(), {passive:false});`],
    ['replaced-inner', `
      main.addEventListener('scroll', () => main.replaceWith(main.cloneNode(true)), {once:true});`],
  ].map(([name, script]) => ({
    name, expected: 'partial', offsets: { ...stationary, main: [0, 400] },
    html: shell.html.replace('</body>', `<script>const main = document.querySelector('main');
      ${script}</script></body>`),
  })),
];
function changedTerminal(name, change) {
  return {
    name, expected: 'partial', changedTerminal: true,
    html: wrapper.html.replace('</body>', `<script>
      document.querySelector('main').addEventListener('scroll', () => {
        const end = document.querySelector('#terminal');
        ${change}
      }, {once:true});
    </script></body>`),
  };
}
const adjacentJourneys = [
  ['adjacent-journeys', ''],
  ['bordered-adjacent-journeys', 'body > section:first-child {height:399px} body > section + section {border-bottom:1px solid}'],
  ['inset-adjacent-journeys', 'body {margin-top:40px} body > section:first-child {height:350px} body > section + section {height:50px}'],
  ['overlapping-adjacent-journeys', 'body {margin-top:40px} body > section:first-child {height:350px} body > section + section {margin-top:-1px;height:51px}'],
].map(([name, css]) => ({
  name, expected: 'partial',
  html: `<!doctype html><meta name="viewport" content="width=device-width"><style>
    body {margin:0;width:50%}
    section {height:400px} section + section {height:40px}
    ${css}
    main {position:fixed;inset:0 0 0 50%;overflow:auto}
    </style><section>Page</section><section>More</section>
    <main data-root="main"><section>App</section><section id="terminal">End</section></main>`,
}));
const orderedPage = `<!doctype html><meta name="viewport" content="width=device-width"><style>
  body,h1,h2 {margin:0}
  section {height:400px;background:#eee}`;
const orderedMain = `<main data-root="main"><section><h1>First section</h1></section>
  <section id="terminal"><h2>Final section</h2></section></main>`;
const nested = {
  name: 'nested', expected: 'main', range: 400, documentRange: 0,
  html: `${orderedPage}
    aside {position:fixed;inset:0 35% 0 0}
    aside div {height:100%;overflow:auto;overscroll-behavior:contain}
    main {height:100vh;overflow:auto}
    </style>${orderedMain}<aside><div data-root="panel">Floating panel</div></aside>`,
};
const headerApps = [
  ['header-over-app', '<header>Title</header>'],
  ['wrapped-header-over-app', '<div><header>Title</header></div>'],
].map(([name, header]) => ({
  name, expected: 'main', range: 448, documentRange: 24,
  html: `${orderedPage}
    body {height:100vh;overflow:hidden;padding-bottom:24px}
    header {height:48px;position:relative;z-index:1}
    nav {position:fixed;inset:48px auto 0 0;width:80px}
    main {position:fixed;inset:0 0 0 80px;overflow:auto;padding-top:48px}
    </style>${header}<nav>Menu</nav>${orderedMain}`,
}));
const automaticControls = [
  ...adjacentJourneys, nested, ...headerApps,
  {
    name: 'centered-shell-title', expected: 'partial',
    html: wrapper.html.replace('<div><header>Application title</header><nav>Sidebar</nav></div>',
      '<section style="text-align:center">Application title</section>'),
  },
  changedTerminal('replaced-terminal', 'end.replaceWith(end.cloneNode(true));'),
  changedTerminal('changed-terminal-text', 'end.firstChild.data = "Another ending";'),
  changedTerminal('new-terminal', `
    end.removeAttribute('id');
    end.insertAdjacentHTML('afterend',
      '<section id="terminal" style="margin-top:-400px;visibility:hidden">New ending</section>');
  `),
  changedTerminal('changed-sidebar', `
    document.querySelector('nav').style =
      'position:static;width:300px;margin-left:200px;display:flex;align-items:end';
  `),
  {
    name: 'occluded-terminal', expected: 'partial',
    html: shortPage.html.replace('</body>',
      '<div style="position:fixed;inset:auto 0 0;height:40px;background:black;z-index:1"></div></body>'),
  },
  ...[
    ['covered-final-line', 'height:20px;background:black'],
    ['painted-final-line-cover', 'height:20px;background:black;pointer-events:none'],
    ['border-final-line-cover', 'height:0;border-top:40px solid black;pointer-events:none'],
  ].map(([name, style]) => ({
    name, expected: 'partial',
    html: shortPage.html.replace('<aside><div data-root="panel">Floating panel</div></aside>',
      `<div style="position:fixed;top:360px;left:0;right:0;${style}"></div>`),
  })),
  {
    name: 'entering-competitor', expected: 'partial',
    html: shortPage.html.replace('</body>', `<div style="position:fixed;top:100vh;width:50%;height:100vh;overflow:auto">
      <div style="height:200vh"></div></div>
      <script>const rival=document.currentScript.previousElementSibling;
        addEventListener('scroll', () => rival.style.top='0', {once:true});</script></body>`),
  },
  {
    name: 'competing-apps', expected: 'partial',
    html: `<!doctype html><meta name="viewport" content="width=device-width"><style>
      body {margin:0;display:flex}
      main {width:50%;height:100vh;overflow:auto}
      section {height:400px}
      </style><main data-root="main"><section>First</section><section id="terminal">Last</section></main>
      <main data-root="peer"><section>First</section><section>Last</section></main>`,
  },
];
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
const borderOnly = withBorder(0).map(fixture => ({
  ...fixture, expected: 'partial', unresolved: true, html: fixture.html.replace(documentTarget, ''),
}));
const spacedPanels = borderedPanels.map(fixture => ({
  ...fixture, name: `spaced-${fixture.name}`, documentRange: 400,
  html: fixture.html.replace('border-bottom:1px solid;', 'margin-bottom:1px;border-bottom:1px solid;'),
}));
const controls = [
  ...borderedPanels, ...sidebars, overlapping,
  ...withBorder(400), ...withBorder(40), ...spacedPanels, ...borderOnly, ...wrappedPanels, splitPanel,
  plainTitle, spanShell, inlineShell, footerShell, tallShell, ...panels,
  alignedPanel, offsetPanel, divShell, emptyShell, ...cases.filter(f => f !== shell), ...shellControls, wrappedSidebar,
  ...(automatic ? automaticControls : []),
];

async function recordAndVerify(fixture, fallback) {
  const rows = await Promise.allSettled(modes.map(mode => record(fixture, mode)));
  const failures = [];
  const traces = {};
  for (const [i, mode] of modes.entries()) {
    try {
      if (rows[i].status === 'rejected') throw rows[i].reason;
      const row = rows[i].value;
      traces[mode] = row.trace;
      console.log(fixture.name, mode, row.trace.status, row.offsets, row.visible);
      const companion = traces.desktop?.status === 'captured' ? traces.desktop : fallback;
      await verify(fixture, mode, row, companion);
    } catch (cause) {
      failures.push(new Error(`${fixture.name} ${mode}`, { cause }));
    }
  }
  return { fixture, traces, failures };
}

try {
  const [first, ...remaining] = controls;
  const baseline = await recordAndVerify(first);
  const desktopTrace = baseline.traces.desktop;
  const results = await runPairs(remaining, fixture => recordAndVerify(fixture, desktopTrace));
  const failures = [baseline, ...results].flatMap(result => result.failures);
  if (failures.length) throw new AggregateError(failures, 'Native journey checks failed');
  const traces = new Map(results.map(({ fixture, traces }) => [fixture, traces]));
  const app = traces.get(wrapper);
  await recovery(desktopTrace, traces.get(shortPage).desktop, app.desktop, traces.get(headerApps[0])?.desktop, app.narrative);
} finally {
  await browser.close();
}
