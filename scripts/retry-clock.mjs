import { openingClock } from '../src/entry-availability.mjs';

// Each retry fixture runs in a fresh CLI process. Keep Playwright's own timeouts on real time.
let elapsed = 0;
openingClock.now = () => elapsed;
openingClock.wait = async (page, ms) => {
  elapsed += ms * 2;
  await page.evaluate(time => window.advanceOpening?.(time), elapsed);
};
