import assert from 'node:assert/strict';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { cases } from './cases.mjs';
import { compare } from './explore.mjs';
import { workspace } from './packages.mjs';

const root = await workspace();
const browser = await chromium.launch({ channel: 'chromium' });
console.log(browser.version(), root);
const rows = [];
const modes = ['desktop', 'mobile', 'narrative'];

async function run(fixture, mode, strategy, control, options) {
  const dir = `${root}/${fixture.name}-${mode}-${strategy}-${control ?? 'matrix'}`;
  await mkdir(dir);
  const row = await compare(browser, fixture, mode, strategy, dir, options);
  const { probes, recording, ...summary } = row;
  await writeFile(`${dir}/result.json`, JSON.stringify(row));
  const files = await readdir(dir);
  const bytes = await Promise.all(files.map(async file => (await stat(`${dir}/${file}`)).size));
  assert.ok(probes.length <= 3);
  for (const log of [...probes, recording]) {
    if (!log.visits || log.result === 'timeout') continue;
    assert.deepEqual(log.frames[0].inputs, []);
    assert.ok(log.frames[0].roots.every(root => root.y === 0));
    assert.deepEqual(log.frames.at(-1).inputs, log.gestures.map(() => mode === 'mobile' ? 'touchstart' : 'wheel'));
    if (log !== recording) {
      assert.ok(log.gestures.filter(delta => delta > 0).length <= 4);
      assert.ok(log.gestures.filter(delta => delta < 0).length <= 1);
    }
  }
  assert.ok(recording.gestures.every(delta => delta > 0));
  if (recording.visits && mode === 'narrative') assert.ok(files.some(file => file.endsWith('.webm')));
  if (control) {
    assert.equal(row.result, control);
    assert.equal(recording.visits, ['changed', 'unresolved'].includes(control) && !options.tie ? 1 : 0);
    if (control === 'timeout') assert.equal(probes.length, 1);
    if (options.tie) assert.deepEqual(probes.map(p => p.result), ['verified', 'verified']);
    assert.equal(recording.gestures.length, 0);
    if (control === 'denied') assert.equal(probes.length, 0);
  } else {
    rows.push({ ...summary, visits: probes.reduce((n, p) => n + p.visits, recording.visits),
      gestures: probes.reduce((n, p) => n + p.gestures.length, recording.gestures.length),
      bytes: bytes.reduce((a, b) => a + b), probeBytes: Buffer.byteLength(JSON.stringify(probes)),
      observed: recording.observed });
  }
  console.log(mode, strategy, fixture.name, control ?? row.verdict, row.result);
  return row;
}

try {
  const [wrapper, short] = cases;
  for (const mode of modes) {
    for (const fixture of [short, wrapper]) {
      for (const strategy of ['A', 'B', 'C']) {
        const row = await run(fixture, mode, strategy);
        if (strategy === 'B') {
          assert.equal(row.verdict, 'complete');
          const probe = row.probes.find(p => p.result === 'verified');
          assert.equal(probe.opening, row.recording.opening);
          assert.deepEqual(probe.frames.at(-2).roots, row.recording.frames.at(-1).roots);
        }
      }
    }
    await run(wrapper, mode, 'B', 'denied', { denied: true });
    await run(wrapper, mode, 'B', 'timeout', { budgetMs: 100 });
    await run(wrapper, mode, 'B', 'changed', { html: wrapper.html.replace('Application title', 'Changed title') });
    await run(wrapper, mode, 'B', 'unresolved', {
      html: wrapper.html.replace('</body>', '<script>document.body.append(document.querySelector("main").cloneNode(true))</script></body>'),
    });
    await run({ name: 'tie', expected: 'partial', html: wrapper.html.replace('</body>', `
      <style>body {overflow:hidden} main {left:0;right:50%} main ~ main {left:50%;right:0}</style>
      <script>document.body.append(document.querySelector("main").cloneNode(true))</script></body>`) },
    mode, 'B', 'unresolved', { tie: true });
  }
  if (!process.argv.includes('--pilot')) {
    for (const fixture of cases.slice(2)) {
      for (const mode of modes) {
        for (const strategy of ['A', 'B', 'C']) await run(fixture, mode, strategy);
      }
    }
  }
  console.table(modes.flatMap(mode => ['A', 'B', 'C'].map(strategy => {
    const group = rows.filter(row => row.mode === mode && row.strategy === strategy);
    const count = verdict => group.filter(row => row.verdict === verdict).length;
    const total = key => group.reduce((sum, row) => sum + row[key], 0);
    return { mode, strategy, complete: count('complete'), unresolved: count('unresolved'),
      falseComplete: count('false completion'), falsePartial: count('false partial'),
      visits: total('visits'), gestures: total('gestures'), ms: total('elapsedMs'), bytes: total('bytes') };
  })));
} finally {
  await browser.close();
  await writeFile(`${root}/comparison.json`, JSON.stringify(rows, null, 2));
}
