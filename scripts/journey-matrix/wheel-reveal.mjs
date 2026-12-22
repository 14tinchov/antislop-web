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
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const read = path => readFile(join(cwd, path), 'utf8');
const write = (path, text) => writeFile(join(cwd, path), text);

function scene(mode) {
  if (mode === 'header') return `<!doctype html>
    <style>body{margin:0}header{height:20vh}section{height:80vh;background:#fcdca4}</style>
    <header></header><section>Opening</section>
    <script>addEventListener('wheel', () => {
      const panel = document.querySelector('section');
      panel.replaceWith(panel.cloneNode(true));
      document.querySelector('header').style.background = 'black';
    });</script>`;
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body{margin:0} section:not([hidden]){display:grid;height:100vh;place-items:center;font:48px sans-serif}
    #private-opening{background:#fcdca4}#private-next{background:#a0d0fc}</style>
    ${mode === 'covered' ? '<style>section:not([hidden]){height:75vh}header{height:25vh}</style><header></header>' : ''}
    <main><section id="private-opening">Opening</section><section hidden id="private-next">Destination</section></main>
    <script>
      const [opening, next] = document.querySelectorAll('section');
      function reveal() {
        opening.hidden = true;
        next.hidden = false;
        ${mode === 'covered' ? `const overlay = document.createElement('style');
          overlay.textContent = 'body::after{content:"";position:fixed;inset:25vh 0 0;background:linear-gradient(black,black);pointer-events:none}';
          document.body.append(overlay);` : ''}
      }
      ${mode === 'transient' ? `setTimeout(reveal, 2400);
        setTimeout(() => { opening.hidden = false; next.hidden = true; }, 3410);`
        : mode === 'timer' ? 'setTimeout(reveal, 2400);'
        : `setTimeout(() => addEventListener('wheel', reveal), ${mode === 'late' ? 16000 : 1500});`}
    </script>`;
}

const server = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/html' }).end(scene('wheel'));
});

async function inspect(name) {
  const bytes = await readFile(join(cwd, name, 'evidence.json.gz'));
  const { wheelReveal } = JSON.parse(gunzipSync(bytes)).runs.desktop;
  const { cost, trials } = wheelReveal;
  assert.deepEqual([cost.contexts, cost.forward, cost.reverse], [3, 3, 0]);
  assert.ok(cost.elapsedMs <= 15000);
  assert.equal(trials.length, name === 'covered' ? 1 : 3);
  for (const trial of trials) assert.equal(trial.before.y + trial.after.y, 0);
  const { profiles } = JSON.parse(await run('coverage', name));
  const result = profiles.desktop.wheelReveal;
  assert.equal(profiles.desktop.orderedScroll.status, 'not-applicable');
  assert.equal(result.documentTravelPx, name === 'covered' ? null : 0);
  console.log(name, result.status, result.trigger, result.response, cost);
  return { result, trials };
}

console.error('Private evidence:', cwd);
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;
  const compare = (input, name) => run('compare', input, '--reference', 'reference', '--wheel-reveal', '--out', name);
  await run('extract', url, '--wheel-reveal', '--settle-ms', '0', '--viewport', 'desktop=600x400', '--out', 'reference');
  const reference = await inspect('reference');
  assert.equal(reference.result.status, 'measured');
  await compare(url, 'holdout');
  assert.equal((await inspect('holdout')).result.status, 'measured');
  await write('plan.json', await run('visual-plan', 'reference', '--holdout', 'holdout'));
  await run('export-spec', 'reference', '--out', 'spec');
  await write('brief.txt', 'Make a two-panel introduction for a local museum.');
  await run('reuse', 'spec/portable-spec.json', '--brief', 'brief.txt', '--out', 'build');
  const prompt = await read('build/prompt.md');
  assert.match(prompt, /downward wheel gesture/);
  assert.doesNotMatch(prompt, /private-opening|private-next|localhost|127\.0\.0\.1|\.png|captureId|changedFraction|timeOrigin/);
  const destination = reference.trials[1].after.paint;
  assert.notEqual(reference.trials[0].after.paint, destination);
  const variants = [
    { name: 'wheel', trigger: 'passed', response: 'passed' },
    { name: 'timer', trigger: 'failed', response: 'passed' },
    { name: 'transient', trigger: 'failed', response: 'passed' },
    { name: 'late', trigger: 'unverified', response: 'unverified' },
    { name: 'header', trigger: 'unverified', response: 'unverified' },
    { name: 'covered', trigger: 'unverified', response: 'unverified' },
  ];
  await runPairs(variants, async ({ name, trigger, response }) => {
    await write(`${name}.html`, scene(name));
    await compare(`${name}.html`, name);
    const { result, trials } = await inspect(name);
    assert.notEqual(name, 'timer', 'DEV-02 deliberate failure');
    assert.equal(result.status, name === 'wheel' ? 'measured' : 'unverified');
    if (response === 'passed') for (const trial of trials.slice(1)) assert.equal(trial.after.paint, destination);
    if (name === 'header') for (const { before, after } of trials.slice(1)) {
      assert.notEqual(before.paint, after.paint);
      assert.notEqual(before.panel, after.panel);
      assert.equal(after.changedFraction, 0);
    }
    if (trigger === 'failed') assert.equal(trials[0].after.paint, destination);
    const report = JSON.parse(await run('visual-check', name, '--plan', 'plan.json'));
    const checks = report.journeys.filter(row => row.phase === 'wheelReveal');
    assert.deepEqual(Object.fromEntries(checks.map(row => [row.property, row.status])),
      { trigger, response, documentTravelPx: name === 'covered' ? 'unverified' : 'passed' });
    if (name !== 'wheel') {
      await run('export-spec', name, '--out', `spec-${name}`);
      assert.doesNotMatch(await read(`spec-${name}/portable-spec.json`), /wheelReveal/);
    }
  });
} finally {
  server.close();
}
