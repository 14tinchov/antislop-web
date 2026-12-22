export const targetSelection = 'bound-v1';

export function forwardAction(observation) {
  if (!Number.isFinite(observation?.max) || observation.max <= 0 || !valid(observation, observation.max)) return 'invalid';
  return observation.y === observation.max ? 'bottom' : 'advance';
}

function valid(row, max) {
  return row?.connected === true && row.mixed === false && row.max === max && Number.isFinite(row.y) &&
    row.y >= 0 && row.y <= max && Array.isArray(row.tops) && row.tops.every(Number.isFinite);
}

function moved(start, end) {
  return (end.y !== end.max || end.exposed === true) &&
    end.y > start.y && start.tops.some((top, i) => end.tops[i] < top);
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
      o.binding !== 'supplied' || !['document','nested'].includes(o.root) ||
      !Array.isArray(o.observations) || o.observations.length !== rows.length) return false;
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
