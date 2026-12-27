// Films a page through Chromium's screencast; docs/capture-spike.md says why.
import { ffmpeg, ffmpegError } from './ffmpeg.mjs';
import { within } from './within.mjs';

const REPLY_TIMEOUT_MS = 5000;

/**
 * Chromium sends a frame only when the page paints. Frame k of the output shows
 * the last paint at or before k/fps seconds, so the footage has a constant rate.
 */
export class FrameRecorder {
  #page;
  #fps;
  #outPath;
  #session;
  #startedAt; // performance.now() at time 0
  #wallStart; // the same moment on the wall clock, which stamps the paints
  #picture; // the last paint
  #frames = 0; // output frames queued so far
  #limit = Infinity;
  #queue = [];
  #wake = () => {};
  #ended = false;
  #error;
  #encoded;
  #stopped;

  constructor(page, { fps = 30, outPath }) {
    this.#page = page;
    this.#fps = fps;
    this.#outPath = outPath;
  }

  /** Resolves when the first picture is in; that moment is time 0. */
  async start() {
    this.#page.once('close', () => this.#fail(new Error('Filming stopped: the page closed')));
    this.#page.once('crash', () => this.#fail(new Error('Filming stopped: the page crashed')));
    this.#session = await this.#page.context().newCDPSession(this.#page);
    const firstPaint = new Promise((resolve) => {
      this.#session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
        this.#session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
        this.#paint(Buffer.from(data, 'base64'), metadata.timestamp * 1000);
        resolve();
      });
    });
    await within(
      this.#session.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 }).then(() => firstPaint),
      REPLY_TIMEOUT_MS,
      'The browser sent no picture to film',
    );
    this.#startedAt = performance.now();
    this.#wallStart = Date.now();
    // settled into a value, because nobody awaits it before stop()
    this.#encoded = ffmpeg([
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(this.#fps), '-i', 'pipe:0',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', this.#outPath,
    ], {
      stdin: this.#pictures(),
      // before the end of the filming, any exit is a death
      onExit: (code, stderr) => { if (!this.#ended) this.#fail(ffmpegError(code, stderr)); },
    }).then(
      ({ code, stderr }) => (code === 0 ? undefined : ffmpegError(code, stderr)),
      (error) => error,
    );
  }

  /** Throws what has ended the filming early, so that no more steps are performed for nothing. */
  check() {
    if (this.#error) throw this.#error;
  }

  /** Milliseconds since time 0. */
  now() {
    return performance.now() - this.#startedAt;
  }

  /** Ends the footage at this moment. Always settles, also when the browser is gone. */
  stop() {
    this.#stopped ??= this.#finish();
    return this.#stopped;
  }

  async #finish() {
    if (!this.#encoded) throw new Error('The recorder was not started');
    const total = Math.ceil((this.now() * this.#fps) / 1000);
    this.#limit = total;
    // paints up to this moment arrive before the reply
    await within(this.#session.send('Page.stopScreencast'), REPLY_TIMEOUT_MS, 'The browser did not stop filming')
      .catch((error) => this.#fail(error));
    this.#fill(total);
    this.#ended = true;
    this.#wake();
    const error = await this.#encoded;
    if (this.#error ?? error) throw this.#error ?? error;
    return { frames: total, durationMs: (total * 1000) / this.#fps };
  }

  #paint(picture, wallMs) {
    if (this.#encoded) this.#fill(Math.ceil(((wallMs - this.#wallStart) * this.#fps) / 1000));
    this.#picture = picture;
  }

  /** Queues the last paint until count output frames exist. */
  #fill(count) {
    for (; this.#frames < Math.min(count, this.#limit); this.#frames += 1) this.#queue.push(this.#picture);
    this.#wake();
  }

  #fail(error) {
    this.#error ??= error;
    this.#wake();
  }

  async* #pictures() {
    for (;;) {
      if (this.#error) throw this.#error;
      if (this.#queue.length > 0) yield this.#queue.shift();
      else if (this.#ended) return;
      else await new Promise((resolve) => { this.#wake = resolve; });
    }
  }
}
