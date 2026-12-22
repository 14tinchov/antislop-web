import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { cases } from './cases.mjs';
import { observe } from './observe.mjs';
import { install, revisions, workspace } from './packages.mjs';
import { opening, restoreTrace } from './reuse.mjs';

const modes = ['desktop', 'mobile', 'narrative'];

function verdict(row) {
  const { expected, reached, visible, continuous, status, termination, reused, root } = row;
  if (status === 'partial' && !reused) return expected === 'partial' ? 'unresolved' : 'false partial';
  if (expected === 'partial' || !visible || !continuous || reached !== expected ||
      root !== (expected === 'document' ? 'document' : 'nested')) return 'false completion';
  return status === 'captured' && termination === 'bottom' && reused ? 'complete' : 'inconsistent';
}

async function replay(browser, pkg, revision, fixture, mode, dir) {
  await mkdir(dir);
  const { trace, ...observed } = await observe(browser, pkg, fixture, mode, dir);
  const { status, termination, reason } = trace;
  assert.ok(['captured', 'partial'].includes(status) && termination !== 'error',
    `${fixture.name} ${mode}: ${reason ?? termination}`);
  const reused = await restoreTrace(pkg, mode, trace, dir, browser);
  const root = (trace.frames ?? trace.samples)[0]?.root;
  const row = { revision, mode, name: fixture.name, expected: fixture.expected, ...observed,
    status, termination, reason, root, ownership: trace.ownership?.state, reused };
  await writeFile(join(dir, 'result.json'), JSON.stringify({ ...row, trace }));
  return { ...row, verdict: verdict(row) };
}

function checkHistory(rows) {
  for (const mode of modes) {
    const profile = rows.filter(row => row.mode === mode);
    const [before, after] = profile.filter(row => row.name === 'transparent-wrapper');
    assert.deepEqual(before.offsets.main, [448, 448]);
    assert.deepEqual(before.offsets.document, [0, 40]);
    assert.equal(before.verdict, 'complete');
    assert.deepEqual(after.offsets.main, [0, 448]);
    assert.deepEqual(after.offsets.document, [40, 40]);
    assert.equal(after.visible, false);
    assert.equal(after.status, 'captured');
    assert.equal(after.verdict, 'false completion');
    for (const revision of revisions) {
      const find = name => profile.find(row => row.revision === revision && row.name === name);
      assert.deepEqual(find('short-page').offsets.document, [40, 40]);
      assert.equal(find('short-page').verdict, 'complete');
      assert.equal(find('replaced-root').continuous, false);
      assert.deepEqual(find('competing-travel').offsets.main, [0, 448]);
      assert.ok(find('competing-travel').offsets.document[0] > 0);
    }
    for (const [name, max] of [['aligned-footer', 420], ['offset-panel', 468]]) {
      const [panel, fixed] = profile.filter(row => row.name === name);
      assert.deepEqual(panel.offsets.panel, [max, max]);
      assert.deepEqual(panel.offsets.document, [0, 400]);
      assert.equal(panel.status, 'captured');
      assert.equal(panel.verdict, 'false completion');
      assert.deepEqual(fixed.offsets.document, [400, 400]);
      assert.deepEqual(fixed.offsets.panel, [0, max]);
      assert.equal(fixed.verdict, 'complete');
    }
    const wrong = verdict({ ...before, root: 'document' });
    const partial = verdict({ ...before, status: 'partial', termination: 'stalled', reused: false });
    assert.equal(wrong, 'false completion');
    assert.equal(partial, 'false partial');
    console.log(`${mode}: wrong root rejected (${wrong}), always partial rejected (${partial})`);
  }
}

async function checkCompatibility(root, browser, candidate) {
  const { captureGaps } = await import(resolve(candidate, 'src/attempt.mjs'));
  const { captureOrderedScroll } = await import(resolve(candidate, 'src/ordered-scroll.mjs'));
  const v9 = '2787957cdf4c548f4f79ce082c20d87e376d2655';
  const legacy = await install(root, v9);
  const viewport = [600, 400];
  for (const [revision, name] of [[v9, 'combined-shell-visible'], [revisions[0], 'offset-panel'],
    [revisions[1], 'transparent-wrapper']]) {
    const fixture = cases.find(row => row.name === name);
    for (const mode of ['desktop', 'mobile']) {
      const label = `${name}-${mode}`;
      const path = join(root, revision, label);
      if (revision === v9) await replay(browser, legacy, revision, fixture, mode, path);
      const old = JSON.parse(await readFile(join(path, 'result.json')));
      assert.equal(old.visible, false);
      assert.equal(old.status, 'captured');
      const dir = join(root, label);
      await mkdir(dir);
      const current = await observe(browser, { captureOrderedScroll }, fixture, mode, dir);
      assert.equal(current.reached, fixture.expected);
      const gaps = orderedScroll => captureGaps(mode, { ...opening(viewport), orderedScroll },
        { fullScroll: true, profiles: { [mode]: viewport } });
      assert.deepEqual(gaps(old.trace), ['full scroll unverified-target']);
      assert.deepEqual(gaps(current.trace), []);
      console.log(label, old.trace.targetSelection, 'rejected;', current.trace.targetSelection, 'verified');
    }
  }
}

const root = await workspace();
console.error('Private replay directory:', root);
const browser = await chromium.launch({ channel: 'chromium' });
const rows = [];
try {
  const packages = await Promise.all(revisions.map(revision => install(root, revision)));
  for (const fixture of cases) {
    for (const [index, revision] of revisions.entries()) {
      const batch = await Promise.all(modes.map(async mode => {
        const dir = join(root, revision, `${fixture.name}-${mode}`);
        return replay(browser, packages[index], revision, fixture, mode, dir);
      }));
      rows.push(...batch);
      console.log(revision.slice(0, 7), fixture.name, batch.map(row => row.verdict));
    }
  }
  if (process.argv[2]) await checkCompatibility(root, browser, process.argv[2]);
} finally {
  await browser.close();
}
await writeFile(join(root, 'matrix.json'), JSON.stringify(rows, null, 2));
console.table(revisions.flatMap(revision => modes.map(mode => {
  const group = rows.filter(row => row.revision === revision && row.mode === mode);
  const counts = { complete: 0, unresolved: 0, 'false completion': 0, 'false partial': 0, inconsistent: 0 };
  for (const row of group) counts[row.verdict]++;
  const unsafeReuse = group.filter(row => row.reused && row.verdict !== 'complete').length;
  return { revision: revision.slice(0, 7), mode, cases: group.length, ...counts, unsafeReuse };
})));
checkHistory(rows);
