import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';

const maxImageBytes = 20 * 1024 * 1024;
const maxOutputBytes = 4 * 1024 * 1024;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const harnessSkills = new Set(['unslop', 'poteto-mode']);
const permissions = [{ action: '*', resource: '*', effect: 'deny' }];
const config = {
  permissions,
  policies: ['tool.use', 'mcp.use', 'plugin.use', 'skill.use', 'websearch.use'].map(action =>
    ({ action, resource: '*', effect: 'deny' })),
  agents: {
    'visual-review': {
      mode: 'primary',
      system: 'Answer from the prompt and any attached image. Do not use tools.',
      permissions,
    },
  },
  snapshots: false,
  warming: false,
  compaction: { auto: false },
};

export async function runVisualAgent({ prompt, image, model, timeoutMs = 180_000 }) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Expected a non-empty visual agent prompt');
  if (typeof model !== 'string' || !/^[^/\s#]+\/[^/\s#]+(?:#[^/\s#]+)?$/.test(model)) {
    throw new Error('Expected a visual agent model in provider/model format');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error('Expected a valid visual agent timeout in milliseconds');
  }
  if (image !== undefined && (typeof image !== 'string' || !isAbsolute(image) || extname(image).toLowerCase() !== '.png')) {
    throw new Error('Expected an absolute PNG path for the visual agent');
  }

  const cwd = await mkdtemp(join(tmpdir(), 'style-visual-agent-'));
  try {
    const projectConfig = join(cwd, '.opencode');
    await mkdir(projectConfig);
    await writeFile(join(projectConfig, 'pstack-models.md'), 'session hook: off\n');

    const args = [
      'run', '--standalone', '--archived', '--format', 'json', '--agent', 'visual-review',
      '--title', 'Style visual review', `--model=${model}`,
    ];
    if (image !== undefined) {
      const attachment = join(cwd, 'screenshot.png');
      await stagePng(image, attachment);
      args.push('--file', attachment);
    }
    return modelText(await runOpenCode([...args, '--', prompt], cwd, timeoutMs));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function stagePng(source, destination) {
  const file = await open(source, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < pngSignature.length || info.size > maxImageBytes) {
      throw new Error('Expected a regular PNG file no larger than 20 MiB');
    }
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length || !bytes.subarray(0, pngSignature.length).equals(pngSignature)) {
      throw new Error('Could not read the PNG attachment');
    }
    await writeFile(destination, bytes, { mode: 0o600 });
  } finally {
    await file.close();
  }
}

function runOpenCode(args, cwd, timeoutMs) {
  const env = {
    ...process.env,
    // OpenCode locates the run using PWD even when spawn sets cwd.
    PWD: cwd,
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_DISABLE_EXTERNAL_PLUGINS: '1',
  };
  delete env.OPENCODE_SESSION_ID;
  const detached = process.platform !== 'win32';
  return new Promise((resolve, reject) => {
    const child = spawn('opencode', args, { cwd, env, detached, stdio: ['ignore', 'pipe', 'pipe'] });
    const output = [];
    let size = 0;
    let failure;
    const stop = error => {
      if (failure) return;
      failure = error;
      if (detached && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      } else {
        child.kill('SIGKILL');
      }
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => stop(new Error(`OpenCode timed out after ${timeoutMs} ms`)), timeoutMs);
    const collect = (chunk, keep) => {
      if (failure) return;
      size += chunk.length;
      if (size > maxOutputBytes) stop(new Error('OpenCode exceeded its output limit'));
      else if (keep) output.push(chunk);
    };
    child.stdout.on('data', chunk => collect(chunk, true));
    child.stderr.on('data', chunk => collect(chunk, false));
    child.on('error', error => stop(error));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else resolve({ output: Buffer.concat(output).toString('utf8'), code, signal });
    });
  });
}

function modelText({ output, code, signal }) {
  const text = [];
  let finish;
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error('OpenCode returned invalid JSON events');
    }
    const part = event?.part;
    switch (event?.type) {
      case 'step_start':
        finish = undefined;
        break;
      case 'step_finish':
        finish = part?.reason;
        break;
      case 'reasoning':
        break;
      case 'retry':
        if (text.length) throw new Error('OpenCode retried after emitting partial text');
        finish = undefined;
        break;
      case 'text':
        if (typeof part?.text !== 'string') throw new Error('OpenCode returned an invalid text event');
        text.push(part.text);
        break;
      case 'error': {
        const { type, status } = event.error ?? {};
        const kind = typeof type === 'string' && /^[a-z0-9_.-]{1,60}$/i.test(type) ? ` (${type})` : '';
        const http = Number.isInteger(status) && status >= 400 && status <= 599 ? ` HTTP ${status}` : '';
        throw new Error(`OpenCode reported a model run error${kind}${http}`);
      }
      case 'tool_use':
        if (part?.state?.status === 'error') break;
        if (part?.tool === 'skill' && part.state?.status === 'completed' && harnessSkills.has(part.state.input?.id)) break;
        throw new Error('OpenCode returned an unauthorized tool event');
      default:
        throw new Error(`OpenCode returned an unknown JSON event${
          typeof event?.type === 'string' && /^[a-z_]{1,40}$/.test(event.type) ? ` (${event.type})` : ''}`);
    }
  }
  if (code !== 0 || signal) throw new Error(`OpenCode failed (${signal ?? `exit ${code}`})`);
  if (!['stop', 'end_turn'].includes(finish)) throw new Error('OpenCode did not report a complete model response');
  const result = text.join('\n');
  if (!result.trim()) throw new Error('OpenCode returned no model text');
  return result;
}
