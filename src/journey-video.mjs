import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import { registry } from 'playwright-core/lib/server/registry/index';

const fps = 25;
const frameMs = 1000 / fps;
const screenshot = { type: 'jpeg', quality: 85, timeout: 5000 };

export function hasVideoEncoder() {
  return existsSync(registry.findExecutable('ffmpeg').executablePath());
}

export function journeyFrameTimes(times) {
  return [...new Set(times.map(ms => Math.floor(ms / frameMs) * frameMs))];
}

export function journeyRunStats(samples) {
  if (!Array.isArray(samples) || samples.length < 2) return;
  let frames = 0, maxGapMs = 0;
  for (const [i, sample] of samples.entries()) {
    const source = i === 0 ? 'initial' : i === samples.length - 1 ? 'final' : 'screencast';
    if (sample?.source !== source || sample.ptsMs !== frames * frameMs ||
        !Number.isFinite(sample.receivedMs) || sample.receivedMs < (samples[i - 1]?.receivedMs ?? 0) ||
        (i > 0 && sample.ptsMs !== Math.ceil(sample.receivedMs / frameMs) * frameMs) ||
        !Number.isSafeInteger(sample.frames) || sample.frames < 1) return;
    if (i) maxGapMs = Math.max(maxGapMs, sample.ptsMs - samples[i - 1].ptsMs);
    frames += sample.frames;
    if (!Number.isSafeInteger(frames * frameMs)) return;
  }
  return { frameMs, maxGapMs, repeatedFrames: frames - samples.length,
    finalPaddingMs: (samples.at(-1).frames - 1) * frameMs };
}

export async function startJourneyVideo(page, outputPath) {
  const start = performance.now();
  const elapsed = () => performance.now() - start;
  const samples = [];
  const temporary = `${outputPath}.${randomUUID()}.webm`;
  let session, encoder, closed, timer, last, stopping;
  let written = 0, pending = 0, overwritten = 0, failed = false;
  let firstPageMs = null, uncertaintyMs = null;

  function fail() {
    if (failed) return;
    failed = true;
    clearInterval(timer);
    encoder?.kill('SIGKILL');
  }

  function fillUntil(end) {
    while (!failed && written < end) {
      if (pending >= 5 * fps || encoder.stdin.writableLength + last.bytes.length > 32 * 1024 * 1024) return fail();
      pending++;
      encoder.stdin.write(last.bytes, error => {
        pending--;
        if (error) fail();
      });
      if (!last.run) {
        last.run = { source: last.source, receivedMs: last.receivedMs, ptsMs: written * frameMs, frames: 0 };
        samples.push(last.run);
      }
      last.run.frames++;
      written++;
    }
  }

  function replace(source, bytes, receivedMs) {
    fillUntil(Math.ceil(receivedMs / frameMs));
    if (!last.run) overwritten++;
    last = { source, bytes, receivedMs };
  }

  function onFrame({ data, sessionId }) {
    const receivedMs = elapsed();
    session.send('Page.screencastFrameAck', { sessionId }).catch(fail);
    if (!failed) replace('screencast', Buffer.from(data, 'base64'), receivedMs);
  }

  async function stop() {
    clearInterval(timer);
    session?.off('Page.screencastFrame', onFrame);
    let deadline;
    try {
      if (failed) return 0;
      await session.send('Page.stopScreencast');
      const final = await page.screenshot(screenshot);
      replace('final', final, elapsed());
      fillUntil(written + Math.ceil(fps / 10));
      encoder.stdin.end();
      deadline = setTimeout(fail, 10000);
      if (await closed !== 0 || failed) return 0;
      const { size } = await stat(temporary);
      if (!size) return 0;
      await rename(temporary, outputPath);
      return size;
    } catch {
      return 0;
    } finally {
      clearTimeout(deadline);
      if (encoder && encoder.exitCode === null && !encoder.signalCode) encoder.kill('SIGKILL');
      await closed;
      await session?.detach().catch(() => {});
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function finish() {
    const bytes = await stop();
    const elapsedMs = elapsed();
    if (!bytes) return { encoder: 'failed', bytes, elapsedMs, samples: [], firstPageMs: null, uncertaintyMs: null };
    return { encoder: 'saved', bytes, elapsedMs, firstPageMs, uncertaintyMs, samples, overwritten,
      ...journeyRunStats(samples) };
  }

  try {
    const bytes = await page.screenshot(screenshot);
    last = { source: 'initial', bytes, receivedMs: elapsed() };
    const pageMs = await page.evaluate(() => {
      const ms = performance.now();
      return Number.isFinite(ms) ? ms : null;
    }).catch(() => null);
    const screenshotAndClockReadMs = elapsed();
    if (Number.isFinite(pageMs) && pageMs >= 0) {
      const lower = Math.max(0, pageMs - screenshotAndClockReadMs);
      uncertaintyMs = (pageMs - lower) / 2;
      firstPageMs = lower + uncertaintyMs;
    }
    session = await page.context().newCDPSession(page);
    encoder = spawn(registry.findExecutable('ffmpeg').executablePath(), [
      '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0',
      '-an', '-c:v', 'vp8', '-deadline', 'realtime', '-speed', '8', '-threads', '2',
      '-b:v', '2M', '-pix_fmt', 'yuv420p', temporary,
    ], { stdio: ['pipe', 'ignore', 'ignore'] });
    closed = new Promise(resolve => encoder.once('close', resolve));
    encoder.on('error', fail);
    encoder.stdin.on('error', fail);
    fillUntil(1);
    timer = setInterval(() => fillUntil(Math.ceil(elapsed() / frameMs)), frameMs);
    session.on('Page.screencastFrame', onFrame);
    await session.send('Page.startScreencast', { format: 'jpeg', quality: screenshot.quality });
  } catch {
    fail();
    stopping = finish();
  }
  return { stop: () => stopping ??= finish() };
}
