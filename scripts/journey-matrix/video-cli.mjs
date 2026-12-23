import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile, rename } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import pngjs from 'pngjs';
import { cases } from './cases.mjs';
import { workspace } from './packages.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await workspace();
console.error('Private evidence:', cwd);
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const json = async path => JSON.parse(await readFile(join(cwd, path), 'utf8'));
const shell = cases.find(c => c.name === 'combined-shell-visible');
const html = shell.html.replace('</style>', `
  section {height:100vh;background:#264fa0}
  #terminal {background:#bc492c}
</style>`);
let visits = 0;
const server = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end();
  visits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(html);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const extract = (name, ...args) => run('extract', url, '--out', name, '--settle-ms', '0',
  '--viewport', 'desktop=600x400', ...args);

async function checkPaint(page, path) {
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
    assert.ok(opening ? redMinusBlue < -60 : redMinusBlue > 60, `${path} opening=${opening}: ${redMinusBlue}`);
  }
}

async function inspect(name) {
  const { runs } = JSON.parse(gunzipSync(await readFile(join(cwd, name, 'evidence.json.gz'))));
  const { profiles } = JSON.parse(await run('coverage', name));
  const browser = await chromium.launch({ channel: 'chromium' });
  try {
    const page = await browser.newPage();
    for (const profile of ['desktop', 'mobile']) {
      const trace = runs[profile].orderedScroll;
      assert.equal(profiles[profile].motionVideo.status, 'measured');
      assert.equal(trace.frames.at(-1).y, runs[profile].viewport[1] + 48);
      await checkPaint(page, join(cwd, name, trace.motionVideo.video));
    }
    assert.equal(profiles.tablet.motionVideo.status, 'not-applicable');
    assert.equal(profiles.mobile.narrativeVideo.status, 'not-applicable');
    assert.equal(profiles.desktop.narrativeVideo.status, 'measured');
    const narrative = runs.desktop.narrativeVideo;
    assert.equal(narrative.samples[0].y, 0);
    assert.equal(narrative.samples.at(-1).y, 448);
    await checkPaint(page, join(cwd, name, narrative.video));
    console.log(name, narrative.coverage);
  } finally {
    await browser.close();
  }
}

try {
  await extract('reference', '--motion-video');
  await inspect('reference');
  const before = visits;
  await assert.rejects(extract('implicit', '--resume', 'reference'), { code: 1 });
  await assert.rejects(run('compare', url, '--reference', 'reference', '--out', 'implicit-compare'), { code: 1 });
  assert.equal(visits, before);
  await run('compare', url, '--reference', 'reference', '--motion-video', '--out', 'candidate');
  await inspect('candidate');
  const comparison = await json('candidate/comparison.json');
  for (const profile of ['desktop', 'mobile']) {
    const timing = comparison.motionVideo[profile];
    assert.equal(timing.status, 'measured');
    assert.equal(timing.matches[0].progress, 0);
    assert.equal(timing.matches.at(-1).progress, 1);
  }
  assert.equal(comparison.narrativeVideo.status, 'measured');
  for (const side of ['reference', 'candidate'])
    assert.equal(comparison.narrativeVideo[side].windows.length, 13);
  await run('analyze', 'reference', '--no-model', '--out', 'analysis');
  assert.equal((await json('analysis/narrative-windows.json')).status, 'sampled');
  const file = join(cwd, 'reference', 'desktop-narrative.webm');
  await rename(file, `${file}.missing`);
  await extract('retry', '--motion-video', '--resume', 'reference');
  const { profiles } = await json('retry/manifest.json');
  assert.equal(profiles.desktop.provenance, 'captured');
  assert.equal(profiles.mobile.provenance, 'reused');
} finally {
  server.close();
  await once(server, 'close');
}
await extract('offline', '--motion-video', '--resume', 'retry');
for (const profile of Object.values((await json('offline/manifest.json')).profiles))
  assert.equal(profile.provenance, 'reused');
await inspect('offline');
