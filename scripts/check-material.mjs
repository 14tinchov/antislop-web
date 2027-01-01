import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';

const cli = resolve(process.argv[2], 'src/cli.mjs');
const require = createRequire(cli);
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const cwd = await mkdtemp(join(tmpdir(), 'material-'));
console.log(cwd);
const run = async (...args) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;
const save = (file, data) => writeFile(join(cwd, file), data);
const read = file => readFile(join(cwd, file), 'utf8');
const pixels = async file => PNG.sync.read(await readFile(join(cwd, file))).data;
const opening = async (name, profile) => JSON.parse(await read(`${name}/brief.json`)).profiles[profile].visual.initial;
const profiles = { desktop: [1440, 900], tablet: [768, 1024], mobile: [390, 844] };
const expected = {
  reference: { still: 'passed', response: 'passed', delta: 'exact' },
  same: { still: 'passed', response: 'passed', delta: 'exact', subject: ['passed'] },
  finish: { still: 'failed', response: 'passed', delta: 'exact', subject: ['passed'], region: 'bevel' },
  frozen: { still: 'passed', response: 'failed', delta: 'different', subject: ['passed'] },
  matte: { still: 'failed', response: 'failed', delta: 'different', subject: ['passed', 'unverified'], region: 'inset' },
  flat: { still: 'failed', response: 'passed', delta: 'shadow', subject: ['passed', 'unverified'], region: 'shadow' },
  gray: { still: 'failed', response: 'passed', delta: 'grayscale', subject: ['passed'] },
  unavailable: { still: 'unverified', response: 'unverified', delta: 'unverified', subject: ['failed'] },
};

function compareOpening(first, reference, width, box) {
  let changedPixels = 0;
  const outside = { bevel: 0, inset: 0, shadow: 0 };
  for (let i = 0; i < first.length; i += 4) {
    if (first.readUInt32LE(i) === reference.readUInt32LE(i)) continue;
    changedPixels++;
    const x = ((i / 4) % width + .5 - box.x) / box.width * 2 - 1;
    const y = 1 - (Math.floor(i / 4 / width) + .5 - box.y) / box.height * 2;
    if (Math.abs(x) > .56 || Math.abs(y - .56) > .02) outside.bevel++;
    if (Math.hypot(x, y) > .39) outside.inset++;
    if (Math.abs(x) > .76 || Math.abs(y + .35) > .05) outside.shadow++;
  }
  return { changedPixels, outside };
}

function compareChange(before, after, from, to, width, box) {
  const shadowTransmission = .42;
  let exact = true, grayscale = true, shadow = true;
  for (let i = 0; i < before.length; i += 4) {
    const dr = after[i] - before[i], dg = after[i + 1] - before[i + 1], db = after[i + 2] - before[i + 2];
    const rr = to[i] - from[i], rg = to[i + 1] - from[i + 1], rb = to[i + 2] - from[i + 2];
    if (dr === rr && dg === rg && db === rb) continue;
    exact = false;
    // Grayscale rounds each endpoint.
    grayscale &&= dr === dg && dg === db && Math.abs(dr - (.2126 * rr + .7152 * rg + .0722 * rb)) <= 1;
    const y = 1 - (Math.floor(i / 4 / width) + .5 - box.y) / box.height * 2;
    shadow &&= Math.abs(y + .35) <= .05 &&
      Math.max(Math.abs(shadowTransmission * dr - rr), Math.abs(shadowTransmission * dg - rg),
        Math.abs(shadowTransmission * db - rb)) <= 1.5;
    if (!grayscale && !shadow) return 'different';
  }
  return exact ? 'exact' : grayscale ? 'grayscale' : 'shadow';
}

function observe(frames, reference, width, box, renderer) {
  const { initial, idle, pointer, hold, return: back } = frames;
  const { changedPixels, outside } = compareOpening(initial, reference.initial, width, box);
  const pointerChanged = !pointer.equals(initial);
  const delta = (a, b) => renderer === 'unverified' ? 'unverified'
    : compareChange(frames[a], frames[b], reference[a], reference[b], width, box);
  const deltas = { action: delta('initial', 'pointer'), hold: delta('initial', 'hold'), return: delta('hold', 'return') };
  const status = ok => renderer === 'unverified' ? 'unverified' : ok ? 'passed' : 'failed';
  const checks = {
    idle: status(idle.equals(initial)),
    action: status(pointerChanged && deltas.action !== 'different'),
    hold: status(!hold.equals(initial) && hold.equals(pointer) && deltas.hold !== 'different'),
    return: status(!back.equals(hold) && back.equals(initial) && deltas.return !== 'different'),
  };
  return {
    renderer, changedPixels, outside, pointerChanged,
    still: status(changedPixels === 0), ...checks,
    response: status(Object.values(checks).every(value => value === 'passed')),
    deltas,
    matchesReference: Object.fromEntries(Object.entries(frames).map(([key, frame]) => [key, frame.equals(reference[key])])),
  };
}

const html = await readFile(new URL('material.html', import.meta.url));
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type':'text/html' }).end(html);
});
const browser = await chromium.launch({ channel: process.env.STYLE_CHROME === '1' ? 'chrome' : 'chromium' });
const baseline = {};
const summary = {};
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await save('brief.txt', 'Keep the same subject, pose, lighting and framing. Preserve all visible surface details.');
  for (const [variant, control] of Object.entries(expected)) {
    const url = `http://127.0.0.1:${server.address().port}/${variant}`;
    summary[variant] = {};
    for (const [profile, [width, height]] of Object.entries(profiles)) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      await page.goto(url);
      const renderer = await page.title();
      const box = await page.locator('canvas').boundingBox();
      if (variant === 'unavailable') {
        assert.equal(renderer, 'unverified');
        assert.equal(await page.locator('canvas').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(128, 128, 128)');
      } else {
        assert.ok(renderer && renderer !== 'unverified', 'WebGL unavailable. Material fidelity is inconclusive.');
      }
      const shot = async state => {
        assert.equal(await page.evaluate(() => scrollY), 0);
        return PNG.sync.read(await page.screenshot({ path: join(cwd, `${variant}-${profile}-${state}.png`) })).data;
      };
      const frames = { initial: await shot('initial'), idle: await shot('idle') };
      await page.mouse.move(width / 2, height / 2);
      frames.pointer = await shot('pointer');
      frames.hold = await shot('hold');
      await page.mouse.move(0, 0);
      frames.return = await shot('return');
      await page.close();
      if (variant === 'reference') baseline[profile] = frames;
      const result = observe(frames, baseline[profile], width, box, renderer);
      summary[variant][profile] = result;
      const label = `${variant} ${profile}`;
      assert.ok(frames.idle.equals(frames.initial), `${label} drifted before entry`);
      assert.ok(frames.hold.equals(frames.pointer), `${label} drifted while held`);
      assert.ok(frames.return.equals(frames.initial), `${label} failed to settle after exit`);
      assert.equal(result.still, control.still, `${label} still`);
      assert.equal(result.idle, control.response === 'unverified' ? 'unverified' : 'passed', `${label} idle`);
      for (const key of ['action', 'hold', 'return', 'response']) {
        assert.equal(result[key], control.response, `${label} ${key}`);
      }
      assert.equal(result.pointerChanged, control.response === 'passed', `${label} pointer`);
      if (control.region) assert.equal(result.outside[control.region], 0, `${label} changed outside ${control.region}`);
      for (const [key, delta] of Object.entries(result.deltas)) assert.equal(delta, control.delta, `${label} ${key} delta`);
      if (variant === 'gray') {
        const center = 4 * (Math.floor(height / 2) * width + Math.floor(width / 2));
        assert.equal(new Set(frames.initial.subarray(center, center + 3)).size, 1);
      }
    }
    await run('extract', url, '--no-motion-video', '--out', variant, '--settle-ms', '400');
    for (const profile of Object.keys(profiles)) {
      assert.ok((await pixels(`${variant}/${profile}-initial.png`)).equals(await pixels(`${variant}-${profile}-initial.png`)),
        `${profile} ${variant} capture differs from painted input`);
    }
    await run('analyze', variant, '--no-model', '--out', `${variant}-analysis`);
    await run('export-spec', variant, '--out', `${variant}-spec`);
    await run('reuse', `${variant}-spec/portable-spec.json`, '--brief', 'brief.txt', '--out', `${variant}-handoff`);
    if (variant === 'reference') {
      await save('plan.json', await run('visual-plan', variant));
      continue;
    }
    const report = await run('visual-check', variant, '--plan', 'plan.json');
    await save(`${variant}.json`, report);
    const { checks } = JSON.parse(report);
    for (const profile of Object.keys(profiles)) {
      const rows = checks.filter(row => row.profile === profile);
      assert.ok(rows.length);
      const subject = rows.find(row => row.role === 'dominantMediaBox' && row.property === 'subjectPresence');
      for (const property of ['centerX', 'widthPct', 'topPct', 'heightPct']) {
        assert.equal(rows.find(row => row.role === 'dominantMediaBox' && row.property === property)?.status, 'passed');
      }
      assert.ok(control.subject.includes(subject?.status), `${variant} ${profile} subject: ${subject?.status}`);
      if (variant === 'same') assert.ok(rows.every(row => row.status === 'passed'));
      Object.assign(summary[variant][profile], {
        subject: subject?.status,
        sameOpeningSummary: isDeepStrictEqual(await opening('reference', profile), await opening(variant, profile)),
        passed: rows.filter(row => row.status === 'passed').length,
        exceptions: rows.filter(row => row.status !== 'passed'),
      });
    }
    for (const file of ['spec/portable-spec.json', 'handoff/prompt.md']) {
      summary[variant][file] = await read(`reference-${file}`) === await read(`${variant}-${file}`) ? 'same' : 'different';
    }
    console.log(variant, summary[variant]);
  }
  await save('summary.json', JSON.stringify(summary, null, 2));
} finally {
  server.close();
  await browser.close();
}
