import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [packageDir, clipPath] = process.argv.slice(2);
if (!packageDir || !clipPath) throw new Error('Expected an installed package directory and an approved local WebM clip.');
const cli = resolve(packageDir, 'src/cli.mjs');
const cwd = await mkdtemp(join(tmpdir(), 'hero-media-'));
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;

function page(name) {
  const media = name === 'canvas' ? '<canvas></canvas>' :
    `<video muted loop playsinline preload="auto" poster="/still.svg"
      ${name === 'reference' ? '' : `src="/${name}/clip.webm"`} ${name === 'paused' ? '' : 'autoplay'}></video>`;
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body{margin:0}video,canvas,img{display:block;width:100%;height:80vh;object-fit:cover}
    canvas{background:navy}img{display:none}
    @media(prefers-reduced-motion:reduce){video{display:none}video+img{display:block}}</style>
    ${media}<img src="/still.svg" alt="Still"><h1>Demo</h1>
    ${name === 'covered' ? '<div style="position:absolute;inset:0 0 20%;background:navy;pointer-events:none"></div>' : ''}`;
}

const server = createServer(({ url }, response) => {
  if (['/playing/clip.webm', '/paused/clip.webm', '/covered/clip.webm'].includes(url)) {
    response.setHeader('Content-Type', 'video/webm');
    return createReadStream(join(cwd, `build-${url.split('/')[1]}`, 'assets', 'clip.webm')).pipe(response);
  }
  if (url === '/still.svg') return response.writeHead(200, { 'Content-Type': 'image/svg+xml' })
    .end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="navy"/></svg>');
  if (!['/reference', '/playing', '/paused', '/canvas', '/covered'].includes(url)) return response.writeHead(404).end();
  response.writeHead(200, {
    'Content-Type': 'text/html',
    'Content-Security-Policy': "default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'",
  }).end(page(url.slice(1)));
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const capture = name => run('extract', `http://127.0.0.1:${server.address().port}/${name}`,
    '--out', name, '--settle-ms', '300');
  await capture('reference');
  await writeFile(join(cwd, 'plan.json'), await run('visual-plan', 'reference'));
  await run('export-spec', 'reference', '--out', 'spec');
  await writeFile(join(cwd, 'brief.txt'), 'Show a local clip. A canvas substitute is permitted if the clip is missing.');
  for (const name of ['playing', 'paused', 'canvas', 'covered']) {
    const assets = name === 'canvas' ? [] : ['--asset', 'clip.webm'];
    await run('reuse', 'spec/portable-spec.json', '--brief', 'brief.txt', '--stack', 'HTML', ...assets, '--out', `build-${name}`);
    const build = JSON.parse(await readFile(join(cwd, `build-${name}`, 'build.json')));
    assert.deepEqual(build.openingVideo.clipCandidates, assets.slice(1));
    assert.equal(build.openingVideo.availability, 'unverified');
    assert.equal(build.openingVideo.rights, 'unverified');
    if (build.assets.length) {
      const dir = join(cwd, `build-${name}`, 'assets');
      await mkdir(dir);
      await copyFile(clipPath, join(dir, 'clip.webm'));
    }
    await capture(name);
    const { media } = JSON.parse(await run('visual-check', name, '--plan', 'plan.json'));
    console.log(name, media);
    assert.equal(media.desktop.reducedMotion, { canvas: 'not-applicable', covered: 'unverified' }[name] ?? 'decoded-image');
    for (const profile of ['desktop', 'tablet', 'mobile']) {
      assert.ok(build.openingVideo.profiles.includes(profile));
      const result = media[profile];
      assert.equal(result.requested, 'video');
      assert.equal(result.delivered, name === 'canvas' ? 'canvas' : 'video');
      assert.equal(result.medium, name === 'canvas' ? 'substituted' : 'matched');
      assert.equal(result.poster, name === 'canvas' ? 'not-applicable' : 'present');
      assert.equal(result.availability, name === 'canvas' ? 'unverified' : 'decoded');
      assert.equal(result.playback, { playing: 'advancing', canvas: 'not-applicable' }[name] ?? 'unverified');
    }
  }
} finally {
  server.close();
  await rm(cwd, { recursive: true, force: true });
}
