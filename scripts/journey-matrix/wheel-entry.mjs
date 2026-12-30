import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { serveOpenings } from '../../test-support/interactive-opening.mjs';
import { workspace } from './packages.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const run = promisify(execFile);
const root = await workspace();
console.error('Private evidence:', root);

const cases = [
  ['limited', 'active', []],
  ['full', 'active', ['--full']],
  ...['active', 'inert', 'particles', 'ambient', 'drift', 'dialog', 'opaque',
    'gradient-auto', 'gradient-0', 'gradient-10', 'pseudo-body', 'pseudo-button', 'pseudo-loading', 'pseudo-animated',
    'interrupted', 'replaced', 'reload']
    .map(route => [route, route, ['--wheel-reveal']]),
];

describe('fixed opening', () => {
  for (const [name, route, flags] of cases) test(name, async t => {
    const { origin, visits, inputs } = await serveOpenings(t, { recordInputs: true });
    const dir = join(root, name);
    const target = `${origin}/${route}`;
    await assert.rejects(run(process.execPath, [cli, 'extract', target, ...flags, '--out', dir]), { code: 2 });
    const requests = visits.length;
    const { desktop, tablet, mobile } = JSON.parse((await run(process.execPath, [cli, 'coverage', dir])).stdout).profiles;
    const proof = desktop.wheelReveal;
    t.diagnostic(JSON.stringify({ visits, inputs, proof }));
    if (proof.cost?.contexts) {
      const { runs } = JSON.parse(gunzipSync(await readFile(join(dir, 'evidence.json.gz'))));
      t.diagnostic(JSON.stringify(runs.desktop.fixedScene.trials.map(({ role, readyMs, loadMs, before, after, events }) =>
        ({ role, readyMs, loadMs, before: before.ms, input: events[0]?.ms, after: after.ms }))));
    }
    assert.equal(visits.length, requests, 'offline coverage');
    const blocked = ['limited', 'full', 'dialog', 'opaque'].includes(name) || /^(gradient|pseudo)-/.test(name);
    assert.equal(requests, blocked ? 3 : 6);
    assert.ok(inputs.every(input => input.endsWith('/1440/wheel/true')));
    assert.equal(new Set(inputs.map(input => input.split('/')[0])).size, inputs.length);
    assert.equal(inputs.length, blocked || name === 'drift' ? 0 : 2);
    if (flags.includes('--wheel-reveal')) {
      assert.equal(proof.cost.contexts, requests - 3);
      assert.equal(proof.cost.forward, inputs.length);
      assert.equal(proof.cost.reverse, 0);
      assert.ok(proof.cost.elapsedMs >= 0 && proof.cost.elapsedMs <= 15000);
    }
    for (const profile of [tablet, mobile]) assert.equal(profile.wheelReveal.status, 'not-applicable');
    for (const phase of ['orderedScroll', 'motionVideo', 'narrativeVideo', 'scroll'])
      assert.notEqual(desktop[phase].status, 'measured');
    if (name === 'active' || name === 'particles') {
      assert.equal(proof.status, 'measured');
      assert.equal(proof.trigger, 'wheel-down');
      assert.equal(proof.response, 'fixed-scene-changed');
      assert.equal(proof.documentTravelPx, 0);
      assert.equal(desktop.opening.status, 'measured');
      for (const [file, color] of [[proof.before, [135, 206, 235]], [proof.after, [255, 127, 80]]]) {
        const { data, width, height } = PNG.sync.read(await readFile(join(dir, file)));
        const center = 4 * (width * (height / 2) + width / 2);
        assert.deepEqual([...data.subarray(center, center + 3)], color);
      }
    } else {
      assert.notEqual(proof.status, 'measured');
      assert.ok(proof.reason);
      if (name === 'inert') assert.match(proof.reason, /No repeatable local change/);
      assert.equal(desktop.opening.status, 'unverified');
    }
    if (name === 'limited') {
      await assert.rejects(run(process.execPath, [cli, 'extract', target, '--resume', dir,
        '--wheel-reveal', '--out', join(root, 'incompatible')]), { code: 1, stderr: /cannot expand capture permissions/ });
      assert.equal(visits.length, requests, 'resume cannot add permission');
    }
    if (['active', 'inert', 'pseudo-animated'].includes(name)) {
      const prepare = async suffix => {
        const out = join(root, `${name}-${suffix}`);
        await run(process.execPath, [cli, 'prepare', dir, '--no-model', '--out', out]);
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
        t.after(() => writeFile(join(dir, proof.before), before));
        await copyFile(join(dir, proof.after), join(dir, proof.before));
        const changed = await prepare('changed');
        assert.ok(Object.values(changed).every(packet => !packet.evidenceIds.length));
      } else {
        if (name === 'inert') assert.equal(desktop.opening.privateReview.status, 'review-only');
        assert.ok(Object.values(roles).every(packet => !packet.evidenceIds.length));
      }
      assert.equal(visits.length, requests, 'preparation must stay offline');
    }
  });
});
