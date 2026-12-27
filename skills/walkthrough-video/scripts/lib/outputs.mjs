// What `render` derives from the finished video: a GIF, one clip per section and a contact sheet.
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fail, WalkthroughError } from './errors.mjs';
import { ffmpegOk, ffmpegToFile } from './ffmpeg.mjs';

const GIF_PICTURES = 'fps=12,scale=960:-1:flags=lanczos';
const SLUG_LENGTH = 60;
const STEP_SHOT_MS = 300; // after the step's action
// 4 cells and their gaps make 1920 px
const SHEET = { columns: 4, width: 474, height: 266, gap: 6, margin: 3 };

/** The first output frame at or after ms. */
const frameAt = (ms, fps) => Math.ceil((ms * fps) / 1000 - 1e-6);

/** A section title as part of a file name. */
export function slug(title) {
  // accents are dropped, so that composed and decomposed text give the same name
  const plain = title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const dashed = plain.replace(/[^\p{Script=Latin}0-9]+/gu, '-').replace(/^-/, '');
  return dashed.slice(0, SLUG_LENGTH).replace(/-$/, '') || 'section';
}

/** In two passes: in one, ffmpeg holds every frame until the palette is known. */
export async function buildGif(video, file) {
  const { dir, name } = path.parse(file);
  const palette = path.join(dir, `${name}.partial.palette.png`);
  try {
    // -update and png_pipe: the name is a file name, even with a percent sign in it
    await ffmpegOk(['-i', video, '-vf', `${GIF_PICTURES},palettegen`, '-frames:v', '1', '-update', '1', palette]);
    await ffmpegToFile([
      '-i', video, '-f', 'png_pipe', '-i', palette,
      '-lavfi', `${GIF_PICTURES}[pictures];[pictures][1:v]paletteuse=dither=sierra2_4a`,
    ], file);
  } finally {
    await rm(palette, { force: true });
  }
}

/** Frames from (included) to to (excluded), encoded again so that both cuts are exact. */
export async function buildClip(video, file, { from, to, fps }) {
  await ffmpegToFile([
    // setpts leaves the last frame without a length, and the MP4 then hides it; fps gives it one
    '-i', video, '-vf', `trim=start_frame=${from}:end_frame=${to},setpts=PTS-STARTPTS,fps=${fps}`,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
  ], file);
}

/** The given frames, which must be in ascending order, tiled left to right and top to bottom. */
export async function buildContactSheet(video, file, frames) {
  const { columns, width, height, gap, margin } = SHEET;
  const filters = [
    `select=${frames.map((n) => `eq(n\\,${n})`).join('+')}`,
    // the video is limited range BT.709, a JPEG full range BT.601
    `scale=${width}:${height}:in_range=tv:in_color_matrix=bt709:out_range=pc:out_color_matrix=bt601`
      + ':flags=lanczos+accurate_rnd',
    'format=yuvj420p',
    `tile=${columns}x${Math.ceil(frames.length / columns)}:padding=${gap}:margin=${margin}:color=0x606060`,
  ];
  // -update: the name is a file name, even with a percent sign in it
  await ffmpegToFile(['-i', video, '-vf', filters.join(','), '-frames:v', '1', '-q:v', '3', '-update', '1'], file);
}

/**
 * In video order: the middle of each card, and each step shortly after its action, or as soon
 * after that as its caption is in full.
 */
export function sheetFrames({ schedule: { fps, segments, steps }, stepFile, timeline, frames }) {
  // a click that left its page is shown as it happens: the highlight and the page it was on
  const leaving = new Set(stepFile.steps
    .filter((step, i) => step.action === 'click' && timeline.steps[i].navigated)
    .map((step) => step.id));
  return segments.flatMap(({ kind, outStart, outEnd, stepId }) => {
    if (kind === 'title' || kind === 'section') return [frameAt((outStart + outEnd) / 2, fps)];
    if (kind !== 'freeze') return []; // one freeze per step
    const step = steps.find((s) => s.id === stepId);
    const shot = Math.max(step.outStart, step.outAction + (leaving.has(stepId) ? 0 : STEP_SHOT_MS));
    const end = frameAt(step.outEnd, fps);
    const wanted = Math.min(frameAt(shot, fps), end - 1);
    // never at the price of the highlight, which leaves with the page a click leaves; with no
    // highlight to show which page a frame is on, such a click is not moved at all
    if (leaving.has(stepId) && !frames[wanted].highlight) return [wanted];
    const captioned = frames.findIndex((frame, n) => n >= wanted && n < end
      && frame.caption?.opacity === 1 && (frame.highlight || !frames[wanted].highlight));
    return [captioned === -1 ? wanted : captioned];
  });
}

/** Builds one output; a failure says which, and what is on disk by then. */
async function attempt(what, file, written, build) {
  try {
    await build();
  } catch (error) {
    if (error instanceof WalkthroughError) throw error;
    fail('INTERNAL_ERROR', `The ${what} failed: ${error.message}`, {
      hint: [error.hint, 'The video and the files in details.written are complete.'].filter(Boolean).join(' '),
      details: { failed: file, written },
    });
  }
  written.push(file);
}

const SHEET_SUFFIX = '-contact.jpg';

/**
 * Removes this video's GIF and section clips that are not among written: left from an earlier
 * render, they would pass for current ones. A video whose name starts with "<name>-" has its own
 * contact sheet here, and its files are left alone.
 */
async function removeStale(target, written) {
  const dir = path.dirname(target);
  const name = path.basename(target);
  const files = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name);
  const others = files
    .filter((file) => file.startsWith(`${name}-`) && file.endsWith(SHEET_SUFFIX))
    .map((file) => file.slice(0, -SHEET_SUFFIX.length))
    .filter((other) => other !== name);
  const clip = (file) => file.startsWith(`${name}-`) && /^\d{2}-[^.]+\.mp4$/.test(file.slice(name.length + 1));
  const stale = files.filter((file) => (file === `${name}.gif` || clip(file))
    && !written.includes(path.join(dir, file))
    && !others.some((other) => file === `${other}.mp4` || file.startsWith(`${other}-`)));
  await Promise.all(stale.map((file) => rm(path.join(dir, file), { force: true })));
}

/**
 * Writes the other outputs next to <target>.mp4 and returns what `render` reports about them.
 * The GIF is the slow and large one, so it comes last: its failure costs nothing else.
 */
export async function buildOutputs(target, plan, { gif, sections }) {
  const video = `${target}.mp4`;
  const { schedule } = plan;
  const written = [video];
  const shots = sheetFrames(plan);
  const result = { contactSheet: `${target}${SHEET_SUFFIX}`, cells: shots.length };
  await attempt('contact sheet', result.contactSheet, written,
    () => buildContactSheet(video, result.contactSheet, shots));
  if (sections) {
    result.sections = [];
    for (const { index, title, outStart, outEnd } of schedule.sections) {
      const output = `${target}-${String(index + 1).padStart(2, '0')}-${slug(title)}.mp4`;
      const { fps } = schedule;
      await attempt(`clip of section "${title}"`, output, written,
        () => buildClip(video, output, { from: frameAt(outStart, fps), to: frameAt(outEnd, fps), fps }));
      result.sections.push({ title, output });
    }
  }
  if (gif) {
    result.gif = `${target}.gif`;
    await attempt('GIF', result.gif, written, () => buildGif(video, result.gif));
  }
  await removeStale(target, written);
  return result;
}
