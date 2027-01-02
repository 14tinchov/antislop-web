import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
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
import { compareTimedObservations } from '../src/video-comparison.mjs';
import { serveOpenings } from '../test-support/interactive-opening.mjs';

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

async function reviseMobileRun(directory, change) {
  const file = 'mobile-run.json';
  const snapshot = JSON.parse(await readFile(join(directory, file)));
  change(snapshot.run);
  const bytes = JSON.stringify(snapshot);
  await writeFile(join(directory, file), bytes);
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json')));
  manifest.profiles.mobile.artifacts[file].sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  return manifest;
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

test('timed comparison pairs observations by phase and progress, not array index', () => {
  function trace(rows) {
    const frames = rows.map(([phase, y], id) => ({ id, phase, y, max: 100 }));
    const events = frames.map(({ id, ...row }) => ({ kind: 'ordered-sample', frame: id, timeMs: rows[id][2], ...row }));
    return { status: 'captured', inputMethod: 'wheel', ownership: { root: 'document' }, expectedViewport: [800, 600],
      frames, motionVideo: { status: 'captured', events } };
  }
  const reference = trace([['opening', 0, 100], ['forward', 50, 800], ['end', 100, 1300]]);
  const candidate = trace([['opening', 0, 150], ['forward', 30, 600], ['forward', 50, 1000], ['end', 100, 1600]]);
  const result = compareTimedObservations(reference, candidate);
  assert.equal(result.status, 'measured');
  assert.deepEqual(result.matches.map(m => [m.referenceFrame, m.candidateFrame, m.deltaMs]), [[0, 0, 50], [1, 2, 200], [2, 3, 300]]);
  for (const change of [{ inputMethod: 'touch' }, { expectedViewport: [600, 800] }, { ownership: { root: 'nested' } },
    { motionVideo: { ...candidate.motionVideo, status: 'partial' } }, { motionVideo: { status: 'captured', events: [] } }]) {
    assert.equal(compareTimedObservations(reference, { ...candidate, ...change }).status, 'unverified');
  }
});

test('unauthorized video and unproven journeys fail before browser launch, connection or output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const offline = `data:text/javascript,${encodeURIComponent(`
    import { ChildProcess } from 'node:child_process';
    import { Socket } from 'node:net';
    ChildProcess.prototype.spawn = () => process.exit(73);
    Socket.prototype.connect = () => process.exit(74);
  `)}`;
  const target = 'http://127.0.0.1/';
  const profiles = { desktop: [1440, 900], tablet: [768, 1024], mobile: [390, 844] };
  const runs = Object.fromEntries(Object.entries(profiles).map(([name, viewport]) =>
    [name, { status: 'captured', viewport }]));
  async function save(name, settings = {}, overrides = {}) {
    await mkdir(join(root, name));
    const evidence = { version: 1, target, settings: { profiles, ...settings }, runs: { ...runs, ...overrides } };
    await writeFile(join(root, name, 'evidence.json.gz'), gzipSync(JSON.stringify(evidence)));
  }
  await save('ordinary');
  const failed = Object.fromEntries(Object.keys(runs).map(name => [name, { status: 'failed' }]));
  await save('ordered-reference', { fullScroll: true }, failed);
  await save('video-reference', { fullScroll: true, motionVideo: true, narrativeVideo: true }, failed);
  await save('wheel-video', { fullScroll: true, motionVideo: true, narrativeVideo: true, wheelReveal: true }, failed);
  await save('complete-reference', { fullScroll: true, motionVideo: true, narrativeVideo: true,
    wheelReveal: true, pointerFollow: true, mobileOpening: true, gestureFrames: true }, failed);
  const video = { status: 'captured', video: 'recording.webm' };
  const advanced = [
    ['fullScroll', { fullScroll: true }],
    ['motionVideo', { motionVideo: true }],
    ['narrativeVideo', { narrativeVideo: true }],
    ['nested-video', { fullScroll: true }, { desktop: { ...runs.desktop, orderedScroll: { motionVideo: video } } }],
    ['ordered', {}, { mobile: { ...runs.mobile, orderedScroll: { status: 'partial', frames: [{ y: 0 }] } } }],
    ['motionVideo-run', {}, { desktop: { ...runs.desktop, motionVideo: video } }],
    ['narrativeVideo-run', {}, { desktop: { ...runs.desktop, narrativeVideo: video } }],
  ];
  for (const fixture of advanced) await save(...fixture);
  await writeFile(join(root, 'plan.json'), '{}');
  await writeFile(join(root, 'legacy-plan.json'), JSON.stringify({
    version: 1, checks: [], journeys: { profiles: { desktop: { scroll: { input: 'wheel', segments: [] } } } },
  }));
  await mkdir(join(root, 'interrupted'));
  await writeFile(join(root, 'interrupted', 'manifest.json'), JSON.stringify({
    version: 1, attemptId: 'previous', previousAttemptId: null, target, state: 'capturing', profiles: {}, derived: {},
    options: { profiles, channel: 'chromium', settleMs: 0, screenshotTimeoutMs: 8000,
      gestureFrames: false, fullScroll: true, motionVideo: true },
  }));

  const out = ['--out', 'rejected'];
  const files = async () => (await readdir(root, { recursive: true })).sort();
  const before = await files();
  for (const args of [
    ['analyze', 'ordinary', '--full', ...out],
    ['plan', 'ordinary', '--no-motion-video', ...out],
    ['extract', target, '--motion-video', '--no-motion-video', ...out],
    ['compare', target, '--reference', 'video-reference', '--full', '--motion-video', '--no-motion-video', ...out],
    ['compare', target, '--reference', 'ordered-reference', ...out],
    ['compare', target, '--reference', 'ordered-reference', '--full', ...out],
    ['compare', target, '--reference', 'ordinary', '--full', ...out],
    ['compare', target, '--reference', 'video-reference', '--full', '--no-motion-video', ...out],
    ['extract', target, '--resume', 'interrupted', '--full', '--no-motion-video', ...out],
    ['analyze', 'ordinary', '--motion-video', ...out],
    ['coverage', 'ordinary', '--motion-video'],
    ['compare', target, '--reference', 'nested-video', '--motion-video', ...out],
    ['compare', target, '--reference', 'video-reference', ...out],
    ['compare', target, '--reference', 'video-reference', '--full-scroll', ...out],
    ['extract', target, '--resume', 'interrupted', ...out],
    ['extract', target, '--resume', 'interrupted', '--full-scroll', ...out],
    ...advanced.map(([reference]) => ['compare', target, '--reference', reference, ...out]),
    ['coverage', 'ordered'],
    ['visual-plan', 'ordered'],
    ['visual-plan', 'ordinary', '--holdout', 'ordered'],
    ['visual-check', 'ordered', '--plan', 'plan.json'],
    ['visual-check', 'ordinary', '--plan', 'legacy-plan.json'],
    ['human-review', 'ordinary', '--plan', 'legacy-plan.json', ...out],
    ['human-review', 'ordered', '--plan', 'plan.json', ...out],
    ['prepare', 'ordered', '--no-model', ...out],
    ['analyze', 'ordered', '--no-model', ...out],
    ['compose', 'ordered', '--packets', 'ordinary', '--responses', 'ordinary', ...out],
    ['export-spec', 'ordered', ...out],
    ['plan', 'ordered', ...out],
    ['review', 'ordered', '--reference', 'ordinary', '--plan', 'plan.json', ...out],
    ['review', 'ordinary', '--reference', 'ordered', '--plan', 'plan.json', ...out],
  ]) {
    await t.test(args.join(' '), async () => {
      await assert.rejects(run(process.execPath, ['--import', offline, cli, ...args], {
        cwd: root, env: { PATH: root, PLAYWRIGHT_BROWSERS_PATH: join(root, 'no-browser') },
      }), { code: 1, stderr: /video|scroll|journey|wheel-reveal|cannot expand capture permissions/i, stdout: '' });
      assert.deepEqual(await files(), before);
    });
  }

  for (const [flags, missing] of [
    [[], 'pointer-follow'],
    [['--motion-video', '--wheel-reveal', '--mobile-opening'], 'mobile-opening'],
    [['--motion-video', '--wheel-reveal', '--gesture-frames'], 'gesture-frames'],
  ]) {
    await assert.rejects(run(process.execPath, ['--import', offline, cli, 'compare', target,
      '--reference', 'wheel-video', ...flags, ...out], { cwd: root }),
    { code: 1, stderr: new RegExp(`Match --${missing}`) });
    assert.deepEqual(await files(), before);
  }

  for (const [flags, reference, fullScroll, motionVideo] of [
    [[], 'complete-reference', true, true],
    [['--no-motion-video'], 'ordinary', false, false],
    [['--full-scroll'], 'ordered-reference', true, false],
    [['--full', '--no-motion-video'], 'ordered-reference', true, false],
    [['--motion-video'], 'video-reference', true, true],
    [['--full'], 'complete-reference', true, true],
  ]) {
    await t.test(`capture scope for ${flags.join(' ') || 'default capture'}`, async () => {
      const stopAtBrowser = async (command, ...args) => {
        const directory = await mkdtemp(join(root, 'allowed-'));
        const output = join(directory, 'capture');
        await assert.rejects(run(process.execPath, ['--import', offline, cli, command, target, ...flags,
          ...args, '--out', output], { cwd: root }), { code: 73 });
        return output;
      };
      const output = await stopAtBrowser('extract');
      const { options } = JSON.parse(await readFile(join(output, 'manifest.json')));
      assert.equal(options.fullScroll, fullScroll);
      assert.equal(options.motionVideo, motionVideo);
      for (const key of ['wheelReveal', 'pointerFollow', 'mobileOpening', 'gestureFrames'])
        assert.equal(options[key] === true, reference === 'complete-reference', key);
      await stopAtBrowser('extract', '--resume', output);
      await stopAtBrowser('compare', '--reference', reference);
      if (!motionVideo) {
        await assert.rejects(run(process.execPath, ['--import', offline, cli, 'extract', target, '--resume', output,
          '--full', ...out], { cwd: root }), { code: 1, stderr: /cannot expand capture permissions/ });
        assert.ok(!(await readdir(root)).includes('rejected'));
      }
    });
  }
});

test('coverage reopens ambiguous frames privately without granting capture', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opening-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { origin, visits } = await serveOpenings(t);
  for (const route of ['opaque', 'active', 'inert']) {
    const dir = join(root, route);
    await assert.rejects(run(process.execPath, ['--import', retryClock, cli, 'extract',
      `${origin}/${route}`, '--no-motion-video', '--out', dir, '--opening-attempts', '1']), { code: 2 });
    const requests = visits.length;
    const saved = await hashes(dir);
    const coverage = async () => JSON.parse((await run(process.execPath, [cli, 'coverage', dir])).stdout).profiles;
    const profiles = await coverage();
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json')));
    for (const name of ['desktop', 'tablet', 'mobile']) {
      const { status, privateReview: review } = profiles[name].opening;
      assert.equal(status, 'unverified');
      const entry = JSON.parse(await readFile(join(dir, `${name}-availability.json`)));
      if (route === 'opaque') {
        const { after } = entry.samples.at(-1);
        assert.equal(after.paintedCover, 1);
        assert.equal(after.exposed, 2);
        assert.deepEqual(review, { status: 'unavailable', reason: 'no-comparable-frame' });
        continue;
      }
      assert.equal(review.status, 'review-only');
      assert.equal(review.profile, name);
      assert.ok(review.reason && review.limitations.length);
      assert.equal(entry.selected, null);
      assert.equal(review.image, entry.samples.at(-1).image);
      assert.equal(review.sampleId, entry.samples.at(-1).id);
      assert.equal(manifest.profiles[name].status, 'failed');
      assert.equal(manifest.profiles[name].eligible, false);
    }
    assert.deepEqual(await coverage(), profiles);
    await assert.rejects(run(process.execPath, [cli, 'export-spec', dir, '--out', join(root, `spec-${route}`)]),
      { code: 1, stderr: /Invalid portable spec/ });
    assert.deepEqual(await hashes(dir), saved);
    if (route === 'active') {
      const path = join(dir, profiles.mobile.opening.privateReview.image);
      const image = pngjs.PNG.sync.read(await readFile(path));
      image.data[0] ^= 255;
      const desktop = await readFile(join(dir, profiles.desktop.opening.privateReview.image));
      for (const bytes of [pngjs.PNG.sync.write(image), desktop, Buffer.from('broken'), null]) {
        if (bytes) await writeFile(path, bytes);
        else await rm(path);
        const report = await coverage();
        assert.equal(report.mobile.opening.privateReview.status, 'unavailable');
        assert.equal(report.mobile.opening.privateReview.image, undefined);
        assert.deepEqual(report.desktop, profiles.desktop);
      }
    } else if (route === 'inert') {
      manifest.attemptId = 'ff802867-92a4-4bf0-86db-6b58784b35f2';
      await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
      for (const { opening } of Object.values(await coverage())) {
        assert.equal(opening.privateReview.status, 'unavailable');
        assert.equal(opening.privateReview.image, undefined);
      }
    }
    assert.equal(visits.length, requests);
  }
});

test('extract resumes interrupted captures into a new directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const html = await readFile(new URL('../examples/synthetic.html', import.meta.url), 'utf8');
  const visits = new Set();
  let failTouchProbe = false;
  let rejectedVisits = 0;
  let loader = 'none';
  let mobileVisits = 0;
  const server = createServer((req, res) => {
    if (failTouchProbe && req.url === '/' && visits.has(400)) {
      rejectedVisits++;
      return res.writeHead(503).end();
    }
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
    '--import', interrupt, cli, 'extract', url, '--no-motion-video', '--settle-ms', '300', '--out', source,
  ], { env }), { code: 73 });
  assert.deepEqual(visits, new Set([390, 768, 1440]));
  assert.equal(mobileVisits, 2);
  const initial = JSON.parse(gunzipSync(await readFile(join(source, 'evidence.json.gz'))));
  assert.equal(initial.settings.mobileOpening, undefined);
  assert.equal(initial.runs.mobile.heroVisual, undefined);
  const before = await hashes(source);
  assert.ok(!before[join(source, 'style.json')]);

  async function resume(out, { from = source, target = url, args = [], browser = true } = {}) {
    visits.clear();
    mobileVisits = 0;
    const preload = loader === 'none' || !browser ? [] : ['--import', retryClock];
    await run(process.execPath, [...preload, cli, 'extract', target, '--no-motion-video', '--resume', from, '--out', out, ...args],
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
    for (const flag of ['--gesture-frames', '--mobile-opening']) {
      await assert.rejects(resume(join(root, 'expanded'), { args: [...args, flag], browser: false }),
        { code: 1, stderr: /cannot expand capture permissions/ });
      assert.equal(visits.size, 0);
      assert.ok(!(await readdir(root)).includes('expanded'));
    }
  });

  await t.test('a timed mobile opening resumes offline and only mobile repeats after a truncated sample', async () => {
    const timed = join(root, 'timed');
    const copy = join(root, 'timed-offline');
    const args = ['--mobile-opening'];
    const coverage = async directory => {
      const { stdout } = await run(process.execPath, [cli, 'coverage', directory], { env: offline });
      return JSON.parse(stdout).profiles.mobile;
    };
    assert.equal((await coverage(source)).heroMotion.status, 'not-applicable');
    mobileVisits = 0;
    await run(process.execPath, [cli, 'extract', url, '--no-motion-video', '--settle-ms', '300', '--out', timed, ...args], { env });
    assert.equal(mobileVisits, 3, 'core, touch and one timed opening');
    const { runs, settings } = JSON.parse(gunzipSync(await readFile(join(timed, 'evidence.json.gz'))));
    assert.equal(settings.mobileOpening, true);
    assert.equal(runs.tablet.heroVisual, undefined);
    assert.ok(runs.mobile.heroVisual.frames.length > 1);
    assert.ok(runs.mobile.heroVisual.frames.every(frame => frame.phase === 'entry'));
    assert.equal((await coverage(timed)).heroMotion.status, 'measured');

    await resume(copy, { from: timed, args, browser: false });
    assert.equal(visits.size, 0);
    assert.equal((await coverage(copy)).heroMotion.status, 'measured');
    await reviseMobileRun(copy, run => { run.heroVisual.dom.opening.length = 1; });
    await resume(join(root, 'timed-restored'), { from: copy, args });
    assert.deepEqual([...visits], [390]);
    assert.equal(mobileVisits, 3);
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

  await t.test('compare reports missing gesture and mobile entry frames without retrying either visit', async () => {
    const out = join(root, 'comparison');
    const reference = join(root, 'gesture-reference');
    const flags = ['--no-motion-video', '--gesture-frames', '--mobile-opening'];
    await run(process.execPath, [cli, 'extract', url, '--viewport', 'mobile=400x860',
      '--settle-ms', '300', '--out', reference, ...flags], { env });
    visits.clear();
    failTouchProbe = true;
    try {
      await assert.rejects(run(process.execPath, [cli, 'compare', url, '--reference', reference,
        '--out', out, ...flags], { env }),
      { code: 2, stderr: /mobile: .*opening timing.*\nmobile: .*gesture/i });
    } finally {
      failTouchProbe = false;
    }
    assert.equal(rejectedVisits, 2);
    const { runs } = JSON.parse(gunzipSync(await readFile(join(out, 'evidence.json.gz'))));
    assert.deepEqual(runs.mobile.viewport, [400, 860]);
    assert.equal(runs.mobile.status, 'captured');
    assert.equal(runs.mobile.touch.status, 'unavailable');
    const { stdout } = await run(process.execPath, [cli, 'coverage', out], { env: offline });
    const mobile = JSON.parse(stdout).profiles.mobile;
    assert.equal(mobile.opening.status, 'measured');
    assert.equal(mobile.heroMotion.status, 'unverified');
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
    const saved = await reviseMobileRun(stale, ({ entryAvailability: entry }) => {
      entry.samples[entry.selected].after.viewport = [844, 390];
    });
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
