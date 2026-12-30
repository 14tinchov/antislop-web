import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { inspect } from '../src/capture.mjs';
import { compose, reusePrompt } from '../src/compose.mjs';
import { buildSpec, validateSpec } from '../src/portable-spec.mjs';
import { prepareSpecialists } from '../src/specialists.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';
import { captureTypography } from '../src/typography.mjs';
import { compareVisual, visualPlan } from '../src/visual-checks.mjs';

async function capture(page, heading, css = '', { screenshots, stage = '' } = {}) {
  const profiles = { desktop: [1440, 900], mobile: [390, 844] };
  const runs = {};
  for (const [profile, [width, height]] of Object.entries(profiles)) {
    await page.setViewportSize({ width, height });
    await page.setContent(`<style>
      h1 { color: #123; font: 72px/1 serif }
      h1 > * { display: block }
      em { color: #c24; font-size: 32px }
      @media (max-width: 500px) { h1 { font-size: 40px } em { font-size: 22px } }
      ${css}
    </style><h1>${heading}</h1>${stage}`);
    await page.evaluate(() => document.fonts.ready);
    const screenshot = `${profile}-initial.png`;
    if (screenshots) await page.screenshot({ path: join(screenshots, screenshot) });
    runs[profile] = {
      ...await page.evaluate(inspect), typography: await captureTypography(page),
      visual: { initial: { composition: {} } },
      status: 'captured', fontsReady: true, failures: [], hover: { status: 'not-tested' },
      consent: { status: 'not-observed' }, entryAvailability: { status: 'available-candidate' },
      checkpoints: [{ action: 'initial', ...(screenshots && { screenshot }), early: { scrollY: 0 }, late: { scrollY: 0 }, changes: [] }],
    };
  }
  return { version: 1, browser: 'chromium', settings: { profiles, channel: 'chromium',
    deviceScaleFactor: 1, firstViewWaitMs: 0, checkScrollDelayMs: [160, 440] }, runs };
}

test('cited opening observations survive in their own prompt profile without exporting private prose', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'illustrated-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const reference = await capture(await browser.newPage(), 'Orchard', `
    body { position: fixed; inset: 0; margin: 0 }
    h1 { margin: 0; text-align: center; font-size: 20vw; line-height: 90vh }
    button { position: absolute; top: 2vh; right: 2vw }
    svg { position: absolute; top: 10vh; left: 25%; width: 50%; height: 70vh }
    footer { position: absolute; bottom: 1vh; left: 50% }
    aside { position: absolute; right: 1vw; top: 32vh; width: 9vw; height: 28vh; border: 6px solid; border-radius: 18px }
    @media (max-width: 500px) { h1 { line-height: 40vh } svg { top: 35vh; width: 100%; left: 0; height: 50vh } aside { display: none } }
  `, { screenshots: directory, stage: `
    <button>Menu</button><svg viewBox="0 0 100 100"><circle cx="50" cy="60" r="35" fill="coral"/>
    <path d="M50 26Q50 0 85 5Q80 28 50 26" fill="green"/></svg><aside></aside><footer>↓</footer>` });
  for (const run of Object.values(reference.runs)) {
    const frame = { viewport: run.viewport, scroll: [0, 0], ready: 'complete', cover: 0, paintedCover: 0, paintTransition: 0 };
    Object.assign(run.entryAvailability, { selected: 0, samples: [
      { id: 0, phase: 'content-candidate', comparable: true, delta: 0, before: frame, after: frame },
    ] });
  }
  const measured = fingerprint(reference);
  const brief = portableBrief(measured);
  const { packets } = await prepareSpecialists({ directory, capture: reference, measured, out: directory });
  await writeFile(join(directory, 'packets.json'), JSON.stringify(packets));
  await writeFile(join(directory, 'prompt.md'), promptFor(brief));
  const cite = (profile, field, detail, evidence = [`${profile}-initial`]) =>
    ({ profile, field, detail, evidence, confidence: 'observed' });
  const proposals = {
    structure: [
      cite('desktop', 'opening', 'The painted subject hides the middle of the heading'),
      cite('mobile', 'opening', 'Heading above the illustration'),
      cite('mobile', 'opening', 'Heading behind the illustration', ['facts']),
      cite('mobile', 'opening', 'Desktop heading behind the illustration'),
      { ...cite('desktop', 'opening', 'The illustration conceals the middle of the heading', ['facts']), confidence: 'inferred' },
      cite('desktop', 'opening', 'The phone layout stacks the heading above the illustration'),
      cite('desktop', 'mobile', 'Borrowed portrait layout'),
      cite('mobile', 'mobile', 'Artwork below the heading'),
      cite('mobile', 'opening', 'The heading is fully visible and nothing is hidden'),
    ],
    art: [cite('desktop', 'media', 'dominant'), cite('mobile', 'media', 'contained'),
      cite('desktop', 'surfaces', 'A large phone mockup sits to the right of the headline')],
    typography: [cite('desktop', 'classification', 'serif'), cite('mobile', 'classification', 'serif', ['desktop-initial'])],
    details: [cite('desktop', 'smallControls', 'small-button-at-header-right'),
      cite('mobile', 'smallControls', 'Arrow at the bottom center'), cite('mobile', 'smallControls', 'Fake cue', ['invented'])],
  };
  for (const [role, findings] of Object.entries(proposals))
    await writeFile(join(directory, `${role}.json`), JSON.stringify({ version: 2, role, findings }));
  const out = join(directory, 'out');
  await compose(directory, reference, { packets: directory, responses: directory, out });
  const { roles } = JSON.parse(await readFile(join(out, 'audit.json')));
  const prompt = await readFile(join(out, 'prompt.md'), 'utf8');
  const { interpretations } = JSON.parse(prompt.split('```json').at(-1).split('```')[0]);
  assert.deepEqual(roles.structure.trace.rows.map(row => [row.profile, row.prompt, row.status]), [
    ['desktop', 'retained', 'unsupported'], ['mobile', 'retained', 'unsupported'],
    ['mobile', 'unsupported', 'rejected'], ['mobile', 'unsupported', 'rejected'],
    ['desktop', 'unsupported', 'rejected'], ['desktop', 'unsupported', 'rejected'],
    ['desktop', 'unsupported', 'rejected'], ['mobile', 'retained', 'unsupported'],
    ['mobile', 'retained', 'unsupported'],
  ]);
  assert.equal(roles.structure.trace.rows[0].topic, 'occlusion');
  assert.equal(roles.structure.trace.rows[1].topic, undefined);
  assert.equal(roles.structure.trace.rows.at(-1).topic, 'occlusion');
  assert.equal(roles.structure.trace.rows.at(-1).claim, undefined);
  assert.deepEqual(roles.structure.rejected.map(row => row.reason),
    ['unverified-opening', 'wrong-profile', 'unverified-opening', 'wrong-profile', 'wrong-profile']);
  assert.deepEqual(roles.typography.trace.rows.map(row => row.prompt), ['retained', 'unsupported']);
  assert.deepEqual(roles.details.trace.rows.map(row => row.prompt), ['retained', 'retained', 'unsupported']);
  assert.deepEqual(roles.art.trace.rows.map(row => row.prompt), ['retained', 'retained', 'retained']);
  assert.deepEqual(interpretations.map(item => [item.profile, item.detail]), [
    ['desktop', proposals.structure[0].detail], ['mobile', proposals.structure[1].detail],
    ['mobile', 'Artwork below the heading'],
    ['mobile', 'The heading is fully visible and nothing is hidden'],
    ['desktop', 'dominant'], ['mobile', 'contained'], ['desktop', proposals.art[2].detail],
    ['desktop', 'small-button-at-header-right'],
    ['mobile', 'Arrow at the bottom center'], ['desktop', 'serif'],
  ]);
  const portable = reusePrompt(buildSpec(brief, interpretations), 'New business');
  assert.doesNotMatch(portable, /Orchard|hides the middle|Arrow at the bottom|\.png|invented|Fake cue/);

  const replacement = await readFile(join(directory, 'mobile-initial.png'));
  const structure = packets.roles.structure;
  await writeFile(join(directory, structure.sheet), replacement);
  structure.binding.sheetSha256 = createHash('sha256').update(replacement).digest('hex');
  await writeFile(join(directory, 'packets.json'), JSON.stringify(packets));
  const forged = join(directory, 'forged');
  await compose(directory, reference, { packets: directory, responses: directory, out: forged });
  assert.equal(JSON.parse(await readFile(join(forged, 'audit.json'))).roles.structure.reason, 'packet-mismatch');
  assert.doesNotMatch(await readFile(join(forged, 'prompt.md'), 'utf8'), /hides the middle|Heading above the illustration/);
});

const rows = (report, profile = 'desktop') => Object.fromEntries(report.checks
  .filter(row => row.role === 'lettering' && row.profile === profile).map(row => [row.property, row.status]));

test('the new copy keeps the measured roles without exporting the words or private faces', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const reference = await capture(page, '<span>Secret</span><em>Sentinel</em>');
  const brief = portableBrief(fingerprint(reference));
  const spec = buildSpec(brief);
  for (const [profile, primary, accent] of [['desktop', 72, 32], ['mobile', 40, 22]]) {
    const pair = spec.profiles[profile].lettering;
    assert.equal(pair.status, 'measured');
    assert.equal(pair.primary.sizePx, primary);
    assert.equal(pair.accent.sizePx, accent);
    assert.equal(pair.accent.color, 'rgb(204, 34, 68)');
    assert.equal(pair.accent.style, 'italic');
    assert.equal(pair.placement, 'stacked');
    assert.deepEqual(pair, brief.profiles[profile].lettering);
    assert.doesNotMatch(JSON.stringify(pair), /face|glyph|stack"|family/i);
  }
  for (const prompt of [promptFor(brief), reusePrompt(spec, 'New business')]) {
    assert.match(prompt, /primary and accent/);
    assert.match(prompt, /licensed substitute/);
    assert.doesNotMatch(prompt, /Secret|Sentinel/);
  }
  for (const injected of [{ face: 'Private' }, { color: 'url(file:///font)' }, { lines: 0 }, { text: 'Secret' }]) {
    const unsafe = structuredClone(spec);
    Object.assign(unsafe.profiles.desktop.lettering.accent, injected);
    assert.throws(() => validateSpec(unsafe), /Invalid portable spec/);
  }

  const plan = visualPlan(reference);
  const next = '<span>Fresh</span><em>Orchard</em>';
  const substitute = compareVisual(plan, await capture(page, next, 'h1 { font-family: monospace }'));
  for (const profile of ['desktop', 'mobile']) {
    const checks = rows(substitute, profile);
    assert.equal(checks.hierarchy, 'passed');
    assert.equal(checks.wrap, 'passed');
    assert.equal(checks.accentColor, 'passed');
    assert.equal(substitute.lettering[profile].primary.face, 'substituted');
    assert.equal(substitute.lettering[profile].humanReview, false);
  }
  assert.deepEqual(substitute.checks.filter(row => row.status === 'failed' && row.property === 'fontFamily'), []);
  const inverted = compareVisual(plan, await capture(page, next,
    '@media (max-width: 500px) { span { font-size: 20px } em { font-size: 48px } }'));
  assert.equal(rows(inverted).hierarchy, 'passed');
  assert.equal(rows(inverted, 'mobile').hierarchy, 'failed');
  assert.equal(rows(inverted, 'mobile').accentColor, 'passed');
  const wrapped = compareVisual(plan, await capture(page, '<span>New Day</span><em>Orchard</em>', 'span { width: 4ch }'));
  assert.equal(rows(wrapped).wrap, 'failed');
  assert.equal(rows(wrapped).hierarchy, 'passed');
  const mixed = await capture(page, '<span>Mixed</span><em>Orchard</em>', `
    @font-face { font-family: Partial; src: local('Arial'), local('Liberation Sans'), local('DejaVu Sans'); unicode-range: U+004D }
    span { font-family: Partial, monospace }
  `);
  const uncertain = compareVisual(plan, mixed);
  assert.equal(uncertain.lettering.desktop.humanReview, true);
  assert.equal(uncertain.lettering.desktop.primary.face, 'unverified');
  assert.equal(rows(uncertain).hierarchy, 'unverified');
  assert.equal(rows(uncertain).accentColor, 'passed');
  const inline = 'h1 { text-align: center } h1 > * { display: inline }';
  const centered = visualPlan(await capture(page, 'A<em>Red</em>', inline));
  const longer = compareVisual(centered, await capture(page, 'Fresh<em>Rose</em>', inline));
  assert.equal(rows(longer).wrap, 'passed');
  assert.deepEqual(longer.checks.filter(row => row.status === 'failed'), []);
  const shifted = compareVisual(centered, await capture(page, 'Fresh<em>Rose</em>', `${inline} h1 { margin-left: 20px }`));
  assert.ok(shifted.checks.some(row => row.role === 'h1' && row.property === 'x' && row.status === 'failed'));
  const nested = 'h1 { font-size: 28px } h1 > * { display: inline } span { font-size: 44px }';
  const left = visualPlan(await capture(page, '<span>A</span><em>Red</em>', nested));
  const replacement = '<span>Fresh</span><em>Rose</em>';
  const resized = compareVisual(left, await capture(page, replacement, nested));
  assert.deepEqual(resized.checks.filter(row => row.status === 'failed'), []);
  const displaced = compareVisual(left, await capture(page, replacement, `${nested} h1 { text-indent: 90px }`));
  assert.equal(rows(displaced).inlineX, 'failed');
  const separated = compareVisual(left, await capture(page, replacement, `${nested} em { position: relative; left: 90px }`));
  assert.equal(rows(separated).gapPx, 'failed');
  const centeredAccent = 'em { text-align: center }';
  const stacked = visualPlan(await capture(page, '<span>A</span><em>Red</em>', centeredAccent));
  const wider = compareVisual(stacked, await capture(page, '<span>A</span><em>Cherry red</em>', centeredAccent));
  assert.equal(rows(wider).accentX, 'passed');
  const clipped = compareVisual(plan, await capture(page, next, 'em { clip-path: inset(50%) }'));
  assert.equal(rows(clipped).accentColor, 'unverified');
  assert.equal(clipped.lettering.desktop.humanReview, true);
  const moving = await capture(page, next, 'body { animation: grow 5s infinite } @keyframes grow { to { transform: scale(.9) } }');
  assert.equal(rows(compareVisual(plan, moving)).hierarchy, 'unverified');
});

test('a direct text run and its accent remain distinct when SVG replaces the accent', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const reference = await capture(page, 'First<span>Second</span>', 'span { color: #c24; font: italic 32px/1 serif }');
  const plan = visualPlan(reference);
  const check = candidate => compareVisual(plan, candidate);
  assert.equal(rows(check(reference)).hierarchy, 'passed');
  const svg = await capture(page, 'Fresh<svg height="32" width="100%"><text y="25" fill="#123">New</text></svg>');
  const report = check(svg);
  assert.equal(report.checks.find(c => c.role === 'h1' && c.property === 'height').status, 'passed');
  assert.equal(rows(report).accentColor, 'failed');
  assert.equal(rows(report).hierarchy, 'unverified');
  assert.equal(rows(report).wrap, 'unverified');
  assert.equal(report.lettering.desktop.accent.medium, 'substituted');
  assert.equal(report.lettering.desktop.humanReview, true);
  const filtered = await capture(page, 'Fresh<svg height="32"><text y="25" fill="#c24">New</text></svg>',
    'svg { filter: grayscale(1) }');
  assert.equal(rows(check(filtered)).accentColor, 'unverified');
  assert.equal(check(filtered).lettering.desktop.humanReview, true);
  const complex = await capture(page, 'Fresh<svg height="32"><path d="M0 0H30V30Z"/></svg>');
  assert.equal(rows(check(complex)).accentColor, 'unverified');
  assert.equal(check(complex).lettering.desktop.humanReview, true);
  for (const invalidate of [
    run => { run.fontsReady = false; }, run => { run.typography.viewportScale = 2; },
    run => { run.scrollOffset[1] = 50; }, run => { delete run.typography.lettering; },
  ]) {
    const candidate = structuredClone(svg);
    invalidate(candidate.runs.desktop);
    const unavailable = check(candidate);
    assert.equal(rows(unavailable).accentColor, 'unverified');
    assert.equal(unavailable.lettering.desktop.accent.medium, 'unverified');
  }
});
