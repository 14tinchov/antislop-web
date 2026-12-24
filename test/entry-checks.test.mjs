import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { compareEntry, entryPlan } from '../src/entry-checks.mjs';
import { reconcile, worksheet } from '../src/human-review.mjs';
import { visualPlan } from '../src/visual-checks.mjs';

function capture({ text = 100, visual = 400, distance = 40, duration = 200, id = 1, curve = t => t } = {}) {
  const viewport = [900, 600];
  const opening = [];
  for (let ms = 0; ms <= 900; ms += 50) {
    const progress = start => start === null ? 1 : Math.max(0, Math.min(1, (ms - start) / duration));
    opening.push({ ms, viewport, x: 0, y: 0, targets: [
      { id, role: 'text', visible: true, box: [10, 40, 100, 20], opacity: progress(text) },
      { id: id + 1, role: 'visual', visible: true, opacity: 1,
        box: [100 + distance * (1 - curve(progress(visual))), 120, 200, 100] },
    ] });
  }
  return { viewport, heroVisual: { status: 'sampled', dom: { opening } } };
}

function compare(candidate, profile = 'desktop', reference = capture()) {
  const expected = JSON.parse(JSON.stringify(entryPlan(reference, 'desktop')));
  const checks = compareEntry(expected, entryPlan(candidate, 'desktop'), profile);
  assert.ok(checks.length && checks.every(check => check.phase === 'entry'));
  return checks;
}

function twoTexts(first, second, slide = false) {
  const run = capture({ text: first, visual: second });
  const fade = capture({ text: second });
  for (const [i, { targets }] of run.heroVisual.dom.opening.entries()) {
    targets[1].role = 'text';
    if (!slide) {
      targets[1].box = [10, 120, 100, 20];
      targets[1].opacity = fade.heroVisual.dom.opening[i].targets[0].opacity;
    }
  }
  return run;
}

test('matching entry survives renumbered targets and carries only measured data', () => {
  const run = capture({ id: 731 });
  for (const frame of run.heroVisual.dom.opening) {
    frame.targets[0].text = 'PRIVATE';
    frame.screenshot = 'PRIVATE.png';
  }
  assert.doesNotMatch(JSON.stringify(entryPlan(run, 'desktop')), /PRIVATE|"id"|731/);
  assert.ok(compare(run).every(check => check.status === 'passed'));
});

test('reversing entry order fails even though the final frame is identical', () => {
  const reversed = capture({ text: 400, visual: 100 });
  assert.deepEqual(reversed.heroVisual.dom.opening.at(-1), capture().heroVisual.dom.opening.at(-1));
  assert.ok(compare(reversed).some(check => check.property === 'order' && check.status === 'failed'));
});

function evidence(captureId, entry) {
  const { viewport, heroVisual } = capture(entry);
  return {
    version: 1, browser: 'chromium', target: 'synthetic',
    settings: { profiles: { desktop: viewport }, channel: 'chromium', deviceScaleFactor: 1,
      firstViewWaitMs: 0, checkScrollDelayMs: 100 },
    runs: { desktop: {
      viewport, captureId, heroVisual, status: 'captured', capped: false, fontsReady: true,
      entryAvailability: { status: 'available-candidate' }, consent: { status: 'not-observed' },
      scrollOffset: [0, 0], checkpoints: [{ action: 'initial', early: { scrollY: 0 }, late: { scrollY: 0 } }],
      samples: [{ inViewport: true, tag: 'span' }],
      background: ['white', 'white'],
    } },
  };
}

test('private notes about a reversed entrance precede the automated verdict', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'blind-review-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const run = async (command, ...args) => (await promisify(execFile)(process.execPath,
    [cli, command, '.', '--plan', 'plan.json', ...args],
    { cwd, env: { PLAYWRIGHT_BROWSERS_PATH: join(cwd, 'no-browser') } })).stdout;
  const review = async (out, ...args) => {
    const path = await run('human-review', '--out', out, ...args);
    return JSON.parse(await readFile(join(cwd, path.trim())));
  };
  const plan = visualPlan(evidence('source'), evidence('holdout'));
  plan.contexts.tablet = null;
  plan.review = {
    requiredProfiles: ['desktop', 'tablet', 'mobile'],
    decisions: [{ id: 'wide', approved: true, profile: 'desktop', criterion: 'art-direction',
      change: 'Use a wider crop.' }],
  };
  const candidate = evidence('candidate', { text: 400, visual: 100 });
  const screenshot = join(cwd, 'desktop-initial.png');
  candidate.runs.desktop.checkpoints[0].screenshot = 'desktop-initial.png';
  await writeFile(screenshot, 'original pixels');
  const save = () => writeFile(join(cwd, 'evidence.json.gz'), gzipSync(JSON.stringify(candidate)));
  const planPath = join(cwd, 'plan.json');
  await writeFile(planPath, JSON.stringify(plan));
  await save();
  const sheet = await review('blind');
  assert.doesNotMatch(JSON.stringify(sheet), /"actual"|"expected"|"machine"/);
  assert.ok(sheet.rows.every(row => row.status === 'pending'));
  const notes = ['--notes', 'blind/worksheet.json'];
  const blank = await review('blank', ...notes);
  assert.equal(blank.blocking, true);
  assert.ok(blank.rows.every(row => row.result === 'pending' && !row.machine));
  const desktop = rows => Object.fromEntries(rows.filter(row => row.profile === 'desktop')
    .map(row => [row.criterion, row]));
  const draft = desktop(sheet.rows);
  Object.assign(draft.opening, { status: 'failed', note: 'Artwork enters before text.' });
  Object.assign(draft.initial, { status: 'failed', note: 'The final view feels crowded.' });
  Object.assign(draft.controls, { status: 'passed', note: 'The menu closes.' });
  Object.assign(draft['keyboard-focus'], { status: 'passed', note: 'Tab reaches the menu.' });
  Object.assign(draft['art-direction'], { status: 'brief-change', note: 'Use a wider crop.' });
  Object.assign(draft['scroll-back'], { status: 'failed', note: 'The panel never returns.' });
  Object.assign(draft.focus, { status: 'failed', note: 'Focus is invisible.' });
  sheet.rows = Object.values(draft);
  await writeFile(join(cwd, notes[1]), JSON.stringify(sheet));
  const original = await run('visual-check');
  const report = join(cwd, 'report.json');
  await writeFile(report, original);
  const { rows, blocking, requiredProfiles } = await review('result', ...notes);
  assert.equal(blocking, true);
  assert.deepEqual(requiredProfiles, ['desktop', 'tablet', 'mobile']);
  const result = desktop(rows);
  assert.equal(result.opening.result, 'agreement');
  assert.ok(result.opening.machine.findings.some(row => row.property === 'order' && row.status === 'failed'));
  assert.equal(result.initial.result, 'disagreement');
  assert.equal(result.initial.human.status, 'failed');
  assert.equal(result.initial.machine.status, 'passed');
  assert.equal(result.controls.result, 'evidence-gap');
  assert.equal(result['keyboard-focus'].machine.status, 'unsupported');
  assert.equal(result.focus.machine.status, 'unverified');
  assert.equal(result.focus.result, 'human-failed');
  assert.equal(result['scroll-back'].machine.status, 'unsupported');
  assert.equal(result['scroll-back'].result, 'human-failed');
  for (const row of [result.focus, result['scroll-back'], result.opening, result.initial])
    assert.equal(row.blocking, true);
  assert.equal(result['art-direction'].result, 'unauthorized-change');
  assert.equal(result['art-direction'].blocking, true);
  assert.ok(rows.some(row => row.profile === 'tablet' && row.result === 'pending' && !row.machine));
  assert.ok(rows.some(row => row.profile === 'mobile' && row.criterion === 'gestures'));
  assert.ok(rows.filter(row => row.profile === 'mobile').every(row => row.result === 'pending' && !row.machine));
  assert.equal(await readFile(report, 'utf8'), original);
  assert.equal(await run('visual-check'), original);
  Object.assign(draft.initial, { status: 'passed', note: 'Both backgrounds match.' });
  draft['art-direction'].decisionId = 'wide';
  Object.assign(draft.controls, { status: 'brief-change', decisionId: 'wide', note: 'Use a wider crop.' });
  await writeFile(join(cwd, notes[1]), JSON.stringify(sheet));
  const matching = desktop((await review('matching', ...notes)).rows);
  assert.equal(matching.initial.result, 'agreement');
  assert.equal(matching.initial.blocking, false);
  assert.equal(matching['art-direction'].result, 'brief-change');
  assert.equal(matching['art-direction'].blocking, false);
  assert.equal(matching.controls.result, 'unauthorized-change');
  draft['art-direction'].note = 'Remove the subject.';
  await writeFile(join(cwd, notes[1]), JSON.stringify(sheet));
  assert.equal(desktop((await review('other-change', ...notes)).rows)['art-direction'].blocking, true);
  const limited = structuredClone(plan);
  limited.review.requiredProfiles = ['desktop'];
  await writeFile(planPath, JSON.stringify(limited));
  await assert.rejects(review('changed-scope', ...notes), /stale/i);
  const scoped = await review('limited');
  assert.deepEqual(scoped.requiredProfiles, ['desktop']);
  assert.ok(scoped.rows.every(row => row.profile === 'desktop'));
  delete limited.review;
  await writeFile(planPath, JSON.stringify(limited));
  assert.deepEqual((await review('implicit')).requiredProfiles, ['desktop', 'tablet']);
  await writeFile(planPath, JSON.stringify(plan));
  await writeFile(screenshot, 'different pixels');
  await assert.rejects(review('changed-image', ...notes), /stale/i);
  await rm(screenshot);
  await assert.rejects(review('missing-image', ...notes), /stale/i);
  await writeFile(screenshot, 'original pixels');
  await writeFile(planPath, JSON.stringify(plan, null, 2));
  await assert.rejects(review('changed-plan', ...notes), /stale/i);
  await writeFile(planPath, JSON.stringify(plan));
  candidate.runs.desktop.background[1] = 'black';
  await save();
  await assert.rejects(review('changed-candidate', ...notes), /stale/i);
});

test('one unsupported human failure blocks an otherwise resolved review', () => {
  const candidate = evidence('candidate');
  const plan = visualPlan(evidence('source'));
  const decisions = worksheet(plan, {}).rows.map(({ profile, criterion }) => ({
    profile, criterion, id: criterion, approved: true, change: `Replace ${criterion}.`,
  }));
  plan.review = { decisions };
  const notes = worksheet(plan, {});
  for (const row of notes.rows) {
    Object.assign(row, { status: 'brief-change', decisionId: row.criterion, note: `Replace ${row.criterion}.` });
  }
  const keyboard = notes.rows.find(row => row.criterion === 'keyboard-focus');
  const review = () => reconcile(plan, candidate, {}, notes);
  keyboard.status = 'passed';
  assert.equal(review().blocking, false);
  keyboard.status = 'failed';
  assert.equal(review().blocking, true);
  keyboard.status = 'brief-change';
  const decision = decisions.find(d => d.id === keyboard.decisionId);
  decision.approved = false;
  assert.equal(review().blocking, true);
  decision.approved = true;
  decision.profile = 'mobile';
  assert.equal(review().blocking, true);
});

test('moving a fade to a static text with the same role fails on both targets', () => {
  const reference = twoTexts(100, null);
  const moved = twoTexts(null, 100);
  assert.deepEqual(moved.heroVisual.dom.opening.at(-1), reference.heroVisual.dom.opening.at(-1));
  const checks = compare(moved, 'mobile', reference);
  assert.equal(checks.filter(check => check.property === 'opacity' && check.status === 'failed').length, 2);
});

test('mobile order distinguishes two text entrances within the timing tolerance', () => {
  for (const slide of [true, false]) {
    const reference = twoTexts(100, 200, slide);
    const reversed = twoTexts(200, 100, slide);
    assert.deepEqual(reversed.heroVisual.dom.opening.at(-1), reference.heroVisual.dom.opening.at(-1));
    const checks = compare(reversed, 'mobile', reference);
    assert.deepEqual(checks.filter(check => check.status !== 'passed').map(check => [check.property, check.status]),
      [['order', 'failed']]);
  }
});

test('a fade and a slide on the same title must retain their order', () => {
  function title(text, visual) {
    const run = capture({ text, visual });
    for (const { targets } of run.heroVisual.dom.opening) {
      targets[0].box[1] = targets.pop().box[0];
    }
    return run;
  }
  const rows = compare(title(200, 100), 'mobile', title(100, 200));
  assert.ok(rows.some(row => row.property === 'order' && row.status === 'failed'));
});

test('same-role fades match by final geometry despite renumbering, reordering and pixel drift', () => {
  const run = twoTexts(100, 200);
  for (const { targets } of run.heroVisual.dom.opening) {
    targets.reverse();
    targets[0].id = 731;
    targets[1].id = 732;
    targets[0].box[1] += 2;
  }
  assert.doesNotMatch(JSON.stringify(entryPlan(run, 'desktop')), /"id"|731|732/);
  const checks = compare(run, 'mobile', twoTexts(100, 200));
  assert.ok(checks.every(check => check.status === 'passed'));
  assert.ok(checks.some(check => check.property === 'staggerMs'));
});

test('a nearby static text makes correspondence ambiguous in either direction', () => {
  const single = capture({ visual: null });
  const ambiguous = structuredClone(single);
  for (const { targets } of ambiguous.heroVisual.dom.opening) {
    targets.push({ ...targets[0], id: 3, opacity: 1, box: [10, 42, 100, 20] });
  }
  for (const [a, b] of [[single, ambiguous], [ambiguous, single]]) {
    assert.ok(compare(a, 'mobile', b).every(check => check.status === 'unverified'));
  }
});

test('an SVG and its equal-sized child remain distinct when only the graphic moves', () => {
  const reference = capture();
  for (const { targets } of reference.heroVisual.dom.opening) {
    targets[1].graphic = true;
    targets.push({ ...targets[1], graphic: false, id: 3, box: [100, 120, 200, 100] });
  }
  assert.ok(compare(reference, 'desktop', reference).every(row => row.status === 'passed'));
});

test('late entry uses the slower recording cadence but a lost intermediate sample is unverified', () => {
  const run = capture();
  for (const frame of run.heroVisual.dom.opening) frame.ms = 1300 + frame.ms * 4;
  assert.ok(compare(run, 'desktop', run).every(check => check.status === 'passed'));
  const sparse = structuredClone(run);
  sparse.heroVisual.dom.opening.splice(4, 1);
  assert.ok(compare(sparse, 'desktop', run).some(check => check.role === 'text' && check.status === 'unverified'));
});

test('sampling the same fade on different frame boundaries preserves its trajectory', () => {
  const fade = offset => {
    const run = capture({ visual: null });
    for (const frame of run.heroVisual.dom.opening) {
      frame.ms = 1300 + frame.ms * 4 + offset;
      frame.targets[0].opacity = Math.min(1, Math.max(0, (frame.ms - 2200) / 900));
    }
    return run;
  };
  assert.ok(compare(fade(90), 'desktop', fade(0)).every(row => row.status === 'passed'));
  const fast = (offset, curve) => {
    const run = capture();
    for (const [i, frame] of run.heroVisual.dom.opening.entries()) {
      frame.ms = offset + i * 67;
      const progress = curve(Math.min(1, Math.max(0, (frame.ms - 200) / 200)));
      frame.targets[0].opacity = progress;
      frame.targets[1].box[0] = 200 - 100 * progress;
    }
    return run;
  };
  const ease = t => {
    const bezier = (s, a, b) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3;
    if (t === 0 || t === 1) return t;
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (bezier(mid, .25, .25) < t) lo = mid;
      else hi = mid;
    }
    return bezier(hi, .1, 1);
  };
  for (const curve of [t => t, ease]) {
    assert.ok(compare(fast(33, curve), 'desktop', fast(0, curve)).every(row => row.status === 'passed'));
  }
  assert.ok(compare(fast(33, ease), 'desktop', fast(0, t => t)).some(row =>
    row.property === 'x.trajectory' && row.status === 'failed'));
});

test('delays, duration, travel direction and intermediate motion fail independently', () => {
  for (const [changes, property] of [
    [{ text: 300 }, 'opacity.onsetMs'],
    [{ duration: 400 }, 'x.durationMs'],
    [{ visual: 600 }, 'staggerMs'],
    [{ distance: -40 }, 'x.trajectory'],
    [{ curve: t => t ** 3 }, 'x.trajectory'],
  ]) {
    const run = capture(changes);
    assert.deepEqual(run.heroVisual.dom.opening.at(-1), capture().heroVisual.dom.opening.at(-1));
    assert.ok(compare(run).some(check => check.property === property && check.status === 'failed'), property);
  }
});

test('an additional off-axis excursion fails even when the expected movement is correct', () => {
  const run = capture();
  for (const frame of run.heroVisual.dom.opening) {
    if (frame.ms === 450 || frame.ms === 550) frame.targets[1].box[1] += 10;
    if (frame.ms === 500) frame.targets[1].box[1] += 20;
  }
  assert.ok(compare(run).some(check => check.property === 'y' && check.status === 'failed'));
});

test('trajectory tolerances use CSS pixels per profile', () => {
  const run = capture({ distance: 43 });
  assert.ok(compare(run, 'desktop').every(check => check.status === 'passed'));
  assert.ok(compare(run, 'mobile').some(check => check.property === 'x.trajectory' && check.status === 'failed'));
});

test('observed static roles fail but missing samples cannot establish absence', () => {
  const run = capture({ text: null, visual: null });
  assert.deepEqual(run.heroVisual.dom.opening.at(-1), capture().heroVisual.dom.opening.at(-1));
  assert.ok(compare(run).every(check => check.status === 'failed'));
  const frames = run.heroVisual.dom.opening;
  for (const opening of [[], frames.slice(-1), [frames[0], frames.at(-1)],
    frames.filter(frame => frame.ms <= 100 || frame.ms >= 600)]) {
    run.heroVisual.dom.opening = opening;
    assert.ok(compare(run).every(check => check.status === 'unverified'));
  }
  assert.ok(compare({}).every(check => check.status === 'unverified'));
});

test('a missing role, duplicate moving tracks and unresolved order stay unverified', () => {
  for (const duplicate of [false, true]) {
    const run = capture();
    for (const { targets } of run.heroVisual.dom.opening) {
      if (duplicate) targets.push({ ...targets[0], id: 3 });
      else targets.shift();
    }
    const checks = compare(run);
    assert.ok(checks.some(check => check.role === 'text' && check.status === 'unverified'));
    assert.ok(checks.every(check => check.status !== 'failed'));
  }
  assert.ok(compare(capture({ visual: 100 })).some(check =>
    check.property === 'order' && check.status === 'unverified'));
});
