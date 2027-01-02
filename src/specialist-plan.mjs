import { assessCoverage, motionPair } from './coverage.mjs';

const phases = {
  behavior: ['interaction', 'wheel', 'touch', 'hover', 'focus', 'menu'],
  motion: ['motion', 'orderedScroll'],
  openingReveal: ['heroMotion'],
  openingScroll: ['viewport'],
};

function validatePolicy(policy, skills) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
      Object.keys(policy).some(key => !['roles', 'maxCalls', 'noModel'].includes(key)))
    throw new Error('Expected a specialist policy with roles, maxCalls or noModel.');
  const { roles, maxCalls, noModel } = policy;
  if (roles !== undefined && (!Array.isArray(roles) || !roles.length || new Set(roles).size !== roles.length ||
      !roles.every(role => skills.some(skill => skill.id === role))))
    throw new Error('--roles must list distinct specialist IDs from the active library.');
  if (maxCalls !== undefined && (!Number.isSafeInteger(maxCalls) || maxCalls < 0))
    throw new Error('--max-calls must be a nonnegative integer.');
  if (noModel !== undefined && typeof noModel !== 'boolean') throw new Error('noModel must be a boolean.');
}

function changedPixels(a, b) {
  return a && b && a.width === b.width && a.height === b.height && !a.data.equals(b.data);
}

function heroChange(packet, images) {
  const phase = packet.limits.phase;
  const frames = packet.scenes.filter(frame => frame.phase === phase &&
    frame.timeWindowMs[0] <= frame.timeWindowMs[1] && frame.scrollWindowPx[0] === frame.scrollWindowPx[1]);
  return frames.some((frame, i) => frames.slice(0, i).some(previous =>
    previous.timeWindowMs[0] < frame.timeWindowMs[0] &&
    (phase === 'scroll' ? previous.scrollWindowPx[0] !== frame.scrollWindowPx[0]
      : previous.scrollWindowPx[0] === frame.scrollWindowPx[0]) &&
    changedPixels(images.get(previous.id), images.get(frame.id))));
}

function observedInput(run, facts, coverage, images, profile, gaps) {
  const navigation = run.navigation?.status === 'observed-reversible';
  if ((coverage.interaction.status === 'measured' || navigation) &&
      !run.checkpoints.some(c => c.action === 'initial'))
    gaps.push(`${profile}-initial: missing`);
  if (navigation && !run.navigation.samples?.some(sample => sample.phase === 'settled' && sample.screenshot))
    gaps.push(`${profile}-navigation-settled: missing`);
  const attached = [];
  for (const phase of ['hover', 'focus', 'menu', 'wheel', 'touch']) {
    if (coverage[phase].status !== 'measured') continue;
    const file = (run.interactions?.[phase] ?? run[phase]).screenshot;
    if (!file) gaps.push(`${profile}-${phase === 'touch' ? 'touch-swipe' : phase}: missing`);
    else if (typeof file === 'string' && file.startsWith(`${profile}-`) && file !== `${profile}-initial.png` &&
        images.has(file.slice(0, -4))) attached.push(phase);
  }
  if (!images.has(`${profile}-initial`)) return;
  if (facts.navigation && images.has(`${profile}-navigation-settled`)) return 'navigation';
  for (const phase of attached) {
    if (phase === 'wheel' || phase === 'touch') {
      if (facts[phase].trace.some(sample => sample.ms > 0 &&
          [sample.documentDeltaPx, sample.nestedDeltaPx, ...sample.anchorDisplacements]
            .some(delta => Number.isFinite(delta) && delta !== 0))) return phase;
    } else {
      const { before, after } = facts.interactions[phase];
      if (Object.keys(before).some(key => key in after && before[key] !== after[key])) return phase;
    }
  }
}

function observedMotion(run, facts, coverage, images, profile) {
  if (coverage.orderedScroll.status === 'measured' && facts.complexGraphics?.visibleEffects.status === 'changed')
    return 'stationary-paint-change';
  const initial = run.checkpoints.find(c => c.action === 'initial');
  if (motionPair(run.arrival, initial?.late) && run.arrival.scrollY === initial.late.scrollY &&
      changedPixels(images.get(`${profile}-arrival`), images.get(`${profile}-initial`))) return 'arrival-paint-change';
  if (coverage.motion.status !== 'measured') return;
  for (const scene of facts.scenes) {
    const checkpoint = run.checkpoints.find(c => `${profile}-${c.action}` === scene.id);
    if (motionPair(checkpoint.early, checkpoint.late) && checkpoint.changes.some(change =>
      Object.keys(scene.changes).some(key => {
        const pair = change.properties[key];
        return Array.isArray(pair) && pair.length === 2 && pair.every(value => value != null) && pair[0] !== pair[1];
      }))) return `${checkpoint.action}-property-change`;
  }
}

export function specialistPlanner(capture, skills, policy = {}, hero) {
  validatePolicy(policy, skills);
  const { profiles } = assessCoverage(capture);
  const maxCalls = policy.noModel ? 0 : policy.maxCalls ?? skills.length;
  const plan = { policy, limits: { maxCalls }, plannedCalls: 0, roles: {} };
  const inScope = role => !policy.roles || policy.roles.includes(role);
  const canSelect = role => inScope(role) && plan.plannedCalls < maxCalls;

  function consider(role, packet, images) {
    const gaps = packet.omissions.map(({ id, reason }) => `${id}: ${reason}`);
    const signals = [];
    const phase = packet.limits.phase;
    const partialHero = phase && hero?.status === 'partial';
    if (partialHero) gaps.push(`desktop.${phase}: incomplete hero capture`);
    const inputs = packet.storySource ? ['wheelReveal'] : phases[role] ?? ['opening'];
    for (const [profile, coverage] of Object.entries(profiles)) {
      if ((phase || packet.storySource) && profile !== 'desktop') continue;
      for (const key of inputs) if (coverage[key].status === 'unverified')
        gaps.push(`${profile}.${key}: ${coverage[key].reason}`);
      const run = capture.runs[profile];
      if (role === 'behavior') {
        if (coverage.viewport.status !== 'measured') continue;
        const signal = observedInput(run, packet.measurements?.profiles[profile], coverage, images, profile, gaps);
        if (signal) signals.push(`${profile}.${signal}`);
        continue;
      }
      if (!packet.scenes.some(scene => scene.profile === profile)) continue;
      if (packet.storySource) {
        signals.push('desktop.fixed-scene-changed');
      } else if (phase) {
        if (coverage.viewport.status === 'measured' && hero?.status === 'sampled' &&
            (phase !== 'entry' || coverage.heroMotion.status === 'measured') && heroChange(packet, images))
          signals.push(`${profile}.${phase}-paint-change`);
      } else if (role === 'motion') {
        if (coverage.viewport.status !== 'measured') continue;
        const signal = observedMotion(run, packet.measurements.profiles[profile], coverage, images, profile);
        if (signal) signals.push(`${profile}.${signal}`);
      } else signals.push(`${profile}.usable-scene`);
    }
    let reason;
    if (policy.noModel) reason = 'no-model';
    else if (!inScope(role)) reason = 'outside-scope';
    else if (partialHero) reason = 'incomplete-capture';
    else if (packet.status !== 'ready') reason = packet.reason;
    else if (!signals.length) reason = 'no-supported-change';
    else if (plan.plannedCalls >= maxCalls) reason = 'call-limit';
    plan.roles[role] = { status: reason ? 'skipped' : 'selected', reason: reason ?? 'supported-evidence',
      signals, gaps, attachments: reason ? [] : [packet.sheet], limits: packet.limits };
    if (!reason) plan.plannedCalls++;
  }
  return { plan, consider, canSelect };
}
