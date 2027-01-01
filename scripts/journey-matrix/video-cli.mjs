import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, readFile, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { registry } from 'playwright-core/lib/server/registry/index';
import pngjs from 'pngjs';
import { cases } from './cases.mjs';
import { workspace } from './packages.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await workspace();
console.error('Private evidence:', cwd);
await writeFile(join(cwd, 'opencode'), '#!/bin/sh\n: > "$0.called"\nexit 1\n', { mode: 0o700 });
process.env.PATH = `${cwd}:${process.env.PATH}`;
const exec = promisify(execFile);
const run = async (...args) => (await exec(process.execPath, [cli, ...args], { cwd })).stdout;
const json = async path => JSON.parse(await readFile(join(cwd, path), 'utf8'));
const shell = cases.find(c => c.name === 'combined-shell-visible');
const html = shell.html.replace('</style>', `
  section {height:100vh;background:#264fa0}
  #terminal {background:#bc492c}
</style>`);
const chapters = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>body{margin:0}section{height:100vh;color:white;font:32px sans-serif}</style>
  <main><section style="background:#00aa77">Chapter 1</section><section style="background:#440088">Chapter 2</section>
  <section style="background:#0066ff">Chapter 3</section><section style="background:#ef6500">Chapter 4</section></main>`;
let visits = 0;
const server = createServer((req, res) => {
  if (!['/', '/chapters'].includes(req.url)) return res.writeHead(404).end();
  if (req.url === '/') visits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(req.url === '/' ? html : chapters);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const extract = (name, ...args) => exec(process.execPath, [cli, 'extract', url, '--out', name, '--settle-ms', '0',
  '--viewport', 'desktop=600x400', ...args], { cwd });

async function cost(name, expectedVisits, recordings) {
  const directory = join(cwd, name);
  let bytes = 0, videoBytes = 0, frameBytes = 0, videos = 0;
  for (const file of await readdir(directory)) {
    const { size } = await stat(join(directory, file));
    bytes += size;
    if (file.endsWith('.webm')) {
      videos++;
      videoBytes += size;
    }
    if (file.includes('-motion-frame-')) frameBytes += size;
  }
  console.log(name, { visits, bytes, videos, videoBytes, frameBytes });
  assert.equal(visits, expectedVisits, name);
  visits = 0;
  assert.equal(videos, recordings, name);
  assert.ok(bytes < 32 * 1024 ** 2 && videoBytes + frameBytes < 8 * 1024 ** 2, name);
  if (recordings) assert.ok(videoBytes && frameBytes, name);
  else if (name !== 'missing') assert.equal(frameBytes, 0, name);
}

async function checkPaint(page, path, fourSections) {
  await page.goto(pathToFileURL(path).href);
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
  const video = page.locator('video');
  await video.evaluate(v => { v.pause(); v.controls = false; });
  for (const opening of [true, false]) {
    await video.evaluate((v, first) => new Promise(resolve => {
      v.onseeked = resolve;
      v.currentTime = first ? 0 : v.duration - .05;
    }), opening);
    const { width, height, data } = pngjs.PNG.sync.read(await video.screenshot());
    const pixel = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    const redMinusBlue = data[pixel] - data[pixel + 2];
    const openingColor = fourSections ? data[pixel + 1] > 130 && data[pixel] < 60 : redMinusBlue < -60;
    assert.ok(opening ? openingColor : redMinusBlue > 60, `${path} opening=${opening}: ${redMinusBlue}`);
  }
}

async function inspect(name) {
  const fourSections = name === 'chapters';
  const { runs } = JSON.parse(gunzipSync(await readFile(join(cwd, name, 'evidence.json.gz'))));
  const { profiles } = JSON.parse(await run('coverage', name));
  const browser = await chromium.launch({ channel: 'chromium' });
  try {
    const page = await browser.newPage();
    for (const profile of ['desktop', 'mobile']) {
      const trace = runs[profile].orderedScroll;
      assert.equal(profiles[profile].motionVideo.status, 'measured');
      const viewport = runs[profile].viewport;
      const max = fourSections ? 3 * viewport[1] : viewport[1] + 48;
      assert.equal(trace.frames.at(-1).y, max);
      for (const sample of [...trace.frames, ...trace.motionVideo.telemetry]) {
        assert.deepEqual(sample.viewport, viewport);
        assert.equal(sample.max, max);
      }
      await checkPaint(page, join(cwd, name, trace.motionVideo.video), fourSections);
    }
    assert.equal(profiles.tablet.motionVideo.status, 'not-applicable');
    assert.equal(profiles.mobile.narrativeVideo.status, 'not-applicable');
    assert.equal(profiles.desktop.narrativeVideo.status, 'measured');
    const narrative = runs.desktop.narrativeVideo;
    assert.equal(narrative.samples[0].y, 0);
    assert.equal(narrative.samples.at(-1).y, fourSections ? 1440 : 448);
    await checkPaint(page, join(cwd, name, narrative.video), fourSections);
    console.log(name, narrative.coverage);
  } finally {
    await browser.close();
  }
}

try {
  await Promise.all([
    extract('reference', '--motion-video'),
    run('extract', `${url}chapters`, '--out', 'chapters', '--settle-ms', '100',
      '--viewport', 'desktop=720x480', '--motion-video'),
  ]);
  await cost('reference', 9, 3);
  await inspect('chapters');
  await inspect('reference');
  await extract('full');
  await cost('full', 16, 3);
  await inspect('full');
  for (const [name, flags, expectedVisits] of [
    ['limited', ['--no-motion-video'], 6],
    ['opt-out', ['--full', '--no-motion-video'], 8],
  ]) {
    await extract(name, ...flags);
    await cost(name, expectedVisits, 0);
    const { profiles } = JSON.parse(await run('coverage', name));
    for (const profile of [profiles.desktop, profiles.mobile]) {
      assert.equal(profile.orderedScroll.status, name === 'limited' ? 'not-applicable' : 'measured');
      assert.equal(profile.motionVideo.status, 'not-applicable');
      assert.equal(profile.narrativeVideo.status, 'not-applicable');
    }
  }
  const before = visits;
  await assert.rejects(extract('implicit', '--resume', 'reference'), { code: 1 });
  await assert.rejects(extract('implicit-full', '--resume', 'full', '--full-scroll'), { code: 1 });
  await assert.rejects(extract('expanded', '--resume', 'opt-out', '--full'), { code: 1 });
  await assert.rejects(run('compare', url, '--reference', 'reference', '--out', 'implicit-compare'), { code: 1 });
  await assert.rejects(run('compare', url, '--reference', 'full', '--no-motion-video', '--out', 'limited-compare'), { code: 1 });
  await assert.rejects(run('compare', url, '--reference', 'limited', '--wheel-reveal', '--out', 'expanded-wheel'),
    { code: 1, stderr: /Match --wheel-reveal/ });
  assert.equal(visits, before);
  for (const [reference, flags] of [['reference', ['--motion-video']], ['full', []]]) {
    const candidate = `${reference}-candidate`;
    await run('compare', url, '--reference', reference, ...flags, '--out', candidate);
    await cost(candidate, reference === 'full' ? 16 : 9, 3);
    await inspect(candidate);
    const comparison = await json(`${candidate}/comparison.json`);
    for (const profile of ['desktop', 'mobile']) {
      const timing = comparison.motionVideo[profile];
      assert.equal(timing.status, 'measured');
      assert.equal(timing.matches[0].progress, 0);
      assert.equal(timing.matches.at(-1).progress, 1);
    }
    assert.equal(comparison.narrativeVideo.status, 'measured');
    for (const side of ['reference', 'candidate'])
      assert.equal(comparison.narrativeVideo[side].windows.length, 13);
  }
  await run('analyze', 'reference', '--no-model', '--out', 'analysis');
  assert.equal((await json('analysis/narrative-windows.json')).status, 'sampled');
  const file = join(cwd, 'reference', 'desktop-narrative.webm');
  await rename(file, `${file}.missing`);
  await extract('retry', '--motion-video', '--resume', 'reference');
  await cost('retry', 5, 3);
  const { profiles } = await json('retry/manifest.json');
  assert.equal(profiles.desktop.provenance, 'captured');
  assert.equal(profiles.mobile.provenance, 'reused');

  const interrupted = extract('interrupted', '--motion-video');
  const stopAtTablet = () => { if (visits === 6) interrupted.child.kill('SIGKILL'); };
  server.on('request', stopAtTablet);
  await assert.rejects(interrupted, { signal: 'SIGKILL' });
  server.off('request', stopAtTablet);
  assert.equal((await json('interrupted/manifest.json')).state, 'capturing');
  visits = 0;
  await extract('resumed', '--motion-video', '--resume', 'interrupted');
  await cost('resumed', 4, 3);
  assert.equal((await json('resumed/manifest.json')).profiles.desktop.provenance, 'reused');
  await inspect('resumed');

  const browsers = join(cwd, 'without-encoder');
  const chromiumDir = registry.findExecutable('chromium').directory;
  await mkdir(browsers);
  await symlink(chromiumDir, join(browsers, basename(chromiumDir)), 'dir');
  await assert.rejects(exec(process.execPath, [cli, 'extract', url, '--out', 'missing',
    '--settle-ms', '0', '--viewport', 'desktop=600x400'],
    { cwd, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers } }), { code: 2 });
  await cost('missing', 16, 0);
  const missing = JSON.parse(await run('coverage', 'missing')).profiles;
  for (const phase of [missing.desktop.motionVideo, missing.mobile.motionVideo, missing.desktop.narrativeVideo]) {
    assert.equal(phase.status, 'unverified');
    assert.equal(phase.videoTiming.encoder, 'failed');
  }
} finally {
  server.close();
  await once(server, 'close');
}
await extract('offline', '--motion-video', '--resume', 'retry');
await cost('offline', 0, 3);
for (const profile of Object.values((await json('offline/manifest.json')).profiles))
  assert.equal(profile.provenance, 'reused');
await inspect('offline');
assert.ok(!(await readdir(cwd)).includes('opencode.called'), 'Unexpected model call');
