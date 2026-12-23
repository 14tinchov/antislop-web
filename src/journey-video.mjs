import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rename, rm, stat } from 'node:fs/promises';
import { registry } from 'playwright-core/lib/server/registry/index';

const fps = 25;
const screenshot = { type: 'jpeg', quality: 85, timeout: 5000 };

export function journeyFrameTimes(times) {
  const frameMs = 1000 / fps;
  return [...new Set(times.map(ms => Math.floor(ms / frameMs) * frameMs))];
}

export async function startJourneyVideo(page, outputPath) {
  const start = performance.now();
  const frameNow = () => Math.ceil((performance.now() - start) * fps / 1000);
  const temporary = `${outputPath}.${randomUUID()}.webm`;
  let session, encoder, closed, timer, last, stopping;
  let written = 0, pending = 0, failed = false;

  function fail() {
    if (failed) return;
    failed = true;
    clearInterval(timer);
    encoder?.kill('SIGKILL');
  }

  function fillUntil(end) {
    while (!failed && written < end) {
      if (pending >= 5 * fps || encoder.stdin.writableLength + last.length > 32 * 1024 * 1024) return fail();
      pending++;
      encoder.stdin.write(last, error => {
        pending--;
        if (error) fail();
      });
      written++;
    }
  }

  function onFrame({ data, sessionId }) {
    session.send('Page.screencastFrameAck', { sessionId }).catch(fail);
    fillUntil(frameNow());
    if (!failed) last = Buffer.from(data, 'base64');
  }

  async function stop() {
    clearInterval(timer);
    session?.off('Page.screencastFrame', onFrame);
    let deadline;
    try {
      if (failed) return false;
      await session.send('Page.stopScreencast');
      const final = await page.screenshot(screenshot);
      fillUntil(frameNow());
      last = final;
      fillUntil(written + Math.ceil(fps / 10));
      encoder.stdin.end();
      deadline = setTimeout(fail, 10000);
      if (await closed !== 0 || failed || !(await stat(temporary)).size) return false;
      await rename(temporary, outputPath);
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(deadline);
      if (encoder && encoder.exitCode === null && !encoder.signalCode) encoder.kill('SIGKILL');
      await closed;
      await session?.detach().catch(() => {});
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  try {
    last = await page.screenshot(screenshot);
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
    timer = setInterval(() => fillUntil(frameNow()), 1000 / fps);
    session.on('Page.screencastFrame', onFrame);
    await session.send('Page.startScreencast', { format: 'jpeg', quality: screenshot.quality });
  } catch {
    fail();
    stopping = stop();
  }
  return { stop: () => stopping ??= stop() };
}
