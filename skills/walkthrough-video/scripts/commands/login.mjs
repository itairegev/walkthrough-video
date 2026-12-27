// Manual sign-in in a visible browser; the session is saved for rehearse and record.
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { checkReachable, launch } from '../lib/browser.mjs';
import { fail } from '../lib/errors.mjs';
import { ignoreFolder } from '../lib/gitignore.mjs';
import { loadStepFile, projectDir } from '../lib/stepfile.mjs';

const IGNORED = '.walkthrough/';

/** The project that owns a session file. It must be inside .walkthrough/, which git ignores. */
function sessionProject(outPath) {
  let dir = path.dirname(path.resolve(outPath));
  while (dir !== path.dirname(dir)) {
    if (path.basename(dir) === '.walkthrough') return path.dirname(dir);
    dir = path.dirname(dir);
  }
  return fail('USAGE', `The session file must be inside ${IGNORED}: ${outPath}`, {
    hint: 'Set auth.storageState to .walkthrough/auth.json in the step file.',
  });
}

/** Saves only the app origin's cookies and localStorage, readable by the owner only. */
export async function saveOriginState(context, origin, outPath) {
  const project = sessionProject(outPath);
  const app = new URL(origin);
  const state = await context.storageState();
  const cookies = state.cookies.filter(({ domain }) => {
    const host = domain.replace(/^\./, '');
    return app.hostname === host || app.hostname.endsWith(`.${host}`);
  });
  const origins = state.origins.filter((entry) => entry.origin === app.origin);

  await ignoreFolder(path.join(project, IGNORED));
  await mkdir(path.dirname(outPath), { recursive: true });
  // a new file, so the secrets are never in one with looser permissions
  await rm(outPath, { force: true });
  await writeFile(outPath, `${JSON.stringify({ cookies, origins }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  await chmod(outPath, 0o600);
  return { cookies: cookies.length, origins: origins.length };
}

/** Where login saves: the file rehearse and record will load, so the step file must name it. */
export function sessionFileFor(stepFile) {
  if (!stepFile.auth?.storageState) {
    fail('USAGE', 'The step file has no auth.storageState, so a saved session would never be loaded. '
      + 'Add this line to it: "auth": { "storageState": ".walkthrough/auth.json" }', {
      hint: 'Add the line, then run login again.',
    });
  }
  const file = path.resolve(projectDir(stepFile), stepFile.auth.storageState);
  sessionProject(file);
  return file;
}

/** Resolves on Enter, or once every window of the browser has been closed. */
function signedIn(browser, context) {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve, reject) => {
    const cancel = (message) => reject(Object.assign(new Error(message), { cancelled: true }));
    const watch = (page) => page.on('close', () => {
      if (context.pages().length === 0) resolve();
    });
    context.pages().forEach(watch);
    context.on('page', watch);
    browser.on('disconnected', () => cancel('The browser quit before the session was saved'));
    input.on('SIGINT', () => cancel('Sign-in cancelled'));
    input.on('close', () => cancel('Input ended before Enter was pressed'));
    input.question('Sign in in the browser window, then press Enter here (or close the window).\n', () => resolve());
  }).finally(() => input.close());
}

export const options = { usage: 'Usage: cli.mjs login <stepfile>' };

export default async function login([file]) {
  if (!file) {
    fail('USAGE', 'No step file given', { hint: options.usage });
  }
  if (!process.stdin.isTTY) {
    fail('USAGE', 'login needs a terminal to wait for you', {
      hint: 'Ask the developer to run this command in their own terminal.',
    });
  }
  const stepFile = await loadStepFile(file);
  // fail before the developer has spent time signing in
  const out = sessionFileFor(stepFile);
  await checkReachable(stepFile.baseUrl);

  const { browser, context, page } = await launch(stepFile, { scale: 1, headless: false, session: 'optional' });
  try {
    await page.goto(stepFile.baseUrl);
    await signedIn(browser, context).catch((error) => {
      if (error.cancelled) fail('USAGE', error.message, { hint: 'Run login again; nothing was saved.' });
      throw error;
    });
    const counts = await saveOriginState(context, new URL(stepFile.baseUrl).origin, out);
    return { session: out, ...counts };
  } finally {
    await browser.close();
  }
}
