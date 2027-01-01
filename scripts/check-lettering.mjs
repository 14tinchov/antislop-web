import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await mkdtemp(join(tmpdir(), 'lettering-'));
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const candidates = ['fallback', 'monochrome', 'inverted'];
const profiles = ['desktop', 'mobile'];

function page(name) {
  const source = name === 'reference';
  const accent = name === 'monochrome'
    ? '<svg><text x="0" y="0.95em" fill="#142230">by night</text></svg>'
    : `<em>${source ? 'at sunrise' : 'by night'}</em>`;
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      body { margin: 6vw; color: #142230; background: #faf8f2 }
      h1 { margin: 0; font: bold 72px/1.2 ${source ? 'Arial' : 'Verdana, "DejaVu Sans"'}, sans-serif }
      span, em, svg { display: block }
      em, svg { color: #c33953; font: italic 32px/1.2 Georgia, serif; width: 100%; height: 1.2em }
      @media (max-width: 600px) {
        h1 { font-size: ${name === 'inverted' ? 20 : 40}px }
        em, svg { font-size: ${name === 'inverted' ? 48 : 22}px }
      }
    </style>
    <h1><span>${source ? 'Daybreak' : 'Moonrise'}</span>${accent}</h1>`;
}

const server = createServer(({ url }, response) => {
  const name = url.slice(1);
  if (name !== 'reference' && !candidates.includes(name)) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': 'text/html' }).end(page(name));
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const capture = name => run('extract', `http://127.0.0.1:${server.address().port}/${name}`, '--no-motion-video',
    '--out', name, '--settle-ms', '300');
  await capture('reference');
  await writeFile(join(cwd, 'plan.json'), await run('visual-plan', 'reference'));
  await run('export-spec', 'reference', '--out', 'spec');
  await writeFile(join(cwd, 'brief.txt'), 'Set the heading to Moonrise and the accent to by night.');
  await run('reuse', 'spec/portable-spec.json', '--brief', 'brief.txt', '--out', 'build');
  for (const file of ['spec/portable-spec.json', 'build/prompt.md']) {
    assert.doesNotMatch(await readFile(join(cwd, file), 'utf8'), /Daybreak|at sunrise|127\.0\.0\.1/);
  }
  const spec = JSON.parse(await readFile(join(cwd, 'spec/portable-spec.json')));
  assert.match(await readFile(join(cwd, 'build/prompt.md'), 'utf8'), /primary and accent/);
  for (const profile of profiles) {
    assert.equal(spec.profiles[profile].lettering.accent.color, 'rgb(195, 57, 83)');
  }
  for (const name of candidates) {
    await capture(name);
    const report = await run('visual-check', name, '--plan', 'plan.json');
    await writeFile(join(cwd, `${name}.json`), report);
    const { checks, lettering } = JSON.parse(report);
    for (const profile of profiles) {
      const rows = checks.filter(check => check.profile === profile);
      const status = property => rows.find(row => row.role === 'lettering' && row.property === property)?.status;
      const svg = name === 'monochrome';
      const inverted = name === 'inverted' && profile === 'mobile';
      assert.equal(status('accentColor'), svg ? 'failed' : 'passed');
      assert.equal(status('hierarchy'), svg ? 'unverified' : inverted ? 'failed' : 'passed');
      assert.equal(status('wrap'), svg ? 'unverified' : 'passed');
      assert.equal(lettering[profile].humanReview, svg);
      if (name === 'fallback') {
        assert.equal(lettering[profile].primary.face, 'substituted');
        assert.deepEqual(rows.filter(row => row.status === 'failed'), []);
      }
    }
  }
  const rows = profiles.map(profile => `<h2>${profile}</h2>` +
    ['reference', ...candidates].map((name, i) =>
      `<figure><figcaption>${i ? `Candidate ${i}` : 'Reference'}</figcaption><img src="${name}/${profile}-initial.png"></figure>`).join(''));
  await writeFile(join(cwd, 'review.html'), `<!doctype html><title>Opening review</title>
    <style>body{font:18px system-ui}figure{display:inline-block;margin:1%;width:46%;max-height:300px;overflow:auto}
      img{display:block;max-width:100%}
      @media(max-width:850px){figure{width:98%}}</style>
    <p>Compare visual weight, hierarchy, accent color and line breaks before reading the reports.</p>${rows.join('')}`);
  console.log(join(cwd, 'review.html'));
} finally {
  server.close();
}
