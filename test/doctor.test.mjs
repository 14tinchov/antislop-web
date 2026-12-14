import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const doctor = fileURLToPath(new URL('../src/doctor.mjs', import.meta.url));

async function fixture(t, node = '>=20') {
  const root = await mkdtemp(join(tmpdir(), 'doctor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, 'src', 'doctor.mjs');
  await mkdir(join(root, 'src'));
  await copyFile(doctor, script);
  await writeFile(join(root, 'package.json'), JSON.stringify({
    engines: { node },
    dependencies: { playwright: '1.0.0', pngjs: '2.0.0' },
  }));

  return {
    async install(name, version, source) {
      const dir = join(root, 'node_modules', name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'package.json'), JSON.stringify({ version, main: 'index.js' }));
      await writeFile(join(dir, 'index.js'), source);
    },
    run(chrome = '0') {
      const result = spawnSync(process.execPath, [script], {
        encoding: 'utf8', env: { STYLE_CHROME: chrome },
      });
      assert.equal(result.stderr, '');
      assert.ok(!result.stdout.includes(root));
      assert.doesNotMatch(result.stdout, /private-value/);
      assert.equal(result.status, 1, result.stdout);
      return result.stdout;
    },
  };
}

test('doctor reports incompatible Node, missing playwright and a wrong pngjs pin together', async t => {
  const project = await fixture(t, '>=999');
  await project.install('pngjs', '1.9.0', '');
  const output = project.run();
  assert.match(output, /FAIL node: .*999/);
  assert.match(output, /FAIL playwright: .*npm ci/);
  assert.match(output, /FAIL pngjs: .*1\.9\.0.*2\.0\.0.*npm ci/);
  assert.match(output, /FAIL chromium: .*playwright/);
  assert.match(output, /OPTIONAL vision\/model/);
});

test('doctor hides import and browser errors and checks both requested channels', async t => {
  const project = await fixture(t);
  await project.install('pngjs', '2.0.0', 'throw Error("private-value")');
  await project.install('playwright', '1.0.0', `
    exports.chromium = {
      launch({ channel }) {
        if (channel === 'chrome') throw Error('private-value');
        return { version: () => '123.0', close() {} };
      }
    };
  `);
  const output = project.run('1');
  assert.match(output, /FAIL pngjs: .*npm ci/);
  assert.match(output, /OK chromium: 123\.0/);
  assert.match(output, /FAIL chrome: .*STYLE_CHROME/);
});

test('a missing Chromium build alone blocks local capture', async t => {
  const root = await mkdtemp(join(tmpdir(), 'empty-browsers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { status, stdout, stderr } = spawnSync(process.execPath, [doctor], {
    cwd: root, encoding: 'utf8', env: { PLAYWRIGHT_BROWSERS_PATH: root },
  });
  assert.equal(status, 1);
  assert.equal(stderr, '');
  assert.ok(!stdout.includes(root));
  assert.match(stdout, /OK playwright:/);
  assert.match(stdout, /OK pngjs:/);
  assert.match(stdout, /FAIL chromium: .*playwright install chromium/);
  assert.doesNotMatch(stdout, /FAIL chrome:/);
});
