import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { measureImage } from '../src/artwork.mjs';
import { browserChannel, defaultProfiles, inspect } from '../src/capture.mjs';
import { firstViewComposition, openingLayout, renderedTone } from '../src/visual.mjs';

test('a transparent illustration loses its visible subject without changing its box', async t => {
  const root = await mkdtemp(join(tmpdir(), 'subject-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const command = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args]));
  const browser = await chromium.launch({ channel: browserChannel });
  t.after(() => browser.close());
  const settings = { channel: browserChannel, profiles: defaultProfiles, deviceScaleFactor: 1,
    firstViewWaitMs: 0, checkScrollDelayMs: [160, 440] };
  async function render(name, opacity = 1, titleInFront = false) {
    const dir = join(root, name);
    await mkdir(dir);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
      <circle cx="200" cy="200" r="160" fill="crimson" opacity="${opacity}"/></svg>`;
    const html = `<!doctype html><meta name="viewport" content="width=device-width">
      <h1 style="text-align:center;margin-top:45vh;${titleInFront ? 'position:relative;z-index:1;' : ''}
        ${name === 'translucent' ? 'color:rgba(0,0,0,.5)' : ''}
        ${name === 'shadow' ? 'box-shadow:inset 0 0 0 60px currentColor' : ''}">Morning coffee</h1>
      <img style="position:absolute;left:15vw;top:20vh;width:70vw;height:60vh;${name === 'tinted' ? 'background:#f7edd966' : ''}"
       src="data:image/svg+xml,${encodeURIComponent(svg)}">`;
    const evidence = { version: 1, browser: browser.version(), target: 'about:blank', settings, runs: {} };
    for (const [profile, [width, height]] of Object.entries(defaultProfiles)) {
      const page = await browser.newPage({ viewport: { width, height }, isMobile: profile === 'mobile' });
      await page.setContent(html);
      const run = await page.evaluate(inspect);
      const opening = await page.screenshot({ path: join(dir, `${profile}-initial.png`) });
      const sample = run.samples.find(s => s.tag === 'img');
      const heading = run.samples.find(s => s.tag === 'h1');
      const visibleSubject = await measureImage(page, sample, run.viewport, opening, heading);
      const layout = openingLayout({ ...run, visibleSubject });
      const supported = opacity && !titleInFront && !['tinted', 'shadow'].includes(name);
      assert.equal(layout.roles.media.headlineOverlap, supported ? 'image-in-front' : undefined, `${name} ${profile}`);
      assert.ok(opening.equals(await page.screenshot()), 'isolation restores the opening');
      await page.close();
      evidence.runs[profile] = { ...run, captureId: randomUUID(), status: 'captured', fontsReady: true,
        consent: { status: 'not-observed' }, entryAvailability: { status: 'available-candidate' },
        checkpoints: [{ action: 'initial', early: { scrollY: 0 }, late: { scrollY: 0 } }],
        visual: { initial: { composition: firstViewComposition(run), rendered: renderedTone(opening) } },
        visibleSubject };
    }
    await writeFile(join(dir, 'evidence.json.gz'), gzipSync(JSON.stringify(evidence)));
    return dir;
  }
  const reference = await render('reference');
  const holdout = await render('holdout');
  const plan = command('visual-plan', reference, '--holdout', holdout);
  const saved = join(root, 'plan.json');
  await writeFile(saved, JSON.stringify(plan));
  const reports = [], renders = [];
  for (const [name, opacity] of [['intact', 1], ['transparent', 0], ['restored', 1]]) {
    const dir = await render(name, opacity);
    const { checks } = command('visual-check', dir, '--plan', saved);
    const media = checks.filter(c => c.role === 'dominantMediaBox');
    renders.push(dir);
    reports.push(media);
  }
  for (const profile of Object.keys(defaultProfiles)) {
    const [before, removed, restored] = await Promise.all(renders.map(async dir =>
      PNG.sync.read(await readFile(join(dir, `${profile}-initial.png`))).data));
    assert.ok(!before.equals(removed) && before.equals(restored));
    const rows = reports.map(report => report.filter(row => row.profile === profile));
    assert.ok(rows.every(group => group.filter(c => c.property !== 'visibleSubject').length >= 4 &&
      group.every(c => c.property === 'visibleSubject' || c.status === 'passed')));
    assert.deepEqual(rows.map(group => group.find(c => c.property === 'visibleSubject')?.status),
      ['passed', 'failed', 'passed']);
  }
  const subjects = dir => command('visual-check', dir, '--plan', saved).checks
    .filter(c => c.property === 'visibleSubject').map(c => c.status);
  const unavailable = ['unverified', 'unverified', 'unverified'];
  assert.deepEqual(subjects(reference), unavailable);
  assert.deepEqual(subjects(holdout), unavailable);
  await writeFile(saved, JSON.stringify(command('visual-plan', reference, '--holdout', renders[1])));
  assert.deepEqual(subjects(renders[0]), unavailable);
  await render('behind', 1, true);
  await render('translucent', 1, true);
  await render('tinted');
  await render('shadow');
});
