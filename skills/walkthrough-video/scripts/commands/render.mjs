import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from '../lib/browser.mjs';
import { fail } from '../lib/errors.mjs';
import { ignoreByDefault, ignoreFolder } from '../lib/gitignore.mjs';
import { ffmpegOk, ffmpegToFile } from '../lib/ffmpeg.mjs';
import { buildFrames, FOOTAGE_PATTERN } from '../lib/frames.mjs';
import { layout as layoutFor } from '../lib/layout.mjs';
import { buildOutputs } from '../lib/outputs.mjs';
import { buildSchedule } from '../lib/schedule.mjs';
import { DEFAULT_SETTLE_MS, loadStepFile, projectDir, walkthroughDir, workDir } from '../lib/stepfile.mjs';
import { readTimeline, stepSignature } from '../lib/timeline.mjs';
import { computeWarnings } from '../lib/warnings.mjs';

const USAGE = 'Usage: cli.mjs render <stepfile> [--theme <name>] [--from-frame n --to-frame m] [--sections] [--no-gif]';
const assets = fileURLToPath(new URL('../../assets/', import.meta.url));

/** Wording, zoom, hold, highlight and theme may change after filming; what was filmed may not. */
function requireSameSteps(stepFile, timeline) {
  const wanted = stepFile.steps.map((step) => step.id);
  const filmed = timeline.steps.map((step) => step.id);
  const quote = (ids) => ids.map((id) => `"${id}"`).join(', ');
  const removed = filmed.filter((id) => !wanted.includes(id));
  const added = wanted.filter((id) => !filmed.includes(id));
  // a recording older than signatures has none, so every step of it counts as changed
  const signatures = new Map(timeline.steps.map((step) => [step.id, step.signature]));
  const changed = stepFile.steps
    .filter((step) => signatures.has(step.id) && signatures.get(step.id) !== stepSignature(step))
    .map((step) => step.id);
  const { width, height } = timeline.viewport;
  // a recording older than settle was filmed with the default
  const settleMs = timeline.settle?.timeoutMs ?? DEFAULT_SETTLE_MS;
  // a recording older than these has none of them
  const moved = ['baseUrl', 'setup', 'auth'].filter(
    (field) => timeline[field] !== undefined && JSON.stringify(stepFile[field] ?? null) !== JSON.stringify(timeline[field]),
  );
  const problems = [
    removed.length > 0 && `filmed but no longer in the step file: ${quote(removed)}`,
    added.length > 0 && `in the step file but not filmed: ${quote(added)}`,
    removed.length + added.length === 0 && wanted.join() !== filmed.join() && `filmed in another order: ${quote(filmed)}`,
    changed.length > 0 && `not the step that was filmed: ${quote(changed)}`,
    // a recording older than hide has none
    JSON.stringify(stepFile.hide) !== JSON.stringify(timeline.hide ?? []) && `filmed with another "hide" list: ${JSON.stringify(timeline.hide ?? [])}`,
    stepFile.settle.timeoutMs !== settleMs && `filmed with "settle.timeoutMs" ${settleMs}`,
    (stepFile.viewport.width !== width || stepFile.viewport.height !== height) && `filmed with a ${width}x${height} viewport`,
    ...moved.map((field) => `filmed with another "${field}"`),
  ].filter(Boolean);
  if (problems.length > 0) {
    fail('TIMELINE_MISMATCH', `The step file does not match its recording: ${problems.join('; ')}`, {
      details: { removed, added, changed },
    });
  }
}

function themeFile(stepFile, flag) {
  const name = flag ?? stepFile.theme;
  const file = path.join(assets, 'themes', `${name}.css`);
  if (typeof name !== 'string' || !/^[\w-]+$/.test(name) || !existsSync(file)) {
    fail(flag === undefined ? 'STEPFILE_INVALID' : 'USAGE', `No theme "${name}"`, {
      hint: 'A theme is a file in assets/themes, named without .css.',
    });
  }
  return file;
}

/** Everything the video is made of, computed from the step file and its recording. */
export async function planRender(stepFile, { theme } = {}) {
  const dir = workDir(stepFile);
  const themePath = themeFile(stepFile, theme);
  const timeline = await readTimeline(dir);
  requireSameSteps(stepFile, timeline);
  const layout = layoutFor(stepFile.viewport);
  const schedule = buildSchedule(stepFile, timeline);
  const { frames, cameras } = buildFrames(stepFile, timeline, schedule, layout);
  return { stepFile, timeline, schedule, layout, cameras, frames, themePath, framesPath: path.join(dir, 'frames') };
}

/**
 * Opens the compositor page on a plan whose footage frames are on disk. It is offline: it reads
 * files and nothing else. onRequest is told of every request of its page.
 */
export async function openCompositor({ themePath, framesPath, ...data }, { onRequest } = {}) {
  const { stepFile, layout } = data;
  const { browser, context, page } = await launch(
    { ...stepFile, auth: undefined, viewport: { width: layout.out.width, height: layout.out.height } },
    { scale: 1 },
  );
  try {
    await context.setOffline(true);
    if (onRequest) context.on('request', onRequest);
    await page.addInitScript((wt) => { window.__WT = wt; }, { ...data, framesDir: pathToFileURL(framesPath).href });
    await page.goto(pathToFileURL(path.join(assets, 'compositor/index.html')).href);
    await page.addStyleTag({ path: themePath });
  } catch (error) {
    await browser.close();
    throw error;
  }
  return { browser, page };
}

/** Unpacks raw.mp4 into one picture per frame, unless that was done for this very file. */
async function extractFootage(stepFile, framesPath) {
  const raw = path.join(workDir(stepFile), 'raw.mp4');
  if (!existsSync(raw)) fail('TIMELINE_MISMATCH', `The footage ${raw} is missing`, { hint: 'Run record again.' });
  const { size, mtimeMs } = await stat(raw);
  const source = JSON.stringify({ size, mtimeMs });
  const stamp = path.join(framesPath, 'source.json');
  if (await readFile(stamp, 'utf8').catch(() => undefined) === source) return;
  await rm(framesPath, { recursive: true, force: true });
  await mkdir(framesPath);
  // a percent sign in the folder's own name is not part of the pattern
  const pattern = path.join(framesPath.replaceAll('%', '%%'), FOOTAGE_PATTERN);
  await ffmpegOk(['-i', raw, '-q:v', '2', '-start_number', '0', pattern]);
  // written last: frames without it are from a run that was cut short
  await writeFile(stamp, source);
}

/** The frames to render, both ends included. */
function frameRange({ 'from-frame': from = '0', 'to-frame': to }, count) {
  const last = count - 1;
  const parse = (value) => (/^\d+$/.test(value) ? Number(value) : NaN);
  const range = { from: parse(from), to: to === undefined ? last : parse(to) };
  if (!(range.from <= range.to && range.to <= last)) {
    fail('USAGE', `Bad frame range: the video has frames 0 to ${last}`, { hint: USAGE });
  }
  return range;
}

/** One JPEG per output frame; a frame that shows the same as the one before is not drawn again. */
async function* pictures(page, { frames, cameras }, { from, to }) {
  let drawn;
  let picture;
  for (let n = from; n <= to; n += 1) {
    const state = JSON.stringify([frames[n], cameras[n]]);
    if (state !== drawn) {
      await page.evaluate((frame) => window.seek(frame), n);
      picture = await page.screenshot({ type: 'jpeg', quality: 95 });
      drawn = state;
    }
    yield picture;
  }
}

export const options = {
  usage: USAGE,
  flags: { theme: 'value', 'from-frame': 'value', 'to-frame': 'value', sections: 'switch', 'no-gif': 'switch' },
};

export default async function render([file], flags = {}) {
  if (!file) fail('USAGE', 'No step file given', { hint: USAGE });
  const stepFile = await loadStepFile(file);
  const plan = await planRender(stepFile, { theme: flags.theme });
  const { schedule, timeline, layout } = plan;
  const range = frameRange(flags, schedule.frames);
  // a recording made before the folder ignored itself
  await ignoreFolder(walkthroughDir(stepFile));
  if (!timeline.stills) await extractFootage(stepFile, plan.framesPath);

  const preview = flags['from-frame'] !== undefined || flags['to-frame'] !== undefined;
  const target = path.join(projectDir(stepFile), 'walkthroughs', 'out', `${stepFile.name}${preview ? '.preview' : ''}`);
  const output = `${target}.mp4`;
  await ignoreByDefault(path.dirname(output));
  const { browser, page } = await openCompositor(plan);
  try {
    await ffmpegToFile([
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(schedule.fps), '-i', 'pipe:0',
      // JPEG is full range BT.601; HD video is limited range BT.709, converted and labelled as such.
      // Without accurate_rnd swscale turns light greys greenish.
      '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709'
        + ':flags=accurate_rnd,format=yuv420p'
        + ',setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
    ], output, { stdin: pictures(page, plan, range) });
  } finally {
    await browser.close();
  }

  // a preview is only the video
  const others = preview ? {} : await buildOutputs(target, plan, {
    gif: !flags['no-gif'],
    sections: flags.sections,
  });

  const frames = range.to - range.from + 1;
  return {
    output,
    frames,
    durationMs: (frames * 1000) / schedule.fps,
    ...others,
    warnings: computeWarnings(stepFile, timeline, schedule, layout),
  };
}
