import { createHash, randomUUID } from 'node:crypto';
import { constants, mkdir, open, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { browserChannel, defaultProfiles } from './capture.mjs';
import { openingGap } from './coverage.mjs';
import { traversalGap } from './scroll-journey.mjs';
import { stalledInput, unverifiedTarget } from './scene-input.mjs';
import { fingerprint, portableBrief, promptFor } from './style.mjs';

const modes = ['gestureFrames', 'fullScroll', 'motionVideo'];
const names = Object.keys(defaultProfiles);
const derivedFiles = ['evidence.json.gz', 'style.json', 'motion-grammar.json', 'brief.json', 'prompt.md'];
const privateFile = { mode: 0o600, flag: 'wx' };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const dimension = n => Number.isInteger(n) && n > 0 && n <= 4096;
const validViewport = size => Array.isArray(size) && size.length === 2 && size.every(dimension);

export function profilesFor(saved = defaultProfiles, override) {
  if (!names.every(name => validViewport(saved?.[name]))) throw new Error('Invalid reference viewport.');
  const profiles = Object.fromEntries(names.map(name => [name, saved[name]]));
  if (override === undefined) return profiles;
  const [, name, width, height] = /^(desktop|tablet|mobile)=(\d+)x(\d+)$/.exec(override) ?? [];
  const size = [Number(width), Number(height)];
  if (!validViewport(size)) throw new Error('--viewport requires profile=WIDTHxHEIGHT with dimensions between 1 and 4096.');
  return { ...profiles, [name]: size };
}

async function checkDestination(source, out) {
  let parent = dirname(out);
  while (true) {
    try {
      const path = relative(source, await realpath(parent));
      if (path !== '..' && !path.startsWith(`..${sep}`)) throw new Error('--out must be outside the --resume directory.');
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      parent = dirname(parent);
    }
  }
}

async function readRegular(directory, filename) {
  const handle = await open(join(directory, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`Invalid extraction file: ${filename}`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function verified(directory, filename, record) {
  if (!record) return null;
  try {
    const bytes = await readRegular(directory, filename);
    return hash(bytes) === record.sha256 ? bytes : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function validate(manifest, target, requested) {
  const options = manifest?.options;
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const digest = value => /^[a-f0-9]{64}$/.test(value?.sha256);
  if (manifest?.version !== 1 || typeof manifest.attemptId !== 'string' || !manifest.attemptId ||
      !(manifest.previousAttemptId === null || typeof manifest.previousAttemptId === 'string') ||
      !['capturing', 'deriving', 'complete', 'partial'].includes(manifest.state) ||
      !record(manifest.profiles) || !record(manifest.derived) || !['chrome', 'chromium'].includes(options?.channel) ||
      !Object.entries(manifest.derived).every(([file, value]) => derivedFiles.includes(file) && digest(value) &&
        ['generated', 'reused'].includes(value.provenance)) ||
      !Number.isInteger(options.settleMs) || options.settleMs < 0 || options.settleMs > 30000 ||
      (options.openingAttempts !== undefined && ![1, 2, 3].includes(options.openingAttempts)) ||
      !Number.isInteger(options.screenshotTimeoutMs) || options.screenshotTimeoutMs < 8000 || options.screenshotTimeoutMs > 120000 ||
      !names.every(name => validViewport(options.profiles?.[name])) ||
      !modes.every(key => typeof options[key] === 'boolean') || (options.motionVideo && !options.fullScroll)) {
    throw new Error('Invalid or incompatible manifest.json.');
  }
  for (const [name, row] of Object.entries(manifest.profiles)) {
    if (!names.includes(name) || !['failed', 'captured'].includes(row?.status) || typeof row.eligible !== 'boolean' ||
        !['captured', 'reused'].includes(row.provenance) || typeof row.browser !== 'string' || !row.browser ||
        !isDeepStrictEqual(row.viewport, options.profiles[name]) || !record(row.artifacts) ||
        !Object.entries(row.artifacts).every(([file, value]) => profileFile(name, file) && digest(value))) {
      throw new Error('Invalid profile in manifest.json.');
    }
  }
  if (manifest.target !== target) throw new Error('--resume requires the same URL.');
  if (modes.some(key => requested[key] && !options[key])) throw new Error('--resume cannot expand capture permissions.');
}

function profileSettings(name, options) {
  const keys = ['channel', 'settleMs', 'screenshotTimeoutMs', ...(name === 'tablet' ? [] : modes)];
  return { viewport: options.profiles[name], ...Object.fromEntries(keys.map(key => [key, options[key]])) };
}

function scrollGap(label, reason = 'unavailable') {
  return `${label} ${reason}${reason === 'stalled' ? `. ${stalledInput}` : ''}`;
}

export function captureGaps(name, run, options, { checkOpening = true } = {}) {
  if (run.status !== 'captured') {
    const recovery = run.entryAvailability?.recovery;
    return [recovery?.termination === 'exhausted'
      ? `${run.reason}. Opening attempts exhausted (${recovery.attempts.length}/${recovery.maxAttempts}).`
      : run.reason];
  }
  const opening = checkOpening && openingGap(run, options.profiles[name]);
  const gaps = opening ? [opening] : [];
  if (name === 'tablet') return gaps;
  const gesture = name === 'mobile' ? run.touch : run.wheel;
  if (options.gestureFrames && !(gesture?.beforeScreenshot && gesture.screenshot)) gaps.push('Missing gesture frames');
  if (options.fullScroll) {
    const gap = traversalGap(run.orderedScroll);
    if (gap) gaps.push(scrollGap('full scroll', gap));
  }
  if (options.motionVideo && run.orderedScroll?.motionVideo?.status !== 'captured') {
    gaps.push(`motion video ${run.orderedScroll?.motionVideo?.status ?? 'unavailable'}`);
  }
  if (options.motionVideo && name === 'desktop') {
    const video = run.narrativeVideo;
    if ((video?.status === 'captured' || video?.termination === 'bottom') && unverifiedTarget(video)) gaps.push('narrative video unverified-target');
    else if (video?.status !== 'captured') gaps.push(scrollGap('narrative video', video?.termination));
  }
  return gaps;
}

function profileFile(name, file) {
  if (!file.startsWith(`${name}-`)) return false;
  const tail = file.slice(name.length + 1);
  return /^(availability|viewport-recovery|run)\.json$/.test(tail) ||
    /^(motion|narrative)\.webm$/.test(tail) ||
    /^(arrival|initial|after-one-screen|middle|bottom|reduced-motion|focus|hover|menu)\.png$/.test(tail) ||
    /^(availability-\d+|viewport-(return|landscape)-\d+|hero-(entry|scroll|hold)-\d+)\.png$/.test(tail) ||
    /^(before-)?(wheel|touch-swipe)\.png$/.test(tail) ||
    /^(ordered-)?consent-(before|after)\.png$/.test(tail) ||
    /^navigation-(early|intermediate|settled|return)\.png$/.test(tail) ||
    /^painted-(initial|hold|hover|(forward|reverse)-(active|settled))\.png$/.test(tail) ||
    /^(ordered-scroll|motion-frame)-\d+\.png$/.test(tail);
}

export async function startAttempt(target, out, requested, resume, viewport) {
  const source = resume && await realpath(resume);
  const previous = source && JSON.parse(await readRegular(source, 'manifest.json'));
  requested = { ...requested, fullScroll: requested.fullScroll || requested.motionVideo };
  if (source) {
    validate(previous, target, requested);
    await checkDestination(source, resolve(out));
  }
  const options = { ...requested, channel: browserChannel, profiles: profilesFor(previous?.options.profiles, viewport),
    settleMs: requested.settleMs ?? previous?.options.settleMs ?? 2900,
    screenshotTimeoutMs: requested.screenshotTimeoutMs ?? previous?.options.screenshotTimeoutMs ?? 8000 };
  if (previous?.options.openingAttempts !== undefined) options.openingAttempts ??= 1;
  const manifest = { version: 1, attemptId: randomUUID(), previousAttemptId: previous?.attemptId ?? null,
    target, options, state: 'capturing', profiles: {}, derived: {} };
  await mkdir(dirname(resolve(out)), { recursive: true });
  await mkdir(out, { mode: 0o700 });

  async function save() {
    const temp = join(out, '.manifest.tmp');
    await writeFile(temp, json(manifest), privateFile);
    await rename(temp, join(out, 'manifest.json'));
  }
  await save();

  async function checkpoint(name, run, browser) {
    const viewport = options.profiles[name];
    const files = (await readdir(out)).filter(file => profileFile(name, file));
    const runFile = `${name}-run.json`;
    const snapshot = JSON.stringify({ name, target, settings: profileSettings(name, options), browser, files, run });
    await writeFile(join(out, runFile), snapshot, privateFile);
    const artifacts = { [runFile]: { sha256: hash(snapshot) } };
    for (const file of files) artifacts[file] = { sha256: hash(await readRegular(out, file)) };
    manifest.profiles[name] = { status: run.status, eligible: captureGaps(name, run, options).length === 0,
      provenance: 'captured', viewport, browser, artifacts };
    await save();
  }

  async function restore(name) {
    const row = previous?.profiles[name];
    if (!row?.eligible || row.status !== 'captured') return null;
    const settings = profileSettings(name, options);
    if (!isDeepStrictEqual(settings, profileSettings(name, previous.options))) return null;
    const runFile = `${name}-run.json`;
    const bytes = await verified(source, runFile, row.artifacts[runFile]);
    if (!bytes) return null;
    const snapshot = JSON.parse(bytes);
    const { run, files } = snapshot;
    if (snapshot.name !== name || snapshot.target !== target || snapshot.browser !== row.browser ||
        !isDeepStrictEqual(snapshot.settings, settings) || captureGaps(name, run, options).length) return null;
    const copies = new Map([[runFile, bytes]]);
    for (const file of files) {
      if (!profileFile(name, file)) throw new Error('Invalid profile file.');
      const data = await verified(source, file, row.artifacts[file]);
      if (!data) return null;
      copies.set(file, data);
    }
    for (const [file, data] of copies) await writeFile(join(out, file), data, privateFile);
    manifest.profiles[name] = { ...row, provenance: 'reused' };
    await save();
    return run;
  }

  async function derive(file, reusable, produce) {
    const bytes = reusable && await verified(source, file, previous.derived[file]);
    const value = bytes ? (file.endsWith('.json') ? JSON.parse(bytes) : bytes) : await produce();
    const data = bytes || (file.endsWith('.json') ? json(value) : value);
    await writeFile(join(out, file), data, privateFile);
    manifest.derived[file] = { sha256: hash(data), provenance: bytes ? 'reused' : 'generated' };
    await save();
    return value;
  }

  async function finish(evidence) {
    manifest.state = 'deriving';
    const reused = file => manifest.derived[file].provenance === 'reused';
    const allReused = names.every(name => manifest.profiles[name].provenance === 'reused');
    await derive('evidence.json.gz', allReused, () => promisify(gzip)(JSON.stringify(evidence)));
    const measured = await derive('style.json', reused('evidence.json.gz'), () => fingerprint(evidence));
    if (options.fullScroll) {
      await derive('motion-grammar.json', reused('evidence.json.gz'), async () => {
        const { motionGrammar } = await import('./motion-grammar.mjs');
        return motionGrammar(evidence);
      });
    }
    const brief = await derive('brief.json', reused('style.json'), async () => {
      const brief = portableBrief(measured);
      if (options.fullScroll) {
        const { summarizeOrderedScroll } = await import('./ordered-scroll-analysis.mjs');
        brief.orderedScroll = Object.fromEntries(['desktop', 'mobile'].map(name => [name, summarizeOrderedScroll(evidence.runs[name]?.orderedScroll)]));
      }
      return brief;
    });
    await derive('prompt.md', reused('brief.json'), () => promptFor(brief));
    manifest.state = names.every(name => manifest.profiles[name].eligible) ? 'complete' : 'partial';
    await save();
  }

  return { options, restore, checkpoint, finish, get browser() { return manifest.profiles.desktop.browser; } };
}
