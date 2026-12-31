import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { capture, defaultProfiles } from '../src/capture.mjs';

test('a transparent illustration loses its visible subject without changing its box', async t => {
  const root = await mkdtemp(join(tmpdir(), 'subject-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const command = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args]));
  const file = join(root, 'index.html');
  async function render(name, opacity = 1) {
    const dir = join(root, name);
    await mkdir(dir);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
      <circle cx="200" cy="200" r="160" fill="crimson" opacity="${opacity}"/></svg>`;
    await writeFile(file, `<!doctype html><meta name="viewport" content="width=device-width">
      <h1 style="text-align:center;margin-top:45vh">Morning coffee</h1>
      <img style="position:absolute;left:15vw;top:20vh;width:70vw;height:60vh;background:#f7edd966"
       src="data:image/svg+xml,${encodeURIComponent(svg)}">`);
    const evidence = await capture(pathToFileURL(file), dir, { settleMs: 0 });
    await writeFile(join(dir, 'evidence.json.gz'), gzipSync(JSON.stringify(evidence)));
    return dir;
  }
  const reference = await render('reference');
  const holdout = await render('holdout');
  const plan = command('visual-plan', reference, '--holdout', holdout);
  const saved = join(root, 'plan.json');
  await writeFile(saved, JSON.stringify(plan));
  const reports = [], renders = [];
  for (const [name, opacity] of [['intact', 1], ['transparent', 0], ['restored', 1]]) {
    const dir = await render(name, opacity);
    const { checks } = command('visual-check', dir, '--plan', saved);
    const media = checks.filter(c => c.role === 'dominantMediaBox');
    renders.push(dir);
    reports.push(media);
  }
  for (const profile of Object.keys(defaultProfiles)) {
    const [before, removed, restored] = await Promise.all(renders.map(async dir =>
      PNG.sync.read(await readFile(join(dir, `${profile}-initial.png`))).data));
    assert.ok(!before.equals(removed) && before.equals(restored));
    const rows = reports.map(report => report.filter(row => row.profile === profile));
    assert.ok(rows.every(group => group.filter(c => c.property !== 'visibleSubject').length >= 4 &&
      group.every(c => c.property === 'visibleSubject' || c.status === 'passed')));
    assert.deepEqual(rows.map(group => group.find(c => c.property === 'visibleSubject')?.status),
      ['passed', 'failed', 'passed']);
  }
  const subjects = dir => command('visual-check', dir, '--plan', saved).checks
    .filter(c => c.property === 'visibleSubject').map(c => c.status);
  const unavailable = ['unverified', 'unverified', 'unverified'];
  assert.deepEqual(subjects(reference), unavailable);
  assert.deepEqual(subjects(holdout), unavailable);
  await writeFile(saved, JSON.stringify(command('visual-plan', reference, '--holdout', renders[1])));
  assert.deepEqual(subjects(renders[0]), unavailable);
});
