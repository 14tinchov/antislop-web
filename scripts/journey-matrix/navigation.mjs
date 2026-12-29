import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { workspace } from './packages.mjs';

const [install, cert, key] = process.argv.slice(2);
if (!install || Boolean(cert) !== Boolean(key)) throw Error('Pass the package directory and optionally a trusted loopback certificate and key.');
const cli = resolve(install, 'src/cli.mjs');
const cwd = await workspace();
const exec = promisify(execFile);
const run = (...args) => exec(process.execPath, [cli, ...args], { cwd });
const html = `<!doctype html><meta name="viewport" content="width=device-width">
  <link rel="icon" href="data:,"><h1>Certificate warning</h1>
  <section style="height:70vh;background:teal">Independent control</section>`;

async function check(server, name, scheme, partial) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `${scheme}://127.0.0.1:${server.address().port}/ERR_CERT_INVALID`;
    const result = await run('extract', url, '--out', name, '--settle-ms', '0').catch(error => {
      if (!partial || error.code !== 2) throw error;
      return error;
    });
    assert.equal(result.code ?? 0, partial ? 2 : 0);
    const { profiles } = JSON.parse((await run('coverage', name)).stdout);
    for (const profile of ['desktop', 'tablet', 'mobile']) {
      const { documentNavigation, status } = profiles[profile].opening;
      assert.equal(documentNavigation.scheme, scheme);
      assert.equal(status, documentNavigation.status === 200 ? 'measured' : 'unverified');
    }
    console.log(name, result.stdout.trim());
    return { profiles, stderr: result.stderr };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd });
const credentials = async (cert, key) => ({ cert: await readFile(cert), key: await readFile(key) });
const untrusted = await credentials(resolve(cwd, 'cert.pem'), resolve(cwd, 'key.pem'));
const invalid = secureServer(untrusted);
let rejected = 0;
invalid.on('tlsClientError', () => rejected++);
invalid.on('request', () => assert.fail('Untrusted certificate accepted'));
const failure = await check(invalid, 'untrusted', 'https', true);
assert.equal(rejected, 3);
for (const [name, profile] of Object.entries(failure.profiles)) {
  assert.equal(profile.opening.documentNavigation.outcome, 'certificate');
  assert.match(profile.opening.reason, /retry/i);
  assert.ok(failure.stderr.includes(`${name}:`));
}
assert.doesNotMatch(failure.stderr, /127\.0\.0\.1/);

const denied = secureServer(untrusted, () => assert.fail('Another port received HTTP'));
const approved = secureServer(untrusted);
for (const server of [denied, approved]) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}
try {
  const origin = `https://127.0.0.1:${approved.address().port}`;
  const other = `https://127.0.0.1:${denied.address().port}`;
  const url = `${origin}/page`;
  const grant = ['--retry-origin', origin];
  const visits = [];
  let deniedTLS = 0;
  denied.on('tlsClientError', () => deniedTLS++);
  approved.on('request', (req, res) => {
    assert.ok(!req.headers.cookie && !req.headers.authorization);
    visits.push(req.url);
    if (req.url === '/jump') return res.writeHead(302, { Location: `${other}/destination` }).end();
    res.end(`${html}<img src="${other}/image"><iframe src="${other}/frame"></iframe>`);
  });
  for (const args of [['--retry-origin', other], [...grant, ...grant], [...grant, '--resume', 'untrusted']]) {
    await assert.rejects(run('extract', url, '--out', 'invalid', ...args), { code: 1, stderr: /--retry-origin/ });
  }
  await run('extract', url, '--out', 'recovered', '--settle-ms', '0', ...grant);
  const recovered = JSON.parse((await run('coverage', 'recovered')).stdout);
  for (const name of ['desktop', 'tablet', 'mobile']) {
    const { opening } = recovered.profiles[name];
    assert.equal(opening.status, 'measured');
    assert.equal(opening.documentNavigation.status, 200);
    assert.ok(opening.documentNavigation.subresourceFailures > 0);
  }
  assert.ok(deniedTLS > 0);
  await run('export-spec', 'recovered', '--out', 'design');
  const spec = await readFile(resolve(cwd, 'design/portable-spec.json'), 'utf8');
  assert.doesNotMatch(spec, /127\.0\.0\.1|retry-origin/);
  const { profiles } = JSON.parse(spec);
  for (const name of ['desktop', 'tablet', 'mobile']) assert.equal(profiles[name].status, 'observed');
  const before = deniedTLS;
  await assert.rejects(run('extract', `${origin}/jump`, '--out', 'redirect', ...grant), { code: 2 });
  assert.ok(visits.includes('/jump') && deniedTLS > before);
  const count = visits.length;
  await assert.rejects(run('compare', url, '--out', 'invalid', '--reference', 'recovered', ...grant), { code: 1, stderr: /--retry-origin/ });
  await assert.rejects(run('compare', url, '--out', 'compared', '--reference', 'recovered'), { code: 2 });
  await assert.rejects(run('extract', url, '--out', 'resumed', '--resume', 'recovered', '--viewport', 'mobile=400x860'), { code: 2 });
  await assert.rejects(run('extract', url, '--out', 'fresh'), { code: 2 });
  for (const name of ['compared', 'resumed', 'fresh']) {
    const { profiles } = JSON.parse((await run('coverage', name)).stdout);
    assert.equal(profiles.mobile.opening.documentNavigation.outcome, 'certificate');
  }
  assert.equal(visits.length, count);
  console.log('Recovered profiles exported. Other port and subsequent commands remained strict.');
} finally {
  for (const server of [approved, denied]) {
    server.close();
    server.closeAllConnections();
  }
}

let visits = 0;
const partial = createServer((req, res) => {
  if (req.url === '/missing') return res.writeHead(404).end();
  if (++visits === 1) return res.writeHead(503, { 'Content-Type': 'text/html' })
    .end(`<script>location.replace("https://127.0.0.1:${partial.address().port}/")</script>`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(`${html}<img src="/missing">`);
});
const { profiles } = await check(partial, 'partial', 'http', true);
assert.equal(profiles.desktop.opening.documentNavigation.status, 503);
assert.equal(profiles.desktop.opening.documentNavigation.subresourceFailures, 0);
for (const name of ['mobile', 'tablet']) {
  const nav = profiles[name].opening.documentNavigation;
  assert.equal(nav.status, 200);
  assert.ok(nav.subresourceFailures > 0);
}

let requests = 0;
const stalled = createServer((req, res) => {
  if (++requests > 1) res.writeHead(500).end();
});
const timeout = await check(stalled, 'stalled', 'http', true);
assert.equal(timeout.profiles.desktop.opening.documentNavigation.outcome, 'timeout');
assert.equal(requests, 3);

if (cert) {
  const valid = secureServer(await credentials(cert, key), (req, res) => res.end(html));
  const success = await check(valid, 'trusted', 'https', false);
  for (const profile of Object.values(success.profiles)) {
    assert.equal(profile.opening.documentNavigation.status, 200);
    assert.equal(profile.opening.documentNavigation.subresourceFailures, 0);
  }
} else console.log('Trusted HTTPS control not run. Supply a trusted loopback certificate and key.');
