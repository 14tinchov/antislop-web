import { swipeScene } from './scene-input.mjs';
import { forwardAction } from './scene-ownership.mjs';

export function trackNavigation(page) {
  const url = page.url();
  let changed = false;
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) changed = true;
  });
  return () => changed || page.url() !== url;
}

export function sceneSession(page, surface, { cdp, touch = false, virtualPoint, onInput, navigated }) {
  const { ownership } = surface;
  let pendingTouch = false, positioned = false;

  function observe(row) {
    if (navigated?.()) ownership.reason = 'navigation-changed';
    if (virtualPoint) return;
    const action = forwardAction(row);
    if (action === 'invalid' || row.max !== ownership.observations[0].max)
      ownership.reason ??= 'mixed-or-lost';
    if (ownership.binding === 'automatic' && action === 'bottom' && !row.exposed)
      ownership.reason ??= 'hidden-terminal';
    return ownership.reason ? 'stalled' : action;
  }

  async function preflight() {
    let previous, stable = 0;
    for (let i = 0; i < 16; i++) {
      const before = await surface.read.evaluate(read => read());
      const action = observe(before);
      if (action === 'stalled') return { action };
      stable = before.y === previous ? stable + 1 : 0;
      if (stable >= 2 || (!pendingTouch && action === 'advance')) {
        pendingTouch = false;
        return { action, before };
      }
      previous = before.y;
      await page.waitForTimeout(40);
    }
    return { action: 'stalled' };
  }

  async function dispatch(delta, retry = false) {
    const point = virtualPoint ?? await surface.point(touch ? delta : 0, retry);
    if (!point) return 'stalled';
    if (!touch && (!cdp || !positioned)) {
      await page.mouse.move(point.x, point.y);
      positioned = true;
    }
    if (!virtualPoint) {
      const { action, before } = await preflight();
      if (action === 'stalled' || (delta > 0 && action === 'bottom')) return action;
      if (delta < 0 && before.y === 0) return 'stalled';
      ownership.inputs.push({ before, delta });
    }
    if (navigated?.()) return 'navigation-changed';
    onInput(delta);
    if (touch) {
      await swipeScene(page, cdp, delta, point);
      pendingTouch = true;
    } else if (cdp) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX: 0, deltaY: delta });
    } else await page.mouse.wheel(0, delta);
    return 'sent';
  }

  return { dispatch, observe, preflight };
}
