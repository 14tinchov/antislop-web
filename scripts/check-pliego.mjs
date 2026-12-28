import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const root = new URL('../examples/pliego/', import.meta.url);
const output = await mkdtemp(join(tmpdir(), 'pliego-'));
const profiles = [
  { width: 1440, height: 900, box: [540, 0, 900, 900] },
  { width: 768, height: 1024, box: [48, 224, 720, 760] },
  { width: 390, height: 844, box: [0, 210, 390, 530] }
];
const issues = ['marea', 'surco'];
const sources = await Promise.all(issues.map(id => readFile(new URL(`${id}.svg`, root), 'utf8')));
const failures = [];

function difference(before, after) {
  const a = PNG.sync.read(before).data;
  const b = PNG.sync.read(after).data;
  assert.equal(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if ([0, 1, 2].some(c => Math.abs(a[i + c] - b[i + c]) > 12)) changed++;
  }
  return changed;
}

async function swapArt(page, id) {
  return page.evaluate(({ sources, index }) => {
    const docs = sources.map(xml => new DOMParser().parseFromString(xml, 'image/svg+xml'));
    const target = docs[index];
    const other = docs[1 - index];
    for (const definition of other.querySelectorAll('defs > [id]')) {
      if (!target.getElementById(definition.id)) target.querySelector('defs').append(definition);
    }
    target.getElementById('illustration').replaceWith(other.getElementById('illustration'));
    return new XMLSerializer().serializeToString(target);
  }, { sources, index: issues.indexOf(id) });
}

async function inspect(page, id, state) {
  const name = `${page.viewportSize().width}-${id}-${state}`;
  const shot = suffix => page.screenshot({ animations: 'disabled', path: join(output, `${name}${suffix}.png`) });
  await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
  const actual = await shot('');
  const images = page.locator('figure img:visible');
  const original = await images.evaluateAll(nodes => nodes.map(img => img.src));
  const replace = async urls => images.evaluateAll((nodes, urls) => Promise.all(nodes.map((img, i) => {
    img.src = urls[i];
    return img.decode();
  })), urls);
  const expected = new URL(`${id}.svg`, root).href;
  await replace(original.map(() => expected));
  const correct = await page.screenshot({ animations: 'disabled' });
  const mismatch = difference(actual, correct);
  assert(mismatch < 50, `${name}: wrong publication (${mismatch} pixels)`);
  const control = `data:image/svg+xml,${encodeURIComponent(await swapArt(page, id))}`;
  await replace(original.map(() => control));
  const swapped = await shot('-swapped');
  assert(difference(correct, swapped) > 500, `${name}: swapped illustration went undetected`);
  await replace(original);
  return actual;
}

async function checkLight(page, box) {
  const figure = page.locator('figure');
  const { x, y, width, height } = await figure.boundingBox();
  assert.deepEqual([x, y, width, height].map(Math.round), box);
  const frame = async () => {
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
    return figure.screenshot();
  };
  const start = await frame();
  await page.mouse.move(x + width / 2, y + height / 2);
  assert(difference(start, await frame()) < 50, 'system reduced motion');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const toggle = page.getByRole('checkbox');
  await toggle.check();
  await page.mouse.move(x + width / 2, y + height / 2);
  assert(difference(start, await frame()) < 50, 'manual reduced motion');
  await toggle.uncheck();
  await page.mouse.move(x + width / 2, y + height / 2);
  const center = await frame();
  assert(difference(start, center) > 500, 'highlight entry');
  await page.mouse.move(x + width * .75, y + height * .3);
  await page.mouse.down();
  const held = await frame();
  assert(difference(center, held) > 500, 'highlight follows pointer');
  await page.mouse.move(x + width / 2, y + height / 2);
  assert(difference(held, await frame()) < 50, 'highlight hold');
  await page.mouse.up();
  assert(difference(start, await frame()) < 50, 'highlight return');
}

async function visit(browser, { box, ...viewport }) {
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
  page.setDefaultTimeout(4000);
  page.on('pageerror', error => failures.push(error.message));
  page.on('requestfailed', request => failures.push(request.url()));
  await page.route(/^https?:/, route => {
    failures.push(route.request().url());
    return route.abort();
  });
  const button = text => page.getByRole('button', { name: new RegExp(text, 'i') });
  await page.goto(new URL('index.html', root).href);
  await checkLight(page, box);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const id of issues) {
    await button(id).press('Enter');
    const standalone = page.waitForEvent('popup');
    await page.getByRole('link', { name: /Ver lámina/ }).press('Enter');
    const sheet = await standalone;
    await sheet.waitForLoadState();
    assert.equal(sheet.url(), new URL(`${id}.svg`, root).href);
    const bounds = await sheet.locator(':root').boundingBox();
    assert(bounds.width <= viewport.width && bounds.height <= viewport.height,
      `${id}: standalone ${bounds.width}×${bounds.height} exceeds ${viewport.width}×${viewport.height}`);
    await sheet.screenshot({ path: join(output, `${viewport.width}-${id}-master.png`) });
    await sheet.close();
    const cover = await inspect(page, id, 'cover');
    for (const [label, state] of [['Cabecera', 'masthead'], ['Ilustración', 'illustration']]) {
      await button(label).press('Enter');
      await button('Volver').waitFor();
      const detail = await inspect(page, id, state);
      assert(difference(cover, detail) > 500, `${id}: detail did not open`);
      await button('Volver').press('Enter');
      await button(label).waitFor();
      assert(await button(label).evaluate(node => node === document.activeElement));
      assert.equal(await button(id).getAttribute('aria-pressed'), 'true');
      await inspect(page, id, `return-${state}`);
    }
  }
  await page.close();
}

console.log(output);
const browser = await chromium.launch();
try {
  for (const viewport of profiles) await visit(browser, viewport);
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
