// ffmpeg and ffprobe, taken from PATH only.
import { spawn } from 'node:child_process';
import { rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WalkthroughError } from './errors.mjs';

const LOG_LIMIT = 64 * 1024;
// ffmpeg may stop reading before the input ends: its exit code then tells the story
const CLOSED_PIPE = new Set(['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE']);
const FAILED_HINT = 'ffmpeg stopped: check the free disk space and that nothing killed it, then run the command again.';

/** An ffmpeg that ran and failed, with the hint that goes with that. */
export function ffmpegError(code, stderr, lines = 1) {
  const last = stderr.trim().split('\n').slice(-lines).join(' | ');
  return Object.assign(new Error(`ffmpeg failed (${code}): ${last}`), { hint: FAILED_HINT });
}

function run(binary, args, stdin, onExit) {
  // errors of the source itself, told apart from ffmpeg closing its end of the pipe
  let sourceError;
  async function* watched(source) {
    // Readable.from throws ffmpeg's pipe errors back in at the yield: those are not the source's
    let yielding = false;
    try {
      for await (const chunk of source) {
        yielding = true;
        yield chunk;
        yielding = false;
      }
    } catch (error) {
      if (!yielding) sourceError = error;
      throw error;
    }
  }
  // a Buffer or a string is already whole, so it cannot fail part-way
  const whole = typeof stdin === 'string' || Buffer.isBuffer(stdin);
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let inputError;
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-LOG_LIMIT); });
    child.on('error', (error) => {
      if (error.code !== 'ENOENT') reject(error);
    });
    const fed = stdin === undefined ? undefined : pipeline(Readable.from(whole ? stdin : watched(stdin)), child.stdin).catch((error) => {
      if (!sourceError && CLOSED_PIPE.has(error.code)) return;
      inputError = sourceError ?? error;
      child.kill('SIGKILL');
    });
    child.on('close', async (code, signal) => {
      // a failed spawn closes with a negative errno
      if (child.pid === undefined) {
        reject(new WalkthroughError('DEPENDENCY_MISSING', `${binary} is not on PATH`));
        return;
      }
      // told before the source is waited for: one that has nothing to send would not notice
      onExit?.(code ?? signal, stderr);
      // a source that is still producing is cut off, so this settles
      child.stdin?.destroy();
      await fed;
      if (inputError ?? sourceError) reject(inputError ?? sourceError);
      else resolve({ code: code ?? signal, stdout, stderr });
    });
  });
}

/**
 * Runs ffmpeg; stderr holds its errors only. stdin may be a Buffer, a stream or an (async) iterable
 * of Buffers. onExit(code, stderr) is called as soon as ffmpeg is gone.
 */
export async function ffmpeg(args, { stdin, onExit } = {}) {
  const all = ['-hide_banner', '-nostats', '-loglevel', 'error', '-nostdin', '-y', ...args];
  const { code, stderr } = await run('ffmpeg', all, stdin, onExit);
  return { code, stderr };
}

/** As ffmpeg, but a run that fails throws, with the last errors ffmpeg printed. */
export async function ffmpegOk(args, options) {
  const { code, stderr } = await ffmpeg(args, options);
  if (code !== 0) throw ffmpegError(code, stderr, 3);
}

/**
 * Runs ffmpeg with file as its output. It is written under another name until it is whole,
 * so that a failed run leaves an earlier file alone.
 */
export async function ffmpegToFile(args, file, options) {
  const { dir, name, ext } = path.parse(file);
  const partial = path.join(dir, `${name}.partial${ext}`);
  try {
    await ffmpegOk([...args, partial], options);
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {});
    throw error;
  }
}

/** Size, pixel format, rate and length of the first video stream; frames are counted by decoding. */
export async function probe(file) {
  const { code, stdout, stderr } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=width,height,pix_fmt,r_frame_rate,duration,nb_read_frames:format=duration',
    '-of', 'json', file,
  ]);
  const { streams, format } = code === 0 ? JSON.parse(stdout) : {};
  const stream = streams?.[0];
  if (!stream) throw new Error(`ffprobe found no video in ${file}: ${stderr.trim()}`);
  const [num, den] = stream.r_frame_rate.split('/').map(Number);
  return {
    width: stream.width,
    height: stream.height,
    pixFmt: stream.pix_fmt,
    fps: num / den,
    duration: Number(stream.duration ?? format.duration),
    frames: Number(stream.nb_read_frames),
  };
}

const works = (binary) => run(binary, ['-version']).then(({ code }) => code === 0, () => false);

export const hasFfmpeg = () => works('ffmpeg');
export const hasFfprobe = () => works('ffprobe');
