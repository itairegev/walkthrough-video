import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { fail } from './errors.mjs';
import { trackRequests } from './settle.mjs';
import { projectDir, workDir } from './stepfile.mjs';

const sessions = new WeakMap();

/** What launch knows about a page's step file: { baseUrl, workDir }. */
export function sessionOf(page) {
  return sessions.get(page.context());
}

const HIDDEN = '{ visibility: hidden !important }';
const FRAME_CHECK_MS = 500;
const SELECTOR_CHECK_MS = 10_000;
// what is in a hidden element is hidden too, even if the page says otherwise for it
const hideRules = (selector) => [`${selector} ${HIDDEN}`, `:is(${selector}) * ${HIDDEN}`];

/**
 * Runs in every document before its own scripts. A constructed stylesheet needs no element,
 * so it is there before the first paint, a framework cannot remove it with the page's head,
 * and a content security policy does not block it.
 */
function hideElements(rules) {
  const sheet = new CSSStyleSheet();
  for (const rule of rules) {
    // the second rule of a pseudo-element cannot be written, and is not needed
    try {
      sheet.insertRule(rule);
    } catch {
      // the selectors themselves have been checked by launch
    }
  }
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/**
 * evaluate has no time limit of its own, and never settles in a frame that has no document yet: a
 * lazy one out of view, or one whose address does not answer. After ms this gives fallback.
 */
function answerWithin(promise, ms, fallback) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, fallback); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * A selector that would hide nothing must not pass: what it was to keep out would be filmed.
 * Both readings count, since querySelector accepts an unclosed bracket that swallows a rule.
 */
async function requireSelectors(page, selectors) {
  const checked = page.evaluate((list) => list.filter(([selector, rule]) => {
    try {
      document.querySelector(selector);
      const sheet = new CSSStyleSheet();
      sheet.insertRule(rule);
      return sheet.cssRules[0].style?.visibility !== 'hidden';
    } catch {
      return true;
    }
  }).map(([selector]) => selector), selectors.map((selector) => [selector, hideRules(selector)[0]]));
  const bad = await answerWithin(checked, SELECTOR_CHECK_MS);
  // unchecked is not the same as good
  if (!bad) throw new Error('The browser did not answer while checking the hide selectors');
  if (bad.length === 0) return;
  fail('STEPFILE_INVALID', `hide: not a CSS selector: ${bad.map((selector) => JSON.stringify(selector)).join(', ')}`);
}

/** Notes which hide selectors have matched something, in any frame, at any check. */
export function hideTracker(page, selectors) {
  const unmatched = new Set(selectors);
  return {
    async check() {
      if (unmatched.size === 0) return;
      const list = [...unmatched];
      // all frames at once, so that the silent ones cost one wait together
      await Promise.all(page.frames().map(async (frame) => {
        // no answer counts as no match, which is reported: the safe direction
        const found = await answerWithin(
          // a frame that is on its way out has nothing to say; a later check will ask again
          frame.evaluate((asked) => asked.filter((selector) => document.querySelector(selector)), list).catch(() => []),
          FRAME_CHECK_MS,
          [],
        );
        for (const selector of found) unmatched.delete(selector);
      }));
    },
    unmatched: () => selectors.filter((selector) => unmatched.has(selector)),
  };
}

const NO_SESSION_HINT = 'Have the developer run login on this step file in their own terminal, '
  + 'or point auth.storageState at the session file that the tests write.';

/**
 * The step file's saved session: { file, state }, or undefined when it declares none. It is read
 * here so that an error can name the file without quoting what is in it.
 */
export function savedSession(stepFile, optional) {
  if (!stepFile.auth) return undefined;
  const file = path.resolve(projectDir(stepFile), stepFile.auth.storageState);
  if (!existsSync(file)) {
    if (optional) return undefined;
    fail('USAGE', `No session file at ${file}, which auth.storageState names`, { hint: NO_SESSION_HINT });
  }
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(state.cookies ?? []) && Array.isArray(state.origins ?? [])) return { file, state };
  } catch {
    // Node's message would quote the file
  }
  return badSession(file, optional);
}

function badSession(file, optional) {
  if (optional) return undefined;
  return fail('USAGE', `Not a saved browser session: ${file}`, { hint: NO_SESSION_HINT });
}

/** A context that starts with the saved session, when there is one that the browser takes. */
async function newContext(browser, options, saved, optional) {
  if (!saved) return browser.newContext(options);
  try {
    return await browser.newContext({ ...options, storageState: saved.state });
  } catch {
    badSession(saved.file, optional);
    return browser.newContext(options);
  }
}

/**
 * hide lists CSS selectors of elements that no page of this browser shows. A session that
 * auth.storageState names must exist, unless session is 'optional' (login makes it). With signals
 * false, Ctrl-C is left to the caller: Playwright would end the process with nothing said.
 */
export async function launch(stepFile, { scale = 2, headless = true, hide = [], session, signals = true } = {}) {
  const optional = session === 'optional';
  const saved = savedSession(stepFile, optional);
  let browser;
  try {
    browser = await chromium.launch({
      headless,
      // without this the screencast delivers frames at 1x, whatever deviceScaleFactor says;
      // a visible window keeps the display's own scale
      args: headless ? [`--force-device-scale-factor=${scale}`] : [],
      handleSIGINT: signals,
      handleSIGTERM: signals,
      handleSIGHUP: signals,
    });
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error;
    fail('DEPENDENCY_MISSING', 'Chromium for Playwright is not installed', {
      hint: 'Run "npx playwright install chromium" in the scripts folder of this skill.',
    });
  }
  try {
    const options = { viewport: stepFile.viewport, deviceScaleFactor: scale };
    const context = await newContext(browser, options, saved, optional);
    if (hide.length > 0) await context.addInitScript(hideElements, hide.flatMap(hideRules));
    sessions.set(context, { baseUrl: stepFile.baseUrl, workDir: workDir(stepFile) });
    const page = await context.newPage();
    await requireSelectors(page, hide);
    trackRequests(page);
    return { browser, context, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

/** Any HTTP answer counts: the app is running. */
export async function checkReachable(url, timeoutMs = 2000) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
  } catch (error) {
    fail('APP_UNREACHABLE', `Cannot reach ${url}: ${error.cause?.message || error.message}`);
  }
}
