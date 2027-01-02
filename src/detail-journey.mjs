import { setTimeout as wait } from 'node:timers/promises';
import { createMatcher } from './detail-anchors.mjs';

const states = ['opening', 'detail', 'pose', 'return'];
const holdMs = 240;

function instrument() {
  let failure, target, receipt;
  const reject = reason => { failure ??= reason; };
  for (const event of ['scroll', 'resize', 'pagehide', 'securitypolicyviolation']) {
    addEventListener(event, () => reject(event), true);
  }
  window.open = () => { reject('popup'); return null; };
  window.navigation?.addEventListener('navigate', event => {
    reject('navigation');
    if (event.cancelable) event.preventDefault();
  });

  function locate(selector) {
    const buttons = document.querySelectorAll(selector);
    const button = buttons[0];
    if (buttons.length !== 1 || !(button instanceof HTMLButtonElement) ||
        button.type !== 'button' || button.form ||
        button.closest('form,a,[download],[inert],:disabled,[aria-disabled="true"]') ||
        !button.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
    const { left, top, width, height } = button.getBoundingClientRect();
    const x = Math.floor(left + width / 2), y = Math.floor(top + height / 2);
    if (!width || !height || !button.contains(document.elementFromPoint(x, y))) return;
    return { button, selector, x, y, left, top, width, height };
  }

  function check() {
    if (scrollX || scrollY) reject('scroll');
    if (document.querySelector('[aria-busy="true"],[data-loading="true"],progress:indeterminate') ||
        document.fonts.status === 'loading') reject('busy');
    if (target) {
      const current = locate(target.selector);
      if (!current || Object.keys(current).some(key => current[key] !== target[key])) reject('unstable-target');
    }
  }

  function monitor() {
    check();
    if (!failure) requestAnimationFrame(monitor);
  }
  addEventListener('load', () => requestAnimationFrame(monitor), { once: true });
  for (const type of ['pointerdown', 'click']) {
    addEventListener(type, event => {
      if (!event.isTrusted) return;
      check();
      if (!target?.button.contains(event.target) || failure) {
        reject('wrong-target');
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (type === 'pointerdown') {
        receipt = { pointer: event.pointerType, x: target.x, y: target.y };
      } else {
        if (receipt) receipt.trustedClick = true;
        target = null;
      }
    }, true);
  }
  window.detailProbe = selector => {
    if (selector) {
      receipt = null;
      target = locate(selector);
      if (!target) reject('unsafe-target');
    }
    check();
    return { failure, receipt, x: target?.x, y: target?.y, width: innerWidth, height: innerHeight };
  };
  document.currentScript.remove();
}

function fixture(html) {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
    "img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";
  const guard = `<meta http-equiv="Content-Security-Policy" content="${policy}"><script>(${instrument})();</script>`;
  return html.replace(/^(\s*<!doctype[^>]*>)?/i, prefix => prefix + guard);
}

export async function captureDetailJourney(browser, { html, profile, viewport, targets, regions, references }) {
  const confirmed = [], screens = {}, idleScreens = {}, receipts = [];
  const result = { profile, viewport, confirmed, screens, idleScreens, receipts, holdMs, firstGap: null };
  const mobile = profile === 'mobile';
  let context, timer, failure;
  const reject = reason => { failure ??= reason; };
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => { reject('timeout'); resolve(); }, 45_000);
  });

  async function run() {
    if (typeof html !== 'string' || (!mobile && profile !== 'desktop') ||
        !Array.isArray(targets) || targets.length !== 3 ||
        ![...targets].every(selector => typeof selector === 'string' && selector.trim())) {
      return reject('invalid-plan');
    }
    const match = createMatcher(viewport, regions, references);
    context = await browser.newContext({
      viewport, deviceScaleFactor: 1, hasTouch: mobile, isMobile: false,
      offline: true, acceptDownloads: false, serviceWorkers: 'block',
    });
    if (failure) return context.close();
    await context.route('**/*', route => { reject('request'); return route.abort(); });
    await context.routeWebSocket('**/*', socket => { reject('websocket'); return socket.close(); });
    const pages = await Promise.all(states.map(() => context.newPage()));
    context.on('page', popup => { reject('popup'); void popup.close().catch(() => {}); });
    const source = fixture(html);
    await Promise.all(pages.map(async page => {
      // Chromium can deliver its initial viewport resize after setContent installs the journey guard.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      page.on('download', download => { reject('download'); void download.cancel().catch(() => {}); });
      page.on('framenavigated', () => reject('navigation'));
      page.on('frameattached', () => reject('frame'));
      page.on('pageerror', () => reject('page-error'));
      return page.setContent(source, { timeout: 0 });
    }));

    async function probe(page, selector) {
      const sample = await page.evaluate(value => window.detailProbe(value), selector);
      if (sample.failure) reject(sample.failure);
      if (sample.width !== viewport.width || sample.height !== viewport.height) reject('viewport');
      if (failure) throw Error(failure);
      return sample;
    }

    async function snapshot(page, state) {
      const png = await page.screenshot({ timeout: 0 });
      await probe(page);
      if (!match(png, state)) {
        reject('anchor-mismatch');
        throw Error(failure);
      }
      return png;
    }

    async function sample(state, idleState = state) {
      return Promise.all(pages.map(page => snapshot(page, page === pages.at(-1) ? idleState : state)));
    }

    async function activate(page) {
      const { x, y } = await probe(page);
      if (mobile) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      const { receipt } = await probe(page);
      if (!receipt?.trustedClick || receipt.pointer !== (mobile ? 'touch' : 'mouse')) {
        reject('missing-receipt');
        throw Error(failure);
      }
      return receipt;
    }

    [screens.opening] = await sample('opening');
    confirmed.push('opening');
    for (const [index, selector] of targets.entries()) {
      const state = states[index + 1];
      await Promise.all(pages.map(async page => {
        const { x, y } = await probe(page, selector);
        if (!mobile) await page.mouse.move(x, y);
      }));
      await wait(holdMs);
      await sample(states[index]);
      const [receipt] = await Promise.all(pages.slice(0, -1).map(activate));
      receipts.push({ state, ...receipt });
      await wait(holdMs / 2);
      await sample(state, states[index]);
      await wait(holdMs / 2);
      const frames = await sample(state, states[index]);
      screens[state] = frames[0];
      idleScreens[state] = frames.at(-1);
      confirmed.push(state);
      await pages.pop().close();
    }
  }

  try {
    await Promise.race([run(), deadline]);
  } catch {
    reject('capture-failed');
  } finally {
    if (context) await Promise.race([context.close().catch(() => {}), deadline]);
    clearTimeout(timer);
  }
  if (confirmed.length < states.length) result.firstGap = { state: states[confirmed.length], reason: failure };
  return result;
}
