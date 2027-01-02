import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const installed = process.env.ANTISLOP_PACKAGE;
const { captureDetailJourney } = await import(installed
  ? pathToFileURL(join(installed, 'src/detail-journey.mjs'))
  : '../src/detail-journey.mjs');

const states = ['opening', 'detail', 'pose', 'return'];
const targets = ['#enter', '#turn', '#back'];
const regions = {
  anchor: { x: 16, y: 16, width: 288, height: 48 },
  subject: { x: 16, y: 80, width: 288, height: 160 },
  emphasis: { x: 16, y: 256, width: 136, height: 80 },
  overlay: { x: 168, y: 256, width: 136, height: 80 },
};

function reference(viewport, subject, emphasis, overlay) {
  const png = new PNG(viewport);
  png.data.fill(255);
  function paint({ x, y, width, height }, color) {
    for (let row = y; row < y + height; row++) {
      const start = (row * viewport.width + x) * 4;
      png.data.fill(Buffer.from(`${color}ff`, 'hex'), start, start + width * 4);
    }
  }
  paint(regions.anchor, '222222');
  paint({ ...regions.subject, width: 144, x: subject === 'pose' ? 160 : 16 },
    subject === 'opening' ? 'ff0000' : '0000ff');
  paint(regions.emphasis, emphasis);
  paint(regions.overlay, overlay);
  return PNG.sync.write(png);
}

function fixture(profile, { enter = "show('detail')", turn = "show('pose')", back = "show('opening')", extra = '' }) {
  return `<!doctype html><style>
    body { margin:0; height:200vh; background:white }
    div, button { position:fixed; left:16px; background:#222 }
    #anchor { top:16px; width:288px; height:48px }
    #subject { top:80px; width:144px; height:160px; background:red }
    #emphasis, #overlay { top:256px; width:136px; height:80px }
    #emphasis { background:lime }
    #overlay { left:168px; background:white }
    .detail #subject, .pose #subject { background:blue }
    .pose #subject { left:160px }
    .detail #emphasis, .pose #emphasis { background:red }
    .detail #overlay, .pose #overlay { background:black }
    button { top:352px; width:80px; height:56px; border:0; outline:0; padding:0; -webkit-tap-highlight-color:transparent }
    #turn { left:120px } #back { left:224px }
  </style>
  <div id="anchor"></div><div id="subject"></div><div id="emphasis"></div><div id="overlay"></div>
  <button type="button" id="enter" onclick="${enter}"></button>
  <button type="button" id="turn" onclick="${turn}"></button>
  <button type="button" id="back" onclick="${back}"></button>
  ${extra}
  <script>
    function show(state) { document.body.className = state }
    document.addEventListener('click', event => {
      if (!event.isTrusted || event.pointerType !== '${profile === 'mobile' ? 'touch' : 'mouse'}')
        event.stopImmediatePropagation();
    }, true);
  </script>`;
}

const cases = [
  ['complete journey', null, {}],
  ['wrong opening', 'opening', { extra: '<style>#subject { background:black }</style>' }],
  ['index only', 'pose', { turn: "document.querySelector('#turn').textContent = '2'" }],
  ['no-op', 'detail', { enter: '' }],
  ['loading instead of detail', 'detail', { enter: "subject.textContent = 'Loading…'; subject.style.background = 'gray'" }],
  ['ambiguous target', 'detail', { targets: ['button', '#turn', '#back'] }],
  ['missing target', 'pose', { targets: ['#enter', '#missing', '#back'] }],
  ['navigation with matching paint', 'detail', { enter: "show('detail'); location.hash = 'outside'" }],
  ['external navigation', 'detail', { enter: "show('detail'); location.href = 'https://outside.invalid/'" }],
  ['scroll with matching fixed paint', 'detail', { enter: "show('detail'); window.scrollTo(0, 100)" }],
  ['resize during the journey', 'detail', { enter: "show('detail'); dispatchEvent(new Event('resize'))" }],
  ['interrupted after detail', 'pose', { turn: "show('opening')" }],
  ['stale overlay on return', 'return', { back: "show('opening'); overlay.style.background = 'black'" }],
];

for (const profile of ['desktop', 'mobile']) {
  test(`${profile} detail journey`, async t => {
    const browser = await chromium.launch({ channel: 'chromium' });
    t.after(() => browser.close());
    const viewport = { width: profile === 'mobile' ? 390 : 960, height: 640 };
    const references = {
      opening: reference(viewport, 'opening', '00ff00', 'ffffff'),
      detail: reference(viewport, 'detail', 'ff0000', '000000'),
      pose: reference(viewport, 'pose', 'ff0000', '000000'),
    };
    const scenarios = [...cases];
    if (profile === 'desktop') scenarios.push(['hover timer without click response', 'detail', {
      enter: '',
      extra: `<script>document.querySelector('#enter').onmouseenter = () => setTimeout(() => show('detail'), 400)</script>`,
    }]);
    if (profile === 'mobile') scenarios.push(['blocked tap', 'detail', {
      extra: '<div style="inset:340px 0 0;background:transparent"></div>',
    }]);
    for (const [name, gap, options] of scenarios) {
      await t.test(name, async () => {
        const result = await captureDetailJourney(browser, {
          html: fixture(profile, options), profile, viewport, targets: options.targets ?? targets, regions, references,
        });
        assert.equal(result.profile, profile);
        assert.deepEqual(result.confirmed, gap ? states.slice(0, states.indexOf(gap)) : states, result.firstGap?.reason);
        if (gap) {
          assert.equal(result.firstGap.state, gap);
          assert.match(result.firstGap.reason, /\S/);
        } else {
          assert.equal(result.firstGap, null);
          assert.deepEqual(result.receipts.map(event => event.pointer), Array(3).fill(profile === 'mobile' ? 'touch' : 'mouse'));
          for (const [index, state] of states.slice(1).entries()) {
            const idle = PNG.sync.read(result.idleScreens[state]);
            const active = PNG.sync.read(result.screens[state]);
            const pixel = (80 * viewport.width + 16) * 4;
            assert.equal(idle.data.readUInt32BE(pixel), PNG.sync.read(references[states[index]]).data.readUInt32BE(pixel));
            assert.notEqual(active.data.readUInt32BE(pixel), idle.data.readUInt32BE(pixel));
          }
        }
      });
    }
  });
}
