import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import pngjs from 'pngjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const run = promisify(execFile);
const interrupt = `data:text/javascript,${encodeURIComponent(`
  import fs from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  const write = fs.writeFile;
  fs.writeFile = (path, ...args) => {
    if (String(path).endsWith('/style.json')) process.exit(73);
    return write(path, ...args);
  };
  syncBuiltinESMExports();
`)}`;

async function hashes(directory) {
  const result = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    result[path] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return result;
}

async function checkOutput(directory, mobile = [390, 844]) {
  const json = async name => JSON.parse(await readFile(join(directory, name), 'utf8'));
  assert.equal((await json('manifest.json')).version, 1);
  const evidence = JSON.parse(gunzipSync(await readFile(join(directory, 'evidence.json.gz'))));
  assert.equal(evidence.settings.firstViewWaitMs, 300);
  const style = await json('style.json');
  const brief = await json('brief.json');
  const prompt = await readFile(join(directory, 'prompt.md'), 'utf8');
  assert.deepEqual(JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]), brief);
  for (const [name, viewport] of Object.entries({ desktop: [1440, 900], tablet: [768, 1024], mobile })) {
    const profile = evidence.runs[name];
    assert.equal(profile.status, 'captured', name);
    assert.deepEqual(profile.viewport, viewport);
    assert.ok(style.profiles[name] && brief.profiles[name], name);
    const image = pngjs.PNG.sync.read(await readFile(join(directory, profile.checkpoints[0].screenshot)));
    assert.deepEqual([image.width, image.height], viewport);
  }
}

test('extract resumes interrupted captures into a new directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const html = await readFile(new URL('../examples/synthetic.html', import.meta.url), 'utf8');
  const visits = new Set();
  let failTouchProbe = false;
  const server = createServer((req, res) => {
    if (failTouchProbe && req.url === '/' && visits.has(400)) return res.writeHead(503).end();
    if (req.url.startsWith('/visit/')) {
      const width = Number(req.url.slice('/visit/'.length));
      visits.add(width);
      return res.writeHead(204).end();
    }
    if (req.url === '/favicon.ico') return res.writeHead(204).end();
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html.replace('</html>', `<script>fetch('/visit/' + innerWidth)</script></html>`));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  const source = join(root, 'interrupted');
  const resumed = join(root, 'resumed');
  const env = { ...process.env, STYLE_CHROME: '0' };
  const offline = { ...env, PLAYWRIGHT_BROWSERS_PATH: join(root, 'no-browser') };
  await assert.rejects(run(process.execPath, [
    '--import', interrupt, cli, 'extract', url, '--settle-ms', '300', '--out', source,
  ], { env }), { code: 73 });
  assert.deepEqual(visits, new Set([390, 768, 1440]));
  const before = await hashes(source);
  assert.ok(!before[join(source, 'style.json')]);

  async function resume(out, { from = source, target = url, args = [], browser = true } = {}) {
    visits.clear();
    await run(process.execPath, [cli, 'extract', target, '--resume', from, '--out', out, ...args],
      { env: browser ? env : offline });
  }

  await resume(resumed, { browser: false });
  assert.equal(visits.size, 0);
  assert.deepEqual(await hashes(source), before);
  assert.equal(JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')).version, 1);
  await checkOutput(resumed);

  await t.test('a damaged prompt needs no browser and the old attempt stays intact', async () => {
    const prompt = join(resumed, 'prompt.md');
    const expected = await readFile(prompt, 'utf8');
    await writeFile(prompt, 'damaged');
    const out = join(root, 'regenerated');
    await resume(out, { from: resumed, browser: false });
    assert.equal(await readFile(join(out, 'prompt.md'), 'utf8'), expected);
    assert.equal(await readFile(prompt, 'utf8'), 'damaged');
  });

  await t.test('a directory alias cannot put new output inside the original attempt', async () => {
    const alias = join(root, 'alias');
    await symlink(source, alias, 'dir');
    await assert.rejects(resume(join(alias, 'new', 'attempt')), { code: 1 });
    assert.ok(!(await readdir(source)).includes('new'));
  });

  await t.test('rejects a different target or expanded capture before navigating', async () => {
    await assert.rejects(resume(join(root, 'other'), { target: `${url}other` }), { code: 1 });
    assert.equal(visits.size, 0);
    await assert.rejects(resume(join(root, 'expanded'), { args: ['--full-scroll'] }), { code: 1 });
    assert.equal(visits.size, 0);
  });

  await t.test('a viewport override recaptures only mobile', async () => {
    const out = join(root, 'resized');
    await resume(out, { args: ['--viewport', 'mobile=400x860'] });
    assert.deepEqual([...visits], [400]);
    await checkOutput(out, [400, 860]);
    const next = join(root, 'same-size');
    await resume(next, { from: out, browser: false });
    await checkOutput(next, [400, 860]);
  });

  await t.test('compare matches the resized reference and reports missing gesture frames', async () => {
    const out = join(root, 'comparison');
    visits.clear();
    failTouchProbe = true;
    try {
      await assert.rejects(run(process.execPath, [cli, 'compare', url, '--reference', join(root, 'resized'),
        '--out', out, '--gesture-frames'], { env }), { code: 2, stderr: /mobile: .*gesture/i });
    } finally {
      failTouchProbe = false;
    }
    const { runs } = JSON.parse(gunzipSync(await readFile(join(out, 'evidence.json.gz'))));
    assert.deepEqual(runs.mobile.viewport, [400, 860]);
    assert.equal(runs.mobile.status, 'captured');
    assert.equal(runs.mobile.touch.status, 'unavailable');
  });

  await t.test('a corrupt screenshot recaptures only its profile without repairing the source', async () => {
    await writeFile(join(resumed, 'mobile-initial.png'), 'corrupt');
    const damaged = await hashes(resumed);
    const out = join(root, 'recovered');
    await resume(out, { from: resumed });
    assert.deepEqual([...visits], [390]);
    assert.deepEqual(await hashes(resumed), damaged);
    await checkOutput(out);
  });
  assert.deepEqual(await hashes(source), before);
});
