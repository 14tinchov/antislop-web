export const targetSelection = 'probe-v7';

export function forwardAction(observation) {
  if (!Number.isFinite(observation?.max) || observation.max <= 0 || !valid(observation, observation.max)) return 'invalid';
  return observation.y === observation.max ? 'bottom' : 'advance';
}

function continuesThroughPadding(fragment, height, max) {
  return fragment.flow.some(({ contentEnd, paddingEnd, borderEnd }) =>
    fragment.bottom <= contentEnd && contentEnd < paddingEnd &&
    paddingEnd > height && Math.round(borderEnd) <= height + max);
}

function validFragment(fragment, count) {
  return Number.isFinite(fragment?.bottom) &&
    [fragment.covered, fragment.backdrop].every(indices => Array.isArray(indices) &&
      indices.every(i => Number.isInteger(i) && i > 0 && i < count)) &&
    Array.isArray(fragment.flow) && fragment.flow.every(box =>
      Number.isFinite(box?.contentEnd) && Number.isFinite(box.paddingEnd) && Number.isFinite(box.borderEnd) &&
      box.contentEnd <= box.paddingEnd && box.paddingEnd <= box.borderEnd);
}

export function candidatesFor(inventory) {
  const { roots, fragments, height } = inventory ?? {};
  if (!Number.isFinite(height) || height <= 0 || !Array.isArray(roots) || !roots.length ||
      !roots.every((r, index) => r?.index === index && Number.isFinite(r.max) && r.max >= 0 && typeof r.locked === 'boolean' &&
        typeof r.secondary === 'boolean' && typeof r.fixed === 'boolean' && typeof r.primary === 'boolean' && typeof r.key === 'string') ||
      !Array.isArray(fragments) || !fragments.every(f => validFragment(f, roots.length))) return [];
  const [doc] = roots;
  const layers = roots.filter(r => r.fixed && !r.secondary);
  const padded = fragments.filter(f => continuesThroughPadding(f, height, doc.max));
  const panels = new Set();
  for (const layer of layers) {
    if (doc.max <= 0) continue;
    const page = fragments.some(f => f.bottom > height || f.covered.includes(layer.index));
    if (page) {
      panels.add(layer);
      continue;
    }
    if (!padded.length) {
      if (fragments.some(f => f.backdrop.includes(layer.index))) return [];
      continue;
    }
    const documentClaim = padded.some(f => f.backdrop.includes(layer.index));
    if (documentClaim === layer.primary) return [];
    if (documentClaim) panels.add(layer);
  }
  const competing = layers.length !== panels.size;
  return roots.filter(root => root.max > 0 && !root.locked && !root.secondary &&
    (root === doc ? !competing : !panels.has(root)));
}

export function valid(row, max) {
  return row?.connected === true && row.mixed === false && row.max === max && Number.isFinite(row.y) &&
    row.y >= 0 && row.y <= max && Array.isArray(row.tops) && row.tops.every(Number.isFinite);
}

export function moved(start, end) {
  return (end.y !== end.max || end.exposed === true) &&
    end.y > start.y && start.tops.some((top, i) => end.tops[i] < top);
}

function provenProbe({ steps, result }) {
  if (!Array.isArray(steps)) return false;
  if (result === 'unreachable') return steps.length === 0;
  if (steps.length < 3 || steps.length > 6) return false;
  const [start] = steps, end = steps.at(-2), reverse = steps.at(-1);
  if (!Number.isFinite(start?.max) || start.max <= 0 || start.y !== 0 ||
      !steps.every(s => valid(s, start.max) && s.tops.length === start.tops.length) ||
      !steps.slice(1,-1).every((s, i) => Number.isFinite(s.delta) && s.delta > 0 && s.y > steps[i].y) ||
      end.y !== start.max || !Number.isFinite(reverse.delta) || reverse.delta >= 0) return false;
  return result === (reverse.y < end.y && moved(start, end) ? 'verified' : 'unconfirmed');
}

export function verifiedTarget(candidates, probes, opening) {
  if (!probes.length) return candidates.length === 1 ? candidates[0] : null;
  if (candidates.length !== probes.length || new Set(candidates.map(c => c.key)).size !== candidates.length) return null;
  let winner;
  for (const [index, probe] of probes.entries()) {
    const candidate = candidates[index];
    if (probe?.opening !== opening || probe.key !== candidate.key || !provenProbe(probe)) return null;
    if (probe.result !== 'verified') continue;
    if (winner || candidate.max !== probe.steps[0].max) return null;
    winner = candidate;
  }
  if (winner?.index === 0 && probes.length !== 1) return null;
  return winner;
}

function legalInputs(trace, ownership, start) {
  if (!Array.isArray(ownership.inputs) || !ownership.inputs.length) return false;
  if (!trace.frames && !Array.isArray(trace.inputs)) return false;
  const commands = trace.frames ? trace.frames.filter(r => r.input).map(r => r.input) : trace.inputs.map(i => i?.delta);
  return commands.length === ownership.inputs.length && commands.every((delta, index) => {
    const action = ownership.inputs[index];
    return Number.isFinite(delta) && action?.delta === delta && valid(action.before, start.max) &&
      action.before.tops.length === start.tops.length && (delta < 0 || forwardAction(action.before) === 'advance');
  });
}

function supported(trace) {
  const rows = trace?.frames ?? trace?.samples, o = trace?.ownership;
  if (trace?.targetSelection !== targetSelection || !Array.isArray(rows) || rows.length < 2 || o?.reason !== null ||
      !['document','nested'].includes(o.root) || ![o.key,o.opening].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) ||
      !Array.isArray(o.observations) || o.observations.length !== rows.length || !Array.isArray(o.probes) || o.probes.length > 3) return false;
  const selected = verifiedTarget(candidatesFor(o.inventory), o.probes, o.opening);
  if (selected?.key !== o.key || selected.max !== rows[0]?.max || (selected.index === 0) !== (o.root === 'document')) return false;
  const [start] = o.observations, end = o.observations.at(-1);
  if (!Number.isFinite(start?.max) || start.max <= 0 || start.y !== 0) return false;
  for (const [i, observation] of o.observations.entries()) {
    const row = rows[i];
    if (!valid(observation, start.max) || observation.tops.length !== start.tops.length ||
        row?.root !== o.root || row.max !== start.max || row.y !== observation.y) return false;
    if (row.documentY !== undefined && row.documentY !== (o.root === 'document' ? row.y : 0)) return false;
  }
  if (end.y !== start.max || !moved(start, end) || !legalInputs(trace, o, start)) return false;
  if (trace.frames) return ['touch','wheel'].includes(trace.inputMethod) && rows.some((r,i) =>
    r.phase === 'forward' && Number.isFinite(r.input) && r.input > 0 && i && moved(o.observations[i-1], o.observations[i]));
  return Array.isArray(trace.inputs) && trace.inputs.length > 0 && trace.inputs.every(input =>
    Number.isFinite(input?.delta) && input.delta > 0 && Number.isFinite(input.ms) &&
    input.ms >= rows[0].ms && input.ms <= rows.at(-1).ms) &&
    rows.some((row, i) => i && row.ms >= trace.inputs[0].ms && moved(o.observations[i-1], o.observations[i]));
}

export function finishOwnership(trace) {
  const ownership = trace.ownership;
  ownership.verdict = supported(trace) ? 'supported' : 'unverified';
  if (ownership.verdict !== 'supported') ownership.reason ??= 'unconfirmed-travel';
  return ownership;
}

export function unverifiedTarget(trace) {
  return trace?.ownership?.verdict !== 'supported' || !supported(trace);
}
