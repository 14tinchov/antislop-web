import { fingerprint, portableBrief, promptFor } from '../../src/style.mjs';
import { specialistFacts } from '../../src/specialist-facts.mjs';
import { specialistPrompt } from '../../src/specialists.mjs';
import pngjs from 'pngjs';
const { PNG } = pngjs;

export const navigationClaim = 'Reversible discrete navigation was observed';

export function prompts(profile, viewport, observations) {
  return capturePrompts({ [profile]: { viewport, ...observations } });
}

export function capturePrompts(runs) {
  const capture = { runs: Object.fromEntries(Object.entries(runs).map(([name, run]) => [name, {
    status: 'captured', height: run.viewport[1], samples: [], checkpoints: [], background: [],
    failures: [], css: { unreadable: 0 }, hover: { status: 'unavailable' }, ...run,
  }])) };
  const measured = fingerprint(capture);
  const brief = portableBrief(measured);
  const facts = specialistFacts(capture, measured);
  return [promptFor(brief), specialistPrompt(brief, { version: 2, facts, roles: {} })];
}

export async function pixel(page, y) {
  const { data } = PNG.sync.read(await page.screenshot({ clip: { x: 180, y, width: 1, height: 1 } }));
  return [...data.slice(0, 3)];
}
