import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { installHeroMotion, readHeroMotion, sampleHeroScroll } from '../src/hero-motion.mjs';

test('opening reveal and early scroll retain geometry, identity and lateral letter motion without source text', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await installHeroMotion(page);
  await page.goto(`data:text/html,${encodeURIComponent(`
    <style>
      body { margin: 0; height: 2200px; }
      section { position: sticky; top: 0; height: 600px; }
      .panel { width: 700px; height: 350px; background: #333;
        animation: reveal 900ms linear both; }
      @keyframes reveal {
        from { clip-path: inset(40% 45%); }
        to { clip-path: inset(0% 0%); }
      }
      svg { width: 100%; height: 100%; }
      h1 { margin: 0; font-size: 80px; }
      span { display: inline-block; }
    </style>
    <section>
      <div class="panel"><svg><rect width="100%" height="100%" fill="orange"/></svg></div>
      <h1><span>PRIVATE</span><span>LETTERS</span></h1>
    </section>
    <script>
      addEventListener('scroll', () => {
        const [a, b] = document.querySelectorAll('span');
        a.style.transform = 'translateX(' + -scrollY * 1.5 + 'px)';
        b.style.transform = 'translateX(' + scrollY * 1.5 + 'px)';
        a.style.opacity = b.style.opacity = Math.max(0, 1 - scrollY / 300);
      });
    </script>
  `)}`);
  await page.waitForTimeout(1200);
  const opening = await readHeroMotion(page);
  const panel = opening.flatMap(frame => frame.targets).find(target =>
    target.role === 'visual' && target.clip?.kind === 'inset' && target.box[2] === 700);
  assert.ok(panel, 'the rectangular artwork wrapper is captured');
  const reveal = opening.flatMap(frame => frame.targets.filter(target => target.id === panel.id));
  assert.ok(reveal.some(target => target.clip.values[0][0] > 20));
  assert.ok(reveal.some(target => target.clip.values[0][0] === 0));

  await page.evaluate(() => scrollTo(0, 35));
  const scroll = await sampleHeroScroll(page);
  assert.equal(await page.evaluate(() => scrollY), 35);
  assert.ok(scroll.some(frame => frame.y >= 500));
  assert.equal(scroll.at(-1).y, 0);
  assert.ok(scroll.some((frame, index) => index && frame.y === scroll[index - 1].y &&
    frame.ms > scroll[index - 1].ms), 'there are dwell observations');

  const first = scroll[0].targets.filter(target => target.role === 'text');
  assert.ok(first.length >= 2);
  const peak = scroll.find(frame => frame.y >= 400);
  const displacements = first.map(target => {
    const moved = peak.targets.find(other => other.id === target.id);
    assert.ok(moved, 'the same letter group remains identifiable even when it leaves the viewport');
    assert.equal(moved.opacity, 0);
    assert.ok(moved.transform);
    return moved.box[0] - target.box[0];
  });
  assert.ok(displacements.some(x => x < -300));
  assert.ok(displacements.some(x => x > 300));
  for (const target of first) {
    const restored = scroll.at(-1).targets.find(other => other.id === target.id);
    assert.equal(restored.opacity, 1);
    assert.equal(restored.box[0], target.box[0]);
  }
  assert.ok(!JSON.stringify({ opening, scroll }).match(/PRIVATE|LETTERS|orange|panel/));
});
