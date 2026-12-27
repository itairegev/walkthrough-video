import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fail } from './errors.mjs';

const fileIn = (dir) => path.join(dir, 'timeline.json');

/** One position per footage frame: the last one in track ([{t,x,y}], t in ms) at or before it. */
export function sampleCursor(track, frames, fps) {
  let at = 0;
  return Array.from({ length: frames }, (_, frame) => {
    while (at + 1 < track.length && track[at + 1].t <= (frame * 1000) / fps) at += 1;
    return { x: track[at].x, y: track[at].y };
  });
}

/** Everything in a step that changes what is filmed; two steps with equal signatures film alike. */
export function stepSignature({ action, target, url, value, key, x, y, ms }) {
  return JSON.stringify({ action, target, url, value, key, x, y, ms });
}

/** Writes timeline.json. Times are ms on the recorder's clock, positions are CSS px. */
export async function writeTimeline(dir, stepFile, { fps, scale, durationMs, cursor, steps, stills, hideUnmatched }) {
  const timeline = {
    version: 1,
    hash: stepFile.hash,
    fps,
    viewport: stepFile.viewport,
    baseUrl: stepFile.baseUrl,
    setup: stepFile.setup,
    auth: stepFile.auth ?? null,
    hide: stepFile.hide,
    hideUnmatched,
    settle: stepFile.settle,
    scale,
    durationMs,
    ...(stills && { stills: true }),
    cursor,
    steps,
  };
  await writeFile(fileIn(dir), `${JSON.stringify(timeline)}\n`);
  return fileIn(dir);
}

export async function readTimeline(dir) {
  let text;
  try {
    text = await readFile(fileIn(dir), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    fail('TIMELINE_MISMATCH', `No recording in ${dir}`, { hint: 'Run record on this step file first.' });
  }
  return JSON.parse(text);
}
