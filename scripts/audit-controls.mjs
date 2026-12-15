import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, cp, lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { legacyLanguage } from './audit-language.mjs';

const installed = resolve(process.argv[2]);
const checker = fileURLToPath(new URL('audit-package.mjs', import.meta.url));
const marker = 'synthetic-private-value';

function audit(root) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [checker, root], { encoding: 'utf8' });
  const output = stdout + stderr;
  assert.ok(!output.includes(marker) && !output.includes(root), 'audit disclosed private data');
  return { status, output };
}

test('tracked text avoids legacy language', async () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const { status, stdout } = spawnSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8' });
  assert.equal(status, 0, 'could not list tracked files');
  for (const file of stdout.split('\0').filter(Boolean)) {
    const path = join(cwd, file);
    if (!(await lstat(path)).isFile()) continue;
    const bytes = await readFile(path);
    if (bytes.includes(0)) continue;
    let text = bytes.toString('utf8');
    if (file === 'scripts/audit-language.mjs') text = text.replace(legacyLanguage.source, '');
    assert.ok(!legacyLanguage.test(text), `${file}: legacy-language`);
  }
});

test('the installed package passes and isolated defects fail', async t => {
  const clean = audit(installed);
  assert.equal(clean.status, 0, clean.output);
  for (const [rule, entry, change] of [
    ['credential', 'README.md', file => appendFile(file, `\nAPI_KEY=${marker}\n`)],
    ['credential', 'README.md', file => appendFile(file, `\nAWS_SECRET_ACCESS_KEY=${marker}\n`)],
    ['machine-path', 'README.md', file => appendFile(file, `\nfile:///${marker}\n`)],
    ['legacy-language', 'README.md', file => appendFile(file, '\nCrea un\nHTML\n')],
    ['unexpected-entry', 'private.png', file => writeFile(file, marker)],
    ['invalid-link', 'README.md', file => appendFile(file, `\n[skill](skills/${marker}/SKILL.md)\n`)],
    ['invalid-link', 'README.md', file => appendFile(file, `\n<a href="skills/${marker}/SKILL.md">skill</a>\n`)],
    ['invalid-import', 'src/cli.mjs', file => appendFile(file, `\nimport('./${marker}.mjs');\n`)],
    ['invalid-import', 'src/cli.mjs', file => appendFile(file, "\nimport '../src%2Fdoctor.mjs';\n")],
    ['invalid-import', 'src/cli.mjs', file => appendFile(file, "\nimport '../README.md';\n")],
    ['invalid-import', 'src/cli.mjs', file => appendFile(file, "\nimport '../package.json';\n")],
    ['symlink', 'outside', file => symlink(installed, file, 'dir')],
    ['unapproved-asset', 'examples/synthetic.html', file => appendFile(file, marker)],
  ]) {
    await t.test(rule, async t => {
      const root = await mkdtemp(join(dirname(installed), 'audit-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      await cp(installed, root, { recursive: true });
      await change(join(root, entry));
      const { status, output } = audit(root);
      assert.equal(status, 1);
      assert.ok(output.includes(`${entry}: ${rule}`), output);
    });
  }
  await t.test('installed runtime licenses and entry points', async t => {
    const project = await mkdtemp(join(tmpdir(), 'audit-license-'));
    t.after(() => rm(project, { recursive: true, force: true }));
    const modules = join(project, 'node_modules');
    const root = join(modules, 'antislop-web');
    await cp(installed, root, { recursive: true });
    const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
    for (const [path, record] of Object.entries(lock.packages)) {
      if (!path || record.dev) continue;
      try {
        await cp(join(dirname(dirname(installed)), path), join(project, path), { recursive: true });
      } catch (error) {
        if (!record.optional || error.code !== 'ENOENT') throw error;
      }
    }
    assert.equal(audit(root).status, 0);
    const file = join(modules, 'pngjs', 'package.json');
    const original = await readFile(file, 'utf8');
    await writeFile(file, JSON.stringify({ ...JSON.parse(original), license: 'UNLICENSED' }));
    const changed = audit(root);
    assert.equal(changed.status, 1);
    assert.ok(changed.output.includes('pngjs/package.json: runtime-license'), changed.output);
    await writeFile(file, original);
    for (const entry of ['pngjs/lib/png.js', 'playwright/index.mjs']) {
      const target = join(modules, entry);
      const contents = await readFile(target);
      await rm(target);
      const missing = audit(root);
      assert.equal(missing.status, 1, entry);
      assert.ok(missing.output.includes('invalid-import'), missing.output);
      await writeFile(target, contents);
    }
  });
});
