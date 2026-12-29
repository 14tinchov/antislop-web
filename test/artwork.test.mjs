import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { capture } from '../src/capture.mjs';
import { fingerprint, portableBrief, promptFor } from '../src/style.mjs';

test('artwork belongs to the visit and state that displayed it, not every successful request', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'artwork-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pages = [
    `<link rel="preload" as="image" href="/unused">
     <img src="/displayed"><span style="position:relative;display:inline-block"><img src="/hidden">
     <span style="position:absolute;inset:0;background:white;pointer-events:none"></span></span>
     <script>fetch('/terminal')</script>`,
    `<img width="80" height="80" src="/missing"><img src="/truncated">`,
    `<canvas></canvas><script>document.querySelector('canvas').getContext('2d').fillRect(0, 0, 120, 90)</script>`,
    `<img id="late" style="position:fixed;right:0;top:0">
     <script>addEventListener('scroll', () => {
       fetch('/texture').then(response => response.blob());
       document.querySelector('#late').src = '/displayed';
     }, { once: true })</script>`,
  ];
  const hits = [];
  const server = createServer(({ url }, res) => {
    if (url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      return res.end(`<!doctype html><meta name="viewport" content="width=device-width">
        <main><section style="height:100vh"><h1>Artwork</h1>${pages.shift()}</section>
        <section style="height:25vh">End</section></main>`);
    }
    if (url === '/favicon.ico') return res.writeHead(204).end();
    hits.push(url);
    if (url === '/missing') return res.writeHead(404).end();
    if (url === '/terminal') return res.writeHead(302).end();
    if (url === '/truncated') return res.writeHead(200, { 'Content-Length': 100, Connection: 'close' }).end('partial');
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80"/></svg>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = new URL(`http://127.0.0.1:${server.address().port}/`);
  const evidence = await capture(url, dir, {
    profiles: { mobile: [390, 844] }, settleMs: 0, mobileOpening: true, fullScroll: true,
  });
  const { mobile } = evidence.runs;
  assert.equal(mobile.status, 'captured', mobile.reason);
  const [opening, touch, hero, ordered] = mobile.artworkVisits;
  assert.deepEqual(mobile.artworkVisits.map(v => v.kind), ['checkpoints', 'touch', 'hero', 'ordered-scroll']);
  const resource = (visit, name) => visit.resources.find(r => r.url === new URL(name, url).href);
  assert.equal(resource(opening, 'terminal').requests[0].outcome, 'failed');
  assert.equal(opening.frameAttribution, 'unknown');
  assert.ok(opening.states.some(s => s.afterFrame && s.observedMs >= s.startedMs));
  for (const [path, visibility] of [['displayed', 'visible'], ['unused', 'unknown'], ['hidden', 'unknown']]) {
    const image = resource(opening, path);
    assert.equal(image.requests[0].outcome, 'loaded');
    assert.equal(image.preload === true, path === 'unused');
    assert.equal(image.visibility, visibility);
  }
  for (const path of ['missing', 'truncated']) {
    assert.equal(resource(touch, path).requests[0].outcome, 'failed');
    assert.equal(resource(touch, path).visibility, 'unknown');
  }
  assert.deepEqual(hero.resources, []);
  assert.ok(hero.states.some(s => s.subjects.some(x => x.tag === 'canvas' && x.url === null && x.visibility === 'visible')));
  assert.equal(mobile.orderedScroll.termination, 'bottom', mobile.orderedScroll.reason);
  const texture = resource(ordered, 'texture');
  assert.equal(texture.requests[0].type, 'fetch');
  assert.equal(texture.requests[0].outcome, 'loaded');
  assert.ok(texture.requests[0].afterState);
  assert.equal(texture.visibility, 'unknown');
  assert.equal(resource(opening, 'texture'), undefined);
  assert.equal(ordered.states[0].subjects.some(x => x.url?.endsWith('/displayed')), false);
  assert.ok(ordered.states.slice(1).some(s => s.subjects.some(x => x.url?.endsWith('/displayed') && x.visibility === 'visible')));
  assert.deepEqual(hits.sort(), ['/displayed', '/displayed', '/hidden', '/missing', '/terminal', '/texture', '/truncated', '/unused']);
  const brief = portableBrief(fingerprint(evidence));
  assert.doesNotMatch(JSON.stringify([brief, promptFor(brief)]), /127\.0\.0\.1|artworkVisits|\/texture/);
});

test('reduced motion preserves tab state but excludes outgoing requests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'artwork-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer(({ url }, res) => {
    if (url !== '/') return res.writeHead(200).end('ok');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><h1>Gallery</h1>
      <script>
        if (!sessionStorage.visited) fetch('/first');
        sessionStorage.visited = 'yes';
        addEventListener('pagehide', () => fetch('/leaving', { keepalive: true }));
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) fetch('/reduced');
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = new URL(`http://127.0.0.1:${server.address().port}/`);
  const { runs } = await capture(url, dir, { profiles: { desktop: [1024, 768] }, settleMs: 0 });
  const paths = kind => runs.desktop.artworkVisits.find(v => v.kind === kind).resources.map(r => new URL(r.url).pathname);
  assert.deepEqual(paths('checkpoints'), ['/first', '/leaving']);
  assert.deepEqual(paths('reduced-motion'), ['/reduced']);
});
