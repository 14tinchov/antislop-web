import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { compareVisual } from './visual-checks.mjs';

const pipeline = ['capture', 'measurement', 'analysis', 'composition', 'generation', 'rendering'];
const nonblank = value => typeof value === 'string' && value.trim().length > 0;

function validCandidate(candidate) {
  const trace = candidate?.trace;
  return nonblank(candidate?.artifact) && Number.isFinite(trace?.reference) &&
    Object.keys(trace).length === pipeline.length + 1 && pipeline.every(stage => Number.isFinite(trace[stage]));
}

function scopedResults(report, anchors, targets) {
  if (!Array.isArray(anchors) || !report?.journeys) return null;
  const results = new Set();
  const types = new Set();
  for (const anchor of anchors) {
    const type = anchor?.phase === undefined ? 'state' : 'phase';
    const keys = ['profile', 'role', 'property', type];
    if (!anchor || Object.keys(anchor).length !== keys.length || !keys.every(key => nonblank(anchor[key]))) return null;
    const rows = type === 'state' ? report.checks : report.journeys;
    const matches = rows.filter(row => keys.every(key => row[key] === anchor[key]) &&
      (!targets.has(anchor) || targets.get(anchor) === row.target));
    if (matches.length !== 1 || !['passed', 'failed'].includes(matches[0].status)) return null;
    targets.set(anchor, matches[0].target);
    types.add(type);
    results.add(matches[0]);
  }
  return types.size === 2 && results.size === anchors.length ? [...results] : null;
}

function retainJourneyChecks(plan, report) {
  for (const row of report.journeys ?? []) {
    if (row.dimension !== 'visual' || row.status === 'unverified') continue;
    const expected = plan.journeys.profiles[row.profile];
    if (row.phase === 'scroll') {
      const prefix = row.property.split('.')[0];
      if (prefix === 'layerPaths' || prefix === 'travel') continue;
      const segment = expected.scroll.segments.find(item => item.prefix === prefix);
      if (!segment.movingRoles.includes(row.role)) segment.movingRoles.push(row.role);
      continue;
    }
    if (row.phase === 'entry') {
      if (row.status === 'failed' && row.target != null && !row.property.includes('.')) {
        const { role, target, property } = row;
        const presence = expected.entry.presence ??= [];
        let channel = presence.find(item => item.target === target && item.property === property);
        if (!channel) {
          channel = { role, target, property, windows: [] };
          presence.push(channel);
        }
        if (row.window) channel.windows.push(row.window);
      }
      continue;
    }
    const [kind, phase, property] = row.property.split('.');
    const control = expected.controls?.[kind];
    if (Object.hasOwn(control?.unchanged ?? {}, property)) {
      control.visual[`${phase}.${property}`] = control.unchanged[property];
    }
  }
}

function passedAnchors(report) {
  const passed = new Map();
  const outcomes = new Map();
  for (const row of [...report.checks, ...report.journeys]) {
    const { profile, state, phase, dimension, role, target, property, expected } = row;
    const key = JSON.stringify([profile, state, phase, dimension, role, target, property, expected]);
    if (outcomes.has(key) && outcomes.get(key) !== row.status) return null;
    outcomes.set(key, row.status);
    if (row.status !== 'passed') continue;
    passed.set(key, (passed.get(key) ?? 0) + 1);
  }
  return passed;
}

export async function repair({ plan, baseline, budget, out, anchors, stages, observe, kind = 'extractor' }) {
  if (!Number.isSafeInteger(budget) || budget < 1) throw new Error('Expected a positive safe integer budget');
  if (!['extractor', 'manual-demo'].includes(kind)) throw new Error('Invalid repair kind');
  const snapshot = structuredClone({ plan, baseline, anchors });
  const callbacks = { ...stages };
  const directory = resolve(out);
  await mkdir(dirname(directory), { recursive: true, mode: 0o700 });
  await mkdir(directory, { mode: 0o700 });
  const save = (file, value) => writeFile(join(directory, file), JSON.stringify(value, null, 2) + '\n',
    { flag: 'wx', mode: 0o400 });

  const reference = snapshot.baseline?.trace?.reference;
  let candidate = { artifact: snapshot.baseline?.artifact ?? null, trace: snapshot.baseline?.trace ?? null };
  const seen = new Set();
  const targets = new Map();
  let previous = new Map();
  let pending = [];
  for (let attempts = 0; ; attempts++) {
    const attempted = [];
    let report = null, failure;
    try {
      for (const stage of pending) {
        const run = callbacks[stage];
        attempted.push(stage);
        const { artifact, trace } = await run(structuredClone(candidate));
        const updated = structuredClone({ artifact, trace });
        const upstream = pipeline.slice(0, pipeline.indexOf(stage));
        if (!validCandidate(updated) || updated.trace.reference !== reference ||
            upstream.some(key => updated.trace[key] !== candidate.trace[key])) {
          throw new Error(`Invalid ${stage} output`);
        }
        candidate = updated;
      }
      const evidence = attempts ? await observe(structuredClone(candidate)) : snapshot.baseline?.evidence;
      report = compareVisual(snapshot.plan, evidence);
      retainJourneyChecks(snapshot.plan, report);
      for (const profile of Object.keys(snapshot.plan.contexts)) {
        const id = evidence.runs[profile]?.captureId;
        if (!nonblank(id) || seen.has(id)) {
          failure = `Missing or reused ${profile} capture`;
          break;
        }
        seen.add(id);
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : 'Stage or verification failed';
    }

    const valid = validCandidate(candidate);
    const diagnosis = valid ? pipeline.find(stage => candidate.trace[stage] !== reference) ?? null : null;
    await save(`${String(attempts).padStart(3, '0')}.json`, {
      attempt: attempts, kind, stages: attempted, ...candidate, report, diagnosis, failure,
    });

    const results = scopedResults(report, snapshot.anchors, targets);
    let status;
    const passed = results && passedAnchors(report);
    if (failure || !valid || !passed) status = 'insufficient-evidence';
    else if ([...previous].some(([key, count]) => (passed.get(key) ?? 0) < count)) status = 'regression';
    else if (results.every(row => row.status === 'passed')) status = 'needs-human-review';
    else if (attempts === budget) status = 'budget-exhausted';
    else if (!diagnosis || (kind === 'manual-demo' && !['generation', 'rendering'].includes(diagnosis))) {
      status = 'insufficient-evidence';
    } else {
      pending = pipeline.slice(pipeline.indexOf(diagnosis));
      if (typeof observe !== 'function' || pending.some(stage => typeof callbacks[stage] !== 'function')) {
        status = 'insufficient-evidence';
      }
    }
    if (status) {
      const summary = { status, attempts, kind, budget, anchors: snapshot.anchors ?? null };
      await save('summary.json', summary);
      return summary;
    }
    previous = passed;
  }
}
