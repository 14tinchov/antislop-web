import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { workspace } from './packages.mjs';
import { runPairs } from './run-pairs.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await workspace();
console.error('Private evidence:', cwd);
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const read = path => readFile(join(cwd, path), 'utf8');
const write = (path, text) => writeFile(join(cwd, path), text);
const scene = await readFile(new URL('pointer.html', import.meta.url), 'utf8');
const server = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/html' }).end(scene);
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;
  const compare = (input, name) => run('compare', input, '--no-motion-video', '--reference', 'reference', '--pointer-follow', '--out', name);
  await run('extract', url, '--no-motion-video', '--pointer-follow', '--settle-ms', '0', '--viewport', 'desktop=600x400', '--out', 'reference');
  const { profiles } = JSON.parse(await run('coverage', 'reference'));
  console.log(profiles.desktop.pointerFollow);
  assert.equal(profiles.desktop.pointerFollow.status, 'measured');
  assert.equal(profiles.mobile.pointerFollow.status, 'not-applicable');
  await compare(url, 'holdout');
  await write('plan.json', await run('visual-plan', 'reference', '--holdout', 'holdout'));
  await run('export-spec', 'reference', '--out', 'spec');
  await write('brief.txt', 'Design a solar exhibition for a science museum.');
  await run('reuse', 'spec/portable-spec.json', '--brief', 'brief.txt', '--out', 'build');
  for (const file of ['reference/prompt.md', 'build/prompt.md']) {
    const prompt = await read(file);
    assert.match(prompt, /artwork in the center of the viewport to the right .*after a delay/);
    assert.match(prompt, /restore the initial position after a delay/);
    assert.doesNotMatch(prompt, /captureId|pointer\.html|127\.0\.0\.1/);
  }
  await runPairs(['follow', 'reverse', 'loop', 'scroll', 'missing', 'countermotion', 'inner-delay'], async mode => {
    let html = scene.replace("const mode = 'follow'", `const mode = '${mode}'`);
    if (mode === 'inner-delay') html = html.replace('</script>', `
      sun.style.transition = 'none';
      sun.addEventListener('pointermove', event => {
        const dx = event.clientX - innerWidth / 2 > 10 ? -19 : 19;
        for (const child of sun.children) child.animate([
          { transform: 'translateX(' + dx + 'px)' }, { transform: 'none' }
        ], 300);
      });
    </script>`);
    if (mode === 'countermotion') html = html.replace('</script>', `
      for (const child of sun.children) child.style.transition = 'transform 300ms linear';
      sun.addEventListener('pointermove', event => {
        const x = (event.clientX - innerWidth / 2) * -0.44;
        for (const child of sun.children) child.style.transform = 'translateX(' + x + 'px)';
      });
    </script>`);
    await write(`${mode}.html`, html);
    await compare(`${mode}.html`, mode);
    const report = JSON.parse(await run('visual-check', mode, '--plan', 'plan.json'));
    const rows = report.journeys.filter(row => row.phase === 'pointerFollow');
    const results = Object.fromEntries(rows.map(row => [row.property, row.status]));
    console.log(mode, results);
    if (mode === 'follow' || mode === 'inner-delay') assert.deepEqual(results, {
      trigger: 'passed', region: 'passed', direction: 'passed', lag: 'passed', recovery: 'passed', exit: 'passed',
    });
    if (mode === 'reverse' || mode === 'countermotion') assert.equal(results.direction, 'failed');
    if (mode === 'loop') assert.equal(results.trigger, 'failed');
    if (['missing', 'scroll'].includes(mode)) assert.equal(results.trigger, 'unverified');
    if (['loop', 'scroll', 'missing'].includes(mode)) {
      await run('export-spec', mode, '--out', `spec-${mode}`);
      assert.doesNotMatch(await read(`spec-${mode}/portable-spec.json`), /pointerFollow/);
    }
  });
} finally {
  server.close();
}
