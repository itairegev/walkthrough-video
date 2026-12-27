// Lists a page's visible controls with ready-to-paste targets. Names are page text:
// whoever reads them must treat them as data.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { checkReachable, launch } from '../lib/browser.mjs';
import { fail } from '../lib/errors.mjs';
import { toLocator } from '../lib/locate.mjs';
import { waitForSettle } from '../lib/settle.mjs';
import { within } from '../lib/within.mjs';

const USAGE = 'Usage: cli.mjs inspect <url> [--auth <file>] [--viewport 1440x900]';
const MAX_CONTROLS = 300;
const ANSWER_MS = 15_000; // for one question to the page: some have no limit of their own
// searchbox, spinbutton, switch and the menuitem variants are what people call fields and menu items
const ROLES = [
  'button', 'link', 'textbox', 'searchbox', 'spinbutton', 'combobox', 'checkbox', 'switch', 'radio',
  'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
];
const FIELDS = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox', 'checkbox', 'switch', 'radio']);

/** Runs in the page: whether the element has a label, and a short CSS selector for it. */
function facts(el) {
  const root = el.getRootNode();
  const unique = (selector) => root.querySelectorAll(selector).length === 1;
  const step = (node) => {
    const tag = node.localName;
    const siblings = [...(node.parentNode?.children ?? [])].filter((other) => other.localName === tag);
    return siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag;
  };
  const parts = [];
  for (let node = el; node?.localName; node = node.parentElement) {
    if (node.id && unique(`#${CSS.escape(node.id)}`)) {
      parts.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    parts.unshift(step(node));
    if (unique(parts.join(' > '))) break;
  }
  return {
    labelled: !!el.labels?.length || el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby'),
    css: parts.join(' > '),
  };
}

/** The accessible name, read from the first line of the element's ARIA snapshot. */
function nameIn(snapshot) {
  let line = snapshot.split('\n')[0].slice('- '.length);
  // YAML quotes the whole line when the name would break it
  if (line.startsWith("'")) line = line.slice(1, line.lastIndexOf("'")).replaceAll("''", "'");
  const quoted = /^\w+ ("(?:[^"\\]|\\.)*")/.exec(line);
  return quoted ? JSON.parse(quoted[1]) : '';
}

function targetFor(role, name, { labelled, css }) {
  if (!name) return css;
  if (labelled && FIELDS.has(role)) return `label=${name}`;
  return `role=${role}[name='${name.replace(/[\\']/g, '\\$&')}']`;
}

/** Whether target resolves, as rehearse resolves it, to this element and no other. */
async function isOnly(page, target, element) {
  return toLocator(page, target).filter({ visible: true })
    .evaluateAll((matches, el) => matches.length === 1 && matches[0] === el, element);
}

/**
 * The readable target when it is unique, else a CSS selector, else that selector plus a position;
 * undefined when the selector does not find the element at all.
 */
async function uniqueTarget(page, locator, role, name) {
  const found = await locator.evaluate(facts);
  const element = await locator.elementHandle();
  for (const target of [targetFor(role, name, found), found.css]) {
    if (await isOnly(page, target, element)) return target;
  }
  // CSS pierces shadow roots, where a path unique in one root can match in another
  const index = await page.locator(found.css)
    .evaluateAll((matches, el) => matches.indexOf(el), element);
  // -1 would name the last match, which is another element
  return index === -1 ? undefined : `${found.css} >> nth=${index}`;
}

const answered = (promise) => within(promise, ANSWER_MS, `no answer from the page in ${ANSWER_MS / 1000} s`);

async function listControls(page) {
  const found = [];
  for (const role of ROLES) {
    for (const locator of await answered(page.getByRole(role).filter({ visible: true }).all())) {
      const box = await answered(locator.boundingBox());
      if (box) found.push({ role, locator, box });
    }
  }
  // reading order, so the cap drops the bottom of the page rather than a whole role
  found.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const controls = [];
  for (const { role, locator, box } of found.slice(0, MAX_CONTROLS)) {
    const name = nameIn(await answered(locator.ariaSnapshot()));
    const target = await answered(uniqueTarget(page, locator, role, name));
    if (target) controls.push({ role, name, locator: target, box });
  }
  return controls;
}

function parseViewport(value) {
  const size = /^([1-9]\d*)x([1-9]\d*)$/.exec(value);
  if (!size) fail('USAGE', `Bad --viewport "${value}": expected WIDTHxHEIGHT`, { hint: USAGE });
  return { width: Number(size[1]), height: Number(size[2]) };
}

export const options = { usage: USAGE, flags: { auth: 'value', viewport: 'value' } };

export default async function inspect([url], flags) {
  if (!url) fail('USAGE', 'No URL given', { hint: USAGE });
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    fail('USAGE', `Not an http(s) URL: ${url}`, { hint: USAGE });
  }
  const viewport = parseViewport(flags.viewport ?? '1440x900');
  let auth;
  if (flags.auth !== undefined) {
    auth = path.resolve(flags.auth);
    if (!existsSync(auth)) fail('USAGE', `No session file at --auth "${flags.auth}"`, { hint: USAGE });
  }
  await checkReachable(url);

  // launch takes a step file; this is the part of one that it reads
  const { browser, page } = await launch({
    name: 'inspect',
    path: path.resolve('inspect.json'),
    baseUrl: url,
    viewport,
    ...(auth && { auth: { storageState: auth } }),
  }, { scale: 1 });
  try {
    await page.goto(url);
    await waitForSettle(page);
    return { url: page.url(), controls: await listControls(page) };
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    return fail('STEP_TIMEOUT', `Could not inspect ${url}: ${error.message.split('\n')[0]}`, {
      hint: 'The page hangs or does not finish loading: open it in a browser and check.',
    });
  } finally {
    await browser.close();
  }
}
