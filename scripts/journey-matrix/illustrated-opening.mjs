import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { workspace } from './packages.mjs';

const cli = resolve(process.argv[2], 'src/cli.mjs');
const root = await workspace();
console.log('Private evidence:', root);
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd: root })).stdout;
const profiles = { desktop: [1440, 900], tablet: [768, 1024], mobile: [390, 844] };
const mutations = {
  missing: 'path { fill: none; stroke: none }',
  reversed: 'h1 { z-index: 2 }',
  outline: 'path { fill: none }',
  switched: 'nav { flex-direction: row-reverse }',
};
let state = 'baseline';
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/fruit.svg') {
    res.setHeader('Content-Type', 'image/svg+xml');
    return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <style>${mutations[state] ?? ''}</style>
      <path fill="#e34224" stroke="#e34224" stroke-width="4"
        d="M200 110 Q360 30 365 210 Q345 410 200 350 Q55 410 35 210 Q40 30 200 110 M200 100 Q180 5 295 12 Q270 95 200 100"/>
    </svg>`);
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      body { background:#fff8dc; margin:0; font:20px Arial }
      nav { display:flex; justify-content:space-between; padding:3vw }
      a { color:black; width:100px; text-align:center }
      h1 { position:absolute; top:calc(51vh - min(25vw, 24vh) - 10vw); margin:0; width:100%; text-align:center; font:900 16vw/1 Arial; transform:translateZ(0) }
      img { position:absolute; top:27vh; left:25%; width:50%; height:48vh; object-fit:contain; z-index:1 }
      ${mutations[state] ?? ''}
    </style>
    <nav><a href="/">Orchard</a><a href="#menu">Menu</a></nav>
    <h1>Harvest</h1><img alt="Apple" src="/fruit.svg"><footer id="menu"></footer>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
try {
  const capture = name => run('extract', url, '--no-motion-video', '--settle-ms', '0', '--out', name);
  await capture('source');
  await capture('holdout');
  await writeFile(join(root, 'plan.json'), await run('visual-plan', 'source', '--holdout', 'holdout'));
  const originals = new Map();
  async function record(name) {
    for (const [profile, [width, height]] of Object.entries(profiles)) {
      const page = await browser.newPage({ viewport: { width, height }, isMobile: profile !== 'desktop' });
      await page.goto(url);
      const image = page.locator('img');
      const box = await image.boundingBox();
      const path = part => join(root, `${name}-${profile}-${part}.png`);
      const frame = PNG.sync.read(await page.screenshot({ path: path('full') })).data;
      for (const layer of ['img', 'h1']) {
        const style = await page.addStyleTag({ content: `${layer} { opacity:0 }` });
        await page.screenshot({ path: path(`without-${layer}`) });
        await style.evaluate(node => node.remove());
        assert.ok(frame.equals(PNG.sync.read(await page.screenshot()).data), `${name}/${profile}: ${layer} did not restore`);
      }
      if (name === 'baseline') originals.set(profile, { box, frame });
      const original = originals.get(profile);
      assert.deepEqual(box, original.box);
      assert.equal(frame.equals(original.frame), state === 'baseline', `${name}/${profile}`);
      await page.close();
    }
    if (['baseline', 'missing', 'restored-missing'].includes(name)) {
      await capture(name);
      const report = await run('visual-check', name, '--plan', 'plan.json');
      await writeFile(join(root, `${name}.json`), report);
      const rows = JSON.parse(report).checks.filter(row => row.property === 'visibleSubject');
      assert.deepEqual(rows.map(row => row.profile), Object.keys(profiles));
      for (const row of rows) {
        assert.equal(row.status, name === 'missing' ? 'failed' : 'passed', `${name}/${row.profile}: ${row.reason}`);
        if (name === 'missing') assert.equal(row.reason, 'Subject missing');
      }
    }
  }
  await record('baseline');
  for (const change of Object.keys(mutations)) {
    state = change;
    await record(change);
    state = 'baseline';
    await record(`restored-${change}`);
  }
} finally {
  await browser.close();
  server.close();
}
