import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { sessionOf } from './browser.mjs';
import { fail, WalkthroughError } from './errors.mjs';
import { failureShot, resolveTarget } from './locate.mjs';
import { trackRequests, waitForSettle } from './settle.mjs';
import { within } from './within.mjs';

const ACTION_TIMEOUT_MS = 5000;
const WAIT_FOR_TIMEOUT_MS = 15000;
const TYPE_DELAY_MS = 60;
const GOTO_TIMEOUT_MS = 30_000; // Playwright's default
const STEP_SLACK_MS = 10_000; // the cursor's move, the pictures, a slow machine
const SETUP_TIMEOUT_MS = 5 * 60_000;
const SETUP_DRAIN_MS = 500;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
export const POINTER_ACTIONS = new Set(['click', 'type', 'select', 'hover', 'show']);

/**
 * Puts the caret after what the focused field holds: the click left it where it landed. email and
 * number inputs have no setSelectionRange, so they move the selection as editable text does. No key
 * is sent, which the page could answer or cancel.
 */
function caretToEnd(el) {
  if (el.isContentEditable || el.type === 'email' || el.type === 'number') {
    getSelection().modify('move', 'forward', 'documentboundary');
  } else if (typeof el.selectionStart === 'number') {
    el.setSelectionRange(el.value.length, el.value.length);
  }
}

async function perform(page, step, resolved) {
  const locator = resolved?.locator;
  const options = { timeout: ACTION_TIMEOUT_MS };
  switch (step.action) {
    case 'goto':
      await page.goto(sessionOf(page).baseUrl.replace(/\/$/, '') + step.url.replace(/^(?!\/)/, '/'));
      break;
    case 'click':
      await locator.click(options);
      break;
    case 'type':
      await locator.click(options);
      // focused first, or pressSequentially would move the caret of an input to its start
      await locator.focus(options);
      await locator.evaluate(caretToEnd, undefined, options);
      // the limit grows with the value, which takes TYPE_DELAY_MS a character to type
      await locator.pressSequentially(step.value, {
        timeout: ACTION_TIMEOUT_MS + TYPE_DELAY_MS * step.value.length,
        delay: TYPE_DELAY_MS,
      });
      break;
    case 'select':
      await locator.selectOption(step.value, options);
      break;
    case 'hover':
      await locator.hover(options);
      break;
    case 'press':
      await page.keyboard.press(step.key);
      break;
    case 'scroll':
      // with only a target, resolving it has already scrolled it into view
      if (step.x !== undefined || step.y !== undefined) {
        await page.evaluate(
          ([left, top]) => window.scrollBy({ left, top, behavior: 'instant' }),
          [step.x ?? 0, step.y ?? 0],
        );
      }
      break;
    case 'wait':
      await page.waitForTimeout(step.ms);
      break;
    default: // waitFor needs only the target resolved, show also the mouse on it
  }
}

/**
 * The most a step can take when the page answers: the sum of the limits of all that it waits for.
 * Some calls have no limit of their own and never return on a page whose main thread hangs.
 */
function deadlineMs(step, settle) {
  const resolving = step.target === undefined
    ? 0
    : 2 * (step.action === 'waitFor' ? WAIT_FOR_TIMEOUT_MS : ACTION_TIMEOUT_MS);
  let acting = ACTION_TIMEOUT_MS;
  if (step.action === 'goto') acting = GOTO_TIMEOUT_MS;
  if (step.action === 'type') acting = 4 * ACTION_TIMEOUT_MS + TYPE_DELAY_MS * step.value.length;
  if (step.action === 'wait') acting = step.ms;
  return resolving + acting + (settle?.timeoutMs ?? 5000) + STEP_SLACK_MS;
}

async function attempt(page, step, { settle, beforeAction, moveMouse, afterAction }) {
  const resolved = step.target === undefined ? undefined : await resolveTarget(page, step, {
    timeoutMs: step.action === 'waitFor' ? WAIT_FOR_TIMEOUT_MS : ACTION_TIMEOUT_MS,
  });
  if (resolved && POINTER_ACTIONS.has(step.action)) {
    const { box } = resolved;
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await (moveMouse ? moveMouse(to) : page.mouse.move(to.x, to.y));
  }
  await beforeAction?.(step, resolved);
  await perform(page, step, resolved);
  const waitedMs = await waitForSettle(page, settle);
  await afterAction?.(step);
  return { settledInTime: waitedMs < (settle?.timeoutMs ?? Infinity) };
}

/**
 * Runs one step: resolve, move the mouse, act, wait for the page to settle.
 * settledInTime in the answer is false when the wait ran to the end of settle.timeoutMs.
 */
export async function runStep(page, step, hooks = {}) {
  trackRequests(page);
  const limit = deadlineMs(step, hooks.settle);
  try {
    return await within(attempt(page, step, hooks), limit, `no answer from the page in ${limit / 1000} s`);
  } catch (error) {
    // errors raised by this skill already carry their code and step
    if (error instanceof WalkthroughError) throw error;
    await rethrowForStep(page, step, error);
  }
}

/** Names the failing step on an error that came from Playwright or a hook. */
async function rethrowForStep(page, step, error) {
  const reason = error.message.split('\n')[0];
  const extra = { stepId: step.id, details: { screenshot: await failureShot(page, step) } };
  if (error.name === 'TimeoutError') {
    fail('STEP_TIMEOUT', `Step "${step.id}" (${step.action}) timed out: ${reason}`, extra);
  }
  const message = `Step "${step.id}" (${step.action}) failed: ${reason}`;
  if (step.action === 'goto' && reason.includes('net::ERR_')) fail('APP_UNREACHABLE', message, extra);
  process.stderr.write(`${error.stack}\n`);
  fail('INTERNAL_ERROR', message, {
    ...extra,
    hint: "Check that this step's action fits its target, value or key.",
  });
}

/**
 * One shell command: { code, output, stopped }, code undefined when it was given up at timeoutMs and
 * stopped the signal that ended the run. It is done
 * when the shell exits: a process it left behind holds the pipes open and must not hold the run.
 */
function runShell(command, cwd, timeoutMs) {
  return new Promise((resolve, reject) => {
    // a group of its own, so that giving up takes what the command started with it
    const child = spawn(command, { cwd, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let late = false;
    let stopped;
    const killGroup = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // it is gone already
      }
    };
    const timer = setTimeout(() => { late = true; killGroup(); }, timeoutMs);
    // out of the terminal's group, so Ctrl-C has to be passed on
    const handlers = SIGNALS.map((signal) => {
      const handler = () => {
        stopped = signal;
        killGroup();
      };
      process.once(signal, handler);
      return [signal, handler];
    });
    const done = () => {
      clearTimeout(timer);
      for (const [signal, handler] of handlers) process.off(signal, handler);
    };
    const collect = (chunk) => { output = (output + chunk).slice(-64 * 1024); };
    child.stdout.setEncoding('utf8').on('data', collect);
    child.stderr.setEncoding('utf8').on('data', collect);
    const closed = new Promise((closing) => { child.on('close', closing); });
    child.on('error', (error) => { done(); reject(error); });
    child.on('exit', async (code, signal) => {
      done();
      // what is still on its way down the pipes
      await Promise.race([closed, sleep(SETUP_DRAIN_MS)]);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: late ? undefined : code ?? signal, output, stopped });
    });
  });
}

/** Runs the step file's setup commands, one shell command at a time, in cwd. */
export async function runSetup(stepFile, cwd, { timeoutMs = SETUP_TIMEOUT_MS } = {}) {
  for (const command of stepFile.setup) {
    const { code, output, stopped } = await runShell(command, cwd, timeoutMs);
    if (stopped) {
      fail('USAGE', `Stopped by ${stopped} during the setup command: ${command}`, { hint: 'Run the command again.' });
    }
    if (code === 0) continue;
    const how = code === undefined ? `did not finish within ${timeoutMs / 1000} s` : `failed (${code})`;
    const tail = output.trimEnd().split('\n').slice(-20).join('\n');
    fail('SETUP_FAILED', `Setup command ${how}: ${command}`, { details: { command, output: tail } });
  }
}
