import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { workspace } from './packages.mjs';
import { runPairs } from './run-pairs.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await workspace();
console.error('Private evidence:', cwd);
const read = path => readFile(join(cwd, path), 'utf8');
const json = async path => JSON.parse(await read(path));
const write = (path, text) => writeFile(join(cwd, path), text);
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const profiles = ['desktop', 'mobile'];
let visits = 0;
const server = createServer((req, res) => {
  if (!['/', '/short'].includes(req.url)) return res.writeHead(404).end();
  visits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(`<!doctype html>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body,h1{margin:0}section{height:100vh;background:#eee}
    h1{position:fixed;left:5%;top:10%;font:32px sans-serif}
    footer{height:${req.url === '/short' ? '40px' : '100vh'};background:#789}</style>
    <main><section><h1>Private headline</h1></section><footer>Private endpoint</footer></main>
    <script>addEventListener('scroll',()=>document.querySelector('h1').style.transform =
      'translateX(' + scrollY * .2 + 'px)')</script>`);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const extract = (name, target, ...args) => run('extract', target, '--out', name, '--settle-ms', '0',
  '--viewport', 'desktop=600x400', ...args);

async function inspect(name) {
  const { runs } = JSON.parse(gunzipSync(await readFile(join(cwd, name, 'evidence.json.gz'))));
  const coverage = JSON.parse(await run('coverage', name));
  for (const [profile, phases] of Object.entries(coverage.profiles)) {
    const ordered = name !== 'core' && profiles.includes(profile);
    assert.equal(phases.motionVideo.status, 'not-applicable');
    assert.equal(phases.narrativeVideo.status, 'not-applicable');
    assert.equal(phases.orderedScroll.status, ordered ? 'measured' : 'not-applicable', `${name} ${profile}`);
    const trace = runs[profile].orderedScroll;
    if (!ordered) {
      assert.equal(trace, undefined);
      continue;
    }
    const end = trace.frames.at(-1);
    assert.equal(end.y, name === 'short' ? 40 : runs[profile].viewport[1]);
    assert.equal(end.root, 'document');
    console.log(name, profile, trace.inputMethod, end.y, phases.orderedScroll.status);
  }
}

async function checkReplay() {
  const manifest = await json('reference/manifest.json');
  const file = 'desktop-run.json';
  const snapshot = await json(`reference/${file}`);
  const trace = snapshot.run.orderedScroll;
  const reverse = trace.frames.findIndex(frame => frame.phase === 'reverse');
  assert.ok(reverse > 0);
  const command = trace.frames.slice(0, reverse + 1).filter(frame => frame.input).length;
  const saved = gunzipSync(await readFile(join(cwd, 'reference/evidence.json.gz')));
  for (const [name, change] of [
    ['false-reverse', t => t.ownership.inputs[command - 1].before = t.ownership.observations[0]],
    ['false-forward', t => t.ownership.inputs[command + 1].before = t.ownership.observations[0]],
    ['early-reverse', t => t.frames[reverse].clock = t.frames[0].clock],
    ['short-hold', t => t.frames[reverse - 1].clock = t.frames[reverse - 2].afterClock + 1],
    ['short-return', t => t.frames[reverse + 1].clock = t.frames[reverse].afterClock + 1],
    ['lost-terminal', t => t.frames.at(-1).afterY = 0],
    ['duplicate-end', t => {
      Object.assign(t.frames.at(-2), { phase: 'end', input: 0 });
      t.ownership.inputs.pop();
    }],
  ]) {
    const evidence = JSON.parse(saved);
    change(evidence.runs.desktop.orderedScroll);
    await mkdir(join(cwd, name));
    await write(`${name}/evidence.json.gz`, gzipSync(JSON.stringify(evidence)));
    await assert.rejects(run('export-spec', name, '--out', 'invalid-design'),
      { code: 1, stderr: /Unverified ordered scroll for desktop/ });
  }
  trace.frames[reverse + 1].input = 0;
  trace.ownership.inputs.splice(command, 1);
  const bytes = JSON.stringify(snapshot);
  await write(`reference/${file}`, bytes);
  assert.equal(manifest.profiles.desktop.eligible, true);
  manifest.profiles.desktop.artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
  await write('reference/manifest.json', JSON.stringify(manifest));
}

async function provenance(name, desktop) {
  const manifest = await json(`${name}/manifest.json`);
  const actual = Object.fromEntries(Object.entries(manifest.profiles).map(([key, row]) => [key, row.provenance]));
  assert.deepEqual(actual, { desktop, mobile: 'reused', tablet: 'reused' });
  console.log(name, actual);
}

try {
  await extract('core', url, '--no-motion-video');
  assert.equal(visits, 6, 'Default capture must keep the core visit count');
  console.log('Core HTML visits:', visits);
  await inspect('core');
  await extract('short', `${url}short`, '--full-scroll');
  await inspect('short');
  await run('export-spec', 'short', '--out', 'short-design');
  const short = await json('short-design/portable-spec.json');
  for (const name of profiles) assert.equal(short.profiles[name].scroll, undefined);
  await extract('reference', url, '--full-scroll');
  await inspect('reference');
  await runPairs(['holdout', 'candidate'], async name => {
    await run('compare', url, '--reference', 'reference', '--full-scroll', '--out', name);
    await inspect(name);
  });
  await assert.rejects(run('visual-plan', 'reference', '--holdout', 'reference'), { code: 1 });
  await write('plan.json', await run('visual-plan', 'reference', '--holdout', 'holdout'));
  const check = async name => JSON.parse(await run('visual-check', name, '--plan', 'plan.json')).journeys;
  const equivalent = await check('candidate');
  const reused = await check('holdout');
  const legacy = await json('plan.json');
  const mobilePlan = legacy.journeys.profiles.mobile;
  delete mobilePlan.scroll.travel;
  mobilePlan.scrollReceipt = createHash('sha256').update(JSON.stringify([
    'automatic-v4', 'mobile', mobilePlan.scroll.viewport, mobilePlan.scroll,
  ])).digest('hex');
  await write('legacy.json', JSON.stringify(legacy));
  await assert.rejects(run('visual-check', 'candidate', '--plan', 'legacy.json'),
    { code: 1, stderr: /Regenerate the visual plan/ });
  for (const profile of profiles) {
    const scroll = row => row.profile === profile && row.phase === 'scroll';
    const checks = equivalent.filter(scroll);
    assert.deepEqual(checks.filter(row => row.status === 'failed'), []);
    assert.ok(checks.some(row => row.status === 'passed' &&
      (profile === 'desktop' ? row.property.endsWith('motion.dx') : row.property === 'travel')), profile);
    assert.ok(!reused.filter(scroll).some(row => row.status === 'passed'), profile);
  }
  await run('analyze', 'reference', '--no-model', '--out', 'analysis');
  await run('export-spec', 'reference', '--out', 'design');
  const spec = await read('design/portable-spec.json');
  assert.doesNotMatch(spec, /Private headline|Private endpoint|127\.0\.0\.1|\.png|captureId/);
  const design = JSON.parse(spec);
  const intervals = design.profiles.desktop.scroll?.flatMap(track => track.intervals);
  assert.ok(intervals?.some(i => i.kinds.includes('horizontal') && i.dx > 0));
  const analysis = await json('analysis/ordered-scroll.json');
  const mobile = analysis.profiles.mobile.measurements.architecture.scrollJourney;
  if (mobile.status !== 'observed') assert.equal(design.profiles.mobile.scroll, undefined);
  await write('brief.txt', 'Introduce a museum.');
  await run('reuse', 'design/portable-spec.json', '--brief', 'brief.txt', '--out', 'build');
  assert.doesNotMatch(await read('build/prompt.md'), /Private headline|Private endpoint|127\.0\.0\.1|\.png|captureId/);
  await checkReplay();
  await extract('retry', url, '--full-scroll', '--resume', 'reference');
  await provenance('retry', 'captured');
} finally {
  server.close();
  await once(server, 'close');
}
await extract('offline', url, '--full-scroll', '--resume', 'retry');
await provenance('offline', 'reused');
await inspect('offline');
