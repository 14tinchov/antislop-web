import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';
import { workspace } from './packages.mjs';
import { runPairs } from './run-pairs.mjs';

if (!process.argv[2]) throw Error('Pass the installed antislop-web package directory.');
const load = name => import(resolve(process.argv[2], `src/${name}.mjs`));
const { captureOrderedScroll } = await load('ordered-scroll');
const { orderedGap } = await load('capture-scope');
const { validFrame } = await load('scroll-checks');
const root = await workspace();
console.error('Private evidence:', root);

function publication(edition) {
  const feature = `<article><h2 data-role="feature">${edition === 'reflow' ? 'Salt marsh' : 'Tidal flats'}</h2></article>`;
  const column = '<section><h2 data-role="column">Field notes</h2></section>';
  const middle = edition.startsWith('distant') ? '<section><h2 data-role="brief">Low tide</h2></section>' : '';
  const articles = edition === 'swap' || edition === 'distant' ? column + middle + feature
    : edition === 'missing' ? column : feature + middle + column;
  const destination = { route: '/archive#coast', fragment: '#inland', late: '/archive#coast' }[edition];
  return `<!doctype html>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      body,h1,h2{margin:0}
      header{height:${edition === 'reflow' ? 130 : 100}vh}
      article,section{height:45vh}
      h1,h2{padding:4vh 12px;font:700 32px/52px sans-serif}
      ${['type', 'late'].includes(edition) ? '[data-role="feature"]{font-size:44px}' : ''}
      ${edition === 'weight' ? '[data-role="feature"]{font-weight:400}' : ''}
      ${edition.startsWith('unresolved') ? '[data-role="feature"]{pointer-events:none}' : ''}
      ${['missing', 'unresolved'].includes(edition) || destination ? '[data-role="column"]{font-size:44px}' : ''}
    </style>
    <main data-issue="${edition === 'document' ? 'other-issue' : 'coastal-review'}">
      <header><h1 data-role="opening">The coast</h1></header>
      ${articles}
    </main>
    ${destination ? `<script>addEventListener('scroll', function navigate() {
      if (scrollY < innerHeight * ${edition === 'late' ? .45 : 0}) return;
      removeEventListener('scroll', navigate);
      history.pushState(null, '', '${destination}');
    })</script>` : ''}`;
}

function observePublication() {
  const documentId = crypto.randomUUID();
  function report() {
    const headings = [], expected = [];
    for (const el of document.querySelectorAll('h1,h2')) {
      const { top, bottom, x, width } = el.getBoundingClientRect();
      expected.push({ role: el.dataset.role, top });
      if (top < 0 || bottom > innerHeight || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
          !el.contains(document.elementFromPoint(x + width / 2, (top + bottom) / 2))) continue;
      const text = document.createRange();
      text.selectNodeContents(el);
      const style = getComputedStyle(el);
      headings.push({ role: el.dataset.role, tag: el.localName, top,
        sizePx: parseFloat(style.fontSize), textHeightPx: text.getBoundingClientRect().height,
        type: { weight: style.fontWeight, family: style.fontFamily, style: style.fontStyle,
          tracking: style.letterSpacing, lineHeight: style.lineHeight } });
    }
    window.reportPublication({ documentId, document: document.querySelector('main').dataset.issue,
      roles: expected.sort((a, b) => a.top - b.top).map(row => row.role),
      route: location.pathname + location.search, fragment: location.hash, y: scrollY,
      origin: performance.timeOrigin, clock: performance.now(), headings: headings.sort((a, b) => a.top - b.top) });
  }
  addEventListener('DOMContentLoaded', () => {
    report();
    addEventListener('scroll', report);
  });
}

function landmarks(trace, observations, gap, viewport) {
  const [start] = observations;
  if (!start || !trace.frames?.length) return { landmarks: [], gap: 'missing-opening' };
  const boundary = observations.find(row => row.documentId !== start.documentId ||
    row.document !== start.document || row.route !== start.route || row.fragment !== start.fragment);
  const cutoff = boundary ? boundary.origin - start.origin + boundary.clock : Infinity;
  const seen = new Map();
  for (const frame of trace.frames) {
    if ((frame.afterClock ?? frame.clock) >= cutoff) break;
    if (!validFrame(frame) || frame.root !== 'document' || frame.viewport.some((v, i) => v !== viewport[i]) ||
        (frame.afterY !== undefined && frame.afterY !== frame.y) ||
        (frame.id === 0 && (frame.phase !== 'opening' || frame.y !== 0))) {
      gap = 'unstable-frame';
      break;
    }
    const sample = observations.findLast(row => row.documentId === start.documentId && row.clock <= frame.clock);
    if (sample?.y !== frame.y) {
      gap = 'missing-observation';
      break;
    }
    if (!sample.headings.every(({ tag, top, sizePx }) => {
      const rows = frame.rows.filter(row => row.tag === tag && Math.abs(row.box[1] - top) < .01);
      return rows.length === 1 && rows[0].fontSize === sizePx;
    })) {
      gap = 'unmatched-heading';
      break;
    }
    for (const { role, top, sizePx, textHeightPx, type } of sample.headings) {
      if (!seen.has(role)) seen.set(role, { role, frame: frame.id, offsetPx: frame.y + top, sizePx, textHeightPx, type });
    }
  }
  const { document, route, fragment, roles } = start;
  const landmarks = [];
  let unresolved;
  for (const role of roles) {
    if (!role || !seen.has(role) || roles.indexOf(role) !== roles.lastIndexOf(role)) {
      gap ??= 'unresolved-landmark';
      unresolved = role;
      break;
    }
    landmarks.push(seen.get(role));
  }
  return { document, route, fragment, landmarks, gap, unresolved,
    boundary: boundary && { document: boundary.document, route: boundary.route, fragment: boundary.fragment,
      changedDocument: boundary.documentId !== start.documentId } };
}

async function capture(browser, url, profile, edition) {
  const dir = join(root, `${profile}-${edition}`);
  await mkdir(dir);
  const mobile = profile === 'mobile';
  const viewport = mobile ? [390, 720] : [900, 600];
  const context = await browser.newContext({ viewport: { width: viewport[0], height: viewport[1] },
    isMobile: mobile, hasTouch: mobile, extraHTTPHeaders: { 'x-edition': edition } });
  try {
    const observations = [];
    await context.exposeFunction('reportPublication', row => observations.push(row));
    await context.addInitScript(observePublication);
    const trace = await captureOrderedScroll(context, url, dir, profile,
      { settleMs: 0, ...(edition === 'incomplete' && { maxGestures: 1 }) });
    const gap = orderedGap(profile, { viewport, orderedScroll: trace }, viewport);
    await writeFile(join(dir, 'evidence.json'), JSON.stringify({ trace, observations, gap }));
    const journey = landmarks(trace, observations, gap, viewport);
    await writeFile(join(dir, 'journey.json'), JSON.stringify(journey, null, 2));
    return journey;
  } finally {
    await context.close();
  }
}

function compare(reference, candidate) {
  const compared = [];
  const { document, route, fragment } = reference;
  const result = (status, reason, at, nextObservation) => ({
    firstComparable: compared.length ? { document, route, fragment, ...compared[0] } : null,
    compared, status, reason, at, nextObservation, motion: 'unverified',
  });
  const navigation = state => ['document', 'route', 'fragment'].find(key => reference[key] !== state[key]);
  const interrupted = state => result('gap', state.changedDocument ? 'document' : navigation(state),
    { document: state.document, route: state.route, fragment: state.fragment },
    'Recapture the original document, route and fragment through the next article.');
  const incomplete = state => state.gap === 'unresolved-landmark'
    ? result('gap', state.gap, { role: state.unresolved }, 'Verify the next unique heading before comparing later sections.')
    : result('gap', 'incomplete', { reason: state.gap },
      'Repeat the incomplete capture through the next landmark with a stable viewport.');
  if (!reference.landmarks.length && reference.gap) return incomplete(reference);
  if (!candidate.landmarks.length && candidate.gap) return incomplete(candidate);
  if (navigation(candidate)) return interrupted(candidate);
  const a = reference.landmarks, b = candidate.landmarks;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const left = a[i], right = b[i];
    if (!left && reference.boundary) return interrupted(reference.boundary);
    if (!right && candidate.boundary) return interrupted(candidate.boundary);
    if (!right && candidate.gap) return incomplete(candidate);
    if (!left && reference.gap) return incomplete(reference);
    if (!left || !right || left.role !== right.role) {
      const expected = a.slice(i).map(row => row.role);
      const observed = b.slice(i).map(row => row.role);
      if (expected.includes(right?.role) && observed.includes(left?.role)) {
        return result('divergence', 'order', { reference: expected, candidate: observed },
          'Check the order of the two observed sections before comparing type.');
      }
      return result('gap', 'missing-landmark', { reference: left?.role, candidate: right?.role },
        'Observe the missing landmark before comparing later sections.');
    }
    compared.push({ role: left.role, frames: [left.frame, right.frame], offsetsPx: [left.offsetPx, right.offsetPx] });
    if (left.sizePx !== right.sizePx || left.textHeightPx !== right.textHeightPx || !isDeepStrictEqual(left.type, right.type))
      return result('divergence', 'typography', { reference: left, candidate: right },
        'Check the computed headline styles and measured text height at this landmark.');
  }
  if (candidate.boundary || reference.boundary) return interrupted(candidate.boundary ?? reference.boundary);
  if (candidate.gap || reference.gap) return incomplete(candidate.gap ? candidate : reference);
  return result('aligned', 'observed-landmarks', null, 'Collect comparable timed samples before assessing motion.');
}

const server = createServer((request, response) => {
  if (request.url !== '/issue') return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    .end(publication(request.headers['x-edition']));
});
const browser = await chromium.launch({ channel: 'chromium' });
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = new URL(`http://127.0.0.1:${server.address().port}/issue#coast`);
  await runPairs(['desktop', 'mobile'], async profile => {
    const reference = await capture(browser, url, profile, 'reference');
    for (const [edition, status, reason, roles] of [
      ['reflow', 'aligned', 'observed-landmarks', ['opening', 'feature', 'column']],
      ['swap', 'divergence', 'order', ['opening']],
      ['distant', 'divergence', 'order', ['opening']],
      ['type', 'divergence', 'typography', ['opening', 'feature']],
      ['weight', 'divergence', 'typography', ['opening', 'feature']],
      ['document', 'gap', 'document', []],
      ['route', 'gap', 'route', ['opening']],
      ['fragment', 'gap', 'fragment', ['opening']],
      ['missing', 'gap', 'missing-landmark', ['opening']],
      ['unresolved', 'gap', 'unresolved-landmark', ['opening']],
      ['late', 'divergence', 'typography', ['opening', 'feature']],
      ['incomplete', 'gap', 'incomplete', ['opening']],
    ]) {
      const candidate = await capture(browser, url, profile, edition);
      const baseline = ['unresolved', 'distant'].includes(edition)
        ? await capture(browser, url, profile, `${edition}-reference`) : reference;
      const report = compare(baseline, candidate);
      if (edition === 'distant') assert.deepEqual(report.at.candidate, ['column', 'brief', 'feature']);
      if (edition === 'unresolved') assert.equal(report.at.role, 'feature');
      if (edition === 'weight') assert.deepEqual([report.at.reference.type.weight, report.at.candidate.type.weight], ['700', '400']);
      await writeFile(join(root, `${profile}-${edition}`, 'report.json'), JSON.stringify(report, null, 2));
      if (edition === 'late') assert.equal(candidate.boundary.route, '/archive');
      assert.deepEqual([report.status, report.reason], [status, reason]);
      assert.equal(report.firstComparable?.role, roles[0]);
      assert.deepEqual(report.compared.map(row => row.role), roles);
      assert.equal(report.motion, 'unverified');
      if (edition === 'reflow') {
        const [before, after] = report.compared[1].offsetsPx;
        assert.ok(after > before);
      }
      if (edition === 'type') {
        assert.deepEqual([report.at.reference.sizePx, report.at.candidate.sizePx], [32, 44]);
        assert.ok(report.at.candidate.textHeightPx > report.at.reference.textHeightPx);
      }
      console.log(profile, edition, report.status, report.reason, report.compared.map(row => row.role).join(','));
    }
  });
} finally {
  server.close();
  await browser.close();
}
