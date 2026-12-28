import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runSetup, runStep } from '../lib/actions.mjs';
import { checkReachable, hideTracker, launch, savedSession } from '../lib/browser.mjs';
import { FrameRecorder } from '../lib/capture.mjs';
import { planMove } from '../lib/cursor-path.mjs';
import { fail } from '../lib/errors.mjs';
import { ignoreFolder } from '../lib/gitignore.mjs';
import { loadStepFile, projectDir, walkthroughDir, workDir } from '../lib/stepfile.mjs';
import { sampleCursor, stepSignature, writeTimeline } from '../lib/timeline.mjs';

const FPS = 30;
const SCALE = 2;
const TAIL_MS = 400; // stays on the result of each step
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * Makes Ctrl-C something to report instead of the end of the process: it notes the signal and calls
 * interrupt.close, which breaks off what is waiting on the browser. A second one ends the process.
 */
function catchSignals() {
  const interrupt = { signal: undefined, close: () => {} };
  const handlers = SIGNALS.map((signal) => {
    const handler = () => {
      interrupt.signal = signal;
      interrupt.close();
    };
    process.once(signal, handler);
    return [signal, handler];
  });
  interrupt.done = () => handlers.forEach(([signal, handler]) => process.off(signal, handler));
  interrupt.check = () => { if (interrupt.signal) throw new Error(`Stopped by ${interrupt.signal}`); };
  return interrupt;
}

async function requireRehearsal(stepFile, dir) {
  let report;
  try {
    report = JSON.parse(await readFile(path.join(dir, 'rehearse.json'), 'utf8'));
  } catch {
    // missing or unreadable: same as never rehearsed
  }
  if (!report?.ok) fail('NOT_REHEARSED', `"${stepFile.name}" has not passed a rehearsal`);
  if (report.hash !== stepFile.hash) fail('NOT_REHEARSED', `"${stepFile.name}" changed since its last rehearsal`);
}

/** Runs every step and returns what happened when. shoot(step) takes the step's still, if any. */
async function film(page, stepFile, { now, glide, shoot, hidden, check }) {
  const track = [{ t: 0, x: stepFile.viewport.width / 2, y: stepFile.viewport.height / 2 }];
  const steps = [];
  let entry;

  const moveMouse = async (to) => {
    entry.startMs = now();
    if (!glide) {
      await page.mouse.move(to.x, to.y);
      return;
    }
    const { durationMs, points } = planMove(track.at(-1), to, steps.length);
    const timed = points.map((point, i) => ({ ...point, t: entry.startMs + Math.min(i * (1000 / 60), durationMs) }));
    track.push(...timed);
    for (const [i, { t, x, y }] of timed.entries()) {
      // the real mouse skips points it is late for, never the last one
      if (i < timed.length - 1 && timed[i + 1].t <= now()) continue;
      await sleep(Math.max(0, t - now()));
      await page.mouse.move(x, y);
    }
  };

  const scrollY = () => page.evaluate(() => window.scrollY);

  for (const step of stepFile.steps) {
    entry = { id: step.id, signature: stepSignature(step), navigated: false };
    const current = entry;
    steps.push(current);
    const onNavigated = (frame) => { if (frame === page.mainFrame()) current.navigated = true; };
    page.on('framenavigated', onNavigated);
    await runStep(page, step, {
      settle: stepFile.settle,
      moveMouse,
      async beforeAction(_, resolved) {
        if (resolved) Object.assign(current, { box: resolved.box, cursorShape: resolved.cursor });
        if (step.action === 'type') current.typed = step.value;
        current.scrollY = await scrollY();
        // a click may leave the page its box belongs to
        if (step.action === 'click') await shoot?.(step);
        current.actionMs = now();
        current.startMs ??= current.actionMs;
      },
      async afterAction() {
        current.settledMs = now();
        current.endMs = current.settledMs + TAIL_MS;
        if (step.action === 'scroll') current.scrollY = await scrollY();
        if (step.action !== 'click') await shoot?.(step);
        // a timer may fire up to a millisecond early
        while (now() < current.endMs) await sleep(Math.ceil(current.endMs - now()));
      },
    });
    page.off('framenavigated', onNavigated);
    await hidden.check();
    check();
  }
  return { track, steps };
}

export const options = { usage: 'Usage: cli.mjs record <stepfile> [--stills]', flags: { stills: 'switch' } };

export default async function record([file], { stills } = {}) {
  if (!file) {
    fail('USAGE', 'No step file given', { hint: options.usage });
  }
  const stepFile = await loadStepFile(file);
  const dir = workDir(stepFile);
  await requireRehearsal(stepFile, dir);
  // a missing session is found before the earlier filming is removed
  savedSession(stepFile);
  await ignoreFolder(walkthroughDir(stepFile));

  const interrupt = catchSignals();
  try {
    return await recordSteps(stepFile, dir, { stills, interrupt });
  } catch (error) {
    if (!interrupt.signal) throw error;
    await rm(path.join(dir, 'raw.mp4'), { force: true });
    return fail('USAGE', `record was stopped by ${interrupt.signal}: nothing was recorded`, { hint: 'Run record again.' });
  } finally {
    interrupt.done();
  }
}

async function recordSteps(stepFile, dir, { stills, interrupt }) {
  const raw = path.join(dir, 'raw.mp4');
  const frames = path.join(dir, 'frames');
  // an earlier filming must not survive a run that fails
  await Promise.all([raw, frames, path.join(dir, 'timeline.json')]
    .map((old) => rm(old, { recursive: true, force: true })));

  await runSetup(stepFile, projectDir(stepFile));
  await checkReachable(stepFile.baseUrl);

  interrupt.check();
  const { browser, page } = await launch(stepFile, { scale: SCALE, hide: stepFile.hide, signals: false });
  interrupt.close = () => browser.close().catch(() => {});
  const footage = { fps: FPS, scale: SCALE };
  const hidden = hideTracker(page, stepFile.hide);
  let recorder;
  try {
    interrupt.check();
    if (stills) {
      await mkdir(frames);
      const start = performance.now();
      const { steps } = await film(page, stepFile, {
        now: () => performance.now() - start,
        hidden,
        check: interrupt.check,
        shoot: (step) => page.screenshot({ path: path.join(frames, `${step.id}.png`) }),
      });
      Object.assign(footage, { stills: true, durationMs: steps.at(-1).endMs, cursor: [], steps });
    } else {
      recorder = new FrameRecorder(page, { fps: FPS, outPath: raw });
      await recorder.start();
      const { track, steps } = await film(page, stepFile, {
        now: () => recorder.now(),
        glide: true,
        hidden,
        check: () => { interrupt.check(); recorder.check(); },
      });
      const { frames: count, durationMs } = await recorder.stop();
      Object.assign(footage, { durationMs, cursor: sampleCursor(track, count, FPS), steps });
    }
  } catch (error) {
    // let ffmpeg finish before removing what it wrote; the first error is the one to report
    await recorder?.stop().catch(() => {});
    await rm(raw, { force: true });
    throw error;
  } finally {
    await browser.close();
  }

  interrupt.check();
  const hideUnmatched = hidden.unmatched();
  const timeline = await writeTimeline(dir, stepFile, { ...footage, hideUnmatched });
  return {
    name: stepFile.name,
    ...(stills ? { frames } : { raw }),
    timeline,
    durationMs: footage.durationMs,
    steps: footage.steps.length,
    hideUnmatched,
  };
}
