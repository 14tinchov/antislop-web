import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { PNG } from 'pngjs';
import { browserChannel, defaultProfiles } from './capture.mjs';
import { compatibleCheckpoint, documentFailure, filterUnverifiedJourneys, rejectVideo, validateResume, videoGap } from './capture-scope.mjs';
import { mobileOpeningGap, openingGap } from './coverage.mjs';
import { privateOpeningPair, visualDelta } from './entry-availability.mjs';
import { fixedSceneGap, verifyFixedFrames } from './fixed-scene.mjs';
import { traversalGap } from './scroll-journey.mjs';
import { stalledInput } from './scene-input.mjs';
import { readRegular, validRecordingFile, videoFile, videoFiles } from './video-evidence.mjs';
import { generationInput, portableBrief, promptFor } from './style.mjs';
import { matchedTrials } from './wheel-reveal.mjs';

const modes = ['gestureFrames', 'fullScroll', 'motionVideo'];
const optionalModes = ['wheelReveal', 'mobileOpening', 'pointerFollow'];
const names = Object.keys(defaultProfiles);
const derivedFiles = ['evidence.json.gz', 'style.json', 'motion-grammar.json', 'brief.json', 'prompt.md'];
const privateFile = { mode: 0o600, flag: 'wx' };
const revealFile = 'desktop-wheel-reveal.json';

function parseOptionalReveal(data) {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}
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

async function verified(directory, filename, record) {
  if (!record) return null;
  try {
    const bytes = await readRegular(directory, filename);
    return hash(bytes) === record.sha256 ? bytes : null;
  } catch (error) {
    if (error.code === 'ENOENT' || (videoFile.test(filename) && error.code === 'ELOOP')) return null;
    throw error;
  }
}

function validate(manifest, target, requested) {
  const options = manifest?.options;
  validateResume(manifest, requested);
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
      optionalModes.some(key => options[key] !== undefined && typeof options[key] !== 'boolean') ||
      !Number.isInteger(options.screenshotTimeoutMs) || options.screenshotTimeoutMs < 8000 || options.screenshotTimeoutMs > 120000 ||
      !names.every(name => validViewport(options.profiles?.[name])) ||
      !modes.every(key => typeof options[key] === 'boolean') || (options.motionVideo && !options.fullScroll)) {
    throw new Error('Invalid or incompatible manifest.json.');
  }
  for (const [name, row] of Object.entries(manifest.profiles)) {
    if (!names.includes(name) || !['failed', 'captured'].includes(row?.status) || typeof row.eligible !== 'boolean' ||
        (row.fixedOpeningAttemptId !== undefined && (name !== 'desktop' || row.status !== 'captured' ||
          typeof row.fixedOpeningAttemptId !== 'string' || !row.fixedOpeningAttemptId)) ||
        !['captured', 'reused'].includes(row.provenance) || typeof row.browser !== 'string' || !row.browser ||
        !isDeepStrictEqual(row.viewport, options.profiles[name]) || !record(row.artifacts) ||
        !Object.entries(row.artifacts).every(([file, value]) => profileFile(name, file) && digest(value))) {
      throw new Error('Invalid profile in manifest.json.');
    }
  }
  if (manifest.target !== target) throw new Error('--resume requires the same URL.');
  if ([...modes, ...optionalModes].some(key => requested[key] && !options[key]))
    throw new Error('--resume cannot expand capture permissions.');
}

function profileSettings(name, options) {
  const keys = ['channel', 'settleMs', 'screenshotTimeoutMs', ...(name === 'tablet' ? [] : modes)];
  if (name === 'mobile' && options.mobileOpening) keys.push('mobileOpening');
  if (name === 'desktop' && options.pointerFollow) keys.push('pointerFollow');
  return { viewport: options.profiles[name], ...Object.fromEntries(keys.map(key => [key, options[key]])) };
}

function matchesFixedOpening({ name, run, browser, files }, { target, options }, artifacts, attemptId) {
  if (name !== 'desktop' || !attemptId || run.entryAvailability?.identity?.attemptId !== attemptId ||
      documentFailure(run.documentNavigation) || !Array.isArray(files)) return false;
  const trace = run.orderedScroll;
  if (options.fullScroll ? trace?.status !== 'unavailable' || trace.termination !== 'error' : trace) return false;
  const settings = { ...options, deviceScaleFactor: 1 };
  if (fixedSceneGap(run, options.profiles.desktop, { target, settings, browser, runs: { desktop: run } })) return false;
  const { source, trials, version } = run.fixedScene;
  const frames = trials.flatMap(t => version >= 3 ? [...t.openingFrames, t.before, t.after] : [t.before, t.after]);
  return [source, ...frames].every(({ image, paint }) =>
    files.includes(image) && artifacts[image]?.sha256 === paint);
}

async function identifyOriginalOpening(source, previous) {
  const desktop = previous.profiles.desktop;
  if (!previous.options.wheelReveal || desktop?.status !== 'captured' ||
      desktop.provenance !== 'captured' || desktop.fixedOpeningAttemptId) return;
  const file = 'desktop-run.json';
  const bytes = await verified(source, file, desktop.artifacts[file]);
  if (bytes && JSON.parse(bytes).run?.fixedScene) desktop.fixedOpeningAttemptId = previous.attemptId;
}

async function reviewOpening(directory, name, evidence, manifest) {
  const { settings, runs, browser, target } = evidence;
  const run = runs[name], entry = run.entryAvailability;
  const { identity } = entry;
  const { options } = manifest;
  const row = manifest.profiles[name];
  const invalid = { status: 'unavailable', reason: 'invalid-evidence' };
  if (row.status !== 'failed' || row.eligible || row.provenance !== 'captured' || row.browser !== browser ||
      identity.attemptId !== manifest.attemptId || identity.profile !== name ||
      !isDeepStrictEqual(identity.viewport, row.viewport) || !Number.isFinite(identity.timeOrigin) ||
      identity.timeOrigin <= 0 || typeof identity.openingUrl !== 'string' || !identity.openingUrl ||
      documentFailure(run.documentNavigation) || entry.recovery?.maxAttempts !== (options.openingAttempts ?? 1) ||
      !isDeepStrictEqual(settings.profiles, options.profiles) || settings.channel !== options.channel ||
      settings.firstViewWaitMs !== options.settleMs || settings.deviceScaleFactor !== 1 ||
      [...modes, ...optionalModes].some(key => (settings[key] ?? false) !== (options[key] ?? false))) return invalid;

  const runFile = `${name}-run.json`, availability = `${name}-availability.json`;
  const read = file => verified(directory, file, row.artifacts[file]);
  const snapshot = JSON.parse(await read(runFile));
  if (snapshot.name !== name || snapshot.browser !== browser || snapshot.target !== target ||
      !isDeepStrictEqual(snapshot.settings, profileSettings(name, options)) ||
      !isDeepStrictEqual(snapshot.run, run) || !isDeepStrictEqual(JSON.parse(await read(availability)), entry) ||
      !Array.isArray(snapshot.files) || !snapshot.files.includes(availability)) return invalid;

  const pair = privateOpeningPair(entry);
  if (!pair) return { status: 'unavailable', reason: 'no-comparable-frame' };
  const [width, height] = row.viewport;
  let previous;
  for (const { id, image } of pair) {
    if (image !== `${name}-availability-${id}.png` || !snapshot.files.includes(image)) return invalid;
    const bytes = await read(image);
    if (!bytes || bytes.length < 33 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
        bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height || bytes[28] !== 0) return invalid;
    const decoded = PNG.sync.read(bytes);
    if (decoded.width !== width || decoded.height !== height) return invalid;
    if (previous && visualDelta(previous, decoded) !== pair[1].delta) return invalid;
    previous = decoded;
  }
  const { id: sampleId, image } = pair[1];
  return { status: 'review-only', profile: name, sampleId, image,
    reason: 'The last two frames were stable and hit tests reached elements despite an unresolved cover.',
    limitations: 'Private inspection only. Opening availability, interaction and traversal remain unverified.' };
}

export async function privateOpeningReviews(directory, evidence, raw) {
  const reviews = {};
  let manifest;
  for (const name of names) {
    const run = evidence.runs[name];
    if (run?.status !== 'failed' || run.entryAvailability?.status !== 'unresolved') continue;
    if (!run.entryAvailability.identity?.attemptId) {
      reviews[name] = { status: 'unavailable', reason: 'missing-identity' };
      continue;
    }
    try {
      if (!manifest) {
        const saved = JSON.parse(await readRegular(directory, 'manifest.json'));
        validate(saved, evidence.target, saved.options);
        const record = saved.derived['evidence.json.gz'];
        if (saved.state !== 'partial' || record?.provenance !== 'generated' || record.sha256 !== hash(raw))
          throw new Error('Invalid opening evidence.');
        manifest = saved;
      }
      reviews[name] = await reviewOpening(directory, name, evidence, manifest);
    } catch {
      reviews[name] = { status: 'unavailable', reason: 'invalid-evidence' };
    }
  }
  return reviews;
}

function scrollGap(label, reason = 'unavailable') {
  return `${label} ${reason}${reason === 'stalled' ? `. ${stalledInput}` : ''}`;
}

export function captureGaps(name, run, options, { checkOpening = true } = {}) {
  if (run.status !== 'captured') {
    const recovery = run.entryAvailability?.recovery;
    return [recovery?.termination === 'exhausted'
      ? `${run.reason.replace(/\.$/, '')}. Opening attempts exhausted (${recovery.attempts.length}/${recovery.maxAttempts}).`
      : run.reason];
  }
  const opening = checkOpening && openingGap(run, options.profiles[name]);
  const gaps = opening ? [opening] : [];
  if (name === 'tablet') return gaps;
  const requestedViewport = options.profiles?.[name] ?? null;
  if (name === 'mobile' && options.mobileOpening) {
    const gap = mobileOpeningGap(run);
    if (gap) gaps.push(gap);
  }
  const gesture = name === 'mobile' ? run.touch : run.wheel;
  if (options.gestureFrames && !(gesture?.beforeScreenshot && gesture.screenshot)) gaps.push('Missing gesture frames');
  if (options.fullScroll) {
    const gap = traversalGap(run.orderedScroll, { requestedViewport });
    if (gap) gaps.push(scrollGap('full scroll', gap));
  }
  if (options.motionVideo) {
    const gap = videoGap(name, run, requestedViewport);
    if (gap) gaps.push(gap);
  }
  return gaps;
}

function profileFile(name, file) {
  if (!file.startsWith(`${name}-`)) return false;
  if (file === revealFile) return true;
  const tail = file.slice(name.length + 1);
  return /^(availability|viewport-recovery|run)\.json$/.test(tail) ||
    /^(motion|narrative|opening-(wheel|repeat))\.webm$/.test(tail) ||
    /^(arrival|initial|after-one-screen|middle|bottom|reduced-motion|focus|hover|menu)\.png$/.test(tail) ||
    /^(availability-\d+|viewport-(return|landscape)-\d+|hero-(entry|scroll|hold)-\d+)\.png$/.test(tail) ||
    /^(before-)?(wheel|touch-swipe)\.png$/.test(tail) ||
    (name === 'desktop' && /^fixed-(idle|wheel|repeat)-(opening-[0-2]|before|after)\.png$/.test(tail)) ||
    (name === 'desktop' && /^fixed-step-([1-9]|1[0-6])\.png$/.test(tail)) ||
    /^(ordered-)?consent-(before|after)\.png$/.test(tail) ||
    /^navigation-(early|intermediate|settled|return)\.png$/.test(tail) ||
    /^painted-(initial|hold|hover|(forward|reverse)-(active|settled))\.png$/.test(tail) ||
    /^(ordered-scroll|motion-frame)-\d+\.png$/.test(tail);
}

export async function screenshotDigests(directory) {
  const images = {};
  for (const file of await readdir(directory)) {
    if (file.endsWith('.png') && names.some(name => profileFile(name, file))) {
      images[file] = hash(await readRegular(directory, file));
    }
  }
  return images;
}

export async function startAttempt(target, out, requested, resume, viewport) {
  const motionVideo = requested.motionVideo === true;
  rejectVideo(requested, motionVideo ? new Map([[requested, ['motionVideo']]]) : undefined);
  const fullScroll = motionVideo || requested.fullScroll === true;
  return createAttempt(target, out, { gestureFrames: false, ...requested, fullScroll, motionVideo }, resume, viewport, compatibleCheckpoint);
}

export async function startJourneyAttempt(target, out, requested, resume, viewport, compatible) {
  return createAttempt(target, out, { ...requested, fullScroll: true }, resume, viewport, compatible);
}

async function createAttempt(target, out, requested, resume, viewport, compatible) {
  const source = resume && await realpath(resume);
  const previous = source && JSON.parse(await readRegular(source, 'manifest.json'));
  if (source) {
    validate(previous, target, requested);
    await identifyOriginalOpening(source, previous);
    await checkDestination(source, resolve(out));
  }
  const options = { ...requested, channel: browserChannel, profiles: profilesFor(previous?.options.profiles, viewport),
    settleMs: requested.settleMs ?? previous?.options.settleMs ?? 2900,
    screenshotTimeoutMs: requested.screenshotTimeoutMs ?? previous?.options.screenshotTimeoutMs ?? 8000 };
  if (previous?.options.openingAttempts !== undefined) options.openingAttempts ??= 1;
  if (previous?.profiles.desktop?.fixedOpeningAttemptId) {
    if (!options.wheelReveal) throw new Error('Repeat --wheel-reveal to resume a confirmed desktop opening.');
    if (!isDeepStrictEqual(profileSettings('desktop', options), profileSettings('desktop', previous.options)))
      throw new Error('--resume requires the same desktop settings for a confirmed opening.');
  }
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

  async function checkpoint(name, { wheelReveal, ...run }, browser) {
    const viewport = options.profiles[name];
    const files = (await readdir(out)).filter(file => profileFile(name, file));
    const runFile = `${name}-run.json`;
    const snapshot = { name, target, settings: profileSettings(name, options), browser, files, run };
    const encoded = JSON.stringify(snapshot);
    await writeFile(join(out, runFile), encoded, privateFile);
    const artifacts = { [runFile]: { sha256: hash(encoded) } };
    let eligible = captureGaps(name, run, options).length === 0;
    if (eligible && options.motionVideo && name !== 'tablet') {
      eligible = isDeepStrictEqual(files.filter(file => videoFile.test(file)).sort(), videoFiles(name, run).sort());
    }
    for (const file of files) {
      const bytes = await readRegular(out, file);
      if (videoFile.test(file) && !validRecordingFile(file, bytes)) eligible = false;
      artifacts[file] = { sha256: hash(bytes) };
    }
    if (name === 'desktop' && wheelReveal) {
      const data = json(wheelReveal);
      await writeFile(join(out, revealFile), data, privateFile);
      artifacts[revealFile] = { sha256: hash(data) };
    }
    const fixed = run.fixedScene && matchesFixedOpening(snapshot, manifest, artifacts, manifest.attemptId);
    if (run.fixedScene && !fixed) eligible = false;
    manifest.profiles[name] = { status: run.status, eligible, ...(fixed && { fixedOpeningAttemptId: manifest.attemptId }),
      provenance: 'captured', viewport, browser, artifacts };
    await save();
  }

  async function restore(name) {
    const row = previous?.profiles[name];
    if (row?.status !== 'captured' || (!row.eligible && !row.fixedOpeningAttemptId)) return null;
    const settings = profileSettings(name, options);
    if (!isDeepStrictEqual(settings, profileSettings(name, previous.options))) return null;
    const runFile = `${name}-run.json`;
    const bytes = await verified(source, runFile, row.artifacts[runFile]);
    if (!bytes) return null;
    const snapshot = JSON.parse(bytes);
    const { run, files } = snapshot;
    if (snapshot.name !== name || snapshot.target !== target || snapshot.browser !== row.browser ||
        !isDeepStrictEqual(snapshot.settings, settings)) return null;
    if (run.fixedScene || row.fixedOpeningAttemptId) {
      if (row.provenance === 'captured' && row.fixedOpeningAttemptId !== previous.attemptId) return null;
      if (!matchesFixedOpening(snapshot, manifest, row.artifacts, row.fixedOpeningAttemptId)) return null;
      if (run.fixedScene.version >= 3 && !await verifyFixedFrames({
        target, browser: row.browser, settings: { ...options, deviceScaleFactor: 1 }, runs: { desktop: run },
      }, source)) return null;
      rejectVideo(snapshot, settings.motionVideo ? new Map([[snapshot.settings, ['motionVideo']]]) : undefined);
    } else if (compatible && !compatible(name, snapshot, settings)) return null;
    if (row.eligible && captureGaps(name, run, options).length) return null;
    if (settings.motionVideo) {
      if (!Array.isArray(files) || !isDeepStrictEqual(files.filter(file => videoFile.test(file)).sort(), videoFiles(name, run).sort()) ||
          !isDeepStrictEqual([...files, runFile].sort(), Object.keys(row.artifacts).filter(file => file !== revealFile).sort())) return null;
    }
    const copies = new Map([[runFile, bytes]]);
    const artifacts = { ...row.artifacts };
    delete artifacts[revealFile];
    delete run.wheelReveal;
    for (const file of files) {
      if (file === revealFile) continue;
      if (!profileFile(name, file)) throw new Error('Invalid profile file.');
      const data = await verified(source, file, row.artifacts[file]);
      if (!data || (videoFile.test(file) && !validRecordingFile(file, data))) return null;
      copies.set(file, data);
    }
    if (name === 'desktop' && options.wheelReveal) {
      const data = await verified(source, revealFile, row.artifacts[revealFile]);
      if (data) {
        run.wheelReveal = parseOptionalReveal(data);
        const settings = { ...options, deviceScaleFactor: 1 };
        if (matchedTrials({ browser: row.browser, settings, runs: { desktop: run } })) {
          copies.set(revealFile, data);
          artifacts[revealFile] = row.artifacts[revealFile];
        } else delete run.wheelReveal;
      }
    }
    for (const [file, data] of copies) await writeFile(join(out, file), data, privateFile);
    manifest.profiles[name] = { ...row, artifacts, provenance: 'reused' };
    await save();
    return run;
  }

  async function derive(file, reusable, produce) {
    const bytes = reusable && await verified(source, file, previous.derived[file]);
    const value = bytes ? (file.endsWith('.json') ? JSON.parse(bytes) : bytes) : await produce();
    if (bytes && file === 'evidence.json.gz') {
      const saved = JSON.parse(await promisify(gunzip)(bytes));
      await filterUnverifiedJourneys(saved, source, { motionVideo: false });
      if (saved.settings?.fullScroll) throw new Error('Unverified ordered scroll in saved output.');
    }
    if (bytes && file.endsWith('.json')) {
      rejectVideo(value);
      if (value.orderedScroll) throw new Error('Unverified ordered scroll in saved output.');
    }
    const data = bytes || (file.endsWith('.json') ? json(value) : value);
    await writeFile(join(out, file), data, privateFile);
    manifest.derived[file] = { sha256: hash(data), provenance: bytes ? 'reused' : 'generated' };
    await save();
    return value;
  }

  async function finish(evidence) {
    manifest.state = 'deriving';
    const reused = file => manifest.derived[file].provenance === 'reused';
    const allReused = !options.fullScroll && !previous?.options.wheelReveal && names.every(name => manifest.profiles[name].provenance === 'reused');
    await derive('evidence.json.gz', allReused, () => promisify(gzip)(JSON.stringify(evidence)));
    const { measured, diagnosis } = generationInput(evidence);
    await derive('style.json', !diagnosis && reused('evidence.json.gz'), () => measured);
    const brief = await derive('brief.json', reused('style.json'), () => portableBrief(measured));
    await derive('prompt.md', reused('brief.json'), () => diagnosis ?? promptFor(brief));
    manifest.state = !diagnosis && names.every(name => manifest.profiles[name].eligible) ? 'complete' : 'partial';
    await save();
    return diagnosis;
  }

  return { attemptId: manifest.attemptId, options, allowFixedTrial: !previous, restore, checkpoint, finish,
    get browser() { return manifest.profiles.desktop.browser; } };
}
