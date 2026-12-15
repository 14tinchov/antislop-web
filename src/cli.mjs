import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { capture } from './capture.mjs';
import { startAttempt } from './attempt.mjs';
import { compare, fingerprint, portableBrief } from './style.mjs';

const usage = `Uso:
  npm run --silent style -- visual-plan <reference extraction>
  npm run --silent style -- visual-check <candidate extraction> --plan <visual-plan.json>
  npm run --silent style -- coverage <directorio extraído>
  npm run style -- compose <extraction> --packets <directory> --responses <directory> --out <new directory>
  npm run style -- prepare <directorio extraído> --out <directorio privado nuevo>
  npm run style -- extract <URL pública> --out <directorio nuevo> [--resume <extracción anterior>] [--viewport mobile=400x860] [--settle-ms <0-30000>]
  npm run style -- compare <URL o HTML local> --reference <directorio extraído> --out <directorio nuevo> [--settle-ms <0-30000>]
  npm run style -- analyze <directorio extraído> --out <directorio nuevo> [--model <proveedor/modelo>] [--agents|--media-layers|--opening-map] [--skill-library <directorio>]
  npm run style -- plan <directorio extraído> --out <directorio nuevo> [--model <proveedor/modelo>] [--checks <checks.json>]
  npm run style -- review <captura candidata> --reference <directorio extraído> --plan <validation-plan.json> --out <directorio nuevo> [--model <proveedor/modelo>]

  extract y compare admiten --screenshot-timeout-ms <8000-120000> y --gesture-frames; --full-scroll recorre escritorio y móvil. --motion-video añade video y muestras temporales en ambos perfiles e implica --full-scroll. El análisis usa automáticamente esa evidencia.`;

async function readEvidence(directory) {
  const raw = await readFile(join(directory, 'evidence.json.gz'));
  const evidence = JSON.parse(await promisify(gunzip)(raw));
  if (evidence.version !== 1 || !evidence.runs) throw new Error('Versión de evidencia no compatible.');
  return evidence;
}

async function reportCoverage(directory) {
  const { assessCoverage } = await import('./coverage.mjs');
  const evidence = await readEvidence(directory);
  const profiles = evidence.settings?.profiles;
  if (!profiles || !Object.keys(profiles).length || Array.isArray(evidence.runs) || typeof evidence.runs !== 'object') {
    throw new Error('Se requiere evidencia de extracción con perfiles y capturas.');
  }
  for (const [name, size] of Object.entries(profiles)) {
    if (!['desktop', 'tablet', 'mobile'].includes(name) || !Array.isArray(size) ||
        size.length !== 2 || !size.every(n => Number.isInteger(n) && n > 0)) {
      throw new Error('Perfil de extracción no compatible.');
    }
    const run = evidence.runs[name];
    if (run?.status !== 'failed' || run.entryAvailability) continue;
    try {
      const entry = JSON.parse(await readFile(join(directory, `${name}-availability.json`), 'utf8'));
      if (entry?.status === 'unresolved') run.entryAvailability = entry;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`No se pudo leer la disponibilidad de ${name}.`);
    }
  }
  console.log(JSON.stringify(assessCoverage(evidence), null, 2));
}

async function analyze(directory, out, model, { agents, 'media-layers': mediaLayers, 'opening-map': openingMap, 'skill-library': skillLibrary }) {
  const { runSpecialists, specialistPrompt } = await import('./specialists.mjs');
  const capture = await readEvidence(directory);
  const measured = fingerprint(capture);
  const skills = skillLibrary ? await (await import('./skill-library.mjs')).loadSkillLibrary(skillLibrary) : undefined;
  const report = await runSpecialists({ capture, measured, directory, model, skills });
  let agentFailures = [];
  await writeFile(join(out, 'specialists.json'), JSON.stringify(report, null, 2) + '\n');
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
  if (capture.settings?.fullScroll || Object.values(capture.runs).some(run => run.orderedScroll)) {
    const { analyzeOrderedScroll, appendOrderedScroll } = await import('./ordered-scroll-analysis.mjs');
    const ordered = await analyzeOrderedScroll({ capture, directory, model: report.model });
    await writeFile(join(out, 'ordered-scroll.json'), JSON.stringify(ordered, null, 2) + '\n');
    prompt = appendOrderedScroll(prompt, ordered);
    for (const [profile, row] of Object.entries(ordered.profiles)) if (row.status !== 'observed') agentFailures.push([`ordered-scroll-${profile}`, row]);
  }
  if (Object.values(capture.runs).some(r=>r.heroVisual?.openingPaint?.status==='transient-dominant-paint-candidate')) prompt += "\n\nLa evidencia cronológica indica pintura dominante transitoria en la entrada. No adoptes esa capa como paleta permanente ni la confundas con la composición útil. Contrasta los fotogramas tardíos a scroll fijo; no supongas que acabó la entrada por tiempo de espera.";
  if (capture.runs.desktop?.narrativeVideo) {
    const { analyzeNarrativeWindows } = await import('./narrative-windows.mjs');
    const narrative = await analyzeNarrativeWindows(capture.runs.desktop.narrativeVideo,resolve(directory));
    await writeFile(join(out,'narrative-windows.json'),JSON.stringify(narrative,null,2)+'\n');
    if (narrative.status==='sampled') prompt += '\n\n## Ventanas narrativas de pintura\nUsa las ventanas cronológicas para distinguir etapas y priorizar transiciones. La fracción temporal no representa progreso espacial. Los cambios de píxeles incluyen scroll normal y medios; no conviertas porcentajes en animaciones, no copies contenido ni infieras mecanismos. Datos de escritorio, no extrapolables a móvil.\n' + JSON.stringify(narrative);
    const { analyzeNarrativeScenes, appendNarrativeScenes } = await import('./narrative-scenes.mjs');
    const scenes = await analyzeNarrativeScenes({recording:capture.runs.desktop.narrativeVideo,directory,model:report.model});
    await writeFile(join(out,'narrative-scenes.json'),JSON.stringify(scenes,null,2)+'\n');
    prompt = appendNarrativeScenes(prompt,scenes);
    if (scenes.status !== 'observed') agentFailures.push(['narrative-scenes',scenes]);
  }
  await writeFile(join(out, 'prompt.md'), prompt);
  const roles = Object.entries(report.roles);
  const done = roles.filter(([, result]) => result.status === 'observed').length;
  console.log(`${join(out, 'prompt.md')} (${done}/${roles.length} agentes con observaciones)`);
  for (const [role, result] of roles) if (result.status !== 'observed') console.error(`${role}: ${result.reason}`);
  for (const [role, result] of agentFailures) console.error(`${role}: ${result.reason ?? result.status}`);
  if (done < roles.length || agentFailures.length) process.exitCode = 2;
}

async function planOrReview(command, input, values) {
  const { planValidation, reviewValidation } = await import('./validation-agents.mjs');
  const file = join(values.out, command === 'plan' ? 'validation-plan.json' : 'validation-review.json');
  const captured = await readEvidence(input);
  const result = command === 'plan'
    ? await planValidation({ capture: captured, directory: input, model: values.model,
      mandatoryChecks: values.checks !== undefined ? JSON.parse(await readFile(values.checks, 'utf8')) : undefined })
    : await reviewValidation({ plan: JSON.parse(await readFile(values.plan, 'utf8')),
      reference: await readEvidence(values.reference), referenceDirectory: values.reference,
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
    if (url.username || url.password) throw new Error('No incluyas credenciales en la URL.');
    return url;
  }
  if (!local || !/\.html?$/i.test(input) || !(await stat(input)).isFile()) throw new Error('URL HTTP(S) o archivo HTML no válido.');
  return pathToFileURL(resolve(input));
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { packets: { type: 'string' }, responses: { type: 'string' }, out: { type: 'string' }, reference: { type: 'string' }, 'settle-ms': { type: 'string' }, model: { type: 'string' },
      plan: { type: 'string' }, checks: { type: 'string' }, agents: { type: 'boolean' }, 'media-layers': { type: 'boolean' },
      'opening-map': { type: 'boolean' }, 'skill-library': { type: 'string' },
      resume: { type: 'string' }, viewport: { type: 'string', multiple: true },
      'screenshot-timeout-ms': { type: 'string' }, 'gesture-frames': { type: 'boolean' }, 'full-scroll': { type: 'boolean' }, 'motion-video': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' } },
  });
  if (values.help || !positionals.length) return console.log(usage);
  const [command, input] = positionals;
  if ((command !== 'extract' && (values.resume !== undefined || values.viewport)) ||
      (values.resume !== undefined && !values.resume.trim()) || values.viewport?.length > 1) throw new Error(usage);
  if (command === 'visual-plan' || command === 'visual-check') {
    const checking = command === 'visual-check';
    if (positionals.length !== 2 || Object.keys(values).length !== Number(checking) ||
        (checking && !values.plan)) throw new Error(usage);
    const { visualPlan, compareVisual } = await import('./visual-checks.mjs');
    const evidence = await readEvidence(input);
    const result = checking
      ? compareVisual(JSON.parse(await readFile(values.plan, 'utf8')), evidence)
      : visualPlan(evidence);
    return console.log(JSON.stringify(result, null, 2));
  }
  if (command === 'compose') {
    if (positionals.length !== 2 || !values.out || !values.packets || !values.responses || Object.keys(values).length !== 3) {
      throw new Error(usage);
    }
    const { compose } = await import('./compose.mjs');
    return console.log(await compose(input, await readEvidence(input), values));
  }
  if (values.packets !== undefined || values.responses !== undefined) throw new Error(usage);
  if (command === 'coverage') {
    if (positionals.length !== 2 || Object.keys(values).length) throw new Error(usage);
    return reportCoverage(input);
  }
  if (command === 'prepare') {
    if (positionals.length !== 2 || !values.out || Object.keys(values).length !== 1) throw new Error(usage);
    const { prepareSpecialists } = await import('./specialists.mjs');
    const capture = await readEvidence(input);
    const measured = fingerprint(capture);
    await mkdir(resolve(values.out, '..'), { recursive: true });
    await mkdir(values.out, { mode: 0o700 });
    const { packets } = await prepareSpecialists({ capture, measured, directory: input, out: values.out });
    const file = join(values.out, 'packets.json');
    await writeFile(file, JSON.stringify(packets, null, 2) + '\n', { mode: 0o600 });
    return console.log(file);
  }
  const captures = command === 'extract' || command === 'compare';
  const referenceRequired = command === 'compare' || command === 'review';
  const experiments = ['agents', 'media-layers', 'opening-map'].filter(flag => values[flag]);
  if (positionals.length !== 2 || !['extract', 'compare', 'analyze', 'plan', 'review'].includes(command) || !values.out ||
      referenceRequired !== !!values.reference || (command === 'review') !== !!values.plan ||
      experiments.length > (command === 'analyze' ? 1 : 0) ||
      (values['skill-library'] !== undefined && (command !== 'analyze' || !values['skill-library'].trim() || experiments.length > 0)) ||
      (values.checks !== undefined && (command !== 'plan' || !values.checks.trim())) ||
      (captures && values.model) ||
      (!captures && (values['settle-ms'] !== undefined || values['screenshot-timeout-ms'] !== undefined ||
        values['gesture-frames'] !== undefined || values['full-scroll'] !== undefined || values['motion-video'] !== undefined))) throw new Error(usage);
  const wait = values['settle-ms'];
  if (wait !== undefined && (!/^\d+$/.test(wait) || Number(wait) > 30_000)) {
    throw new Error('--settle-ms debe ser un entero de 0 a 30000.');
  }
  const screenshotTimeout = values['screenshot-timeout-ms'];
  if (screenshotTimeout !== undefined &&
      (!/^\d+$/.test(screenshotTimeout) || Number(screenshotTimeout) < 8000 || Number(screenshotTimeout) > 120_000)) {
    throw new Error('--screenshot-timeout-ms debe ser un entero de 8000 a 120000.');
  }
  const target = captures ? await location(input, command === 'compare') : null;
  const reference = command === 'compare' ? await readEvidence(values.reference) : null;
  const referenceWait = reference?.settings?.firstViewWaitMs;
  const inheritedWait = Number.isInteger(referenceWait) && referenceWait >= 0 && referenceWait <= 30_000 ? referenceWait : undefined;
  if (command === 'extract') {
    values.out = resolve(values.out);
  } else {
    await mkdir(resolve(values.out, '..'), { recursive: true });
    await mkdir(values.out);
  }
  if (command === 'analyze') return analyze(input, values.out, values.model, values);
  if (!captures) return planOrReview(command, input, values);
  const options = { settleMs: wait === undefined ? inheritedWait : Number(wait),
    screenshotTimeoutMs: screenshotTimeout === undefined ? undefined : Number(screenshotTimeout),
    gestureFrames: values['gesture-frames'] === true, fullScroll: values['full-scroll'] === true || reference?.settings?.fullScroll === true,
    motionVideo: values['motion-video'] === true || reference?.settings?.motionVideo === true };
  const attempt = reference ? null : await startAttempt(target.href, values.out, options, values.resume, values.viewport?.[0]);
  const evidence = await capture(target, values.out, attempt?.options ?? options, attempt);
  const output = reference ? 'comparison.json' : 'prompt.md';
  if (reference) {
    const measured = fingerprint(evidence);
    await writeFile(join(values.out, 'evidence.json.gz'), await promisify(gzip)(JSON.stringify(evidence)));
    await writeFile(join(values.out, 'style.json'), JSON.stringify(measured, null, 2) + '\n');
    if (evidence.settings.fullScroll) {
      const { motionGrammar } = await import('./motion-grammar.mjs');
      await writeFile(join(values.out, 'motion-grammar.json'), JSON.stringify(motionGrammar(evidence), null, 2) + '\n', { mode: 0o600 });
    }
    const comparison = compare(reference, evidence);
    if (evidence.settings.fullScroll || reference.settings?.fullScroll) {
      const { compareOrderedScroll } = await import('./ordered-scroll-analysis.mjs');
      comparison.orderedScroll = compareOrderedScroll(reference, evidence);
    }
    if (evidence.settings.narrativeVideo) {
      const summarize = recording => recording ? {status:recording.status, termination:recording.termination, coverage:recording.coverage} : {status:'unavailable'};
      comparison.narrativeVideo = {reference:summarize(reference.runs.desktop?.narrativeVideo),candidate:summarize(evidence.runs.desktop?.narrativeVideo)};
    }
    await writeFile(join(values.out, output), JSON.stringify(comparison, null, 2) + '\n');
  } else {
    await attempt.finish(evidence);
  }
  const failed = Object.entries(evidence.runs).filter(([, run]) => run.status !== 'captured');
  console.log(`${join(values.out, output)} (${3 - failed.length}/3 perfiles capturados)`);
  for (const [name, run] of failed) console.error(`${name}: ${run.reason}`);
  const incompleteScroll = evidence.settings.fullScroll ? ['desktop','mobile'].filter(name => evidence.runs[name]?.orderedScroll?.status !== 'captured') : [];
  for (const name of incompleteScroll) console.error(`${name}: recorrido completo ${evidence.runs[name]?.orderedScroll?.termination ?? 'no disponible'}`);
  const incompleteVideo=evidence.settings.motionVideo?['desktop','mobile'].filter(name=>evidence.runs[name]?.orderedScroll?.motionVideo?.status!=='captured'):[];
  for(const name of incompleteVideo)console.error(`${name}: video temporal ${evidence.runs[name]?.orderedScroll?.motionVideo?.status??'no disponible'}`);
  const incompleteNarrative = evidence.settings.narrativeVideo && evidence.runs.desktop?.narrativeVideo?.status !== 'captured';
  if (incompleteNarrative) console.error('desktop: video narrativo ' + (evidence.runs.desktop?.narrativeVideo?.termination ?? 'no disponible'));
  if (failed.length || incompleteScroll.length || incompleteVideo.length || incompleteNarrative) process.exitCode = 2;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
