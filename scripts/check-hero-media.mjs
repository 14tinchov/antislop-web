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
const cases = {
  playing: { playback: 'advancing', reduced: 'decoded-image' },
  paused: { playback: 'unverified', reduced: 'decoded-image' },
  canvas: { playback: 'not-applicable', reduced: 'not-applicable' },
  covered: { playback: 'unverified', reduced: 'unverified' },
  masked: { playback: 'unverified', reduced: 'unverified', css: 'mask-image:linear-gradient(transparent,transparent)' },
  displaced: { playback: 'unverified', reduced: 'unverified', css: 'object-position:10000px 10000px' },
  hidden: { playback: 'unverified', reduced: 'unverified', css: 'content-visibility:hidden' },
  padded: { playback: 'unverified', reduced: 'unverified', css: 'height:0;padding-bottom:80vh' },
  partial: { playback: 'unverified', reduced: 'unverified',
    css: 'margin-top:46vh;width:50vw;height:100vh;object-fit:contain;object-position:bottom' },
};

function page(name) {
  const media = name === 'canvas' ? '<canvas></canvas>' :
    `<video muted loop playsinline preload="auto" poster="/still.svg"
      ${name === 'reference' ? '' : `src="/${name}/clip.webm"`} ${name === 'paused' ? '' : 'autoplay'}></video>`;
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body{margin:0}video,canvas,img{display:block;width:100%;height:80vh;object-fit:cover;${cases[name]?.css ?? ''}}
    canvas{background:navy}img{display:none}
    @media(prefers-reduced-motion:reduce){video{display:none}video+img{display:block}}</style>
    ${media}<img src="/still.svg" alt="Still"><h1>Demo</h1>
    ${name === 'covered' ? '<div style="position:absolute;inset:0 0 20%;background:navy;pointer-events:none"></div>' : ''}`;
}

const server = createServer(({ url }, response) => {
  const name = url.split('/')[1];
  if (Object.hasOwn(cases, name) && name !== 'canvas' && url === `/${name}/clip.webm`) {
    response.setHeader('Content-Type', 'video/webm');
    return createReadStream(join(cwd, `build-${name}`, 'assets', 'clip.webm')).pipe(response);
  }
  if (url === '/still.svg') return response.writeHead(200, { 'Content-Type': 'image/svg+xml' })
    .end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="navy"/></svg>');
  if (url !== '/reference' && !Object.hasOwn(cases, url.slice(1))) return response.writeHead(404).end();
  response.writeHead(200, {
    'Content-Type': 'text/html',
    'Content-Security-Policy': "default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'",
  }).end(page(url.slice(1)));
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const capture = name => run('extract', `http://127.0.0.1:${server.address().port}/${name}`, '--no-motion-video',
    '--out', name, '--settle-ms', '300');
  await capture('reference');
  await writeFile(join(cwd, 'plan.json'), await run('visual-plan', 'reference'));
  await run('export-spec', 'reference', '--out', 'spec');
  await writeFile(join(cwd, 'brief.txt'), 'Show a local clip. A canvas substitute is permitted if the clip is missing.');
  for (const [name, expected] of Object.entries(cases)) {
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
    console.log(name, media.desktop);
    assert.equal(media.desktop.reducedMotion, expected.reduced);
    for (const profile of ['desktop', 'tablet', 'mobile']) {
      assert.ok(build.openingVideo.profiles.includes(profile));
      const result = media[profile];
      assert.equal(result.requested, 'video');
      assert.equal(result.delivered, name === 'canvas' ? 'canvas' : 'video');
      assert.equal(result.medium, name === 'canvas' ? 'substituted' : 'matched');
      assert.equal(result.poster, name === 'canvas' ? 'not-applicable' : 'present');
      assert.equal(result.availability, name === 'canvas' ? 'unverified' : 'decoded');
      assert.equal(result.playback, expected.playback);
    }
  }
} finally {
  server.close();
  await rm(cwd, { recursive: true, force: true });
}
