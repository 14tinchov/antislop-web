import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { ImportType, init, parse } from 'es-module-lexer';
import { marked } from 'marked';
import { legacyLanguage } from './audit-language.mjs';

const checkout = fileURLToPath(new URL('../', import.meta.url));
const fixture = 'examples/synthetic.html';
const fixtureDigest = '7faf8bc2c206fc1b58791765e340e9a182f92daa1558fcf59787c78631b7ff68';
const reviewedLicenses = {
  'node_modules/playwright@1.58.2': 'Apache-2.0',
  'node_modules/playwright-core@1.58.2': 'Apache-2.0',
  'node_modules/fsevents@2.3.2': 'MIT',
  'node_modules/pngjs@7.0.0': 'MIT',
};

const findings = new Set();
function report(file, rule) {
  findings.add(`${file}: ${rule}`);
}

function checkLicenses(root, dependencies) {
  const { packages } = JSON.parse(readFileSync(join(checkout, 'package-lock.json')));
  const runtime = Object.entries(packages).filter(([name, entry]) => name && !entry.dev);
  const licenses = Object.fromEntries(runtime.map(([name, entry]) => [`${name}@${entry.version}`, entry.license]));
  if (!isDeepStrictEqual(licenses, reviewedLicenses) ||
      !isDeepStrictEqual(packages[''].dependencies, dependencies) ||
      Object.entries(dependencies).some(([name, version]) => packages[`node_modules/${name}`]?.version !== version)) {
    report('package-lock.json', 'runtime-license');
    return;
  }
  const project = dirname(dirname(root));
  for (const [owner, metadata] of [['', packages['']], ...runtime]) {
    const parent = owner ? join(project, owner) : root;
    const require = createRequire(join(parent, 'package.json'));
    for (const name of Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies })) {
      const path = `node_modules/${name}`;
      const record = packages[path];
      const rule = runtimeProblem(require, join(project, path), name, record);
      if (rule) report(`${path}/package.json`, rule);
    }
  }
}

function runtimeProblem(require, directory, name, record) {
  if (!record || record.dev) return 'runtime-license';
  const file = join(directory, 'package.json');
  let entry;
  try {
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat && record.optional) return;
    if (!stat?.isDirectory() || !lstatSync(file).isFile() || require.resolve(`${name}/package.json`) !== file) {
      return 'runtime-license';
    }
    entry = JSON.parse(readFileSync(file));
    if (entry.name !== name || entry.version !== record.version || entry.license !== record.license) {
      return 'runtime-license';
    }
  } catch {
    return 'runtime-license';
  }
  try {
    const reference = JSON.parse(readFileSync(join(checkout, 'node_modules', name, 'package.json')));
    if (entry.main !== reference.main || !isDeepStrictEqual(entry.exports, reference.exports)) return 'invalid-import';
    const main = join(directory, reference.main ?? 'index.js');
    const esm = reference.exports?.['.']?.import;
    if (require.resolve(name) !== main) return 'invalid-import';
    for (const target of esm ? [main, join(directory, esm)] : [main]) {
      if (!lstatSync(target).isFile() || realpathSync(target) !== target) return 'invalid-import';
    }
  } catch {
    return 'invalid-import';
  }
}

function inventory(root, expected) {
  const directories = new Set();
  for (const file of expected) {
    for (let dir = posix.dirname(file); dir !== '.'; dir = posix.dirname(dir)) directories.add(dir);
  }
  const installed = new Set();
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const file = posix.join(dir, entry.name);
      const safe = /^[\w.-]{1,80}$/.test(entry.name) && !credentials.some(pattern => pattern.test(entry.name));
      const label = safe ? file : posix.join(dir, '<unexpected>');
      if (entry.isSymbolicLink()) report(label, 'symlink');
      else if (entry.isDirectory() && directories.has(file)) visit(file);
      else if (entry.isFile() && expected.has(file)) installed.add(file);
      else report(label, 'unexpected-entry');
    }
  }
  const stat = lstatSync(root);
  if (stat.isDirectory()) visit('.');
  else report('.', stat.isSymbolicLink() ? 'symlink' : 'invalid-root');
  return installed;
}

function localTarget(file, target, installed) {
  try {
    if (/%(?:2f|5c)/i.test(target)) return false;
    const path = decodeURIComponent(target.split(/[?#]/, 1)[0]);
    return !/^(?:\/|\w+:)|\\/.test(path) && installed.has(posix.join(posix.dirname(file), path));
  } catch {
    return false;
  }
}

function checkImports(file, text, installed, dependencies) {
  try {
    const [imports] = parse(text);
    for (const { n: name, t: type } of imports) {
      if (type === ImportType.ImportMeta) continue;
      if (name && (isBuiltin(name) || Object.hasOwn(dependencies, name))) continue;
      if (file === 'src/journey-video.mjs' && name === 'playwright-core/lib/server/registry/index' &&
          dependencies['playwright-core'] === dependencies.playwright && dependencies.playwright) continue;
      if (/^\.\.?\/[^?#]+\.mjs$/.test(name) && localTarget(file, name, installed)) continue;
      report(file, 'invalid-import');
    }
  } catch {
    report(file, 'invalid-import');
  }
}

const credentials = [
  /-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_|github_pat_|npm_|sk-|xox[baprs]-|AKIA|ASIA)[\w-]{12,}/,
  /\bBearer\s+[\w.-]+|:\/\/[^/\s@]+@/i,
  /(?:api[_-]?key|access[_-]?key|password|secret|token|authorization)["']?\s*[:=]\s*["']?[^\s"']+/i,
  /\bBasic\s+[A-Za-z0-9+/]{12,}={0,2}/i,
];
const machinePath = /file:\/\/|\/(?:Users|home|root|tmp|private|var|Volumes|mnt|opt|etc)\/|\b[a-z]:[\\/]|~\//i;

function inspect(file, bytes, installed, dependencies) {
  const text = bytes.toString('utf8');
  if (credentials.some(pattern => pattern.test(text))) report(file, 'credential');
  if (machinePath.test(text)) report(file, 'machine-path');
  if (legacyLanguage.test(text)) report(file, 'legacy-language');
  if (file === fixture && createHash('sha256').update(bytes).digest('hex') !== fixtureDigest) {
    report(file, 'unapproved-asset');
  }
  if (file.endsWith('.mjs')) checkImports(file, text, installed, dependencies);
  if (file.endsWith('.md')) {
    marked.walkTokens(marked.lexer(text), ({ type, href }) => {
      if (type === 'html') report(file, 'invalid-link');
      if (type !== 'link' && type !== 'image') return;
      if (!/^(?:https?:\/\/|mailto:|#)/i.test(href) && !localTarget(file, href, installed)) {
        report(file, 'invalid-link');
      }
    });
  }
}

function audit(root) {
  const manifest = JSON.parse(readFileSync(join(checkout, 'package.json')));
  const expected = new Set(['package.json', 'README.md', 'LICENSE']);
  for (const file of manifest.files) {
    if (file === fixture || file === 'examples/extract.mjs' ||
        /^(?:src\/(?:[\w-]+\/)*[\w-]+\.mjs|skills\/(?:[\w-]+\/)+[\w-]+\.md)$/.test(file)) {
      expected.add(file);
    } else {
      report('package.json', 'unapproved-asset');
    }
  }
  for (const entry of ['src/cli.mjs', 'src/doctor.mjs', 'examples/extract.mjs', fixture]) {
    if (!expected.has(entry)) report(entry, 'missing-file');
  }
  const installed = inventory(root, expected);
  if (installed.has('package.json')) checkLicenses(realpathSync(root), manifest.dependencies);
  for (const file of expected) {
    const sourcePath = join(checkout, file);
    if (!lstatSync(sourcePath).isFile()) {
      report(file, 'unexpected-entry');
      continue;
    }
    const source = readFileSync(sourcePath);
    inspect(file, source, installed, manifest.dependencies);
    if (!installed.has(file)) {
      report(file, 'missing-file');
      continue;
    }
    const bytes = readFileSync(join(root, file));
    if (source.equals(bytes)) continue;
    inspect(file, bytes, installed, manifest.dependencies);
    if (file === 'package.json') {
      try {
        if (isDeepStrictEqual(manifest, JSON.parse(bytes))) continue;
      } catch {
        report(file, 'invalid-manifest');
      }
    }
    report(file, 'content-mismatch');
  }
}

try {
  await init;
  if (process.argv.length !== 3 || !process.argv[2]) report('.', 'invalid-root');
  else audit(resolve(process.argv[2]));
} catch {
  report('.', 'audit-error');
}
for (const finding of findings) console.error(finding);
if (findings.size) process.exitCode = 1;
