import { PNG } from 'pngjs';

const rejection = /^(decline|reject all|reject optional|reject non-essential|only necessary|rechazar todo|rechazar)$/i;
const consentText = /cookies?|consentimiento|cookie consent/i;
const openMenu = /^(open menu|menu|open navigation|menú|abrir menú|打开目录)$/i;
const closeMenu = /^(close menu|close navigation|cerrar menú|关闭目录)$/i;
const menuPhases = [['early',80],['intermediate',250],['settled',1550]];
export const menuObservationMs = menuPhases.reduce((total, [, delay]) => total + delay, 0);
const safeMenuButton = el => !el.closest('form, label, [form], [formaction], [href], a, input, select, textarea, [contenteditable], [inert], [aria-disabled="true"], :disabled, [type="submit"], [type="reset"]')
  && !el.querySelector('form, label, button, a, input, select, textarea, [contenteditable], [role="button"], [role="link"]');

export function consentPanels() {
  const visible = el => {
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && b.bottom > 0 && b.right > 0 && b.top < innerHeight &&
      b.left < innerWidth && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  const buttons = 'button,[role="button"],input[type="button"],input[type="submit"]';
  const controls = `${buttons},a[href]`;
  const choice = /^(?:(?:accept|allow|decline|reject)(?: all| optional| non-essential)?(?: cookies)?|only necessary|manage (?:cookies|preferences)|cookie (?:preferences|settings)|(?:aceptar|rechazar)(?: todo| todas)?)$/i;
  const notice = /(?:^|[.!?:]\s+)(?:we use|(?:this|our|the) (?:web)?site uses|usamos|utilizamos) (?:third-party |optional |essential )?cookies\b|\b(?:agree|consent) to (?:our|the) use of cookies\b/i;
  const heading = /^(?:cookie (?:consent|notice)|consentimiento de cookies)[.:!?]?$/i;
  const shortLabel = /^(?:cookies?|cookie (?:preferences|settings)|consentimiento)[.:!?]?$/i;
  const editorial = 'article,main,nav,[role="navigation"]';
  const region = '[role="region"],section[aria-label],section[aria-labelledby]';
  const explicit = value => notice.test(value) || heading.test(value);
  const isChoice = control => visible(control) &&
    choice.test((control.ariaLabel || control.innerText || control.value || '').trim());
  const hasChoice = root => [...root.querySelectorAll(controls)].some(isChoice);
  const auxiliary = control => control.matches('a[href]')
    ? /^(?:privacy(?: policy)?|cookie policy|privacidad)$/i.test(control.innerText.trim())
    : /^(?:close|dismiss|×)$/i.test((control.ariaLabel || control.innerText || control.value || '').trim());
  const panels = [];
  for (const el of [...document.querySelectorAll('body *')].reverse()) {
    const dialog = el.matches('dialog,[role="dialog"]');
    if (!dialog && getComputedStyle(el).position !== 'fixed') continue;
    if (!visible(el) || el.matches('article,main') || panels.some(panel => el.contains(panel))) continue;
    const copy = new Map();
    const prose = new Set();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.data.trim() || node.parentElement.closest(buttons) || !visible(node.parentElement)) continue;
      const owner = node.parentElement.closest(editorial);
      if (owner && el.contains(owner)) continue;
      const link = node.parentElement.closest('a[href]');
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (!link) prose.add(parent);
        if (!copy.has(parent)) copy.set(parent, []);
        copy.get(parent).push(node.data);
        if (parent === el) break;
      }
    }
    const texts = [...prose].map(node => [node, copy.get(node).join(' ').replace(/\s+/g, ' ').trim()]);
    const signal = texts.find(([, text]) => explicit(text)) ?? texts.find(([, text]) => shortLabel.test(text));
    const dialogTopic = dialog && texts.some(([, text]) => /\b(?:cookies?|consentimiento)\b/i.test(text));
    if (!signal && !dialogTopic) continue;
    let panel = el;
    if (!dialog) {
      panel = signal[0];
      while (panel !== el) {
        const parent = panel.parentElement;
        if (parent.querySelector('article,main')) break;
        const siblings = [...parent.querySelectorAll(controls)].filter(node => !panel.contains(node) && !auxiliary(node));
        const ownsChoice = siblings.some(isChoice);
        if (panel.matches(region) && !ownsChoice) break;
        if (siblings.some(node => {
          const group = node.closest('header,nav,[role="navigation"],[role="banner"]');
          if (!group || group === parent || !parent.contains(group)) return false;
          if (group.matches('header,[role="banner"]')) return true;
          return !ownsChoice && !(parent.matches(region) && !hasChoice(panel));
        })) break;
        if (parent.matches('header,[role="banner"]') && siblings.some(control => !isChoice(control))) break;
        panel = parent;
      }
    }
    if (panel.querySelector('article,main')) continue;
    if ((signal && explicit(signal[1])) || hasChoice(panel)) panels.push(panel);
  }
  return panels;
}

async function state(page, panels, original = panels) {
  return page.evaluate(({ panels, original }) => ({
    viewport: [innerWidth, innerHeight], scroll: [scrollX, scrollY], height: document.documentElement.scrollHeight,
    dialogs: [...new Set([...panels, ...original])].filter(e => {
      const b = e.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && b.bottom > 0 && b.right > 0 && b.top < innerHeight &&
        b.left < innerWidth && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }).map(e => {
      const b = e.getBoundingClientRect();
      return { box: [b.x, b.y, b.width, b.height], buttons: e.querySelectorAll('button').length };
    }).slice(0, 12),
  }), { panels, original });
}

const comparable = (a, b) => a.viewport.every((n, i) => n === b.viewport[i]) &&
  a.scroll.every((n, i) => Math.abs(n - b.scroll[i]) <= 2) && a.height === b.height;

export async function observeConsent(page, screenshot = async () => null) {
  const panels = await page.evaluateHandle(consentPanels);
  let buttons = [];
  try {
    const before = await state(page, panels);
    if (!before.dialogs.length) return { status: 'not-observed' };
    const beforeScreenshot = await screenshot('consent-before');
    const unresolved = { status: 'changed-or-inconclusive', before, beforeScreenshot };
    if (before.dialogs.length !== 1) return unresolved;
    const dialog = page.getByRole('dialog').filter({ hasText: consentText });
    buttons = await dialog.getByRole('button', { name: rejection }).filter({ visible: true }).elementHandles();
    if (buttons.length !== 1) return unresolved;
    const [button] = buttons;
    if (!await button.evaluate(safeMenuButton)) return unresolved;
    const label = await button.evaluate((el, panels) => {
      if (!el.matches('button') || el.closest('dialog,[role="dialog"]') !== panels[0] ||
          !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
      const b = el.getBoundingClientRect();
      if (!el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))) return null;
      return el.innerText.trim().replace(/\s+/g, ' ');
    }, panels);
    if (!rejection.test(label)) return unresolved;
    return await rejectConsent(page, button, panels, unresolved, screenshot);
  } finally {
    await Promise.all([panels, ...buttons].map(handle => handle.dispose()));
  }
}

async function rejectConsent(page, el, panels, unresolved, screenshot) {
  const context = page.context();
  const guard = route => {
    const r = route.request();
    return r.isNavigationRequest() || !['GET', 'HEAD'].includes(r.method()) ? route.abort() : route.fallback();
  };
  await context.route('**/*', guard);
  try {
    await el.click({ timeout: 1200 });
    await page.waitForTimeout(650);
    const current = await page.evaluateHandle(consentPanels);
    const after = await state(page, current, panels).finally(() => current.dispose());
    const afterScreenshot = await screenshot('consent-after');
    const dismissed = !after.dialogs.length && comparable(unresolved.before, after);
    return { ...unresolved, after, afterScreenshot, status: dismissed ? 'dismissed-comparable' : unresolved.status };
  } catch {
    return unresolved;
  } finally {
    await context.unroute('**/*', guard);
  }
}

export function consentFact(value) {
  return ['dismissed-comparable', 'changed-or-inconclusive', 'not-observed'].includes(value?.status) ?
    { status: value.status } : undefined;
}

async function navigationState(page, options = {}) {
  const panels = await page.evaluateHandle(consentPanels);
  return page.evaluate(({open,close,trigger,collect,controlled,parents,trackChoices,panels}) => {
    const triggerNames = [new RegExp(open,'i'),new RegExp(close,'i')];
    const candidates = [...document.querySelectorAll('a[href],button,[role="button"],[role="link"],[role="menuitem"]')];
    const controls = candidates.filter(e => {
      if (panels.some(panel => panel.contains(e))) return false;
      const b = e.getBoundingClientRect();
      const left = Math.max(0,b.left), top = Math.max(0,b.top);
      const right = Math.min(innerWidth,b.right), bottom = Math.min(innerHeight,b.bottom);
      return right > left && bottom > top && !e.matches(':disabled,[aria-disabled="true"]') &&
        e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
        e.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2));
    });
    const nonTriggers = controls.flatMap(e => {
      const label = (e.getAttribute('aria-label') || e.textContent || '').trim();
      return label && !triggerNames.some(re => re.test(label)) ? [{element:e,label}] : [];
    });
    const targets = (controlled ?? '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)).filter(Boolean);
    const regionSelector = 'nav,dialog,[role="navigation"],[role="dialog"],[role="menu"]';
    const regions = [...document.querySelectorAll(regionSelector)];
    const panel = (targets.length ? targets : regions).find(e => {
      const b = e.getBoundingClientRect();
      return b.left <= 2 && b.top <= 2 && b.right >= innerWidth - 2 && b.bottom >= innerHeight - 2 &&
        nonTriggers.some(({element}) => e.contains(element)) &&
        [.25,.75].every(x => [.25,.75].every(y =>
          e.contains(document.elementFromPoint(innerWidth*x,innerHeight*y))));
    });
    function bounds(element) {
      const b = element.getBoundingClientRect();
      const x = Math.max(0,Math.floor(b.left)), y = Math.max(0,Math.floor(b.top));
      return {x,y,width:Math.min(innerWidth,Math.ceil(b.right))-x,height:Math.min(innerHeight,Math.ceil(b.bottom))-y};
    }
    function probe(element) {
      const path = [];
      for (let e = element; e.parentElement; e = e.parentElement) {
        path.unshift(`:nth-child(${[...e.parentElement.children].indexOf(e)+1})`);
      }
      return {selector:':root>'+path.join('>'),clip:bounds(element)};
    }
    function regionScope(parent) {
      const region = parent.closest(`${regionSelector},header,[role="banner"]`) ?? parent;
      return JSON.stringify([region.localName,region.id,region.role,region.ariaLabel]);
    }
    if (collect === 'before') {
      for (const element of candidates) {
        const parent = element.parentElement;
        if (parent && !parents.has(parent)) parents.set(parent, {id:parents.size,scope:regionScope(parent)});
      }
    }
    const detached = new Map();
    if (collect === 'settled') {
      for (const [parent,{id,scope}] of parents) {
        if (parent.isConnected) continue;
        if (!detached.has(scope)) detached.set(scope, []);
        detached.get(scope).push(id);
      }
    }
    const probes = collect && nonTriggers.flatMap(({element,label}) => {
      if (collect === 'settled' && panel && !panel.contains(element)) return [];
      if (collect === 'settled' && targets.length && !targets.some(region => region.contains(element))) return [];
      const parent = element.parentElement;
      const prior = parents.get(parent);
      const ids = prior ? [prior.id] : detached.get(regionScope(parent)) ?? [];
      return [{...probe(element), keys:ids.map(id => JSON.stringify([id,label]))}];
    });
    return {viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY],height:document.documentElement.scrollHeight,
      controls:controls.length, navigationChoices:new Set(nonTriggers.map(({label}) => label)).size,fullViewportPanel:!!panel,
      ...(trackChoices && {identity: JSON.stringify(nonTriggers.map(({element,label}) =>
        [label, element.getAttribute('href'), probe(element).selector, targets.some(target => target.contains(element))]))}),
      ...(trigger && {triggerProbe:controls.includes(trigger) ? probe(trigger) : null, hasNotice:panels.length > 0}),
      ...(probes && {probes})};
  }, {open:openMenu.source,close:closeMenu.source,panels,...options}).finally(() => panels.dispose());
}

async function withoutPaint(page, selector, clip) {
  const masks = await page.evaluateHandle(css => [...document.querySelectorAll(css)].flatMap(element => {
    const mask = frame => element.animate([frame, frame], {duration:1, fill:'both'});
    const opacity = mask({opacity:0});
    return getComputedStyle(element).opacity === '0' ? [opacity] : [opacity, mask({filter:'opacity(0)'})];
  }), selector);
  try {
    return PNG.sync.read(await page.screenshot({clip, scale:'css', timeout:1000}));
  } finally {
    await masks.evaluate(animations => animations.forEach(animation => animation.cancel())).finally(() => masks.dispose());
  }
}

async function paintedBefore(page, choices, baseline) {
  const painted = new Set();
  if (!choices.length) return painted;
  const selectors = choices.map(choice => choice.selector).join(',');
  const hidden = await withoutPaint(page, selectors);
  if (hidden.width !== baseline.width || hidden.height !== baseline.height) throw new Error('Viewport changed');
  for (const {keys:[key],clip:{x,y,width,height}} of choices) {
    for (let row = y; row < y + height; row++) {
      const start = 4 * (row * baseline.width + x);
      const end = start + 4 * width;
      if (!baseline.data.subarray(start,end).equals(hidden.data.subarray(start,end))) {
        painted.add(key);
        break;
      }
    }
  }
  return painted;
}

function changedInk(normal, hidden, clip, baseline) {
  if (normal.width !== hidden.width || normal.height !== hidden.height) return false;
  if (!baseline) return !normal.data.equals(hidden.data);
  if (clip.x + normal.width > baseline.width || clip.y + normal.height > baseline.height) return false;
  for (let y = 0; y < normal.height; y++) {
    for (let x = 0; x < normal.width; x++) {
      const i = 4 * (y * normal.width + x);
      const j = 4 * ((clip.y + y) * baseline.width + clip.x + x);
      const pixel = normal.data.readUInt32LE(i);
      if (pixel !== hidden.data.readUInt32LE(i) && pixel !== baseline.data.readUInt32LE(j)) return true;
    }
  }
  return false;
}

async function hasPaint(page, probes, baseline, activationBaseline = baseline) {
  for (const {selector,clip} of probes) {
    const shot = async () => PNG.sync.read(await page.screenshot({
      clip, scale:'css', timeout:800, style:`${selector},${selector} :focus {outline:none!important}`,
    }));
    const normal = await shot();
    const hidden = await withoutPaint(page, selector, clip);
    if (!changedInk(normal, hidden, clip, baseline)) continue;
    if (activationBaseline !== baseline && !changedInk(normal, hidden, clip, activationBaseline)) continue;
    const restored = await shot();
    if (!baseline) {
      for (let i = 0; i < normal.data.length; i += 4) {
        const pixel = normal.data.readUInt32LE(i);
        if (pixel !== hidden.data.readUInt32LE(i) && pixel === restored.data.readUInt32LE(i)) return true;
      }
    } else if (normal.data.equals(restored.data)) return { selector, clip, pixels: normal.data };
  }
  return false;
}

async function visibleTriggerState(page, locator) {
  const trigger = await locator.elementHandle({ timeout: 650 });
  const {triggerProbe, ...state} = await navigationState(page, {trigger}).finally(() => trigger.dispose());
  return triggerProbe && await hasPaint(page, [triggerProbe]) ? state : null;
}

async function unchangedBeforeActivation(page, trigger, controlled, state, identity) {
  for (const [, delay] of menuPhases) {
    await page.waitForTimeout(delay);
    const current = await navigationState(page, {controlled, trackChoices:true});
    if (identity !== current.identity || !comparable(state, current) || current.controls !== state.controls ||
        current.navigationChoices !== state.navigationChoices || current.fullViewportPanel !== state.fullViewportPanel ||
        await trigger.count() !== 1 || !await trigger.evaluate(safeMenuButton)) return false;
  }
  return true;
}

export async function observeNamedNavigation(page, screenshot, touch = false) {
  const result = await replayNavigation(page, screenshot, touch ? 'tap' : 'keyboard');
  return result.status === 'keyboard-no-effect' ? replayNavigation(page, screenshot, 'click') : result;
}

async function replayNavigation(page, screenshot, method) {
  const touch = method === 'tap';
  const open = page.getByRole('button', { name: openMenu }).filter({ visible: true });
  const close = page.getByRole('button',{name:closeMenu}).filter({visible:true});
  if (await open.count() !== 1 || await close.count() !== 0 || !await open.evaluate(safeMenuButton) ||
    await open.getAttribute('aria-expanded') === 'true') return {status:'unavailable'};
  const context = page.context();
  const guard = route => {
    const r = route.request();
    return r.isNavigationRequest() || !['GET','HEAD'].includes(r.method()) ? route.abort() : route.fallback();
  };
  const url = page.url();
  await context.route('**/*', guard);
  let before, parents;
  try {
    const initial = await visibleTriggerState(page, open);
    if (!initial) return {status:'unavailable'};
    const controlled = await open.getAttribute('aria-controls', {timeout:650});
    if (!touch) await page.mouse.move(0, 0);
    parents = await page.evaluateHandle(() => new Map());
    const {probes:priorChoices,identity,...initialState} = await navigationState(page, {controlled, parents, collect:'before', trackChoices:true});
    before = initialState;
    if (!comparable(initial,before)) return {status:'inconclusive'};
    const baseline = PNG.sync.read(await page.screenshot({scale:'css',timeout:1000}));
    const priorPaint = await paintedBefore(page, priorChoices, baseline);
    if (!await open.evaluate(safeMenuButton)) return {status:'inconclusive'};
    let opened = 'click', activationBaseline = baseline;
    if (touch) {
      await open.tap({timeout:650});
      opened = 'tap';
    } else {
      if (method === 'keyboard') {
        if (initial.hasNotice) return {status:'inconclusive'};
        for (let i = 0; i < 20 && !(await open.evaluate(e => e === document.activeElement)); i++) await page.keyboard.press('Tab');
      }
      if (await open.count() !== 1 || !await open.evaluate(safeMenuButton) ||
          await open.getAttribute('aria-expanded') === 'true' || await close.count()) return {status:'inconclusive'};
      const keyboard = method === 'keyboard' && await open.evaluate(e => e === document.activeElement);
      if (!keyboard) await open.hover({timeout:650});
      if (!await unchangedBeforeActivation(page, open, controlled, before, identity) ||
          await close.count() || await open.getAttribute('aria-expanded') === 'true') return {status:'inconclusive', before};
      const previewState = await navigationState(page, {controlled, parents, collect:'before'});
      activationBaseline = PNG.sync.read(await page.screenshot({ scale: 'css', timeout: 1000 }));
      const preview = await paintedBefore(page, previewState.probes, activationBaseline);
      if ([...preview].some(key => !priorPaint.has(key))) return {status:'inconclusive', before};
      if (!await open.evaluate(safeMenuButton)) return {status:'inconclusive', before};
      if (keyboard) {
        if (!await open.evaluate(e => e === document.activeElement)) return {status:'inconclusive'};
        await page.keyboard.press('Enter');
        opened = 'keyboard';
      } else await open.click({timeout:650});
    }
    const samples = [];
    const frames = [];
    let probes;
    for (const [phase, delay] of menuPhases) {
      await page.waitForTimeout(delay);
      const {probes:choices,...sample} = await navigationState(page, {controlled, parents, collect:phase === 'settled' && phase});
      if (choices) probes = choices.filter(({keys}) => !keys.some(key => priorPaint.has(key))).slice(0,3);
      if (phase !== 'settled') frames.push(await page.screenshot({ scale: 'css', timeout: 1000 }));
      samples.push({phase,...sample,screenshot:await screenshot('navigation-'+phase)});
    }
    const settled = samples.at(-1);
    const expanded = page.getByRole('button',{name:/^(menu|menú)$/i}).and(page.locator('[aria-expanded="true"]')).filter({visible:true});
    const closeCount = await close.count();
    const closing = closeCount === 1 ? close : expanded;
    if (opened === 'keyboard' && controlled && !closeCount && url === page.url() &&
        samples.every(sample => comparable(before, sample) && sample.controls === before.controls &&
          sample.navigationChoices === before.navigationChoices && sample.fullViewportPanel === before.fullViewportPanel) &&
        await open.count() === 1 && await open.evaluate((el, id) => el === document.activeElement &&
          el.matches('button[type="button"][aria-expanded="false"]') && el.getAttribute('aria-controls') === id &&
          document.getElementById(id)?.matches('nav,[role="menu"],[role="navigation"],[role="menubar"]'), controlled)) {
      const last = await page.screenshot({ scale:'css', timeout:1000 });
      if ([...frames, last].every(frame => PNG.sync.read(frame).data.equals(activationBaseline.data))) {
        return {status:'keyboard-no-effect'};
      }
    }
    if (url !== page.url() || !comparable(before,settled) || closeCount > 1 ||
        await closing.count() !== 1 || !await closing.evaluate(safeMenuButton)) {
      return {status:'inconclusive',before,samples};
    }
    const revealed = await hasPaint(page, probes, baseline, activationBaseline).catch(() => false);
    if (revealed) {
      const closedPixels = regionPixels(activationBaseline, revealed.clip);
      for (const [i, frame] of frames.entries()) {
        const pixels = regionPixels(PNG.sync.read(frame), revealed.clip);
        samples[i].choiceRegion = pixels.equals(revealed.pixels) ? 'open' : pixels.equals(closedPixels) ? 'closed' : 'distinct';
      }
      settled.choiceRegion = 'open';
    }
    let closed = 'click';
    if (opened === 'keyboard') {
      await page.keyboard.press('Escape');
      await closing.waitFor({state:'hidden',timeout:900}).catch(() => {});
      if (await closing.count() === 0 || !await closing.isVisible()) closed = 'escape';
    }
    if (closed !== 'escape') {
      if (!await visibleTriggerState(page, closing) || !await closing.evaluate(safeMenuButton)) return {status:'inconclusive', before, samples};
      if (touch) {
        await closing.tap({timeout:650});
        closed = 'tap';
      } else {
        const prior = await navigationState(page, {controlled, trackChoices:true});
        await closing.hover({timeout:650});
        if (!await unchangedBeforeActivation(page, closing, controlled, settled, prior.identity)) return {status:'inconclusive', before, samples};
        if (revealed) {
          const current = await navigationState(page, {controlled, parents, collect:'settled'});
          const choice = current.probes.find(probe => probe.selector === revealed.selector);
          if (!choice || !await hasPaint(page, [choice], baseline, activationBaseline)) return {status:'inconclusive', before, samples};
        }
        await closing.click({timeout:650});
      }
    }
    let returned = await navigationState(page, {controlled});
    const restored = () => returned.controls===before.controls && returned.navigationChoices===before.navigationChoices &&
      returned.fullViewportPanel===before.fullViewportPanel && comparable(before,returned);
    for (let i = 0; i < 8 && !restored(); i++) {
      await page.waitForTimeout(250);
      returned = await navigationState(page, {controlled});
    }
    const focusReturned = await open.count() === 1 && await open.evaluate(e => e === document.activeElement && e.matches(':focus-visible'));
    const returnBaseline = focusReturned && opened === 'keyboard' ? activationBaseline : baseline;
    const paintRestored = revealed && await returnedToBaseline(page, revealed.clip, returnBaseline);
    return {status:paintRestored&&url===page.url()&&restored()&&
        !await closing.isVisible()?'observed-reversible':'inconclusive',
      before,samples,returned,paintRestored,controls:{open:opened,close:closed,focusReturned}, returnScreenshot:await screenshot('navigation-return')};
  } catch {
    return {status:'inconclusive',before};
  } finally {
    await parents?.dispose();
    await context.unroute('**/*',guard);
  }
}

function regionPixels(frame, { x, y, width, height }) {
  const region = new PNG({ width, height });
  PNG.bitblt(frame, region, x, y, width, height, 0, 0);
  return region.data;
}

async function returnedToBaseline(page, clip, baseline) {
  const original = regionPixels(baseline, clip);
  for (let attempt = 0; attempt < 4; attempt++) {
    const shot = PNG.sync.read(await page.screenshot({ clip, scale: 'css', timeout: 800 }));
    if (shot.data.equals(original)) return true;
    await page.waitForTimeout(150);
  }
  return false;
}

export async function paintedDisclosure(page, trigger, baseline) {
  const probe = await trigger.evaluate(el => {
    const id = el.getAttribute('aria-controls')?.trim();
    if (!id || /\s/.test(id)) return;
    const selector = `#${CSS.escape(id)}`;
    const panel = document.getElementById(id);
    if (!panel || panel.contains(el) || document.querySelectorAll(selector).length !== 1) return;
    if (!panel.matches('nav,[role="menu"],[role="navigation"],[role="menubar"]') &&
        !el.matches('[aria-haspopup="menu"],[aria-haspopup="true"]')) return;
    const rect = panel.getBoundingClientRect();
    const x = Math.max(0, Math.floor(rect.left)), y = Math.max(0, Math.floor(rect.top));
    const width = Math.min(innerWidth, Math.ceil(rect.right)) - x;
    const height = Math.min(innerHeight, Math.ceil(rect.bottom)) - y;
    if (width > 0 && height > 0) return { selector, clip: { x, y, width, height } };
  });
  if (!probe) return;
  const original = PNG.sync.read(baseline);
  if (await hasPaint(page, [probe], original)) return () => returnedToBaseline(page, probe.clip, original);
}

export function navigationFact(value) {
  if (value?.status !== 'observed-reversible' || !Array.isArray(value.samples) || value.paintRestored === false) return undefined;
  const validCount = n => Number.isSafeInteger(n) && n >= 0 && n <= 10000;
  const counts = [value.before?.controls,value.samples?.at(-1)?.controls,value.returned?.controls];
  if (!counts.every(validCount) || counts[0] !== counts[2]) return undefined;
  const phases = ['early', 'intermediate', 'settled'];
  const sampled = value.samples.length === phases.length && value.samples.every((row, i) =>
    row?.phase === phases[i] && validCount(row.controls));
  const {open,close,focusReturned} = value.controls ?? {};
  const controls = ['click','keyboard','tap'].includes(open) && ['click','escape','tap'].includes(close)
    ? {open,close,focusReturned:focusReturned === true} : undefined;
  return {status:'observed-reversible',visibleControls:counts,scrollUnchanged:true,
    ...(sampled && {samples:value.samples.map(({phase, controls, choiceRegion}) => ({
      phase, hitTestControls:controls, ...(['open', 'closed', 'distinct'].includes(choiceRegion) && { choiceRegion }),
    }))}),
    ...(value.paintRestored === true && {paintRestored:true}),
    ...(controls && {controls}),
    ...(!value.before?.fullViewportPanel && value.samples?.at(-1)?.fullViewportPanel === true && value.returned?.fullViewportPanel === false && {fullViewportPanel:true})};
}

export const cursorKeywords = 'auto default pointer crosshair help text move grab grabbing zoom-in zoom-out wait progress not-allowed copy alias cell context-menu'.split(' ');
const color = /^rgba?\([\d., ]{5,48}\)$/;
export const controlStyles = {
  color, backgroundColor: color, outlineColor: color, borderTopColor: color,
  outlineWidth: /^\d{1,3}(?:\.\d{1,4})?px$/,
  outlineStyle: /^(none|auto|solid|dotted|dashed|double)$/,
  opacity: /^(0(?:\.\d{1,8})?|1)$/,
  transform: /^(none|matrix(?:3d)?\([0-9eE+., -]{1,240}\))$/,
  textDecorationLine: /^(none|underline|line-through|overline)$/,
};

export function controlResponses(interactions, profile) {
  const responses = {};
  for (const [kind, flag, trigger, release] of [
    ['focus', 'focused', 'programmatic-focus', 'blur'], ['hover', 'hovered', 'pointer-enter', 'pointer-leave'],
  ]) {
    const row = interactions?.[kind];
    if (row?.status !== 'sampled' || !['button', 'link'].includes(row.role) || (profile === 'mobile' && kind === 'hover') ||
        row.method !== (kind === 'hover' ? 'hover' : 'locator-focus') ||
        row.trigger !== trigger || row.release !== release || row.before?.[flag] !== false || row.returned?.[flag] !== false ||
        !Array.isArray(row.samples) || row.samples.length !== 2 || !row.samples.every((sample, i) =>
          sample?.phase === ['early', 'held'][i] && sample[flag] === true)) continue;
    const states = [row.before, ...row.samples, row.returned];
    const action = { role: row.role, trigger, release };
    if (row.disclosureRestored === true && row.before.controlledVisible === false &&
        row.samples[1].controlledVisible === true && row.returned.controlledVisible === false) {
      responses[kind === 'hover' ? 'hoverDisclosure' : 'focusDisclosure'] = {
        ...action, before: 'closed', held: 'open', returned: 'closed',
      };
    }
    if (kind === 'hover' && states.every(s => cursorKeywords.includes(s.cursor)) &&
        row.samples.some(s => s.cursor !== row.before.cursor &&
          ![s.cursor, row.before.cursor].every(cursor => ['auto', 'default'].includes(cursor)))) {
      responses.cursor = { ...action, before: row.before.cursor,
        samples: row.samples.map(({ phase, cursor }) => ({ phase, cursor })), returned: row.returned.cursor };
    }
    if (row.before.paint !== 'baseline' || !states.every(s => ['baseline', 'changed'].includes(s.paint)) ||
        !row.samples.some(s => s.paint === 'changed')) continue;
    const keys = Object.keys(controlStyles).filter(key => states.every(s =>
      typeof s.styles?.[key] === 'string' && controlStyles[key].test(s.styles[key])) &&
      row.samples.some(s => s.paint === 'changed' && s.styles[key] !== row.before.styles[key]));
    const state = s => ({
      [flag]: s[flag], paint: s.paint,
      ...(kind === 'focus' && typeof s.focusVisible === 'boolean' && { focusVisible: s.focusVisible }),
      ...(keys.length && { styles: Object.fromEntries(keys.map(key => [key, s.styles[key]])) }),
    });
    responses[kind] = { ...action, before: state(row.before),
      samples: row.samples.map(s => ({ phase: s.phase, ...state(s) })), returned: state(row.returned) };
  }
  return Object.keys(responses).length ? responses : undefined;
}

export function singleScreenFact(run, profile) {
  const probe = profile === 'mobile' ? run.touch : run.wheel;
  const anchors = probe?.samples?.[0]?.anchors;
  const surface = probe?.samples?.[0]?.surfaceAnchors;
  const gestureTolerance = Math.max(16,run.viewport?.[1]*.05);
  return run.height === run.viewport?.[1] && probe?.context?.maxScrollY === 0 &&
    (probe.context.nestedMaxScrollY ?? 0) === 0 && probe.context.visibleScrollRegion === false && probe.status === 'sampled' &&
    probe.event?.trusted === true && probe.paintStable === true && probe.samples?.length >= 2 &&
    anchors?.length > 0 && anchors.every(Number.isFinite) && Array.isArray(surface) && surface.every(Number.isFinite) &&
    probe.samples.every(sample => sample.scrollY === 0 && (sample.nestedY === null || sample.nestedY === 0) &&
      sample.anchors?.length === anchors.length && anchors.every((y,i) =>
        Number.isFinite(sample.anchors[i]) && Math.abs(sample.anchors[i] - y) <= 2) &&
      sample.surfaceAnchors?.length === surface.length && surface.every((y,i) =>
        Number.isFinite(sample.surfaceAnchors[i]) && Math.abs(sample.surfaceAnchors[i] - y) <= gestureTolerance))
    ? true : undefined;
}

export function navigationInstructions(profiles) {
  const single = Object.entries(profiles).filter(([, row]) => row?.singleScreen).map(([name]) => name);
  const rows = Object.values(profiles);
  return [
    ...(single.length ? [
      `Single-screen document observed in the scroll test on ${single.join(' and ')}. For those profiles, do not add sections below the screen or introduce vertical scrolling that was not observed. Open the observed navigation states within the same viewport without changing pages.`,
    ] : []),
    ...(rows.some(row => row?.navigation?.status === 'observed-reversible') ? [
      'Reversible discrete navigation was observed. Start closed. Reveal the menu choices and close them at the same scroll position. Fill the viewport only where fullViewportPanel is true. Phase counts describe hit tests, not painted frames or animation timings. Do not copy the control count or labels.',
      'Where measured, follow choiceRegion in sample order. It compares pixels around one menu choice with the closed and open states. A distinct sample differs from both and does not establish an animation type.',
      ...['desktop', 'tablet', 'mobile'].flatMap(name => {
        const controls = profiles[name]?.navigation?.controls;
        if (!controls) return [];
        const open = { keyboard: 'Enter on the focused trigger', click: 'a mouse click', tap: 'a touch tap' }[controls.open];
        const close = { escape: 'Escape', click: 'a mouse click', tap: 'a touch tap' }[controls.close];
        return [`On ${name}, open the menu with ${open} and close it with ${close}.${controls.focusReturned ? ' Return focus to the trigger.' : ''}`];
      }),
    ] : []),
    ...(rows.some(row => row?.controlResponses) ? [
      'Apply controlResponses only to the sampled role and profile. Follow the trigger, early and held samples, then release. These observations do not establish exact timing or easing.',
    ] : []),
    ...(rows.some(row => row?.controlResponses?.hoverDisclosure) ? [
      'For hoverDisclosure, reveal the menu on pointer entry and hide it on pointer leave. Do not require a click.',
    ] : []),
    ...(rows.some(row => row?.controlResponses?.focusDisclosure) ? [
      'For focusDisclosure, reveal the menu on focus and hide it on blur. Programmatic focus does not establish Tab or Enter support.',
    ] : []),
    ...(rows.some(row => row?.controlResponses?.hover) ? [
      'On pointer entry reproduce the measured hover feedback. Restore the initial appearance on pointer leave only where returned.paint is baseline. Do not infer a click or tap.',
    ] : []),
    ...(rows.some(row => row?.controlResponses?.focus) ? [
      'Reproduce the measured focus treatment and its observed state on blur. Programmatic focus does not establish Tab navigation or keyboard activation. focusVisible records a pseudo-class, not proof of a visible ring.',
    ] : []),
    ...(rows.some(row => row?.controlResponses?.cursor) ? [
      'Use the measured CSS cursor over the control and respect the surrounding cursor on exit. Cursor keywords do not establish a painted effect or a custom pointer animation.',
    ] : []),
  ];
}
