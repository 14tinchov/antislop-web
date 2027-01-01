import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { workspace } from './packages.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await workspace();
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const read = path => readFile(join(cwd, path), 'utf8');
const write = (path, text) => writeFile(join(cwd, path), text);

function scene(reversed = false) {
  const [text, visual] = reversed ? [700, 350] : [350, 700];
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      body{margin:0;padding:24px;background:white}
      h1,div{height:280px;background:#112233}
      h1{margin:0 0 24px;color:white;text-align:center;font:48px/280px sans-serif}
      div{background:#2040a0}
      @media(max-width:480px){
        @keyframes show{from{opacity:0}to{opacity:1}}
        h1{animation:show 600ms linear ${text}ms both}
        div{animation:show 600ms linear ${visual}ms both}
      }
    </style><h1>Private title</h1><div></div>`;
}

let visits = 0;
const server = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end();
  visits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(scene());
});

async function inspect(name) {
  const { profiles } = JSON.parse(await run('coverage', name));
  assert.equal(profiles.desktop.heroMotion.status, 'measured');
  assert.equal(profiles.mobile.heroMotion.status, name === 'default' ? 'not-applicable' : 'measured');
  for (const profile of Object.values(profiles)) {
    for (const phase of ['orderedScroll', 'motionVideo', 'narrativeVideo'])
      assert.equal(profile[phase].status, 'not-applicable');
  }
  const { runs } = JSON.parse(gunzipSync(await readFile(join(cwd, name, 'evidence.json.gz'))));
  assert.deepEqual(runs.mobile.viewport, [390, 844]);
  const trace = runs.mobile.heroVisual;
  if (name === 'default') return assert.equal(trace, undefined);
  assert.ok(trace.frames.every(f => f.phase === 'entry' && f.before.y === 0 && f.after.y === 0));
  return readFile(join(cwd, name, trace.frames.at(-1).screenshot));
}

console.error('Private evidence:', cwd);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const extract = (name, ...args) => run('extract', url, '--no-motion-video', '--settle-ms', '0', '--out', name, ...args);
const compare = (input, name) => run('compare', input, '--no-motion-video', '--reference', 'reference', '--mobile-opening', '--out', name);
try {
  await extract('default');
  const baseline = visits;
  await inspect('default');
  await extract('reference', '--mobile-opening');
  assert.equal(visits - baseline, baseline + 1);
  console.log('HTML visits, default and mobile opening:', baseline, visits - baseline);
  await compare(url, 'holdout');
} finally {
  server.close();
  await once(server, 'close');
}

const final = await inspect('reference');
assert.deepEqual(await readFile(join(cwd, 'reference/desktop-initial.png')), await readFile(join(cwd, 'default/desktop-initial.png')));
assert.deepEqual(await inspect('holdout'), final);
await write('plan.json', await run('visual-plan', 'reference', '--holdout', 'holdout'));
await run('export-spec', 'reference', '--out', 'spec');
const { profiles } = JSON.parse(await read('spec/portable-spec.json'));
assert.equal(profiles.desktop.channels, undefined);
assert.equal(profiles.mobile.scroll, undefined);
const { channels } = profiles.mobile;
assert.deepEqual(channels.map(c => [c.role, c.state, c.property, c.coverage]),
  [['text', 'entry', 'opacity', 'sampled'], ['visual', 'entry', 'opacity', 'sampled']]);
assert.ok(channels[0].onsetMs[1] < channels[1].onsetMs[0] && channels[1].staggerMs[0] > 0);
assert.ok(channels.every(c => c.durationMs[1] >= c.durationMs[0] && c.durationMs[0] > 0));
await write('brief.txt', 'Introduce a local museum.');
await run('reuse', 'spec/portable-spec.json', '--brief', 'brief.txt', '--out', 'build');
const prompt = await read('build/prompt.md');
assert.deepEqual(JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]).profiles.mobile.channels, channels);
assert.doesNotMatch(prompt, /Private title|127\.0\.0\.1|\.png|captureId|timeOrigin/);

await assert.rejects(extract('denied', '--resume', 'default', '--mobile-opening'),
  { code: 1, stderr: /cannot expand capture permissions/ });
await extract('resumed', '--resume', 'reference', '--mobile-opening');
assert.equal(JSON.parse(await read('resumed/manifest.json')).profiles.mobile.provenance, 'reused');
assert.deepEqual(await inspect('resumed'), final);

for (const [name, expected] of [['equivalent', 'passed'], ['reversed', 'failed']]) {
  await write(`${name}.html`, scene(name === 'reversed'));
  await compare(`${name}.html`, name);
  assert.deepEqual(await inspect(name), final);
  const { journeys } = JSON.parse(await run('visual-check', name, '--plan', 'plan.json'));
  const order = journeys.filter(row => row.profile === 'mobile' && row.phase === 'entry' && row.property === 'order');
  assert.deepEqual(order.map(row => row.status), [expected]);
  console.log(name, 'mobile opening order:', expected);
}

const damaged = JSON.parse(gunzipSync(await readFile(join(cwd, 'equivalent/evidence.json.gz'))));
const { status, dom: { opening } } = damaged.runs.mobile.heroVisual;
damaged.runs.mobile.heroVisual = { status, dom: { opening } };
await mkdir(join(cwd, 'dom-only'));
await write('dom-only/evidence.json.gz', gzipSync(JSON.stringify(damaged)));
const coverage = JSON.parse(await run('coverage', 'dom-only'));
assert.equal(coverage.profiles.mobile.heroMotion.status, 'unverified');
const report = JSON.parse(await run('visual-check', 'dom-only', '--plan', 'plan.json'));
const entry = report.journeys.filter(row => row.profile === 'mobile' && row.phase === 'entry');
assert.deepEqual(entry.map(row => row.status), ['unverified']);
await run('export-spec', 'dom-only', '--out', 'incomplete');
assert.equal(JSON.parse(await read('incomplete/portable-spec.json')).profiles.mobile.channels, undefined);
