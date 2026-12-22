export const targetSelection = 'bound-v1';
export const automaticSelection = 'automatic-v4';

const overlaps = (a, b) => a.left < b.right && a.right > b.left;
const contentEdge = f => Math.max(f.line.bottom, f.block?.bottom ?? -Infinity);
const flowEdge = f => f.pads.reduce((edge, pad) => Math.max(edge, pad.bottom), contentEdge(f));
const innerEdge = b => b.bottom - b.border - b.padding;

function terminalIndex(candidate) {
  let last = null;
  for (const [i, fragment] of candidate.fragments.entries()) {
    if (last === null || contentEdge(fragment) >= contentEdge(candidate.fragments[last])) last = i;
  }
  return last;
}

function adjacentContinuation(page, app, fragment, content) {
  if (content <= page.box.bottom) return false;
  if (!overlaps(page.flow, app) || content > page.box.bottom + Math.max(0, page.flow.top) ||
      fragment.line.top >= page.box.bottom) return true;
  const column = fragment.block ?? fragment.line;
  if (overlaps(column, app)) return false;
  return page.fragments.some(previous => {
    const region = previous.block ?? previous.line;
    return previous !== fragment && !overlaps(region, app) && overlaps(region, column);
  });
}

function documentClaim(page, rival, index) {
  const end = page.box.bottom;
  const terminal = rival && terminalIndex(rival);
  const rivalContinues = rival && terminal !== null &&
    flowEdge(rival.fragments[terminal]) >= rival.box.bottom + rival.max;
  let conflict = false;
  for (const f of page.fragments) {
    const block = f.block ?? f.line;
    const content = Math.max(f.line.bottom, f.block ? innerEdge(f.block) : -Infinity);
    const padded = f.pads.some(p => p.bottom - p.border > end && (!rival || content >= innerEdge(p)));
    if (!rival) {
      if (content > end || padded) return 'page';
      continue;
    }
    const app = rival.box;
    const above = f.line.bottom <= app.top;
    if (!overlaps(f.line, app)) {
      if (adjacentContinuation(page, app, f, content)) return 'ambiguous';
      if (overlaps(block, app) && padded && block.top <= app.top && block.bottom >= end) conflict = true;
      continue;
    }
    if (f.layers[index] === 'front' || above && (f.line.left < app.left || f.line.right > app.right)) continue;
    const spans = block.left < app.left || block.right > app.right;
    if (spans && (content > end || padded && block.bottom >= end))
      return rivalContinues ? 'ambiguous' : 'page';
    if (content < end && !padded && block.bottom < end) continue;
    if (f.layers[index] === 'behind' || f.line.bottom > end || above && block.bottom >= end)
      conflict = true;
  }
  return conflict ? 'ambiguous' : 'shell';
}

export function selectScene(candidates) {
  const [page] = candidates;
  const nested = candidates.flatMap((c, i) => i && !c.secondary && overlaps(c.box, page.box) &&
    c.box.bottom > 0 && c.box.top < page.box.bottom ? [i] : []);
  const peers = nested.filter(i => !nested.some(j => candidates[j].parent === i &&
    candidates[j].box.top <= candidates[i].box.top && candidates[j].box.bottom >= candidates[i].box.bottom &&
    candidates[j].box.left <= candidates[i].box.left && candidates[j].box.right >= candidates[i].box.right));
  if (peers.length > 1) return { reason: 'competing-roots' };
  const [rival] = peers;
  const claim = documentClaim(page, candidates[rival], rival);
  if (claim === 'ambiguous') return { reason: 'ambiguous-flow' };
  const selected = claim === 'page' ? 0 : rival;
  const candidate = candidates[selected];
  if (!candidate?.max) return { reason: 'no-continuation' };
  if (candidate.locked) return { reason: 'locked-page' };
  const terminal = terminalIndex(candidate);
  if (terminal === null || flowEdge(candidate.fragments[terminal]) <= candidate.box.bottom)
    return { reason: 'unproven-terminal' };
  const { line, block, pads } = candidate.fragments[terminal];
  let { left, right } = line;
  for (const box of [page.box, candidate.box, block, ...pads]) {
    if (!box) continue;
    left = Math.max(left, box.left);
    right = Math.min(right, box.right);
    if (left >= right) return { reason: 'clipped-terminal' };
  }
  return { selected, terminal, reason: null };
}

function validCandidates(candidates) {
  const box = b => b && [b.left,b.right,b.top,b.bottom].every(Number.isFinite) && b.left < b.right && b.top < b.bottom;
  const block = b => box(b) && Number.isFinite(b.padding) && b.padding >= 0 && Number.isFinite(b.border) && b.border >= 0;
  return Array.isArray(candidates) && candidates.length > 0 && candidates.every((c, i) =>
    box(c?.box) && (i > 0 || c.box.left === 0 && c.box.top === 0 &&
      [c.flow?.left,c.flow?.right,c.flow?.top].every(Number.isFinite) && c.flow.left < c.flow.right) &&
    Number.isFinite(c.max) && c.max >= 0 && typeof c.secondary === 'boolean' && typeof c.locked === 'boolean' &&
    (i ? Number.isInteger(c.parent) && c.parent >= 0 && c.parent < i : c.parent === null && !c.secondary) &&
    Array.isArray(c.fragments) && c.fragments.every(f => box(f?.line) && (f.block === null || block(f.block)) &&
      Array.isArray(f.pads) && f.pads.every(p => block(p) && p.padding > 0) &&
      Array.isArray(f.layers) && f.layers.length === (i ? 0 : candidates.length) &&
      f.layers.every(layer => [null,'behind','front'].includes(layer))));
}

function automaticEvidence(trace, rows, requestedViewport) {
  const o = trace.ownership;
  const selection = o.selection;
  if (selection?.version !== 1 || !validCandidates(selection.candidates)) return false;
  const viewport = selection.candidates[0].box;
  const matchesViewport = size => Array.isArray(size) && size.length === 2 &&
    size[0] === viewport.right && size[1] === viewport.bottom;
  const declared = trace.frames ? trace.expectedViewport : trace.viewport;
  if (!matchesViewport(declared) || (requestedViewport !== undefined && !matchesViewport(requestedViewport)) ||
      trace.viewportDrift || trace.coverage?.viewportDrift || (trace.frames && trace.samples)) return false;
  const { selected, terminal, reason } = selectScene(selection.candidates);
  if (reason || selection.selected !== selected || selection.terminal !== terminal || selection.reason !== null ||
      o.root !== (selected ? 'nested' : 'document')) return false;
  const candidate = selection.candidates[selected], fragment = candidate.fragments[terminal];
  const last = o.observations.at(-1);
  if (!last || last.lineVisibility === 'covered') return false;
  if (last.lineVisibility === 'top' && !o.observations.some(obs => obs?.lineVisibility === 'visible')) return false;
  if (!o.observations.some(obs => obs?.lineVisibility === 'visible' || obs?.lineVisibility === 'panel')) return false;
  const top = Math.max(viewport.top, candidate.box.top), bottom = Math.min(viewport.bottom, candidate.box.bottom);
  const matches = obs => obs?.selected === selected && obs.terminal === terminal && obs.max === candidate.max &&
    ['visible', 'outside', 'panel', 'top', 'covered'].includes(obs.lineVisibility) &&
    (obs.lineVisibility === 'outside') === (fragment.line.bottom - obs.y <= top || fragment.line.top - obs.y >= bottom) &&
    obs.tops?.length === 1 && obs.tops[0] === fragment.line.top - obs.y &&
    obs.content === contentEdge(fragment) - obs.y && obs.edge === flowEdge(fragment) - obs.y &&
    (obs.y !== obs.max || obs.edge > top && obs.edge <= bottom && obs.exposed === true);
  return rows.every((row, i) => matchesViewport(row?.viewport) && matches(o.observations[i])) &&
    Array.isArray(o.inputs) && o.inputs.every(input => matches(input?.before));
}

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

function supported(trace, requestedViewport) {
  const rows = trace?.frames ?? trace?.samples, o = trace?.ownership;
  if (!Array.isArray(rows) || rows.length < 2 || o?.reason !== null || !['document','nested'].includes(o.root) ||
      !Array.isArray(o.observations) || o.observations.length !== rows.length) return false;
  if (o.binding === 'automatic') {
    if (trace.targetSelection !== automaticSelection || !automaticEvidence(trace, rows, requestedViewport)) return false;
  } else if (o.binding !== 'supplied' || o.selection !== undefined || trace.targetSelection !== targetSelection) return false;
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

export function unverifiedTarget(trace, requestedViewport) {
  return trace?.ownership?.verdict !== 'supported' || !supported(trace, requestedViewport);
}
