import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import pngjs from 'pngjs';
import { chromium } from 'playwright';
import { legacyLanguage } from '../scripts/audit-language.mjs';
import { assessCoverage } from '../src/coverage.mjs';
import { specialistFacts } from '../src/specialist-facts.mjs';
import { specialistPrompt } from '../src/specialists.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';
import { visualPlan } from '../src/visual-checks.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('the CLI explains usage and invalid arguments in English', async () => {
  const run = promisify(execFile);
  const { stdout } = await run(process.execPath, [cli]);
  assert.equal(stdout.split('\n')[0], 'Usage:');
  assert.match(stdout, /prepare <extraction> --out <new private directory>/);
  assert.match(stdout, /extract .*--resume <previous extraction>.*--viewport mobile=400x860/);
  await assert.rejects(run(process.execPath, [
    cli, 'extract', 'http://127.0.0.1', '--out', 'unused', '--viewport', 'mobile=0x860',
  ]), { code: 1, stderr: /--viewport requires profile=WIDTHxHEIGHT/ });
  await assert.rejects(run(process.execPath, [
    cli, 'extract', 'http://127.0.0.1', '--out', 'unused', '--settle-ms', 'invalid',
  ]), { code: 1, stderr: /--settle-ms must be an integer.*0.*30000/ });
});

test('offline staging checks the listed model dependencies independently of visible use', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const handoff = join(root, 'build');
  const dir = join(handoff, 'assets');
  await mkdir(dir, { recursive: true });
  await writeFile(join(handoff, 'prompt.md'), 'Use the supplied portrait.');
  const manifest = assets => writeFile(join(handoff, 'build.json'),
    JSON.stringify({ stack: 'HTML', prompt: 'prompt.md', assets }));
  const check = () => promisify(execFile)(process.execPath, [cli, 'check-assets', handoff]);
  const portrait = join(dir, 'portrait.png');
  const texture = join(dir, 'paint.png');
  const model = (uri, index = 0) => writeFile(join(dir, 'case.gltf'), JSON.stringify({
    asset: { version: '2.0' }, buffers: [{ uri: 'case.bin', byteLength: 4 }],
    images: [{ uri }], textures: [{ source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index } } }],
  }));
  const image = pngjs.PNG.sync.write({ width: 1, height: 1, data: Buffer.from([20, 60, 120, 255]) });
  await manifest(['portrait.png', 'case.gltf', 'case.bin', 'paint.png']);
  await model('paint.png');
  await writeFile(join(dir, 'case.bin'), Buffer.alloc(4));
  await writeFile(texture, image);
  await assert.rejects(check(), { code: 1, stderr: /request.*portrait\.png|portrait\.png.*request/i });
  await writeFile(portrait, image);
  const ready = { staging: 'ready', visibleUse: 'unverified' };
  assert.deepEqual(JSON.parse((await check()).stdout), ready);

  await writeFile(join(root, 'index.html'), '<style>body{margin:0}</style><img src="build/assets/portrait.png">');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 40, height: 40 } });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  const pixel = async () => [...pngjs.PNG.sync.read(await page.screenshot()).data.subarray(0, 3)];
  assert.deepEqual(await pixel(), [20, 60, 120]);
  await page.addStyleTag({ content: 'img { opacity: 0 }' });
  assert.deepEqual(await pixel(), [255, 255, 255]);
  assert.deepEqual(JSON.parse((await check()).stdout), ready);

  await rm(texture);
  await assert.rejects(check(), { code: 1, stderr: /paint\.png/ });
  await symlink(portrait, texture);
  await assert.rejects(check(), { code: 1 });
  await rm(texture);
  await writeFile(texture, 'not a PNG');
  await assert.rejects(check(), { code: 1, stderr: /paint\.png/ });
  await writeFile(texture, image);
  await model('paint.png', 1);
  await assert.rejects(check(), { code: 1, stderr: /material texture/i });
  for (const uri of ['https://example.invalid/paint.png', '../portrait.png', 'unknown.png', 'case.bin']) {
    await model(uri);
    await assert.rejects(check(), { code: 1 });
  }
  await model('paint.png');
  await writeFile(join(dir, 'case.bin'), Buffer.alloc(2));
  await assert.rejects(check(), { code: 1 });
  await writeFile(join(dir, 'case.bin'), Buffer.alloc(4));
  await rename(dir, join(root, 'outside'));
  await symlink(join(root, 'outside'), dir, 'dir');
  await assert.rejects(check(), { code: 1 });
  await rm(dir);
  await mkdir(dir);
  await writeFile(join(root, 'private.png'), image);
  await manifest(['../../private.png']);
  await assert.rejects(check(), { code: 1 });

  await manifest(['photo.jpg']);
  const photo = join(dir, 'photo.jpg');
  await writeFile(photo, image);
  await assert.rejects(check(), { code: 1, stderr: /Invalid JPEG/ });
  await writeFile(photo, await page.screenshot({ type: 'jpeg' }));
  assert.deepEqual(JSON.parse((await check()).stdout), ready);
  await rename(photo, join(dir, 'art.bin'));
  await manifest(['art.bin']);
  assert.deepEqual(JSON.parse((await check()).stdout),
    { staging: 'unverified', visibleUse: 'unverified', unsupported: ['art.bin'] });
});

test('reuse rejects a portable profile with legacy scroll intervals', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-reuse-scroll-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const desktop = {
    status: 'observed', viewport: { unit: 'px', value: [1440, 900] }, measurements: [],
    scroll: [{
      role: 'media', state: 'scroll', input: 'wheel', unit: 'px',
      intervals: [{ kinds: ['horizontal'], progress: [0, 0.5], dx: 120, screenDy: -200, scrollDy: 200, residual: 0 }],
    }],
  };
  await writeFile(join(root, 'legacy.json'), JSON.stringify({ version: 1, profiles: { desktop }, interpretations: [] }));
  await writeFile(join(root, 'business.txt'), 'Sell watches.');
  await assert.rejects(promisify(execFile)(process.execPath, [
    cli, 'reuse', 'legacy.json', '--brief', 'business.txt', '--out', 'rejected',
  ], { cwd: root }), { code: 1, stderr: /scroll|journey/i, stdout: '' });
  assert.ok(!(await readdir(root)).includes('rejected'));
});

async function coverage(directory) {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'coverage', directory], {
    cwd: directory, env: { PLAYWRIGHT_BROWSERS_PATH: join(directory, 'no-browser') },
  });
  assert.doesNotMatch(stdout, /SentinelFND01|127\.0\.0\.1|private-value/);
  return JSON.parse(stdout);
}

test('the local example preserves responsive heading sizes without exporting source copy or URL', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-web-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  await mkdir(skills, { recursive: true });
  const skill = join(skills, 'antislop-web');
  await symlink(new URL('../skills/antislop-web', import.meta.url), skill, 'dir');
  const document = await readFile(join(skill, 'SKILL.md'), 'utf8');
  const metadata = document.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  assert.match(metadata, /^name: antislop-web$/m);
  assert.match(metadata, /^description: .*[\p{L}\p{N}]/mu);

  const engine = join(await realpath(skill), '../..');
  const example = join(engine, 'examples', 'extract.mjs');
  const output = join(root, 'capture');
  await writeFile(join(root, 'opencode'), '#!/bin/sh\n: > "$0.called"\nexit 1\n', { mode: 0o700 });
  const { stdout } = await promisify(execFile)(process.execPath, [example, output], {
    cwd: root, env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
  });
  assert.ok(stdout.includes(join(output, 'prompt.md')));
  assert.match(stdout, /3\/3 profiles captured/);
  assert.equal((await readdir(root)).includes('opencode.called'), false);
  assert.equal((await readdir(output)).includes('specialists.json'), false);

  const evidence = JSON.parse(gunzipSync(await readFile(join(output, 'evidence.json.gz'))));
  const brief = JSON.parse(await readFile(join(output, 'brief.json'), 'utf8'));
  const prompt = await readFile(join(output, 'prompt.md'), 'utf8');
  assert.match(prompt, /exact CSS colors/i);
  assert.equal(evidence.version, 1);
  assert.match(evidence.target, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]), brief);
  const facts = specialistFacts(evidence, fingerprint(evidence));
  const specialist = specialistPrompt(brief, { version: 2, facts, roles: {} });
  assert.match(prompt, /Create an HTML page for the new subject/);
  assert.match(specialist, /Build the requested landing page/);
  for (const text of [prompt, specialist]) {
    assert.doesNotMatch(text, /SentinelFND01|127\.0\.0\.1|private-line|data:image|gridTemplateColumns/);
    assert.doesNotMatch(text, legacyLanguage);
  }
  const { measurements } = JSON.parse(specialist.match(/```json([\s\S]*?)```/)[1]);

  for (const [profile, viewport, size] of [
    ['desktop', [1440, 900], '72px'],
    ['tablet', [768, 1024], '72px'],
    ['mobile', [390, 844], '32px'],
  ]) {
    const run = evidence.runs[profile];
    assert.equal(run.status, 'captured', profile);
    assert.deepEqual(run.viewport, viewport, profile);
    const heading = run.samples.find(sample => sample.tag === 'h1');
    assert.equal(heading.text, 'SentinelFND01', profile);
    assert.equal(heading.type.fontSize, size, profile);
    const { colors, typography, openingTypography } = brief.profiles[profile];
    assert.deepEqual(colors.page, ['rgb(242, 239, 232)']);
    const title = typography.heading[0];
    assert.equal(title.size, size);
    assert.equal(title.lineHeight, profile === 'mobile' ? '40px' : '90px');
    assert.equal(title.weight, '700');
    assert.equal(title.tracking, '-1px');
    assert.equal(title.color, 'rgb(24, 48, 80)');
    assert.equal(title.family, 'Missing VIS01');
    assert.deepEqual(typography.body.map(({ color, backgroundColor }) => [color, backgroundColor]), [
      ['rgb(36, 48, 64)', undefined], ['rgb(96, 64, 48)', undefined], ['rgb(96, 64, 48)', 'rgb(255, 255, 255)'],
    ]);
    assert.equal(typography.control[0].color, 'rgb(255, 255, 255)');
    assert.equal(typography.control[0].backgroundColor, 'rgb(32, 64, 128)');
    const opening = openingTypography.roles.headline.samples[0];
    assert.deepEqual(opening.stack, ['Missing VIS01', 'Georgia', 'serif']);
    const observed = run.typography.roles.headline.samples[0].rendered;
    assert.equal(observed.status, 'sampled');
    assert.equal(opening.rendered.primaryNameSeen, false);
    assert.deepEqual(opening.rendered.faces.map(face => face.family), observed.faces.map(face => face.familyName));
    for (const key of ['viewport', 'colors', 'typography', 'openingTypography', 'layout']) {
      assert.deepEqual(measurements[profile][key], brief.profiles[profile][key], `${profile} ${key}`);
    }
  }

  await t.test('both prompts preserve the asymmetric grid and the change of overlap axis', async () => {
    for (const text of [prompt, specialist]) {
      assert.match(text, /tablet \(768px\) to mobile \(390px\).*headline font 72px to 32px.*reorder from row headline then media to stack media then headline/);
    }
    const desktop = measurements.desktop.layout;
    assert.deepEqual(desktop.grids, [{ box: [96, 72, 1248, 450], columns: [456, 760], rows: [450], rowGap: 20, columnGap: 32 }]);
    assert.deepEqual(desktop.roles.headline.box, [96, 72, 560, 120]);
    assert.equal(desktop.roles.headline.textAlign, 'right');
    assert.deepEqual(desktop.roles.media.insets, { left: 584, top: 72, right: 96, bottom: 378 });
    assert.deepEqual(desktop.roles.media.viewportPct, [40.56, 8, 52.78, 50]);
    assert.deepEqual(desktop.order.x, ['control', 'headline', 'media']);
    assert.deepEqual(desktop.overlaps, [{ roles: ['headline', 'media'], width: 72, height: 120 }]);
    assert.equal(desktop.roles.media.paintedArea, 'unknown');
    const mobile = measurements.mobile.layout;
    assert.deepEqual(mobile.grids, [{ box: [20, 20, 350, 280], columns: [350], rows: [240, 20], rowGap: 20, columnGap: 20 }]);
    assert.deepEqual(mobile.roles.media.box, [20, 20, 350, 240]);
    assert.deepEqual(mobile.roles.headline.box, [20, 220, 300, 80]);
    assert.equal(mobile.roles.headline.textAlign, 'left');
    assert.deepEqual(mobile.order.y, ['media', 'headline', 'control']);
    assert.deepEqual(mobile.overlaps, [{ roles: ['headline', 'media'], width: 300, height: 40 }]);
    const { data } = pngjs.PNG.sync.read(await readFile(join(output, 'mobile-initial.png')));
    let tealPixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 0 && data[i + 1] === 128 && data[i + 2] === 128) tealPixels++;
    }
    assert.equal(tealPixels, 350 * 240 - 300 * 40);
    assert.equal(mobile.roles.media.paintedArea, 'unknown');
  });

  await t.test('both prompts distinguish shared backgrounds from independent artwork', () => {
    const capture = structuredClone(evidence);
    const run = capture.runs.desktop;
    run.samples.find(sample => sample.tag === 'h1').paint.backgroundImage = 'linear-gradient(red, blue)';
    run.visual.initial.composition.dominantMediaBox = { kind: 'gradient', widthPct: 39 };
    const openings = () => {
      const measured = fingerprint(capture);
      const adapted = portableBrief(measured);
      const facts = specialistFacts(capture, measured);
      return [promptFor(adapted), specialistPrompt(adapted, { version: 2, facts, roles: {} })].map(text => {
        const parsed = JSON.parse(text.match(/```json([\s\S]*?)```/)[1]);
        const profile = (parsed.profiles ?? parsed.measurements).desktop;
        const { dominantMediaBox } = (profile.visual ?? profile.tone).initial.composition;
        return { layout: profile.layout, dominantMediaBox };
      });
    };
    const image = run.samples.find(sample => sample.tag === 'img');
    image.box = image.viewportBox = [584, 72, 200, 120];
    const width = visualPlan(capture).checks.find(check =>
      check.profile === 'desktop' && check.role === 'dominantMediaBox' && check.property === 'widthPct');
    assert.equal(width.expected, 14);
    assert.equal(width.nodeState.tag, 'img');
    for (const { layout, dominantMediaBox } of openings()) {
      assert.equal(dominantMediaBox.kind, 'img');
      assert.equal(dominantMediaBox.widthPct, 14);
      assert.deepEqual(layout.roles.media.box, [584, 72, 200, 120]);
      assert.deepEqual(layout.overlaps, [{ roles: ['headline', 'media'], width: 72, height: 120 }]);
    }
    const link = structuredClone(image);
    link.tag = 'a';
    link.kind = 'control';
    link.box = link.viewportBox = [500, 72, 900, 600];
    link.paint.backgroundImage = 'url("private-hero.png")';
    run.samples.push(link);
    for (const { layout, dominantMediaBox } of openings()) {
      assert.equal(dominantMediaBox.kind, 'css-image');
      assert.equal(layout.roles.media.sharedWith, 'control');
      assert.equal(layout.roles.media.ambiguous, true);
      assert.deepEqual(layout.roles.media.box, [500, 72, 900, 600]);
      assert.doesNotMatch(JSON.stringify(layout), /private-hero/);
    }
    run.samples = run.samples.filter(sample => sample !== image && sample !== link);
    for (const { layout, dominantMediaBox } of openings()) {
      assert.equal(dominantMediaBox.sharedWith, 'headline');
      assert.equal(layout.roles.media.sharedWith, 'headline');
      assert.deepEqual(layout.overlaps, []);
    }
  });

  await t.test('frequent body paints do not crowd out a rarer size in either prompt', () => {
    const desktop = structuredClone(evidence.runs.desktop);
    const body = desktop.samples.find(sample => sample.kind === 'body' && sample.text);
    const colors = [10, 20, 30, 40, 50].map(red => `rgb(${red}, 0, 0)`);
    const common = colors.map(color => ({ ...body, type: { ...body.type, fontSize: '16px', color } }));
    desktop.samples = [...common, ...common, { ...body, type: { ...body.type, fontSize: '24px' } }];
    const measured = fingerprint({ runs: { desktop } });
    const variants = portableBrief(measured);
    for (const text of [promptFor(variants), specialistPrompt(variants, { version: 2, facts, roles: {} })]) {
      const data = JSON.parse(text.match(/```json([\s\S]*?)```/)[1]);
      const rows = (data.profiles ?? data.measurements).desktop.typography.body;
      assert.deepEqual(rows.map(({ size, color }) => [size, color]), [
        ...colors.map(color => ['16px', color]), ['24px', body.type.color],
      ]);
    }
    const { styles } = measured.profiles.desktop.typography.body;
    assert.deepEqual(styles.map(({ size, count }) => [size, count]), [['16px', 10], ['24px', 1]]);
  });

  await t.test('missing opening evidence does not imply a rendered family', () => {
    const desktop = structuredClone(evidence.runs.desktop);
    delete desktop.typography;
    desktop.samples.find(sample => sample.tag === 'h1').type.fontFamily = '"file:///private/font.woff2"';
    const sparse = portableBrief(fingerprint({ runs: { desktop } }));
    for (const text of [promptFor(sparse), specialistPrompt(sparse, { version: 2, facts, roles: {} })]) {
      assert.doesNotMatch(text, /font\.woff2|Missing VIS01/);
      const data = JSON.parse(text.match(/```json([\s\S]*?)```/)[1]);
      const profiles = data.profiles ?? data.measurements;
      assert.deepEqual(profiles.desktop.openingTypography, { status: 'unavailable' });
      assert.equal(profiles.desktop.typography.heading[0].family, 'unspecified');
      assert.equal(profiles.mobile?.typography, undefined);
    }
  });

  await t.test('visual checks locate mobile defects without access to a prompt', async () => {
    const directory = join(root, 'visual');
    await mkdir(directory);
    const planFile = join(directory, 'plan.json');
    const command = async (...args) => {
      const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args], { cwd: directory });
      assert.doesNotMatch(stdout, /SentinelFND01|127\.0\.0\.1/);
      return JSON.parse(stdout);
    };
    const plan = await command('visual-plan', output);
    await writeFile(planFile, JSON.stringify(plan));
    const check = async change => {
      const candidate = structuredClone(evidence);
      const mobile = candidate.runs.mobile;
      change(mobile.samples.find(sample => sample.tag === 'h1'), mobile);
      await writeFile(join(directory, 'evidence.json.gz'), gzipSync(JSON.stringify(candidate)));
      return command('visual-check', directory, '--plan', planFile);
    };
    const control = await check(title => { title.text = 'New business'; });
    assert.ok(control.checks.length > 0);
    assert.deepEqual(control.checks.filter(row => row.status !== 'passed'), []);
    const shifted = await check(title => { title.box[0] += 0.5; });
    assert.equal(shifted.checks.find(row => row.profile === 'mobile' && row.property === 'x').status, 'passed');
    for (const [role, property, change] of [
      ['h1', 'fontSize', title => { title.type.fontSize = '24px'; }],
      ['h1', 'textAlign', title => { title.type.textAlign = 'center'; }],
      ['h1', 'x', title => { title.box[0] += 12; }],
      ['body', 'backgroundColor', (_, run) => { run.background[1] = 'rgb(255, 255, 255)'; }],
    ]) {
      const { checks } = await check(change);
      const failures = checks.filter(row => row.status === 'failed');
      assert.ok(failures.some(row => row.role === role && row.property === property), property);
      assert.ok(failures.every(row => row.profile === 'mobile'));
    }
    const mismatch = await check((_, run) => { run.scrollOffset = [0, 200]; });
    const mobile = mismatch.checks.filter(row => row.profile === 'mobile');
    assert.ok(mobile.length && mobile.every(row => row.status === 'unverified' && row.reason));
    const missing = await check((_, run) => { run.samples = []; });
    assert.equal(missing.checks.find(row => row.profile === 'mobile' && row.property === 'fontSize').status, 'unverified');
    const expanded = await check((title, run) => {
      title.state['aria-expanded'] = 'true';
      run.visual.initial.composition.headline.centerX = 'center';
    });
    assert.equal(expanded.checks.find(row => row.profile === 'mobile' && row.role === 'headline' &&
      row.property === 'centerX').status, 'unverified');
    await check((_, run) => { run.viewport = [980, 2121]; });
    const wrongViewport = await command('visual-plan', directory);
    await writeFile(planFile, JSON.stringify(wrongViewport));
    const sameMismatch = await command('visual-check', directory, '--plan', planFile);
    assert.ok(sameMismatch.checks.filter(row => row.profile === 'mobile').every(row => row.status === 'unverified'));
    await writeFile(planFile, JSON.stringify(plan));
    const differentScroll = await check((_, run) => {
      run.checkpoints.find(point => point.action === 'after-one-screen').late.scrollY += 50;
    });
    const scrolled = differentScroll.checks.filter(row => row.profile === 'mobile' && row.state === 'after-one-screen');
    assert.ok(scrolled.length && scrolled.every(row => row.status === 'unverified'));
    assert.ok(differentScroll.checks.filter(row => row.state === 'initial').every(row => row.status === 'passed'));
    const shiftedScene = await check((_, run) => {
      run.checkpoints.find(point => point.action === 'after-one-screen').scene.scrollOffset[0] = 120;
    });
    assert.equal(shiftedScene.checks.filter(row => row.profile === 'mobile' &&
      row.state === 'after-one-screen' && row.status === 'unverified').length, 3);
    const size = plan.checks.find(row => row.profile === 'mobile' && row.role === 'h1' && row.property === 'fontSize');
    size.excludeReason = 'Approved compact title';
    await writeFile(planFile, JSON.stringify(plan));
    const override = await check(title => {
      title.type.fontSize = '24px';
      title.type.textAlign = 'center';
    });
    assert.deepEqual(override.excluded.map(row => row.property), ['fontSize']);
    assert.deepEqual(override.checks.filter(row => row.status === 'failed').map(row => row.property), ['textAlign']);

    await assert.rejects(command('visual-plan', output, '--holdout', output), /separate capture/);
    const reserved = structuredClone(evidence);
    reserved.capturedAt = '2025-01-01T00:00:00Z';
    for (const profile of ['mobile', 'desktop']) {
      const run = reserved.runs[profile];
      assert.ok(run.captureId);
      run.captureId = randomUUID();
      const opening = Array.from({ length: 18 }, (_, i) => ({
        ms: i * 100, x: 0, y: 0, viewport: run.viewport,
        targets: ['text', 'visual'].map((role, j) => ({
          role, id: j + 1, visible: true, box: [0, j * 100, 90, 50],
          opacity: Math.min(1, Math.max(0, (i - 2 - j * 7) / 4)),
        })),
      }));
      run.heroVisual = { status: 'sampled', dom: { opening } };
    }
    const ambientTimes = Array.from({ length: 9 }, (_, i) => i * 500);
    reserved.runs.desktop.heroVisual.ambientTimes = ambientTimes;
    reserved.runs.desktop.heroVisual.ambient = {
      presence: 'moving', continuity: 'smooth', direction: 'down', distribution: 'spread', occlusion: 'unverified',
    };
    reserved.runs.desktop.reduced = { ambientTimes, ambient: { presence: 'stationary' } };
    const save = data => writeFile(join(directory, 'evidence.json.gz'), gzipSync(JSON.stringify(data)));
    await save(reserved);
    const frozen = await command('visual-plan', output, '--holdout', directory);
    await writeFile(planFile, JSON.stringify(frozen));
    const review = () => command('visual-check', directory, '--plan', planFile);
    assert.ok((await review()).journeys.every(row => row.status === 'unverified'));
    const replay = structuredClone(reserved);
    replay.capturedAt = '2025-01-02T00:00:00Z';
    replay.runs.mobile.captureId = randomUUID();
    replay.runs.desktop.pageErrors = ['unrelated metadata'];
    await save(replay);
    const resumed = (await review()).journeys;
    assert.ok(resumed.some(row => row.profile === 'mobile' && row.phase === 'entry' &&
      row.status === 'unverified' && row.reason === 'Missing or incomplete opening evidence'));
    assert.ok(resumed.filter(row => row.profile === 'desktop').every(row => row.status === 'unverified'));
    replay.runs.desktop.captureId = randomUUID();
    const desktop = replay.runs.desktop;
    desktop.heroVisual.ambient.continuity = 'stepped';
    desktop.reduced.ambient = { ...desktop.heroVisual.ambient };
    replay.capturedAt = reserved.capturedAt;
    const frames = replay.runs.mobile.heroVisual.dom.opening;
    for (const { targets: [a, b] } of frames) [a.opacity, b.opacity] = [b.opacity, a.opacity];
    assert.deepEqual(frames.at(-1), reserved.runs.mobile.heroVisual.dom.opening.at(-1));
    await save(replay);
    const report = await review();
    const ambient = result => Object.fromEntries(result.journeys.filter(row => row.phase === 'ambient')
      .map(row => [row.property, row.status]));
    assert.deepEqual(ambient(report), {
      presence: 'passed', continuity: 'failed', 'reducedMotion.presence': 'failed', 'reducedMotion.continuity': 'unverified',
    });
    desktop.heroVisual.ambientTimes = ambientTimes.filter(ms => ms !== 2000);
    await save(replay);
    assert.equal(ambient(await review()).continuity, 'unverified');
    desktop.heroVisual.ambient = { presence: 'stationary' };
    desktop.heroVisual.ambientTimes = ambientTimes;
    await save(replay);
    assert.equal(ambient(await review()).presence, 'failed');
    assert.deepEqual(report.checks.filter(row => row.status !== 'passed')
      .map(row => [row.profile, row.property, row.status, row.reason]),
    [['tablet', 'visibleSubject', 'unverified', 'Missing independent agreement on visible artwork']]);
    const entry = report.journeys.filter(row => row.phase === 'entry');
    assert.ok(entry.some(row => row.profile === 'mobile' && row.status === 'unverified'));
    assert.ok(entry.some(row => row.profile === 'desktop' && row.status === 'passed'));
    assert.ok(entry.every(row => row.profile === 'mobile' || row.status !== 'failed'));
    assert.ok(report.journeys.some(row => row.phase === 'scroll' && row.profile === 'desktop' &&
      row.status === 'unverified' && row.reason));
    replay.runs.mobile.viewport = [640, 480];
    await save(replay);
    const mismatched = (await review()).journeys.filter(row => row.profile === 'mobile');
    assert.deepEqual(new Set(mismatched.map(row => row.phase)), new Set(['entry', 'scroll', 'focus', 'controls']));
    assert.ok(mismatched.every(row => row.status === 'unverified' && row.reason));
  });

  await t.test('coverage reads saved profiles without recapture or inference', async () => {
    const before = await readdir(output);
    const { profiles } = await coverage(output);
    assert.deepEqual(await readdir(output), before);
    for (const name of ['desktop', 'mobile']) {
      assert.equal(profiles[name].opening.status, 'measured');
      assert.equal(profiles[name].viewport.status, 'measured');
      assert.equal(profiles[name].scroll.status, 'measured');
      assert.equal(profiles[name].motion.status, 'measured');
      assert.equal(profiles[name].interaction.status, 'measured');
      assert.equal(profiles[name].orderedScroll.status, 'not-applicable');
      assert.equal(profiles[name].motionVideo.status, 'not-applicable');
    }
    assert.equal(profiles.mobile.hover.status, 'not-applicable');
    assert.equal(profiles.desktop.touch.status, 'not-applicable');
  });

  const partial = join(root, 'partial');
  await mkdir(partial);
  async function inspect(mobile) {
    const runs = { ...evidence.runs, mobile };
    await writeFile(join(partial, 'evidence.json.gz'), gzipSync(JSON.stringify({ ...evidence, runs })));
    return coverage(partial);
  }

  await t.test('a loader, missing mobile run or empty samples cannot establish a mobile opening', async () => {
    const loader = { status: 'unresolved', sawCover: true, selected: null, samples: [{ phase: 'loading-candidate' }] };
    await writeFile(join(partial, 'mobile-availability.json'), JSON.stringify(loader));
    const blocked = await inspect({ status: 'failed', reason: 'private-value' });
    assert.match(blocked.profiles.mobile.opening.reason, /cover|load/i);
    assert.equal(blocked.profiles.mobile.opening.status, 'unverified');
    for (const mobile of [
      { ...evidence.runs.mobile, entryAvailability: loader },
      undefined,
      { ...evidence.runs.mobile, samples: [] },
      { ...evidence.runs.mobile, viewport: evidence.runs.desktop.viewport },
    ]) {
      const { profiles, next } = await inspect(mobile);
      assert.equal(profiles.desktop.opening.status, 'measured');
      assert.equal(profiles.mobile.opening.status, 'unverified');
      assert.equal(next.profile, 'mobile');
      assert.ok(next.measurement && next.why);
    }
  });

  await t.test('export keeps measured profiles and rejects contradictory opening evidence', async () => {
    const run = promisify(execFile);
    const failed = { status: 'failed', reason: 'private-canary' };
    await inspect(failed);
    const out = join(root, 'mixed-export');
    await run(process.execPath, [cli, 'export-spec', partial, '--out', out]);
    const spec = await readFile(join(out, 'portable-spec.json'), 'utf8');
    const { profiles } = JSON.parse(spec);
    assert.deepEqual(profiles.mobile, { status: 'unavailable' });
    assert.equal(profiles.desktop.status, 'observed');
    assert.ok(profiles.desktop.measurements.length);
    assert.doesNotMatch(spec, /private-canary/);

    const desktop = evidence.runs.desktop;
    for (const change of [
      { entryAvailability: { status: 'unresolved', sawCover: true } },
      { samples: [] },
      { viewport: evidence.runs.mobile.viewport },
    ]) {
      const runs = { desktop: { ...desktop, ...change }, tablet: failed, mobile: failed };
      await writeFile(join(partial, 'evidence.json.gz'), gzipSync(JSON.stringify({ ...evidence, runs })));
      const target = join(root, `invalid-${Object.keys(change)[0]}`);
      await assert.rejects(run(process.execPath, [cli, 'export-spec', partial, '--out', target]), { code: 1 });
      await assert.rejects(readFile(join(target, 'portable-spec.json')), { code: 'ENOENT' });
    }
  });

  await t.test('a transient cover does not invalidate a settled opening', async () => {
    const mobile = evidence.runs.mobile;
    const { profiles } = await inspect({
      ...mobile, entryAvailability: { ...mobile.entryAvailability, sawCover: true },
    });
    assert.equal(profiles.mobile.opening.status, 'measured');
  });

  await t.test('requested but absent phases remain distinct from unscheduled phases', () => {
    const mobile = {
      ...evidence.runs.mobile,
      orderedScroll: { status: 'captured', termination: 'stalled', frames: [{ y: 0 }, { y: 1 }] },
      checkpoints: evidence.runs.mobile.checkpoints.map(({ early, late }) => ({
        early: { time: early.time, scrollY: 0 }, late: { time: late.time, scrollY: 0 },
      })),
      wheel: { status: 'sampled' }, touch: { status: 'sampled' }, interactions: {},
    };
    const { profiles, next } = assessCoverage({
      runs: { ...evidence.runs, mobile },
      settings: { ...evidence.settings, fullScroll: true, motionVideo: true, narrativeVideo: true, gestureFrames: true },
    });
    assert.equal(next.phase, 'orderedScroll');
    assert.equal(profiles.mobile.scroll.status, 'unverified');
    assert.equal(profiles.mobile.motion.status, 'unverified');
    assert.equal(profiles.mobile.interaction.status, 'unverified');
    for (const phase of ['orderedScroll', 'motionVideo', 'gestureFrames']) {
      assert.equal(profiles.mobile[phase].status, 'unverified');
      assert.equal(profiles.tablet[phase].status, 'not-applicable');
    }
    assert.equal(profiles.desktop.narrativeVideo.status, 'unverified');
    assert.equal(profiles.mobile.narrativeVideo.status, 'not-applicable');
  });

  await t.test('one exported design supports isolated English briefs without the extraction', async () => {
    const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], {
      cwd: root, env: { PATH: root, PLAYWRIGHT_BROWSERS_PATH: join(root, 'no-browser') },
    });
    await run('export-spec', output, '--out', 'design');
    const file = join(root, 'design', 'portable-spec.json');
    const original = await readFile(file, 'utf8');
    assert.doesNotMatch(original, /SentinelFND01|127\.0\.0\.1|private-line|data:image|\.png|evidence\.json/);
    const spec = JSON.parse(original);
    for (const [name, size, box] of [
      ['desktop', 72, [96, 72, 560, 120]],
      ['mobile', 32, [20, 220, 300, 80]],
    ]) {
      const { measurements } = spec.profiles[name];
      const heading = measurements.find(row => row.role === 'heading' && row.state === 'sampled');
      const region = measurements.find(row => row.role === 'headline' && row.properties.box);
      assert.deepEqual(heading.properties.fontSize, { value: size, unit: 'px' });
      assert.deepEqual(region.properties.box, { value: box, unit: 'px' });
    }
    await rename(output, join(root, 'disconnected'));
    const digest = bytes => createHash('sha256').update(bytes).digest('hex');
    const neutral = join(root, 'disconnected', 'prompt.md');
    const sourceDigest = digest(prompt);
    const businessCopy = /ceramics|literary journal|example bakery|SentinelFND01/i;
    assert.doesNotMatch(prompt, businessCopy);
    assert.doesNotMatch(original, businessCopy);
    assert.doesNotMatch(original, /swipe/i);
    for (const [name, brief] of [
      ['workshop', 'Book a ceramics workshop.'],
      ['publication', 'Subscribe to a literary journal.'],
    ]) {
      await writeFile(join(root, `${name}.txt`), brief);
      await run('reuse', file, '--brief', `${name}.txt`, '--out', name, '--stack', 'HTML');
      const request = await readFile(join(root, name, 'prompt.md'));
      const check = text => {
        assert.doesNotMatch(text, legacyLanguage);
        assert.doesNotMatch(text, /\bswipe\b/i, 'No swipe trigger was verified');
        const [design, business, ...extra] = text.split('## Business brief');
        assert.deepEqual(extra, []);
        assert.match(design, /Build a responsive page/);
        assert.doesNotMatch(design, businessCopy);
        assert.deepEqual(JSON.parse(design.match(/```json([\s\S]*?)```/)[1]), spec);
        assert.deepEqual(JSON.parse(business.match(/^\s*```json([\s\S]*?)```\s*$/)[1]), { brief });
      };
      const text = request.toString();
      check(text);
      assert.throws(() => check(`Design for an example bakery.\n${text}`), assert.AssertionError);
      assert.throws(() => check(`Require a swipe to advance.\n${text}`), /No swipe trigger was verified/);
      assert.equal(digest(await readFile(neutral)), sourceDigest);
      t.diagnostic(`${name} prompt=${sourceDigest} request=${digest(request)}`);
    }
    for (const [subject, other, count, headline, assets] of [
      ['Watches', 'Furniture', 3, 'On time.', ['watch-face.webp', 'logo.svg']],
      ['Furniture', 'Watches', 12, 'Make room for family dinners, last-minute guests and the quiet mornings in between.', []],
    ]) {
      const products = Array.from({ length: count }, (_, i) => `${subject} ${i + 1}`);
      const business = `Sell all ${count} products:\n${products.join('\n')}\nMandatory headline: "${headline}"\n`;
      await writeFile(join(root, 'business.txt'), business);
      await run('reuse', file, '--brief', 'business.txt', '--out', subject);
      assert.deepEqual(await readdir(join(root, subject)), ['prompt.md']);
      const text = await readFile(join(root, subject, 'prompt.md'), 'utf8');
      const [instructions] = text.split('```json');
      assert.match(instructions, /preserve the observed section order and function/i);
      assert.match(instructions, /repeat observed groups before adding sections/i);
      assert.match(instructions, /keep mandatory copy verbatim/i);
      assert.match(instructions, /never invent business facts/i);
      assert.match(instructions, /prioritize explicit content and functional requirements over the design/i);
      assert.match(instructions, /original value, effective value and reason/i);
      assert.ok(!text.includes(other));
      const blocks = Array.from(text.matchAll(/```json([\s\S]*?)```/g), match => JSON.parse(match[1]));
      assert.deepEqual(blocks, [spec, { brief: business }]);

      const handoff = join(root, `${subject}-handoff`);
      await run('reuse', file, '--brief', 'business.txt', '--out', handoff,
        '--stack', 'Astro', ...assets.flatMap(name => ['--asset', name]));
      assert.deepEqual((await readdir(handoff)).sort(), ['build.json', 'prompt.md']);
      assert.deepEqual(JSON.parse(await readFile(join(handoff, 'build.json'), 'utf8')),
        { stack: 'Astro', prompt: 'prompt.md', assets });
      if (!assets.length) {
        assert.deepEqual(JSON.parse((await run('check-assets', handoff)).stdout),
          { staging: 'empty', visibleUse: 'unverified' });
      }
      const prompt = await readFile(join(handoff, 'prompt.md'), 'utf8');
      assert.equal(prompt, text);
      assert.doesNotMatch(prompt, /SentinelFND01|127\.0\.0\.1|private-line|evidence\.json|validation-plan\.json/);
    }
    for (const args of [
      ['--asset', 'logo.svg'], ['--stack', ' '], ['--stack', 'Astro', '--stack', 'React'],
      ['--stack', 'Astro', '--asset', 'logo.svg', '--asset', 'logo.svg'],
      ['--stack', 'Astro', '--asset', 'logo.svg', '--model', 'unused'],
      ...['', '.', '..', '../logo.svg', 'dir\\logo.svg', '/logo.svg', 'https://example.org/logo.svg', 'data:text/plain,test']
        .map(name => ['--stack', 'Astro', '--asset', name]),
    ]) {
      await assert.rejects(run('reuse', file, '--brief', 'business.txt', '--out', 'rejected', ...args), { code: 1 });
      assert.ok(!(await readdir(root)).includes('rejected'));
    }
    for (const flag of ['--stack', '--asset']) {
      await assert.rejects(run('analyze', 'missing', '--out', 'rejected', flag, 'unused'), { code: 1, stderr: /Usage:/ });
      assert.ok(!(await readdir(root)).includes('rejected'));
    }
    assert.equal(await readFile(file, 'utf8'), original);
    assert.equal((await readdir(root)).includes('opencode.called'), false);
    const poisoned = structuredClone(spec.profiles);
    poisoned.desktop.measurements.find(row => row.properties.box).properties.box.value[0] = 'SentinelFND01';
    for (const [change, reason] of [
      [{ version: 999 }, /version/i],
      [{ profiles: { ...spec.profiles, mobile: { ...spec.profiles.mobile, requiredTrigger: 'swipe' } } },
        /invalid/i],
      [{ evidence: 'private-line.png' }, /invalid|unsafe|unexpected/i],
      [{ profiles: poisoned }, /invalid|unsafe|unexpected/i],
    ]) {
      await writeFile(join(root, 'bad.json'), JSON.stringify({ ...spec, ...change }));
      await assert.rejects(run('reuse', 'bad.json', '--brief', 'business.txt', '--out', 'rejected'),
        { code: 1, stderr: reason });
      assert.ok(!(await readdir(root)).includes('rejected'));
    }
  });
});
