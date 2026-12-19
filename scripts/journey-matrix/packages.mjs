import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const revisions = [
  'e0298659563549aa4c6754ebe123b3b270f59dca',
  '12921a20d27b0d6584bc4f9d9d846dbf0aa1af10',
];

export async function install(root, revision) {
  const dir = join(root, revision);
  const source = join(dir, 'source');
  await mkdir(source, { recursive: true });
  const archive = join(dir, 'source.tar');
  execFileSync('git', ['archive', '-o', archive, revision]);
  execFileSync('tar', ['-xf', archive], { cwd: source });
  const file = execFileSync('npm', ['pack', '--ignore-scripts', '--silent'], { cwd: source, encoding: 'utf8' }).trim();
  execFileSync('npm', ['install', '--prefix', dir, '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    join(source, file)]);
  const load = name => import(pathToFileURL(join(dir, 'node_modules/antislop-web/src', `${name}.mjs`)));
  const { captureOrderedScroll } = await load('ordered-scroll');
  const { captureNarrativeVideo } = await load('narrative-recording');
  const { startAttempt } = await load('attempt');
  const { observeEntry } = await load('entry-availability');
  const { wheelProbe } = await load('probe');
  return { captureOrderedScroll, captureNarrativeVideo, startAttempt, observeEntry, wheelProbe };
}

export async function workspace() {
  return mkdtemp(join(tmpdir(), 'journey-matrix-'));
}
