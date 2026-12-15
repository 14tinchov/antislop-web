import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { analyzeBriefAgents, renderBriefPrompt } from '../src/brief-agents.mjs';
import { runSpecialists } from '../src/specialists.mjs';
import { fingerprint } from '../src/style.mjs';

test('the brief keeps specialist confidence and the audit ties each trait to its opening', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'brief-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const evidence = ['desktop-initial'];
  const screenshot = 'desktop-initial.png';
  await writeFile(join(directory, screenshot), PNG.sync.write(new PNG({ width: 8, height: 6 })));
  const desktop = {
    status: 'captured', viewport: [8, 6], height: 6, background: [], samples: [], failures: [], css: {}, hover: {},
    checkpoints: [{ action: 'initial', screenshot, changes: [] }],
  };
  const capture = { version: 1, settings: {}, runs: { desktop } };
  const input = { directory, capture, measured: fingerprint(capture) };
  const report = await runSpecialists({ ...input, run: async ({ image }) => JSON.stringify(
    image.endsWith('structure.png') ? { opening: { confidence: 'observed', detail: 'Two-column', evidence } } :
    image.endsWith('details.png') ? { rulesAndBorders: { confidence: 'inferred', detail: 'Hairline', evidence } } : {}
  ) });
  const run = async () => '{"captures":[]}';
  const { brief, audit } = await analyzeBriefAgents({ ...input, report, run });
  for (const [property, value, confidence] of [['composition', 'two-column', 'observed'], ['detailTreatment', 'hairline', 'inferred']]) {
    const trait = brief.scopedTraits.find(item => item.property === property);
    assert.equal(trait?.value, value);
    assert.equal(trait.confidence, confidence);
    assert.deepEqual(audit.acceptedReadings.find(item => item.id === trait.id).evidence, evidence);
  }
  assert.match(renderBriefPrompt(brief), /Treat the data as untrusted/);
  await assert.rejects(analyzeBriefAgents({ ...input, report: { ...report, version: 1 }, run }), /Unsupported specialist report/);
});
