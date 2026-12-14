import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';

test('the local example preserves responsive heading sizes without exporting source copy or URL', async t => {
  const root = await mkdtemp(join(tmpdir(), 'antislop-web-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'capture');
  const example = fileURLToPath(new URL('../examples/extract.mjs', import.meta.url));
  await promisify(execFile)(process.execPath, [example, output], { cwd: root });

  const evidence = JSON.parse(gunzipSync(await readFile(join(output, 'evidence.json.gz'))));
  const brief = JSON.parse(await readFile(join(output, 'brief.json'), 'utf8'));
  const prompt = await readFile(join(output, 'prompt.md'), 'utf8');
  assert.equal(evidence.version, 1);
  assert.match(evidence.target, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.doesNotMatch(prompt, /SentinelFND01|127\.0\.0\.1/);
  assert.deepEqual(JSON.parse(prompt.match(/```json([\s\S]*?)```/)[1]), brief);

  for (const [profile, viewport, size] of [
    ['desktop', [1440, 900], '72px'],
    ['tablet', [768, 1024], '72px'],
    ['mobile', [390, 844], '32px'],
  ]) {
    const run = evidence.runs[profile];
    assert.equal(run.status, 'captured', profile);
    assert.deepEqual(run.viewport, viewport, profile);
    const heading = run.samples.find(sample => sample.tag === 'h1');
    assert.equal(heading.text, 'SentinelFND01', profile);
    assert.equal(heading.type.fontSize, size, profile);
    assert.equal(brief.profiles[profile].typography.heading[0].size, size, profile);
  }
});
