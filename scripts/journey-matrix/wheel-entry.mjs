import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { unwatchFile, watchFile } from 'node:fs';
import { copyFile, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { serveOpenings } from '../../test-support/interactive-opening.mjs';
import { workspace } from './packages.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const { fixedResponse, verifyFixedFrames } = await import(pathToFileURL(resolve(process.argv[2], 'src/fixed-scene.mjs')));
const exec = promisify(execFile);
const root = await workspace();
const run = (...args) => exec(process.execPath, [cli, ...args], { cwd: root });
console.error('Private evidence:', root);
await writeFile(join(root, 'brief.txt'), 'Design a landing page for a local café.');
await writeFile(join(root, 'opencode'), '#!/bin/sh\n: > "$0.called"\nexit 1\n', { mode: 0o700 });
process.env.PATH = `${root}:${process.env.PATH}`;
const json = async (dir, file) => JSON.parse(await readFile(join(dir, file)));
const coverage = async dir => JSON.parse((await run('coverage', dir)).stdout).profiles;
const partial = command => assert.rejects(command, { code: 2 });

const modes = [
  ['limited', ['--no-motion-video']],
  ['default', []],
  ['mobile-opening', ['--mobile-opening', '--no-motion-video']],
  ['wheel', ['--wheel-reveal', '--no-motion-video']],
  ['ordered', ['--wheel-reveal', '--full-scroll']],
  ['opt-out', ['--wheel-reveal', '--full', '--no-motion-video']],
  ['video', ['--wheel-reveal', '--full']],
];
const cases = [
  ...['active', 'inert'].flatMap(route => modes.map(([mode, flags]) =>
    [mode === 'wheel' ? route : `${route}-${mode}`, route, flags])),
  ['choice', 'choice', ['--mobile-opening', '--no-motion-video']],
  ...['particles', 'ambient', 'drift', 'dialog', 'opaque',
    'gradient-auto', 'gradient-0', 'gradient-10', 'pseudo-body', 'pseudo-button', 'pseudo-loading', 'pseudo-animated',
    'interrupted', 'replaced', 'reload']
    .map(route => [route, route, ['--wheel-reveal', '--no-motion-video']]),
];

async function inspect(t, dir, flags, measured) {
  const profiles = await coverage(dir);
  const evidence = JSON.parse(gunzipSync(await readFile(join(dir, 'evidence.json.gz'))));
  const { settings, runs } = evidence;
  if (runs.desktop.fixedScene?.trials.length) {
    t.diagnostic(JSON.stringify(runs.desktop.fixedScene.trials.map(({ role, readyMs, loadMs, before, after, events }) =>
      ({ role, readyMs, loadMs, before: before.ms, input: events[0]?.ms, after: after.ms }))));
  }
  const video = !flags.length || (flags.includes('--full') && !flags.includes('--no-motion-video'));
  const ordered = video || flags.includes('--full-scroll') || flags.includes('--full');
  const gap = requested => requested ? 'unverified' : 'not-applicable';
  for (const name of ['desktop', 'tablet', 'mobile']) {
    const profile = profiles[name];
    const desktop = name === 'desktop';
    assert.equal(profile.opening.status, desktop && measured ? 'measured' : 'unverified', `${name}: ${profile.wheelReveal.reason}`);
    assert.equal(profile.wheelReveal.status, desktop && measured ? 'measured' : gap(desktop && (video || flags.includes('--wheel-reveal'))), name);
    assert.equal(profile.scroll.status, 'unverified', name);
    assert.equal(profile.orderedScroll.status, gap(ordered && name !== 'tablet'), name);
    assert.equal(profile.motionVideo.status, gap(video && name !== 'tablet'), name);
    assert.equal(profile.narrativeVideo.status, gap(video && desktop), name);
  }
  assert.equal(profiles.mobile.heroMotion.status, gap(video || flags.includes('--mobile-opening')));
  const files = await readdir(dir);
  assert.deepEqual(files.filter(file => file.endsWith('.webm')).sort(),
    video ? ['desktop-opening-repeat.webm', 'desktop-opening-wheel.webm'] : []);
  let bytes = 0;
  for (const file of files) bytes += (await stat(join(dir, file))).size;
  await verifyFixedFrames(evidence, dir);
  assert.deepEqual(settings.profiles, { desktop: [1440, 900], tablet: [768, 1024], mobile: [390, 844] });
  if (measured) assert.equal(runs.desktop.samples.find(sample => sample.tag === 'h1').text, 'Morning');
  t.diagnostic(JSON.stringify({ dir, bytes, proof: profiles.desktop.wheelReveal }));
  return { desktop: profiles.desktop, run: runs.desktop, response: fixedResponse(evidence) };
}

async function transfer(dir, measured, specDir = `${dir}-spec`) {
  const command = run('export-spec', dir, '--out', specDir);
  if (!measured) return assert.rejects(command, { code: 1, stderr: /No requested profile was observed/ });
  await command;
  const spec = await json(specDir, 'portable-spec.json');
  const { desktop, tablet, mobile } = spec.profiles;
  assert.equal(desktop.status, 'observed');
  assert.deepEqual(desktop.viewport.value, [1440, 900]);
  for (const role of ['headline', 'control'])
    assert.ok(desktop.measurements.some(row => row.role === role && row.state === 'initial' && row.properties.box?.unit === 'px'), role);
  assert.equal(desktop.scroll, undefined);
  assert.equal(desktop.channels, undefined);
  assert.deepEqual(tablet, { status: 'unavailable' });
  assert.deepEqual(mobile, { status: 'unavailable' });
  await run('reuse', join(specDir, 'portable-spec.json'), '--brief', 'brief.txt', '--out', `${dir}-build`);
  const prompt = await readFile(join(`${dir}-build`, 'prompt.md'), 'utf8');
  assert.deepEqual(JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]), spec);
  assert.doesNotMatch(prompt, /panel-replaced|Morning|Evening|127\.0\.0\.1|\.png|captureId/);
}

async function staleProof(dir, proof, before, prepare) {
  const file = join(dir, 'evidence.json.gz');
  const raw = await readFile(file);
  for (const [stale, mutate] of [
    ['visit', evidence => evidence.runs.desktop.captureId = 'another-visit'],
    ['target', evidence => evidence.runs.desktop.fixedScene.target += '/other'],
    ['viewport', evidence => evidence.settings.profiles.desktop = [1280, 800]],
    ['permission', evidence => delete evidence.settings.wheelReveal],
    ['frame', null],
  ]) {
    try {
      if (mutate) {
        const evidence = JSON.parse(gunzipSync(raw));
        mutate(evidence);
        await writeFile(file, gzipSync(JSON.stringify(evidence)));
      } else await copyFile(join(dir, proof.after), join(dir, proof.before));
      const { desktop } = await coverage(dir);
      assert.equal(desktop.opening.status, 'unverified', stale);
      assert.equal(desktop.wheelReveal.status, stale === 'permission' ? 'not-applicable' : 'unverified', stale);
      const packets = await prepare(stale);
      assert.ok(Object.values(packets).every(packet => !packet.evidenceIds.length), stale);
      await transfer(dir, false, `${dir}-${stale}-spec`);
    } finally {
      if (mutate) await writeFile(file, raw);
      else await writeFile(join(dir, proof.before), before);
    }
  }
}

function checkVisits({ visits, inputs }, route, documents, wheels) {
  assert.deepEqual(visits.splice(0), Array(documents).fill(`/${route}`));
  assert.ok(inputs.every(input => input.endsWith('/1440/wheel/true')));
  assert.equal(new Set(inputs.map(input => input.split('/')[0])).size, inputs.length);
  assert.equal(inputs.splice(0).length, wheels);
}

async function resume(t, fixture, dir, flags, original) {
  const out = `${dir}-resumed`;
  await partial(run('extract', `${fixture.origin}/active`, '--resume', dir, ...flags, '--out', out));
  const { state, profiles } = await json(out, 'manifest.json');
  assert.equal(state, 'partial');
  assert.equal(profiles.desktop.provenance, 'reused');
  for (const profile of [profiles.tablet, profiles.mobile]) assert.equal(profile.status, 'failed');
  const { run: restored } = await inspect(t, out, flags, true);
  assert.deepEqual(restored.fixedScene, original.fixedScene);
  await transfer(out, true);
  t.diagnostic(JSON.stringify({ visits: fixture.visits, inputs: fixture.inputs, desktop: profiles.desktop.provenance }));
  checkVisits(fixture, 'active', 2, 0);
}

describe('fixed opening', () => {
  test.after(async () => assert.ok(!(await readdir(root)).includes('opencode.called'), 'unexpected model call'));
  if (process.argv[3]) test('legacy captured opening', async t => {
    const fixture = await serveOpenings(t, { recordInputs: true });
    const dir = join(root, 'legacy');
    const flags = ['--wheel-reveal', '--no-motion-video'];
    const base = resolve(process.argv[3], 'src/cli.mjs');
    await partial(exec(process.execPath, [base, 'extract', `${fixture.origin}/active`, ...flags, '--out', dir], { cwd: root }));
    const { profiles } = await json(dir, 'manifest.json');
    assert.equal(profiles.desktop.eligible, true);
    assert.equal(profiles.desktop.fixedOpeningAttemptId, undefined);
    checkVisits(fixture, 'active', 6, 2);
    const retry = (...args) => run('extract', `${fixture.origin}/active`, '--resume', dir, ...args);
    await assert.rejects(retry('--no-motion-video', '--out', 'legacy-no-grant'), { code: 1, stderr: /Repeat --wheel-reveal/ });
    await assert.rejects(retry(...flags, '--viewport', 'desktop=1280x800', '--out', 'legacy-resized'),
      { code: 1, stderr: /same desktop settings/ });
    checkVisits(fixture, 'active', 0, 0);
    await resume(t, fixture, dir, flags, (await json(dir, 'desktop-run.json')).run);
  });
  for (const [name, route, flags] of cases) test(name, async t => {
    const fixture = await serveOpenings(t, { recordInputs: true });
    const { origin, visits, inputs } = fixture;
    const dir = join(root, name);
    const target = `${origin}/${route}`;
    await partial(run('extract', target, ...flags, '--out', dir));
    const requests = visits.length;
    const granted = !flags.length || flags.includes('--wheel-reveal');
    const measured = granted && ['active', 'particles'].includes(route);
    const { desktop, run: original, response } = await inspect(t, dir, flags, measured);
    const negative = granted && ['inert', 'ambient'].includes(route);
    assert.equal(response, measured ? 'responded' : negative ? 'no-response' : null);
    if (negative) assert.equal(original.status, 'failed');
    if (response) t.diagnostic(JSON.stringify({ response, change: original.fixedScene.change }));
    const proof = desktop.wheelReveal;
    t.diagnostic(JSON.stringify({ visits, inputs }));
    assert.equal(visits.length, requests, 'offline coverage');
    const blocked = !granted || ['dialog', 'opaque'].includes(name) || /^(gradient|pseudo)-/.test(name);
    if (granted) {
      assert.equal(proof.cost.contexts, requests - 3);
      assert.equal(proof.cost.forward, inputs.length);
      assert.equal(proof.cost.reverse, 0);
      assert.ok(proof.cost.elapsedMs >= 0 && proof.cost.elapsedMs <= 15000);
    }
    if (measured) {
      assert.equal(proof.trigger, 'wheel-down');
      assert.equal(proof.response, 'fixed-scene-changed');
      assert.equal(proof.documentTravelPx, 0);
      for (const [file, color] of [[proof.before, [135, 206, 235]], [proof.after, [255, 127, 80]]]) {
        const { data, width, height } = PNG.sync.read(await readFile(join(dir, file)));
        const center = 4 * (width * (height / 2) + width / 2);
        assert.deepEqual([...data.subarray(center, center + 3)], color);
      }
    } else {
      assert.ok(proof.reason);
      if (route === 'inert' && granted) assert.match(proof.reason, /No repeatable local change/);
    }
    if (['active', 'inert', 'choice'].includes(route)) await transfer(dir, measured);
    if (name === 'active-limited') {
      await assert.rejects(run('extract', target, '--resume', dir,
        '--wheel-reveal', '--out', 'incompatible'), { code: 1, stderr: /cannot expand capture permissions/ });
      assert.equal(visits.length, requests, 'resume cannot add permission');
    }
    if (name === 'active-video') {
      await assert.rejects(run('extract', `${origin}/inert`, '--resume', dir, ...flags, '--out', 'wrong-target'),
        { code: 1, stderr: /same URL/ });
      await assert.rejects(run('extract', target, '--resume', dir, '--no-motion-video', '--wheel-reveal', '--out', 'wrong-scope'), { code: 1 });
      await assert.rejects(run('compare', target, '--reference', dir, '--no-motion-video', '--wheel-reveal', '--out', 'wrong-compare'), { code: 1 });
    }
    if (['active', 'inert', 'pseudo-animated'].includes(name)) {
      const prepare = async suffix => {
        const out = join(root, `${name}-${suffix}`);
        await run('prepare', dir, '--no-model', '--out', out);
        return JSON.parse(await readFile(join(out, 'packets.json'))).roles;
      };
      const roles = await prepare('offline');
      if (name === 'active') {
        for (const role of ['structure', 'art', 'details', 'typography']) {
          assert.deepEqual(roles[role].scenes.map(scene => scene.id), ['desktop-initial'], role);
        }
        const sheet = PNG.sync.read(await readFile(join(root, 'active-offline', roles.details.sheet)));
        const before = await readFile(join(dir, proof.before));
        assert.deepEqual(sheet.data, PNG.sync.read(before).data, 'only the confirmed pre-input painting');
        await staleProof(dir, proof, before, prepare);
      } else {
        if (name === 'inert') assert.equal(desktop.opening.privateReview.status, 'review-only');
        assert.ok(Object.values(roles).every(packet => !packet.evidenceIds.length));
      }
    }
    assert.equal(visits.length, requests, 'offline replay');
    checkVisits(fixture, route, blocked ? 3 : 6, blocked || name === 'drift' ? 0 : 2);
    if (['active', 'active-ordered', 'active-video'].includes(name)) await resume(t, fixture, dir, flags, original);
    if (name === 'active-video' || name === 'inert-video') {
      const out = `${dir}-compare`;
      await partial(run('compare', target, '--reference', dir, ...flags, '--out', out));
      const { run: fresh } = await inspect(t, out, flags, measured);
      assert.notEqual(fresh.captureId, original.captureId);
      const comparison = await json(out, 'comparison.json');
      assert.equal(comparison.profiles.desktop.status, measured ? 'measured' : 'inconclusive');
      for (const profile of ['desktop', 'mobile']) {
        assert.equal(comparison.orderedScroll[profile].status, 'incomplete');
        assert.equal(comparison.motionVideo[profile].status, 'unverified');
      }
      assert.equal(comparison.narrativeVideo.status, 'unverified');
      await transfer(out, measured);
      checkVisits(fixture, route, 6, 2);
    }
  });

  test('stale desktop preserves independently measured tablet', async t => {
    const { origin, visits, inputs } = await serveOpenings(t, { recordInputs: true });
    const dir = join(root, 'mixed');
    await partial(run('extract', `${origin}/mixed-opening`, '--no-motion-video', '--wheel-reveal', '--out', dir));
    const { desktop, tablet } = await coverage(dir);
    assert.equal(desktop.wheelReveal.status, 'measured');
    assert.equal(tablet.opening.status, 'measured');
    const counts = [visits.length, inputs.length];
    await run('export-spec', dir, '--out', 'original');
    const original = await json(root, 'original/portable-spec.json');
    await copyFile(join(dir, desktop.wheelReveal.after), join(dir, desktop.wheelReveal.before));
    const changed = await coverage(dir);
    assert.equal(changed.desktop.opening.status, 'unverified');
    assert.deepEqual(changed.tablet, tablet);
    await run('export-spec', dir, '--out', 'changed');
    const spec = await json(root, 'changed/portable-spec.json');
    assert.equal(spec.profiles.desktop.status, 'unavailable');
    assert.equal(spec.profiles.tablet.status, 'observed');
    assert.deepEqual(spec.profiles.tablet, original.profiles.tablet);
    await run('reuse', 'changed/portable-spec.json', '--brief', 'brief.txt', '--out', 'mixed-build');
    assert.deepEqual([visits.length, inputs.length], counts);
  });

  test('interruption after desktop confirmation', async t => {
    const fixture = await serveOpenings(t, { recordInputs: true });
    const dir = join(root, 'interrupted-capture');
    const flags = ['--full', '--wheel-reveal'];
    const command = run('extract', `${fixture.origin}/active`, ...flags, '--out', dir);
    const arrival = join(dir, 'tablet-arrival.png');
    watchFile(arrival, { interval: 100 }, file => { if (file.size) command.child.kill('SIGKILL'); });
    try {
      await assert.rejects(command, { signal: 'SIGKILL' });
    } finally {
      unwatchFile(arrival);
    }
    assert.equal((await json(dir, 'manifest.json')).state, 'capturing');
    checkVisits(fixture, 'active', 5, 2);
    await resume(t, fixture, dir, flags, (await json(dir, 'desktop-run.json')).run);
  });
});
