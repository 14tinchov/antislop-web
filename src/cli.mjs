import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { capture } from './capture.mjs';
import { filterUnverifiedJourneys, validateProjection } from './capture-scope.mjs';
import { captureGaps, privateOpeningReviews, profilesFor, screenshotDigests, startAttempt } from './attempt.mjs';
import { verifyFixedFrames } from './fixed-scene.mjs';
import { readRegular } from './video-evidence.mjs';
import { compare, fingerprint, generationInput, portableBrief } from './style.mjs';

const usage = `Usage:
  npm run --silent style -- visual-plan <reference extraction> [--holdout <independent reference capture>]
  npm run --silent style -- visual-check <candidate extraction> --plan <visual-plan.json>
  npm run --silent style -- human-review <candidate extraction> --plan <visual-plan.json> [--notes <worksheet.json>] --out <new private directory>
  npm run --silent style -- coverage <extraction>
  npm run style -- compose <extraction> --packets <directory> --responses <directory> --out <new directory>
  npm run style -- export-spec <extraction> [--packets <directory> --responses <directory>] --out <new directory>
  npm run style -- reuse <portable-spec.json> --brief <text file> --out <new directory> [--stack <name> [--asset <basename> ...]]
  npm run style -- check-assets <handoff directory>
  npm run style -- prepare <extraction> --out <new private directory> [--roles <id,id>] [--max-calls <n>] [--no-model]
  npm run style -- extract <public URL> --out <new directory> [--resume <previous extraction>] [--viewport mobile=400x860] [--settle-ms <0-30000>] [--opening-attempts <1-3>]
  npm run style -- compare <URL or local HTML file> --reference <extraction> --out <new directory> [--settle-ms <0-30000>]
  npm run style -- analyze <extraction> --out <new directory> [--model <provider/model>] [--roles <id,id>] [--max-calls <n>] [--no-model] [--agents|--media-layers|--opening-map] [--skill-library <directory>]
  npm run style -- plan <extraction> --out <new directory> [--model <provider/model>] [--checks <checks.json>]
  npm run style -- review <candidate capture> --reference <extraction> --plan <validation-plan.json> --out <new directory> [--model <provider/model>]

  extract and compare accept --screenshot-timeout-ms <8000-120000>, --gesture-frames, --wheel-reveal and --mobile-opening.
  --wheel-reveal permits three extra desktop visits to check a fixed opening panel.
  --pointer-follow permits three extra desktop visits to compare parked and moving pointer paths over artwork.
  --mobile-opening permits one extra mobile visit for timed entry screenshots, without scroll, video or retries.
  This adds capture time and private PNG storage. It does not record a scroll journey.
  Up to seven fading targets get two in-memory screenshots each, hidden and restored.
  Repeat the flag on --resume to reuse compatible frames. A resume cannot add this permission.
  Missing, obscured, sparse or truncated samples leave timing unverified (exit 2).
  Check profiles.mobile.heroMotion in coverage separately from opening availability.
  extract and compare default to full capture, including all four probes above.
  Authorize the extra visits and private recordings before running.
  Default capture and --full include ordered desktop wheel and mobile touch journeys,
  private video and timed frames on both profiles, and a separate desktop visit.
  --motion-video requests the journeys and recordings without the extra probes.
  --full --no-motion-video or --full-scroll adds only the ordered journeys.
  --no-motion-video alone keeps the limited capture.
  Do not combine --motion-video and --no-motion-video.
  Repeat the same capture scope on --resume and compare.`;

function captureMode(values, captures) {
  if (values['motion-video'] && values['no-motion-video']) {
    throw new Error('Cannot combine --motion-video and --no-motion-video.');
  }
  if (values['motion-video']) return 'video';
  if (values['no-motion-video'] || (values['full-scroll'] && !values.full))
    return values.full || values['full-scroll'] ? 'ordered' : 'limited';
  return captures || values.full ? 'complete' : 'limited';
}

async function readEvidence(directory, permissions) {
  return decodeEvidence(await readFile(join(directory, 'evidence.json.gz')), directory, permissions);
}

async function decodeEvidence(raw, directory, permissions) {
  const evidence = JSON.parse(await promisify(gunzip)(raw));
  if (evidence?.version !== 1 || !evidence.runs) throw new Error('Unsupported evidence version.');
  await verifyFixedFrames(evidence, directory);
  return filterUnverifiedJourneys(evidence, directory, permissions);
}

async function writeArtifact(out, name, content) {
  await mkdir(resolve(out, '..'), { recursive: true });
  await mkdir(out, { mode: 0o700 });
  const file = join(out, name);
  await writeFile(file, content, { flag: 'wx', mode: 0o600 });
  return file;
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function humanReview(directory, options) {
  const { worksheet, reconcile } = await import('./human-review.mjs');
  const planBytes = await readFile(options.plan);
  const candidateBytes = await readFile(join(directory, 'evidence.json.gz'));
  const plan = JSON.parse(planBytes);
  validateProjection(plan);
  const candidate = await decodeEvidence(candidateBytes, directory);
  const binding = {
    planSha256: sha256(planBytes), candidateSha256: sha256(candidateBytes),
    screenshots: await screenshotDigests(directory),
  };
  const result = options.notes
    ? reconcile(plan, candidate, binding, JSON.parse(await readFile(options.notes, 'utf8')))
    : worksheet(plan, binding);
  const name = options.notes ? 'reconciliation.json' : 'worksheet.json';
  return writeArtifact(options.out, name, JSON.stringify(result, null, 2) + '\n');
}

async function exportSpec(directory, options) {
  const { buildSpec } = await import('./portable-spec.mjs');
  const { loadFixedStory } = await import('./fixed-story.mjs');
  const { capture, measured, diagnosis } = generationInput(await readEvidence(directory));
  if (diagnosis) throw new Error(`Invalid portable spec. ${diagnosis.trim()}`);
  const brief = portableBrief(measured);
  let interpretations = [];
  if (options.packets) {
    if (!(await stat(options.responses)).isDirectory()) throw new Error('--responses must be a directory.');
    const { assessResponses } = await import('./compose.mjs');
    interpretations = (await assessResponses(directory, capture, measured, options)).interpretations;
  }
  const story = await loadFixedStory(capture, directory);
  const spec = buildSpec(brief, interpretations, story?.fixedOpening);
  return writeArtifact(options.out, 'portable-spec.json', JSON.stringify(spec, null, 2) + '\n');
}

async function reuse(input, { brief, out, stack, asset: assets = [] }) {
  const { validateAssetNames } = await import('./assets.mjs');
  validateAssetNames(assets);
  const { validateSpec } = await import('./portable-spec.mjs');
  const { openingVideoRequest, reusePrompt } = await import('./compose.mjs');
  const spec = JSON.parse(await readFile(input, 'utf8'));
  validateProjection(spec);
  validateSpec(spec);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(brief));
  if (!text.trim() || text.includes('\0')) throw new Error('The business brief must contain nonempty text.');
  const openingVideo = openingVideoRequest(spec, assets);
  const prompt = await writeArtifact(out, 'prompt.md', reusePrompt(spec, text, openingVideo));
  if (stack) {
    const manifest = { stack, prompt: 'prompt.md', assets, ...(openingVideo && { openingVideo }) };
    await writeFile(join(out, 'build.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  return prompt;
}

async function reportCoverage(directory) {
  const { assessCoverage } = await import('./coverage.mjs');
  const raw = await readRegular(directory, 'evidence.json.gz');
  const evidence = await decodeEvidence(raw, directory, { coverageOnly: true });
  const profiles = evidence.settings?.profiles;
  if (!profiles || !Object.keys(profiles).length || Array.isArray(evidence.runs) || typeof evidence.runs !== 'object') {
    throw new Error('Extraction evidence must include profiles and captures.');
  }
  const reviews = await privateOpeningReviews(directory, evidence, raw);
  for (const [name, size] of Object.entries(profiles)) {
    if (!['desktop', 'tablet', 'mobile'].includes(name) || !Array.isArray(size) ||
        size.length !== 2 || !size.every(n => Number.isInteger(n) && n > 0)) {
      throw new Error('Unsupported extraction profile.');
    }
    const run = evidence.runs[name];
    if (run?.status !== 'failed' || run.entryAvailability) continue;
    try {
      const entry = JSON.parse(await readRegular(directory, `${name}-availability.json`));
      if (entry?.status === 'unresolved') {
        run.entryAvailability = entry;
        reviews[name] = { status: 'unavailable', reason: 'missing-identity' };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not read availability for ${name}.`);
    }
  }
  console.log(JSON.stringify(assessCoverage(evidence, reviews), null, 2));
}

async function analyze(evidence, directory, out, model, { agents, 'media-layers': mediaLayers, 'opening-map': openingMap, 'skill-library': skillLibrary }, policy) {
  const { runSpecialists, specialistPrompt } = await import('./specialists.mjs');
  const { capture, measured, diagnosis } = generationInput(evidence);
  const skills = skillLibrary ? await (await import('./skill-library.mjs')).loadSkillLibrary(skillLibrary) : undefined;
  const report = await runSpecialists({ capture, measured, directory, model, skills, policy,
    onPlan: plan => writeFile(join(out, 'specialist-plan.json'), JSON.stringify(plan, null, 2) + '\n', { mode: 0o600 }) });
  let agentFailures = [];
  await writeFile(join(out, 'specialists.json'), JSON.stringify(report, null, 2) + '\n');
  if (diagnosis) {
    const file = join(out, 'prompt.md');
    await writeFile(file, diagnosis);
    process.exitCode = 2;
    return console.log(file);
  }
  const baseline = specialistPrompt(portableBrief(measured), report);
  let prompt = baseline;
  if (agents) {
    const { analyzeBriefAgents } = await import('./brief-agents.mjs');
    const { brief, audit } = await analyzeBriefAgents({ capture, measured, directory, report, model });
    await writeFile(join(out, 'brief.json'), JSON.stringify(brief, null, 2) + '\n');
    await writeFile(join(out, 'agent-audit.json'), JSON.stringify(audit, null, 2) + '\n');
    agentFailures = Object.entries(audit.roles).filter(([, result]) => !['ok', 'skipped'].includes(result.status));
  }
  if (mediaLayers) {
    const { analyzeMediaAddon, appendMediaAddon } = await import('./media-addon.mjs');
    const addon = await analyzeMediaAddon({ capture, measured, directory, baselinePrompt: baseline, model });
    await writeFile(join(out, 'media-addon.json'), JSON.stringify(addon, null, 2) + '\n');
    prompt = appendMediaAddon(baseline, addon);
    if (addon.status === 'unavailable') agentFailures.push(['media-layers', addon]);
  }
  if (openingMap) {
    const { analyzeOpeningMap } = await import('./opening-map.mjs');
    const result = await analyzeOpeningMap({ baseline: Buffer.from(baseline), capture, directory, model: report.model });
    await writeFile(join(out, 'opening-map.json'), JSON.stringify(result.audit, null, 2) + '\n');
    prompt = result.prompt;
    if (result.audit.status === 'unavailable') agentFailures.push(['opening-map', result.audit]);
  }
  if (measured.orderedScroll) {
    const { analyzeOrderedScroll, appendOrderedScroll } = await import('./ordered-scroll-analysis.mjs');
    const video = capture.settings?.motionVideo && (await import('./coverage.mjs')).assessCoverage(capture).profiles;
    if (video) {
      for (const name of ['desktop', 'mobile']) {
        const phase = video[name].motionVideo;
        if (phase.status !== 'measured') {
          agentFailures.push([`motion-video-${name}`, phase]);
          if (capture.runs[name]?.orderedScroll) delete capture.runs[name].orderedScroll.motionVideo;
        }
      }
    }
    const ordered = policy ? { version: 1, profiles: Object.fromEntries(Object.entries(measured.orderedScroll)
      .map(([name, measurements]) => [name, { status: measurements.status, measurements,
        ...(video && { motionVideo: video[name].motionVideo }) }])) }
      : await analyzeOrderedScroll({ capture, directory, model: report.model });
    await writeFile(join(out, 'ordered-scroll.json'), JSON.stringify(ordered, null, 2) + '\n', { mode: 0o600 });
    if (!policy) prompt = appendOrderedScroll(prompt, ordered);
    for (const [name, row] of Object.entries(ordered.profiles)) {
      if (row.status !== (policy ? 'captured' : 'observed')) agentFailures.push([`ordered-scroll-${name}`, row]);
    }
    if (video) {
      const { analyzeNarrativeWindows } = await import('./narrative-windows.mjs');
      const recording = capture.runs.desktop?.narrativeVideo;
      const windows = video.desktop.narrativeVideo.status === 'measured'
        ? await analyzeNarrativeWindows(recording, directory) : video.desktop.narrativeVideo;
      await writeFile(join(out, 'narrative-windows.json'), JSON.stringify(windows, null, 2) + '\n', { mode: 0o600 });
      if (windows.status !== 'sampled') agentFailures.push(['narrative-windows', windows]);
      else if (!policy) {
        const { analyzeNarrativeScenes, appendNarrativeScenes } = await import('./narrative-scenes.mjs');
        const scenes = await analyzeNarrativeScenes({ recording, directory, model: report.model });
        await writeFile(join(out, 'narrative-scenes.json'), JSON.stringify(scenes, null, 2) + '\n', { mode: 0o600 });
        prompt = appendNarrativeScenes(prompt, scenes);
        if (scenes.status !== 'observed') agentFailures.push(['narrative-scenes', scenes]);
      }
    }
  }
  if (Object.values(capture.runs).some(r => r.heroVisual?.openingPaint?.status === 'transient-dominant-paint-candidate')) {
    prompt += '\n\nA temporary layer dominates the opening frames. Do not use it as the lasting palette or layout. Compare later frames at the same scroll position. A timeout does not prove that the opening has finished.';
  }
  await writeFile(join(out, 'prompt.md'), prompt);
  const roles = Object.entries(report.roles).filter(([, result]) => result.status !== 'skipped');
  const done = roles.filter(([, result]) => result.status === 'observed').length;
  console.log(`${join(out, 'prompt.md')} (${done}/${roles.length} agents with observations)`);
  for (const [role, result] of roles) if (result.status !== 'observed') console.error(`${role}: ${result.reason}`);
  for (const [role, result] of agentFailures) console.error(`${role}: ${result.reason ?? result.status}`);
  if (done < roles.length || agentFailures.length) process.exitCode = 2;
}

async function planOrReview(command, input, values, captured, reference) {
  const { planValidation, reviewValidation } = await import('./validation-agents.mjs');
  const file = join(values.out, command === 'plan' ? 'validation-plan.json' : 'validation-review.json');
  const result = command === 'plan'
    ? await planValidation({ capture: captured, directory: input, model: values.model,
      mandatoryChecks: values.checks !== undefined ? JSON.parse(await readFile(values.checks, 'utf8')) : undefined })
    : await reviewValidation({ plan: JSON.parse(await readFile(values.plan, 'utf8')),
      reference, referenceDirectory: values.reference,
      candidates: [{ id: 'candidate', capture: captured, directory: input }], model: values.model });
  await writeFile(file, JSON.stringify(result, null, 2) + '\n');
  console.log(file);
  const expected = command === 'plan' ? 'planned' : 'reviewed';
  const incomplete = Object.entries(result.profiles).filter(([, row]) => row.status !== expected);
  for (const [profile, row] of incomplete) console.error(`${profile}: ${row.reason ?? row.status}`);
  if (incomplete.length || result.candidates?.some(({ mandatory }) => ['fail', 'unverified'].includes(mandatory.status))) {
    process.exitCode = 2;
  }
}

async function location(input, local) {
  if (/^https?:\/\//i.test(input)) {
    const url = new URL(input);
    if (url.username || url.password) throw new Error('Do not include credentials in the URL.');
    return url;
  }
  if (!local || !/\.html?$/i.test(input) || !(await stat(input)).isFile()) throw new Error('Invalid HTTP(S) URL or HTML file.');
  return pathToFileURL(resolve(input));
}

async function main() {
  const { positionals, values, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: { packets: { type: 'string' }, responses: { type: 'string' }, out: { type: 'string' }, reference: { type: 'string' }, 'settle-ms': { type: 'string' }, model: { type: 'string' },
      brief: { type: 'string' }, stack: { type: 'string' }, asset: { type: 'string', multiple: true },
      plan: { type: 'string' }, notes: { type: 'string' }, holdout: { type: 'string' }, checks: { type: 'string' }, agents: { type: 'boolean' }, 'media-layers': { type: 'boolean' },
      'opening-map': { type: 'boolean' }, 'skill-library': { type: 'string' },
      'wheel-reveal': { type: 'boolean' }, 'mobile-opening': { type: 'boolean' },
      'pointer-follow': { type: 'boolean' },
      full: { type: 'boolean' }, 'no-motion-video': { type: 'boolean' },
      roles: { type: 'string' }, 'max-calls': { type: 'string' }, 'no-model': { type: 'boolean' },
      resume: { type: 'string' }, viewport: { type: 'string', multiple: true }, 'opening-attempts': { type: 'string', multiple: true },
      'screenshot-timeout-ms': { type: 'string' }, 'gesture-frames': { type: 'boolean' }, 'full-scroll': { type: 'boolean' }, 'motion-video': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' } },
  });
  if (values.help || !positionals.length) return console.log(usage);
  const [command, input] = positionals;
  if (command === 'check-assets') {
    if (positionals.length !== 2 || !input.trim() || Object.keys(values).length) throw new Error(usage);
    const { checkAssets } = await import('./assets.mjs');
    return console.log(JSON.stringify(await checkAssets(input)));
  }
  const captures = command === 'extract' || command === 'compare';
  const mode = captureMode(values, captures);
  if (!captures && (mode !== 'limited' || values['no-motion-video'] ||
      values['wheel-reveal'] || values['mobile-opening'] || values['pointer-follow'])) throw new Error(usage);
  if (values.notes !== undefined && (command !== 'human-review' || !values.notes.trim())) throw new Error(usage);
  if (command === 'human-review') {
    if (positionals.length !== 2 || !input.trim() || !values.plan?.trim() || !values.out?.trim() ||
        tokens.filter(({ kind }) => kind === 'option').length !== (values.notes ? 3 : 2)) throw new Error(usage);
    return console.log(await humanReview(input, values));
  }
  if (values.holdout !== undefined && (command !== 'visual-plan' || !values.holdout.trim())) throw new Error(usage);
  const handoff = values.stack !== undefined || values.asset !== undefined;
  if (handoff && command !== 'reuse') throw new Error(usage);
  const policyFlags = ['roles', 'max-calls', 'no-model'].filter(key => values[key] !== undefined);
  if (policyFlags.length && !['prepare', 'analyze'].includes(command)) throw new Error(usage);
  const limit = values['max-calls'];
  if (limit !== undefined && !/^\d+$/.test(limit)) throw new Error('--max-calls must be a nonnegative integer.');
  const policy = policyFlags.length ? {
    ...(values.roles !== undefined && { roles: values.roles.split(',').map(role => role.trim()) }),
    ...(limit !== undefined && { maxCalls: Number(limit) }),
    ...(values['no-model'] && { noModel: true }),
  } : undefined;
  const openingAttempts = values['opening-attempts'];
  if ((command !== 'extract' && (values.resume !== undefined || values.viewport || openingAttempts)) ||
      (values.resume !== undefined && !values.resume.trim()) || values.viewport?.length > 1) throw new Error(usage);
  if (openingAttempts && (openingAttempts.length !== 1 || !/^[1-3]$/.test(openingAttempts[0]))) {
    throw new Error('--opening-attempts must be an integer between 1 and 3.');
  }
  if (command === 'visual-plan' || command === 'visual-check') {
    const checking = command === 'visual-check';
    if (positionals.length !== 2 || Object.keys(values).some(key => key !== (checking ? 'plan' : 'holdout')) ||
        (checking && !values.plan)) throw new Error(usage);
    const { visualPlan, compareVisual } = await import('./visual-checks.mjs');
    const evidence = await readEvidence(input);
    const plan = checking && JSON.parse(await readFile(values.plan, 'utf8'));
    if (checking) validateProjection(plan);
    const result = checking
      ? compareVisual(plan, evidence)
      : visualPlan(evidence, values.holdout && await readEvidence(values.holdout));
    return console.log(JSON.stringify(result, null, 2));
  }
  if (['compose', 'export-spec', 'reuse'].includes(command)) {
    const required = ['out'];
    if (command === 'reuse') required.push('brief');
    else if (command === 'compose' || values.packets !== undefined || values.responses !== undefined) required.push('packets', 'responses');
    if (handoff) required.push('stack');
    if (positionals.length !== 2 || !input.trim() || required.some(key => !values[key]?.trim()) ||
        tokens.filter(({ kind, name }) => kind === 'option' && name !== 'asset').length !== required.length) throw new Error(usage);
    if (command === 'reuse') return console.log(await reuse(input, values));
    if (command === 'export-spec') return console.log(await exportSpec(input, values));
    const { compose } = await import('./compose.mjs');
    const { file, diagnosis } = await compose(input, await readEvidence(input), values);
    if (diagnosis) process.exitCode = 2;
    return console.log(file);
  }
  if (values.packets !== undefined || values.responses !== undefined || values.brief !== undefined) throw new Error(usage);
  if (command === 'coverage') {
    if (positionals.length !== 2 || Object.keys(values).length) throw new Error(usage);
    return reportCoverage(input);
  }
  if (command === 'prepare') {
    if (positionals.length !== 2 || !values.out || Object.keys(values).length !== 1 + policyFlags.length) throw new Error(usage);
    const { prepareSpecialists } = await import('./specialists.mjs');
    const { capture, measured } = generationInput(await readEvidence(input));
    await mkdir(resolve(values.out, '..'), { recursive: true });
    await mkdir(values.out, { mode: 0o700 });
    const { packets } = await prepareSpecialists({ capture, measured, directory: input, out: values.out, policy });
    const file = join(values.out, 'packets.json');
    await writeFile(file, JSON.stringify(packets, null, 2) + '\n', { mode: 0o600 });
    return console.log(file);
  }
  const referenceRequired = command === 'compare' || command === 'review';
  const experiments = ['agents', 'media-layers', 'opening-map'].filter(flag => values[flag]);
  if (positionals.length !== 2 || !['extract', 'compare', 'analyze', 'plan', 'review'].includes(command) || !values.out ||
      referenceRequired !== !!values.reference || (command === 'review') !== !!values.plan ||
      experiments.length > (command === 'analyze' && !policy ? 1 : 0) ||
      (values['skill-library'] !== undefined && (command !== 'analyze' || !values['skill-library'].trim() || experiments.length > 0)) ||
      (values.checks !== undefined && (command !== 'plan' || !values.checks.trim())) ||
      (captures && values.model) ||
      (!captures && (values['settle-ms'] !== undefined || values['screenshot-timeout-ms'] !== undefined ||
        values['gesture-frames'] !== undefined))) throw new Error(usage);
  const wait = values['settle-ms'];
  if (wait !== undefined && (!/^\d+$/.test(wait) || Number(wait) > 30_000)) {
    throw new Error('--settle-ms must be an integer between 0 and 30000.');
  }
  const screenshotTimeout = values['screenshot-timeout-ms'];
  if (screenshotTimeout !== undefined &&
      (!/^\d+$/.test(screenshotTimeout) || Number(screenshotTimeout) < 8000 || Number(screenshotTimeout) > 120_000)) {
    throw new Error('--screenshot-timeout-ms must be an integer between 8000 and 120000.');
  }
  const target = captures ? await location(input, command === 'compare') : null;
  const completeCapture = mode === 'complete';
  const motionVideo = completeCapture || mode === 'video';
  const probes = {
    wheelReveal: completeCapture || values['wheel-reveal'] === true,
    pointerFollow: completeCapture || values['pointer-follow'] === true,
    mobileOpening: completeCapture || values['mobile-opening'] === true,
    gestureFrames: completeCapture || values['gesture-frames'] === true,
  };
  const fullScroll = mode !== 'limited';
  const reference = referenceRequired
    ? await readEvidence(values.reference, command === 'compare' ? { motionVideo } : undefined) : null;
  if (command === 'compare') {
    for (const [key, enabled] of Object.entries(probes)) {
      if (enabled !== (reference.settings?.[key] === true)) {
        const flag = key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
        throw new Error(`Match --${flag} to the reference before comparing.`);
      }
    }
  }
  if (command === 'compare' && (fullScroll !== (reference.settings?.fullScroll === true) ||
      motionVideo !== (reference.settings?.motionVideo === true))) {
    throw new Error(reference.settings?.fullScroll === true
      ? 'Use --full-scroll without video to compare an ordered reference.'
      : 'Use --no-motion-video to compare a limited reference.');
  }
  const captured = captures ? null : await readEvidence(input);
  const profiles = command === 'compare' ? profilesFor(reference.settings?.profiles) : undefined;
  if (command === 'extract') {
    values.out = resolve(values.out);
  } else {
    await mkdir(resolve(values.out, '..'), { recursive: true });
    await mkdir(values.out, command === 'compare' ? { mode: 0o700 } : undefined);
  }
  if (command === 'analyze') return analyze(captured, input, values.out, values.model, values, policy);
  if (!captures) return planOrReview(command, input, values, captured, reference);
  const referenceWait = reference?.settings?.firstViewWaitMs;
  const inheritedWait = Number.isInteger(referenceWait) && referenceWait >= 0 && referenceWait <= 30_000 ? referenceWait : undefined;
  const options = { profiles, motionVideo, fullScroll, ...probes,
    settleMs: wait === undefined ? inheritedWait : Number(wait),
    ...(openingAttempts && { openingAttempts: Number(openingAttempts[0]) }),
    screenshotTimeoutMs: screenshotTimeout === undefined ? undefined : Number(screenshotTimeout) };
  const attempt = reference ? null : await startAttempt(target.href, values.out, options, values.resume, values.viewport?.[0]);
  const evidence = await capture(target, values.out, attempt?.options ?? options, attempt);
  const output = reference ? 'comparison.json' : 'prompt.md';
  if (reference) {
    const measured = fingerprint(evidence);
    await writeFile(join(values.out, 'evidence.json.gz'), await promisify(gzip)(JSON.stringify(evidence)));
    await writeFile(join(values.out, 'style.json'), JSON.stringify(measured, null, 2) + '\n');
    const comparison = compare(reference, evidence);
    if (motionVideo) {
      const { compareVideo } = await import('./video-comparison.mjs');
      const video = await compareVideo(reference, evidence, values.reference, values.out);
      Object.assign(comparison, video);
      if ([...Object.values(video.motionVideo), video.narrativeVideo].some(row => row.status === 'unverified')) {
        console.error('Video comparison incomplete. Check motionVideo and narrativeVideo in comparison.json.');
        process.exitCode = 2;
      }
    }
    await writeFile(join(values.out, output), JSON.stringify(comparison, null, 2) + '\n');
  } else {
    if (await attempt.finish(evidence)) process.exitCode = 2;
  }
  const runs = Object.entries(evidence.runs);
  let complete = 0;
  for (const [name, run] of runs) {
    if (run.fixedScene?.status === 'verified') {
      console.log(`${name}: Measured fixed opening and first wheel response.`);
      const follow = run.fixedScene.continuation;
      if (follow) console.log(`${name}: ${follow.steps.length} additional wheel inputs for private review (${follow.reason}).`);
    }
    for (const [role, status] of Object.entries(run.fixedScene?.recordings ?? {})) {
      if (status === 'saved') console.log(join(values.out, `desktop-opening-${role}.webm`));
      else console.error(`desktop: Opening recording failed (${role}). Check the Playwright FFmpeg installation.`);
    }
    const gaps = captureGaps(name, run, evidence.settings, { checkOpening: command === 'extract' });
    if (!gaps.length) complete++;
    for (const gap of gaps) console.error(`${name}: ${gap}`);
  }
  console.log(`${join(values.out, output)} (${complete}/${runs.length} profiles captured in full)`);
  if (complete < runs.length) process.exitCode = 2;
}

main().catch(error => {
  console.error(error instanceof SyntaxError ? 'Invalid JSON input.' : error.message);
  process.exitCode = 1;
});
