import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const output = await mkdtemp(join(tmpdir(), 'meridian-'));
const url = new URL('../examples/meridian/index.html', import.meta.url);
const red = [255, 66, 56];
const cyan = [32, 232, 255];
const profiles = [
  { width: 1440, height: 900, first: red, last: cyan },
  { width: 390, height: 844, first: cyan, last: red, touch: true }
];

function compareParts(actual, reference, degrees, color) {
  const angle = degrees * Math.PI / 180;
  const scale = actual.width / 800;
  for (const [name, distance, radius] of [['lens', 200, 45], ['accent', 125, 14], ['screw', 50, 10]]) {
    const cx = Math.round(actual.width / 2 + scale * distance * Math.sin(angle));
    const cy = Math.round(actual.height / 2 + scale * (60 - distance * Math.cos(angle)));
    const size = Math.floor(radius * scale);
    let changed = 0;
    for (let y = cy - size; y <= cy + size; y++) {
      for (let x = cx - size; x <= cx + size; x++) {
        const i = 4 * (y * actual.width + x);
        if ([0, 1, 2].some(c => Math.abs(actual.data[i + c] - reference.data[i + c]) > 16)) changed++;
      }
    }
    assert(changed < (2 * size + 1) ** 2 * 0.05, `${name} differs from master at ${degrees}°`);
    if (name === 'accent') {
      const i = 4 * (cy * actual.width + cx);
      assert(color.every((v, c) => Math.abs(actual.data[i + c] - v) < 12), 'wrong emphasis');
    }
  }
}

async function visit(browser, { width, height, first, last, touch }, mode) {
  const page = await browser.newPage({
    viewport: { width, height }, hasTouch: touch, isMobile: touch,
    reducedMotion: mode === 'reduced' ? 'reduce' : 'no-preference'
  });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:10Z'));
  await page.goto(url.href);
  if (mode === 'software') {
    assert(await page.evaluate(() => !document.createElement('canvas').getContext('webgl')));
  }
  const master = page.locator('#master');
  const slider = page.getByRole('slider');
  const button = name => page.getByRole('button', { name, exact: true });
  const shot = name => page.screenshot({ path: join(output, `${width}-${mode}-${name}.png`) });
  const arm = await page.locator('#rotor').evaluateHandle(node => node.cloneNode(true));
  const capture = async () => PNG.sync.read(await page.screenshot({ clip: await master.boundingBox() }));

  async function inspect(name, progress) {
    assert.equal(Number(await slider.inputValue()), progress);
    const label = progress < 50 ? 'Left' : progress > 50 ? 'Right' : 'Center';
    const caption = page.locator('output');
    assert(await caption.isVisible());
    const degrees = (progress - 50) * 7 / 10;
    const reading = `${label} ${degrees > 0 ? '+' : ''}${degrees}°`;
    assert.equal(await caption.innerText(), reading, `caption must read ${reading}`);
    await shot(name);
    const actual = await capture();
    const color = first.map((channel, i) => channel + (last[i] - channel) * progress / 100);
    const live = await page.locator('#rotor').evaluateHandle((node, { arm, degrees, color }) => {
      const reference = arm.cloneNode(true);
      reference.setAttribute('transform', `rotate(${degrees} 400 360)`);
      reference.querySelector('#accent').style.fill = `rgb(${color.join(',')})`;
      node.replaceWith(reference);
      return node;
    }, { arm, degrees, color });
    const expected = await capture();
    await page.locator('#rotor').evaluate((node, live) => node.replaceWith(live), live);
    compareParts(actual, expected, degrees, color);
  }

  await inspect('opening', 0);
  if (mode === 'live') {
    if (touch) await slider.tap();
    else for (let n = 0; n < 5; n++) await slider.press('PageUp');
    await inspect('middle', 50);
    await master.screenshot({ path: join(output, `${width}-master.png`) });
    const caption = page.locator('output');
    const current = await caption.evaluateHandle(node => {
      const stale = node.cloneNode(false);
      stale.textContent = 'Right 35°';
      node.replaceWith(stale);
      return node;
    });
    await assert.rejects(inspect('stale', 50), /caption must read Center/);
    await caption.evaluate((node, current) => node.replaceWith(current), current);
    for (const [id, transform, reason] of [
      ['rotor', 'rotate(-35 400 360)', /lens differs/],
      ['accent', 'translate(85 0)', /accent differs/],
      ['screw', 'translate(-55 0)', /screw differs/]
    ]) {
      const part = page.locator(`#${id}`);
      const saved = await part.getAttribute('transform');
      await part.evaluate((node, value) => node.setAttribute('transform', value), transform);
      await assert.rejects(inspect(`wrong-${id}`, 50), reason);
      await part.evaluate((node, value) => {
        if (value === null) node.removeAttribute('transform');
        else node.setAttribute('transform', value);
      }, saved);
    }
    await slider.press('Home');
    await button('Right').click();
    await page.clock.runFor(240);
    const position = Number(await slider.inputValue());
    assert(position > 0 && position < 100, 'expected partial travel');
    await inspect('interrupted', position);
    await button('Left').click();
    await page.clock.runFor(1600);
    await inspect('reversed', 0);
  }
  for (const [side, value] of [['Right', 100], ['Left', 0]]) {
    if (touch) await button(side).tap();
    else await button(side).click();
    if (mode !== 'reduced') await page.clock.runFor(1600);
    await inspect(side === 'Right' ? 'right' : 'return', value);
  }
  await page.close();
}

console.log(output);
for (const mode of ['live', 'reduced', 'software']) {
  const browser = await chromium.launch({ args: mode === 'software' ? ['--disable-gpu', '--disable-webgl'] : [] });
  try {
    for (const profile of profiles) await visit(browser, profile, mode);
    console.log(`${mode}: desktop and mobile passed`);
  } finally {
    await browser.close();
  }
}
