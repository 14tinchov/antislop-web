import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import pngjs from 'pngjs';
import { capture } from '../src/capture.mjs';
import { observeProfileOpening } from '../src/entry-availability.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const retryClock = new URL('../scripts/retry-clock.mjs', import.meta.url).href;
const run = promisify(execFile);
const interrupt = `data:text/javascript,${encodeURIComponent(`
  import fs from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  const write = fs.writeFile;
  fs.writeFile = (path, ...args) => {
    if (String(path).endsWith('/style.json')) process.exit(73);
    return write(path, ...args);
  };
  syncBuiltinESMExports();
`)}`;

async function hashes(directory) {
  const result = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    result[path] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return result;
}

async function checkOutput(directory, mobile = [390, 844]) {
  const json = async name => JSON.parse(await readFile(join(directory, name), 'utf8'));
  assert.equal((await json('manifest.json')).version, 1);
  const evidence = JSON.parse(gunzipSync(await readFile(join(directory, 'evidence.json.gz'))));
  assert.equal(evidence.settings.firstViewWaitMs, 300);
  const style = await json('style.json');
  const brief = await json('brief.json');
  const prompt = await readFile(join(directory, 'prompt.md'), 'utf8');
  assert.deepEqual(JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]), brief);
  for (const [name, viewport] of Object.entries({ desktop: [1440, 900], tablet: [768, 1024], mobile })) {
    const profile = evidence.runs[name];
    assert.equal(profile.status, 'captured', name);
    assert.deepEqual(profile.viewport, viewport);
    assert.ok(style.profiles[name] && brief.profiles[name], name);
    const image = pngjs.PNG.sync.read(await readFile(join(directory, profile.checkpoints[0].screenshot)));
    assert.deepEqual([image.width, image.height], viewport);
  }
}

test('a screenshot failure retains the opening history and original error', async () => {
  const image = pngjs.PNG.sync.write(new pngjs.PNG({ width: 10, height: 10 }));
  let screenshots = 0;
  const page = {
    evaluate: async () => ({ cover: 1, viewport: [390, 844], scroll: [0, 0] }),
    screenshot: async () => {
      if (++screenshots === 2) throw new Error('Screenshot timed out');
      return image;
    },
    waitForTimeout: async () => {},
  };
  const entry = await observeProfileOpening(page, { compatible: () => true, maxAttempts: 3 });
  assert.equal(entry.reason, 'Screenshot timed out');
  assert.equal(entry.recovery.termination, 'failed');
  assert.equal(entry.recovery.attempts.length, 1);
  assert.equal(entry.sawCover, true);
  assert.equal(entry.samples[0].phase, 'loading-candidate');
  assert.equal(entry.selected, null);
});

test('resume retries a false flow-v9 document and a legacy nested journey but reuses a real document', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-resume-scroll-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let legacyPage = true;
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width">
      <style>
        body {margin:0}
        header,aside {display:none}
        section {height:calc(50vh + 20px)}
        ${legacyPage ? '' : `@media (width:600px) {
          body {margin:8px;height:100vh;padding-bottom:24px}
          header {display:block;height:48px}
          aside {display:block;width:72px;height:calc(100vh - 48px)}
          main {position:fixed;inset:48px 0 0 80px;overflow:auto}
          section {height:100vh}
        }`}
      </style>
      <header>Application title</header><aside>Menu</aside>
      <main><section>Opening</section><section>Last section</section></main>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...process.env, STYLE_CHROME: '0' };
  const args = [cli, 'extract', url, '--full-scroll', '--viewport', 'desktop=600x400', '--settle-ms', '0'];
  const legacy = join(root, 'legacy');
  await run(process.execPath, [...args, '--out', legacy], { env });
  legacyPage = false;
  const manifest = async dir => JSON.parse(await readFile(join(dir, 'manifest.json')));
  const evidence = async dir => JSON.parse(gunzipSync(await readFile(join(dir, 'evidence.json.gz'))));
  const coverage = async dir => {
    const { stdout } = await run(process.execPath, [cli, 'coverage', dir], { env });
    return JSON.parse(stdout).profiles;
  };
  const corrected = join(root, 'corrected');
  for (const [from, out, version] of [
    [legacy, corrected, 'flow-v9'],
    [corrected, join(root, 'recovered'), undefined],
  ]) {
    const saved = await manifest(from);
    const previous = await evidence(from);
    for (const name of ['desktop', 'mobile']) {
      const file = `${name}-run.json`;
      const snapshot = JSON.parse(await readFile(join(from, file)));
      assert.equal(saved.profiles[name].eligible, true);
      const trace = snapshot.run.orderedScroll;
      assert.equal(trace.status, 'captured');
      assert.equal(trace.termination, 'bottom');
      const last = trace.frames.at(-1);
      assert.deepEqual([last.root, last.y, last.max], name === 'desktop' && !version
        ? ['nested', 448, 448] : ['document', 40, 40]);
      trace.targetSelection = version;
      delete trace.ownership;
      if (name === 'desktop' && version === 'flow-v9') {
        for (const frame of trace.frames) frame.regions = trace.frames[0].regions;
      }
      previous.runs[name].orderedScroll = trace;
      const bytes = JSON.stringify(snapshot);
      await writeFile(join(from, file), bytes);
      saved.profiles[name].artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
    }
    const bytes = gzipSync(JSON.stringify(previous));
    await writeFile(join(from, 'evidence.json.gz'), bytes);
    saved.derived['evidence.json.gz'].sha256 = createHash('sha256').update(bytes).digest('hex');
    await writeFile(join(from, 'manifest.json'), JSON.stringify(saved));

    await run(process.execPath, [...args, '--resume', from, '--out', out], { env });
    const { profiles } = await manifest(out);
    assert.equal(profiles.desktop.provenance, 'captured');
    assert.equal(profiles.desktop.eligible, true);
    for (const name of ['mobile', 'tablet']) {
      assert.equal(profiles[name].provenance, 'reused');
      assert.deepEqual(profiles[name].artifacts, saved.profiles[name].artifacts);
    }
    const prior = await coverage(from);
    assert.equal(prior.desktop.orderedScroll.status, 'unverified');
    assert.equal(prior.mobile.orderedScroll.status, 'measured');
    const { runs } = await evidence(out);
    assert.equal(runs.mobile.captureId, previous.runs.mobile.captureId);
    assert.notEqual(runs.desktop.captureId, previous.runs.desktop.captureId);
    const trace = runs.desktop.orderedScroll;
    const end = trace.frames.at(-1);
    assert.deepEqual([end.root, end.y, end.max, end.documentY], ['nested', 448, 448, 0]);
    const measured = await coverage(out);
    assert.equal(measured.desktop.orderedScroll.status, 'measured');
    assert.equal(measured.mobile.orderedScroll.status, 'measured');
    const offline = `${out}-offline`;
    await run(process.execPath, [...args, '--resume', out, '--out', offline], {
      env: { ...env, PLAYWRIGHT_BROWSERS_PATH: join(root, 'no-browser') },
    });
    const reused = await manifest(offline);
    for (const name of ['desktop', 'mobile', 'tablet']) {
      assert.equal(reused.profiles[name].provenance, 'reused');
      assert.deepEqual(reused.profiles[name].artifacts, profiles[name].artifacts);
    }
  }
});

test('extract resumes interrupted captures into a new directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const html = await readFile(new URL('../examples/synthetic.html', import.meta.url), 'utf8');
  const visits = new Set();
  let failTouchProbe = false;
  let loader = 'none';
  let mobileVisits = 0;
  const server = createServer((req, res) => {
    if (failTouchProbe && req.url === '/' && visits.has(400)) return res.writeHead(503).end();
    if (req.url.startsWith('/visit/')) {
      const width = Number(req.url.slice('/visit/'.length));
      visits.add(width);
      if (width === 390) mobileVisits++;
      return res.writeHead(204).end();
    }
    if (req.url === '/favicon.ico') return res.writeHead(204).end();
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url === '/consent' || req.url === '/covered') {
      return res.end(html.replace('</html>', `<div role="dialog" style="position:fixed;top:0;z-index:50">
        Cookies<button onclick="dismiss()">Decline</button>
      </div><script>
        function dismiss() {
          document.querySelector('[role=dialog]').remove();
          if (location.pathname === '/consent') history.pushState({}, '', '/other');
          else document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;background:red;z-index:100"></div>');
        }
      </script></html>`));
    }
    res.end(html.replace('</html>', `<script>
      fetch('/visit/' + innerWidth);
      if (location.pathname === '/reload' && !sessionStorage.reloaded) {
        sessionStorage.reloaded = 'yes';
        setTimeout(() => location.reload(), 800);
      } else if (innerWidth === ${loader === 'tablet' ? 770 : 390} && ${loader !== 'none' && mobileVisits === 0}) {
        const cover = document.createElement('div');
        cover.style = 'position:fixed;inset:0;background:red;z-index:999999';
        document.body.append(cover);
        if (${loader === 'delayed' || loader === 'fading'}) {
          cover.style.pointerEvents = 'none';
          const fading = ${loader === 'fading'};
          if (!fading) cover.style.zIndex = 'auto';
          const animation = cover.animate([{ opacity: 1 }, { opacity: fading ? 0 : 0.85 }], 26000);
          window.advanceOpening = time => {
            animation.currentTime = time;
            if (time >= (fading ? 26000 : 20700)) cover.remove();
          };
        }
      }
    </script></html>`));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  const source = join(root, 'interrupted');
  const resumed = join(root, 'resumed');
  const env = { ...process.env, STYLE_CHROME: '0' };
  const offline = { ...env, PLAYWRIGHT_BROWSERS_PATH: join(root, 'no-browser') };
  await assert.rejects(run(process.execPath, [
    '--import', interrupt, cli, 'extract', url, '--settle-ms', '300', '--out', source,
  ], { env }), { code: 73 });
  assert.deepEqual(visits, new Set([390, 768, 1440]));
  const before = await hashes(source);
  assert.ok(!before[join(source, 'style.json')]);

  async function resume(out, { from = source, target = url, args = [], browser = true } = {}) {
    visits.clear();
    mobileVisits = 0;
    const preload = loader === 'none' || !browser ? [] : ['--import', retryClock];
    await run(process.execPath, [...preload, cli, 'extract', target, '--resume', from, '--out', out, ...args],
      { env: browser ? env : offline });
  }

  await resume(resumed, { browser: false });
  assert.equal(visits.size, 0);
  assert.deepEqual(await hashes(source), before);
  assert.equal(JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')).version, 1);
  await checkOutput(resumed);

  await t.test('a damaged prompt needs no browser and the old attempt stays intact', async () => {
    const prompt = join(resumed, 'prompt.md');
    const expected = await readFile(prompt, 'utf8');
    await writeFile(prompt, 'damaged');
    const out = join(root, 'regenerated');
    await resume(out, { from: resumed, browser: false });
    assert.equal(await readFile(join(out, 'prompt.md'), 'utf8'), expected);
    assert.equal(await readFile(prompt, 'utf8'), 'damaged');
  });

  await t.test('a directory alias cannot put new output inside the original attempt', async () => {
    const alias = join(root, 'alias');
    await symlink(source, alias, 'dir');
    await assert.rejects(resume(join(alias, 'new', 'attempt')), { code: 1 });
    assert.ok(!(await readdir(source)).includes('new'));
  });

  await t.test('rejects a different target or expanded capture before navigating', async () => {
    const args = ['--opening-attempts', '2'];
    await assert.rejects(resume(join(root, 'other'), { target: `${url}other`, args }), { code: 1, stderr: /same URL/ });
    assert.equal(visits.size, 0);
    await assert.rejects(resume(join(root, 'expanded'), { args: [...args, '--full-scroll'] }),
      { code: 1, stderr: /cannot expand capture permissions/ });
    assert.equal(visits.size, 0);
  });

  await t.test('an invalid opening budget fails before capture', async () => {
    for (const limit of ['0', '4', '1.5']) {
      await assert.rejects(resume(join(root, 'invalid'), { args: ['--opening-attempts', limit] }),
        { code: 1, stderr: /opening-attempts.*1.*3/ });
      assert.equal(visits.size, 0);
    }
  });

  await t.test('a viewport override recaptures only mobile', async () => {
    const out = join(root, 'resized');
    await resume(out, { args: ['--viewport', 'mobile=400x860'] });
    assert.deepEqual([...visits], [400]);
    await checkOutput(out, [400, 860]);
    const previous = JSON.parse(gunzipSync(await readFile(join(resumed, 'evidence.json.gz'))));
    const resized = JSON.parse(gunzipSync(await readFile(join(out, 'evidence.json.gz'))));
    assert.ok(previous.runs.desktop.captureId);
    assert.equal(resized.runs.desktop.captureId, previous.runs.desktop.captureId);
    assert.notEqual(resized.runs.mobile.captureId, previous.runs.mobile.captureId);
    const next = join(root, 'same-size');
    await resume(next, { from: out, browser: false });
    await checkOutput(next, [400, 860]);
  });

  await t.test('compare matches the resized reference and reports missing gesture frames', async () => {
    const out = join(root, 'comparison');
    visits.clear();
    failTouchProbe = true;
    try {
      await assert.rejects(run(process.execPath, [cli, 'compare', url, '--reference', join(root, 'resized'),
        '--out', out, '--gesture-frames'], { env }), { code: 2, stderr: /mobile: .*gesture/i });
    } finally {
      failTouchProbe = false;
    }
    const { runs } = JSON.parse(gunzipSync(await readFile(join(out, 'evidence.json.gz'))));
    assert.deepEqual(runs.mobile.viewport, [400, 860]);
    assert.equal(runs.mobile.status, 'captured');
    assert.equal(runs.mobile.touch.status, 'unavailable');
  });

  await t.test('a corrupt screenshot recaptures only its profile without repairing the source', async () => {
    await writeFile(join(resumed, 'mobile-initial.png'), 'corrupt');
    const damaged = await hashes(resumed);
    const out = join(root, 'recovered');
    await resume(out, { from: resumed });
    assert.deepEqual([...visits], [390]);
    assert.deepEqual(await hashes(resumed), damaged);
    await checkOutput(out);
  });

  for (const [route, termination] of [['reload', 'incompatible'], ['consent', 'incompatible'], ['covered', 'unresolved']]) {
    await t.test(`the ${route} page invalidates the arrival before the initial checkpoint`, async () => {
      const out = await mkdtemp(join(root, `${route}-`));
      const { runs } = await capture(new URL(`/${route}`, url), out, {
        profiles: { mobile: [390, 844] }, openingAttempts: 2, settleMs: 1800,
      });
      assert.equal(runs.mobile.status, 'failed');
      assert.equal(runs.mobile.entryAvailability.recovery.termination, termination);
      if (route === 'covered') assert.equal(runs.mobile.entryAvailability.sawCover, true);
      assert.equal(runs.mobile.entryAvailability.selected, null);
      assert.equal(runs.mobile.checkpoints.length, 0);
    });
  }

  await t.test('only the missing mobile opening consumes retries', async () => {
    const blocked = join(root, 'blocked');
    const recovered = join(root, 'delayed');
    const manifest = async dir => JSON.parse(await readFile(join(dir, 'manifest.json')));
    const opening = async dir => {
      const { stdout } = await run(process.execPath, [cli, 'coverage', dir], { env: offline });
      return JSON.parse(stdout).profiles.mobile.opening;
    };
    const recovery = async dir => {
      const { runs } = JSON.parse(gunzipSync(await readFile(join(dir, 'evidence.json.gz'))));
      return runs.mobile.entryAvailability.recovery;
    };
    const args = ['--opening-attempts', '2'];
    const stale = join(root, 'stale-opening');
    await resume(stale, { browser: false });
    const saved = await manifest(stale);
    const file = 'mobile-run.json';
    const snapshot = JSON.parse(await readFile(join(stale, file)));
    const entry = snapshot.run.entryAvailability;
    entry.samples[entry.selected].after.viewport = [844, 390];
    const bytes = JSON.stringify(snapshot);
    await writeFile(join(stale, file), bytes);
    saved.profiles.mobile.artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
    await writeFile(join(stale, 'manifest.json'), JSON.stringify(saved));
    loader = 'permanent';
    await assert.rejects(resume(blocked, { from: stale, args }), { code: 2, stderr: /mobile: .*2/ });
    assert.deepEqual([...visits], [390]);
    assert.equal(mobileVisits, 1);
    const exhausted = await recovery(blocked);
    assert.equal(exhausted.termination, 'exhausted');
    assert.equal(exhausted.maxAttempts, 2);
    assert.deepEqual(exhausted.attempts.map(a => a.maxMs), [18000, 6000]);
    assert.deepEqual(exhausted.attempts.map(a => a.status), ['unresolved', 'unresolved']);
    assert.equal((await manifest(blocked)).state, 'partial');
    assert.equal((await opening(blocked)).status, 'unverified');
    const original = await hashes(blocked);

    loader = 'delayed';
    await resume(recovered, { from: blocked, args: ['--opening-attempts', '3'] });
    assert.deepEqual([...visits], [390]);
    assert.equal(mobileVisits, 2, 'one opening and the scheduled touch probe');
    const result = await recovery(recovered);
    assert.equal(result.termination, 'recovered');
    assert.deepEqual(result.attempts.map(a => a.status), ['unresolved', 'available-candidate']);
    const availability = JSON.parse(await readFile(join(recovered, 'mobile-availability.json')));
    assert.equal(availability.sawCover, false);
    assert.ok(availability.samples[0].before.paintTransition > 0);
    assert.equal((await opening(recovered)).status, 'measured');
    const current = await manifest(recovered);
    assert.equal(current.previousAttemptId, (await manifest(blocked)).attemptId);
    assert.equal(current.state, 'complete');
    const files = await hashes(recovered);
    for (const name of ['desktop', 'tablet']) {
      assert.equal(current.profiles[name].provenance, 'reused');
      for (const file of Object.keys(saved.profiles[name].artifacts)) {
        assert.equal(files[join(recovered, file)], before[join(source, file)], file);
      }
    }
    assert.deepEqual(await hashes(blocked), original);
    await checkOutput(recovered);
    const offlineRun = join(root, 'offline');
    await resume(offlineRun, { from: recovered, browser: false });
    assert.equal(visits.size, 0);
    loader = 'tablet';
    const portrait = join(root, 'portrait');
    await assert.rejects(resume(portrait, { from: offlineRun, args: ['--viewport', 'tablet=770x1024'] }),
      { code: 2, stderr: /tablet: .*1\/1/ });
    assert.deepEqual([...visits], [770]);
    assert.ok(!(await readdir(portrait)).some(file => file.startsWith('tablet-viewport-')));

    loader = 'fading';
    const faded = join(root, 'faded');
    await resume(faded, { from: blocked, args: ['--opening-attempts', '3'] });
    assert.deepEqual([...visits], [390]);
    assert.deepEqual((await recovery(faded)).attempts.map(a => a.status),
      ['unresolved', 'unresolved', 'available-candidate']);
    assert.equal((await opening(faded)).status, 'measured');
  });
  assert.deepEqual(await hashes(source), before);
});
