import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import pngjs from 'pngjs';
import { specialistFacts } from '../src/specialist-facts.mjs';
import { specialistPrompt } from '../src/specialists.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';
import { visualPlan } from '../src/visual-checks.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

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
  assert.equal((await readdir(root)).includes('opencode.called'), false);
  assert.equal((await readdir(output)).includes('specialists.json'), false);

  const evidence = JSON.parse(gunzipSync(await readFile(join(output, 'evidence.json.gz'))));
  const brief = JSON.parse(await readFile(join(output, 'brief.json'), 'utf8'));
  const prompt = await readFile(join(output, 'prompt.md'), 'utf8');
  assert.equal(evidence.version, 1);
  assert.match(evidence.target, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.doesNotMatch(prompt, /SentinelFND01|127\.0\.0\.1/);
  assert.deepEqual(JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]), brief);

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
    assert.equal(brief.profiles[profile].typography.heading[0].size, size, profile);
  }

  await t.test('both prompts preserve the asymmetric grid and the change of overlap axis', async () => {
    const facts = specialistFacts(evidence, fingerprint(evidence));
    const enriched = specialistPrompt(brief, { facts, roles: {} });
    const { measurements } = JSON.parse(enriched.match(/```json([\s\S]*?)```/)[1]);
    for (const text of [prompt, enriched]) {
      assert.doesNotMatch(text, /SentinelFND01|127\.0\.0\.1|private-line|data:image|gridTemplateColumns/);
    }
    for (const name of ['desktop', 'tablet', 'mobile']) {
      assert.deepEqual(measurements[name].layout, brief.profiles[name].layout);
    }
    const desktop = measurements.desktop.layout;
    assert.deepEqual(desktop.grids, [{ box: [96, 72, 1248, 450], columns: [456, 760], rows: [450], rowGap: 20, columnGap: 32 }]);
    assert.deepEqual(desktop.roles.headline.box, [96, 72, 560, 120]);
    assert.equal(desktop.roles.headline.textAlign, 'right');
    assert.deepEqual(desktop.roles.media.insets, { left: 584, top: 72, right: 96, bottom: 378 });
    assert.deepEqual(desktop.roles.media.viewportPct, [40.56, 8, 52.78, 50]);
    assert.deepEqual(desktop.order.x, ['headline', 'media']);
    assert.deepEqual(desktop.overlaps, [{ roles: ['headline', 'media'], width: 72, height: 120 }]);
    assert.equal(desktop.roles.media.paintedArea, 'unknown');
    const mobile = measurements.mobile.layout;
    assert.deepEqual(mobile.grids, [{ box: [20, 20, 350, 280], columns: [350], rows: [240, 20], rowGap: 20, columnGap: 20 }]);
    assert.deepEqual(mobile.roles.media.box, [20, 20, 350, 240]);
    assert.deepEqual(mobile.roles.headline.box, [20, 220, 300, 80]);
    assert.equal(mobile.roles.headline.textAlign, 'left');
    assert.deepEqual(mobile.order.y, ['media', 'headline']);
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
      return [promptFor(adapted), specialistPrompt(adapted, { facts, roles: {} })].map(text => {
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
  async function inspect(mobile, settings = evidence.settings) {
    const runs = { ...evidence.runs, mobile };
    await writeFile(join(partial, 'evidence.json.gz'), gzipSync(JSON.stringify({ ...evidence, settings, runs })));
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

  await t.test('a transient cover does not invalidate a settled opening', async () => {
    const mobile = evidence.runs.mobile;
    const { profiles } = await inspect({
      ...mobile, entryAvailability: { ...mobile.entryAvailability, sawCover: true },
    });
    assert.equal(profiles.mobile.opening.status, 'measured');
  });

  await t.test('requested but absent phases remain distinct from unscheduled phases', async () => {
    const mobile = {
      ...evidence.runs.mobile,
      orderedScroll: { status: 'captured', termination: 'stalled', frames: [{ y: 0 }, { y: 1 }] },
      checkpoints: evidence.runs.mobile.checkpoints.map(({ early, late }) => ({
        early: { time: early.time, scrollY: 0 }, late: { time: late.time, scrollY: 0 },
      })),
      wheel: { status: 'sampled' }, touch: { status: 'sampled' },
    };
    const { profiles, next } = await inspect(mobile, {
      ...evidence.settings, fullScroll: true, motionVideo: true, narrativeVideo: true, gestureFrames: true,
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
});
