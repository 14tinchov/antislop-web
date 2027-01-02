import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { serveOpenings } from '../../test-support/interactive-opening.mjs';
import { workspace } from './packages.mjs';

const cli = resolve(process.argv[2], 'src/cli.mjs');
for (const [active, inactive] of [['active', 'inert'], ['particles', 'ambient']]) {
  test(`${active} versus ${inactive}`, async t => {
    const cwd = await workspace();
    t.diagnostic(cwd);
    const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { cwd });
    const { origin, inputs } = await serveOpenings(t, { recordInputs: true });
    async function capture(route, name, granted = true) {
      const flags = granted ? ['--wheel-reveal'] : [];
      await assert.rejects(run('extract', `${origin}/${route}`, '--no-motion-video', '--out', name, ...flags), { code: 2 });
      assert.equal(inputs.splice(0).length, granted ? 2 : 0);
    }
    await capture(active, 'reference');
    await capture(active, 'holdout');
    const plan = await run('visual-plan', 'reference', '--holdout', 'holdout');
    await writeFile(resolve(cwd, 'plan.json'), plan.stdout);
    async function check(name, status) {
      const { stdout } = await run('visual-check', name, '--plan', 'plan.json');
      await writeFile(resolve(cwd, `${name}.json`), stdout);
      const rows = JSON.parse(stdout).journeys.filter(row => row.phase === 'wheelReveal');
      assert.deepEqual(rows.map(r => [r.profile, r.property, r.status]), [['desktop', 'response', status]]);
      if (status === 'failed') assert.equal(rows[0].reason, 'Input response missing on desktop');
    }
    await check('reference', 'unverified');
    await capture(active, 'baseline');
    await check('baseline', 'passed');
    await capture(inactive, 'disabled');
    await check('disabled', 'failed');
    const incompatible = JSON.parse(plan.stdout);
    incompatible.journeys.wheelReveal.scheduleVersion = 2;
    await writeFile(resolve(cwd, 'late-plan.json'), JSON.stringify(incompatible));
    const late = await run('visual-check', 'disabled', '--plan', 'late-plan.json');
    assert.equal(JSON.parse(late.stdout).journeys.find(row => row.phase === 'wheelReveal').status, 'unverified');
    await capture(active, 'restored');
    await check('restored', 'passed');
    await capture(active, 'skipped', false);
    await check('skipped', 'unverified');
  });
}
