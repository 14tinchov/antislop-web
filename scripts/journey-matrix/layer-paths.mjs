import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { workspace } from './packages.mjs';
import { runPairs } from './run-pairs.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await workspace();
console.error('Private evidence:', cwd);
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const read = path => readFile(join(cwd, path));
const write = (path, text) => writeFile(join(cwd, path), text);
const profiles = ['desktop', 'mobile'];
const artwork = encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" fill="coral"/><circle cx="50" cy="50" r="26" fill="gold"/></svg>`);
const server = createServer((req, res) => {
  if (!['/', '/opposite'].includes(req.url)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(`<!doctype html>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      body{margin:0}main{height:200vh;display:flex;flex-direction:column}footer{margin-top:auto}
      @media(pointer:coarse){
        html{scroll-snap-type:y mandatory}
        i{height:12.5vh;scroll-snap-align:start;scroll-snap-stop:always}
      }
      div{position:fixed;inset:10vh 11vw;background:#184969}
      div+div{inset:30vh 30vw;overflow:hidden;background:none}
      img{position:absolute;inset:-10%;width:120%;height:120%;object-fit:cover}
    </style>
    <main>${'<i></i>'.repeat(9)}<div></div><div><img src="data:image/svg+xml,${artwork}"></div>
      <footer>Private endpoint</footer></main>
    <script>
      const background = document.querySelector('div'), image = document.querySelector('img');
      function update() {
        const p = scrollY / (document.scrollingElement.scrollHeight - innerHeight);
        const t = Math.max(0, p - .15);
        background.style.transform = 'translateX(' + ${req.url === '/' ? 15 : -15} * Math.min(p, 2 * (1 - p)) + 'vw)';
        image.style.transform = 'translateX(' + -7 * t + 'vw) scale(' + (1 + .4 * t) + ')';
      }
      update();
      addEventListener('scroll', update);
    </script>`);
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const compare = name => run('compare', name === 'opposite' ? `${url}opposite` : url,
  '--reference', 'reference', '--full-scroll', '--out', name);
try {
  await run('extract', url, '--full-scroll', '--viewport', 'desktop=600x400', '--settle-ms', '0', '--out', 'reference');
  await compare('holdout');
  await write('plan.json', await run('visual-plan', 'reference', '--holdout', 'holdout'));
  await runPairs(['equivalent', 'opposite'], async name => {
    await compare(name);
    await write(`${name}.json`, await run('visual-check', name, '--plan', 'plan.json'));
  });
} finally {
  server.close();
}

await run('export-spec', 'reference', '--out', 'design');
await write('brief.txt', 'Introduce a local museum.');
await run('reuse', 'design/portable-spec.json', '--brief', 'brief.txt', '--out', 'build');
const spec = JSON.parse(await read('design/portable-spec.json'));
const prompt = String(await read('build/prompt.md'));
const reused = JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]);
assert.doesNotMatch(prompt, /Private endpoint|127\.0\.0\.1|data:image|captureId/);

const endpoints = {};
for (const name of ['reference', 'holdout', 'equivalent', 'opposite']) {
  const { runs } = JSON.parse(gunzipSync(await read(`${name}/evidence.json.gz`)));
  for (const profile of profiles) {
    const { frames, status } = runs[profile].orderedScroll;
    assert.equal(status, 'captured', `${name} ${profile} traversal`);
    assert.ok(frames.some(frame => frame.phase === 'return'), `${name} ${profile} missing return`);
    for (const frame of [frames[0], frames.at(-1)]) {
      const key = `${profile} ${frame.phase}`;
      const image = await read(`${name}/${frame.image}`);
      if (name === 'reference') endpoints[key] = image;
      else assert.ok(image.equals(endpoints[key]), `${name} ${key} differs`);
    }
  }
}

for (const [name, expected] of [['equivalent', 'passed'], ['opposite', 'failed']]) {
  const { journeys } = JSON.parse(await read(`${name}.json`));
  for (const profile of profiles) {
    const rows = journeys.filter(row => row.profile === profile && row.property?.startsWith('layerPaths'));
    const failures = rows.filter(row => row.status === 'failed');
    console.log(name, profile, rows.length, 'checks,', failures.length, 'failures');
    for (const role of ['foreground', 'crop', 'background']) {
      const track = rows.filter(row => row.role === role);
      for (const phase of ['forward', 'hold', 'reverse', 'return']) {
        assert.ok(track.some(row => row.property.includes(`.${phase}.`)), `${profile} ${role} ${phase}`);
      }
      if (role === 'background' && expected === 'failed') {
        assert.ok(track.some(row => row.property.endsWith('.forward.dx') && row.status === 'failed'));
      } else {
        assert.deepEqual(track.filter(row => row.status !== 'passed'), []);
      }
    }
  }
}
for (const profile of profiles) {
  const { layerPaths } = spec.profiles[profile];
  assert.ok(layerPaths && Object.keys(layerPaths).length, `${profile} missing layer paths`);
  assert.deepEqual(reused.profiles[profile].layerPaths, layerPaths);
}
