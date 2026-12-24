import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';

const cli = resolve(process.argv[2], 'src/cli.mjs');
const require = createRequire(cli);
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const cwd = await mkdtemp(join(tmpdir(), 'material-'));
console.log(cwd);
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const save = (file, data) => writeFile(join(cwd, file), data);
const read = file => readFile(join(cwd, file), 'utf8');
const pixels = async file => PNG.sync.read(await readFile(join(cwd, file))).data;
const opening = async (name, profile) => JSON.parse(await read(`${name}/brief.json`)).profiles[profile].visual.initial;
const profiles = { desktop: [1440, 900], tablet: [768, 1024], mobile: [390, 844] };
const html = await readFile(new URL('material.html', import.meta.url));
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type':'text/html' }).end(html);
});
const browser = await chromium.launch({ channel: process.env.STYLE_CHROME === '1' ? 'chrome' : 'chromium' });
const baseline = {};
const summary = {};
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await save('brief.txt', 'Keep the same subject, pose, lighting and framing. Preserve all visible surface details.');
  for (const variant of ['reference', 'same', 'unavailable', 'gray', 'matte', 'flat']) {
    const url = `http://127.0.0.1:${server.address().port}/${variant}`;
    summary[variant] = {};
    for (const [profile, [width, height]] of Object.entries(profiles)) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      await page.goto(url);
      const renderer = await page.title();
      if (variant === 'unavailable') {
        assert.equal(renderer, 'unverified');
        assert.equal(await page.locator('canvas').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(128, 128, 128)');
      } else {
        assert.ok(renderer && renderer !== 'unverified', 'WebGL unavailable. Material fidelity is inconclusive.');
      }
      const shot = async state => {
        assert.equal(await page.evaluate(() => scrollY), 0);
        return PNG.sync.read(await page.screenshot({ path: join(cwd, `${variant}-${profile}-${state}.png`) })).data;
      };
      const first = await shot('initial');
      assert.ok(first.equals(await shot('hold')));
      await page.mouse.move(width / 2, height / 2);
      const moved = !first.equals(await shot('pointer'));
      assert.equal(moved, !['matte', 'unavailable'].includes(variant));
      await page.mouse.move(0, 0);
      assert.ok(first.equals(await shot('return')));
      await page.close();
      if (variant === 'reference') baseline[profile] = first;
      let changed = 0;
      for (let i = 0; i < first.length; i += 4) {
        if (first.readUInt32LE(i) !== baseline[profile].readUInt32LE(i)) changed++;
      }
      assert.equal(changed > 0, !['reference', 'same'].includes(variant));
      if (variant === 'gray') {
        const center = 4 * (Math.floor(height / 2) * width + Math.floor(width / 2));
        assert.equal(new Set(first.subarray(center, center + 3)).size, 1);
      }
      summary[variant][profile] = { renderer, changedPixels: changed, pointerChanged: moved };
    }
    await run('extract', url, '--out', variant, '--settle-ms', '400');
    for (const profile of Object.keys(profiles)) {
      assert.ok((await pixels(`${variant}/${profile}-initial.png`)).equals(await pixels(`${variant}-${profile}-initial.png`)),
        `${profile} ${variant} capture differs from painted input`);
    }
    await run('analyze', variant, '--no-model', '--out', `${variant}-analysis`);
    await run('export-spec', variant, '--out', `${variant}-spec`);
    await run('reuse', `${variant}-spec/portable-spec.json`, '--brief', 'brief.txt', '--out', `${variant}-handoff`);
    if (variant === 'reference') {
      await save('plan.json', await run('visual-plan', variant));
      continue;
    }
    const report = await run('visual-check', variant, '--plan', 'plan.json');
    await save(`${variant}.json`, report);
    const { checks } = JSON.parse(report);
    for (const profile of Object.keys(profiles)) {
      const rows = checks.filter(row => row.profile === profile);
      assert.ok(rows.length);
      const subject = rows.find(row => row.role === 'dominantMediaBox' && row.property === 'subjectPresence');
      if (['same', 'unavailable', 'gray'].includes(variant)) {
        for (const property of ['centerX', 'widthPct', 'topPct', 'heightPct']) {
          assert.equal(rows.find(row => row.role === 'dominantMediaBox' && row.property === property)?.status, 'passed');
        }
        assert.equal(subject?.status, variant === 'unavailable' ? 'failed' : 'passed', `${variant} ${profile} subject`);
      }
      if (variant === 'same') assert.ok(rows.every(row => row.status === 'passed'));
      Object.assign(summary[variant][profile], {
        subject: subject?.status,
        sameOpeningSummary: isDeepStrictEqual(await opening('reference', profile), await opening(variant, profile)),
        passed: rows.filter(row => row.status === 'passed').length,
        exceptions: rows.filter(row => row.status !== 'passed'),
      });
    }
    for (const file of ['spec/portable-spec.json', 'handoff/prompt.md']) {
      summary[variant][file] = await read(`reference-${file}`) === await read(`${variant}-${file}`) ? 'same' : 'different';
    }
    console.log(variant, summary[variant]);
  }
  await save('summary.json', JSON.stringify(summary, null, 2));
} finally {
  server.close();
  await browser.close();
}
