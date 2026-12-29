import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { registry } from 'playwright-core/lib/server/registry/index';
import { PNG } from 'pngjs';
import { workspace } from './packages.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const cli = resolve(process.argv[2], 'src/cli.mjs');
const cwd = await workspace();
console.error('Private evidence:', cwd);
const exec = promisify(execFile);
const run = async (...args) => (await exec(process.execPath, [cli, ...args], { cwd })).stdout;
const visits = new Map();
let visit = 0;
const server = createServer(async (req, res) => {
  if (req.url === '/clock') {
    let data = '';
    for await (const chunk of req) data += chunk;
    const clock = JSON.parse(data);
    visits.set(clock.visit, clock);
    return res.writeHead(204).end();
  }
  if (req.url !== '/') return res.writeHead(404).end();
  const bits = (++visit).toString(2).padStart(8, '0');
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(`<!doctype html>
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>html{overscroll-behavior:none}body{margin:0}main{height:calc(100vh + 400px)}
    aside{position:fixed;display:flex;top:40vh;pointer-events:none}
    i{width:10vw;height:20vh;background:blue}#pulse{background:lime;color:green}</style>
    <main>Clock control<aside>${[...bits].map(b => `<i style="background:${b === '1' ? 'white' : 'black'}"></i>`).join('')}
    <i id="pulse" elementtiming="marker">Start</i><i></i></aside></main>
    <script>
      const clock = {visit:${visit}, viewport:[innerWidth,innerHeight]};
      const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
      async function paint(color) {
        const before = await frame();
        document.querySelector('#pulse').style.background = color;
        return [before, await frame()];
      }
      new PerformanceObserver(list => {
        const marker = list.getEntries().find(entry => entry.identifier === 'marker');
        if (marker) clock.markerPaint = marker.renderTime;
      }).observe({type:'element', buffered:true});
      setTimeout(async () => {
        document.querySelector('#pulse').textContent = '';
        clock.earlyEnd = await paint('blue');
      }, 200);
      async function trigger() {
        if (scrollY < 80) return;
        removeEventListener('scroll', trigger);
        clock.event = performance.now();
        clock.y = scrollY;
        clock.on = await paint('red');
        await new Promise(resolve => setTimeout(resolve, 320));
        clock.off = await paint('blue');
        navigator.sendBeacon('/clock', JSON.stringify(clock));
      }
      addEventListener('scroll', trigger);
    </script>`);
});

async function decode(video) {
  const dir = join(cwd, `${video}.frames`);
  await mkdir(dir);
  await exec(registry.findExecutable('ffmpeg').executablePath(), [
    '-i', join(cwd, 'capture', video), '-vf', 'scale=40:1:flags=neighbor',
    '-vsync', '0', '-enc_time_base', '1:1000', '-frame_pts', '1', join(dir, '%08d.png'),
  ]);
  return Promise.all((await readdir(dir)).sort().map(async file => {
    const { data } = PNG.sync.read(await readFile(join(dir, file)));
    // Four pixels per stripe keep neighboring colors apart under 4:2:0 sampling.
    const pixel = i => data.subarray(i * 16 + 8, i * 16 + 11);
    const color = i => {
      const rgb = pixel(i);
      assert.equal(rgb.filter(channel => channel > 180).length, 1, `unexpected color ${rgb.toString('hex')}`);
      return ['red', 'green', 'blue'][rgb.indexOf(Math.max(...rgb))];
    };
    let id = 0;
    for (let i = 0; i < 8; i++) id = id * 2 + Number(pixel(i)[0] > 128);
    return { ptsMs: parseInt(file, 10), visit: id, pulse: color(8), control: color(9) };
  }));
}

function flash(frames, key) {
  assert.equal(frames[0][key], 'blue');
  assert.equal(frames.at(-1)[key], 'blue');
  assert.ok(frames.every(f => f[key] !== 'green'), 'early green marker should be blind');
  const first = frames.findIndex(f => f[key] === 'red');
  assert.ok(first > 0, 'missing red flash between blue endpoints');
  const end = frames.findIndex((f, i) => i > first && f[key] === 'blue');
  assert.ok(frames.slice(end).every(f => f[key] === 'blue'));
  return [frames[first].ptsMs, frames[end].ptsMs];
}

function align({ firstPageMs, uncertaintyMs, samples, encoder }, clock, edges) {
  assert.equal(encoder, 'saved');
  assert.ok(Number.isFinite(uncertaintyMs) && uncertaintyMs >= 0 && uncertaintyMs < 160);
  assert.ok(clock.earlyEnd[1] < firstPageMs - uncertaintyMs && firstPageMs < clock.event);
  for (const [i, [before, after]] of [clock.on, clock.off].entries()) {
    const pts = edges[i];
    assert.ok(samples.some(s => s.ptsMs === pts), `no source at ${pts} ms`);
    const pageMs = firstPageMs + pts;
    const deliveryBudgetMs = 40, slotMs = 40;
    assert.ok(pageMs >= before - uncertaintyMs && pageMs <= after + uncertaintyMs + deliveryBudgetMs + slotMs,
      `${pageMs} ms outside paint bounds ${before}..${after}`);
  }
}

server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  await run('extract', `http://127.0.0.1:${server.address().port}/`, '--out', 'capture',
    '--viewport', 'desktop=600x400', '--full', '--settle-ms', '600');
} finally {
  server.close();
}
const { runs } = JSON.parse(gunzipSync(await readFile(join(cwd, 'capture/evidence.json.gz'))));
const { profiles } = JSON.parse(await run('coverage', 'capture'));
const checks = [];
for (const [profile, kind] of [['desktop', 'motionVideo'], ['mobile', 'motionVideo'], ['desktop', 'narrativeVideo']]) {
  const { orderedScroll, narrativeVideo, viewport } = runs[profile];
  const trace = kind === 'motionVideo' ? orderedScroll : narrativeVideo;
  const recording = trace.motionVideo ?? trace;
  const rows = recording.telemetry ?? recording.samples;
  assert.equal(profiles[profile][kind].status, 'measured');
  assert.equal(trace.ownership.verdict, 'supported');
  assert.equal(trace.termination, 'bottom');
  assert.deepEqual([rows[0].y, rows.at(-1).y], [0, 400]);
  for (const row of rows) {
    assert.deepEqual(row.viewport, viewport);
    assert.equal(row.root, 'document');
    assert.equal(row.documentY, row.y);
    assert.equal(row.max, 400);
  }
  const frames = await decode(recording.video);
  const summary = profiles[profile][kind].videoTiming;
  assert.equal(summary.status, 'sampled');
  assert.equal(frames.length, summary.independentSamples + summary.repeatedFrames);
  const clock = visits.get(frames[0].visit);
  assert.ok(clock && frames.every(f => f.visit === clock.visit));
  assert.deepEqual(clock.viewport, viewport);
  assert.ok(clock.markerPaint > 0 && clock.markerPaint < clock.earlyEnd[0]);
  assert.ok(clock.earlyEnd[1] < summary.initialBlindMs);
  assert.ok(clock.y >= 80 && clock.y < 400 && clock.event <= clock.on[0]);
  const edges = flash(frames, 'pulse');
  assert.throws(() => flash(frames, 'control'), /missing red flash/);
  console.log(recording.video, { clock, edges, early: 'blind', control: 'rejected',
    initialBlindMs: summary.initialBlindMs, repeatedFrames: summary.repeatedFrames });
  checks.push({ clock, edges, timing: recording.videoTiming });
}
assert.equal(new Set(checks.map(c => c.clock.visit)).size, 3);
for (const { timing, clock, edges } of checks) {
  assert.ok(timing, 'missing videoTiming');
  align(timing, clock, edges);
}
