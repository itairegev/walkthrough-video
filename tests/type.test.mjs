// The type action, as both rehearse and record run it.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { runStep } from '../skills/walkthrough-video/scripts/lib/actions.mjs';
import { launch } from '../skills/walkthrough-video/scripts/lib/browser.mjs';
import { tmpDir } from './helpers.mjs';

const OLD = 'already here, long enough that a click lands inside it';
const LINES = 'first line of the note\nsecond line of the note\nthird';

// fields are narrow or filled so that a click in the middle falls inside the old text
const PAGE = `<style>input, textarea, [contenteditable] { display: block; width: 420px; font: 16px monospace }</style>
<input id="empty">
<input id="text" value="${OLD}">
<input id="email" type="email" value="someone.with.a.long.name@example.com">
<input id="number" type="number" value="12345678901234" style="width: 160px">
<textarea id="area" rows="3">${LINES}</textarea>
<div id="rich" contenteditable><p>first paragraph</p><p>second paragraph</p></div>`;

let browser;
let page;

before(async () => {
  ({ browser, page } = await launch(
    { name: 'type', path: path.join(await tmpDir(), 'type.json'), baseUrl: 'http://localhost', viewport: { width: 800, height: 600 } },
    { scale: 1 },
  ));
});
after(() => browser.close());

let id = 0;
const run = (step) => runStep(page, { id: `step-${id += 1}`, ...step }, { settle: { timeoutMs: 1000 } });
const type = (target, value) => run({ action: 'type', target, value });
const valueOf = (selector) => page.locator(selector).inputValue();

test('a long value is typed whole', async () => {
  await page.setContent(PAGE);
  const value = 'abcdefghi '.repeat(20);
  await type('#empty', value);
  assert.equal(await valueOf('#empty'), value);
});

test('type appends to what a field holds', async (t) => {
  for (const [selector, added] of [
    ['#text', ' and more'],
    ['#email', '.au'],
    ['#number', '99'],
    ['#area', ' line, and more'],
  ]) {
    await t.test(selector, async () => {
      await page.setContent(PAGE);
      const old = await valueOf(selector);
      await type(selector, added);
      assert.equal(await valueOf(selector), old + added);
    });
  }
});

test('a second type step on a field continues where the first ended', async () => {
  await page.setContent(PAGE);
  const first = 'The quick brown fox jumps over the lazy dog, ';
  const second = 'and then does it again.';
  for (const selector of ['#empty', '#area']) {
    const old = await valueOf(selector);
    await type(selector, first);
    await type(selector, second);
    assert.equal(await valueOf(selector), old + first + second);
  }
});

test('type appends to a contenteditable element', async () => {
  await page.setContent(PAGE);
  await type('#rich', ', and more');
  assert.deepEqual(await page.locator('#rich p').allTextContents(), ['first paragraph', 'second paragraph, and more']);
});

test('email and number get the caret at the end without a key press', async () => {
  await page.setContent(PAGE);
  await page.evaluate(() => {
    window.keys = [];
    document.addEventListener('keydown', (event) => {
      window.keys.push(event.key);
      if (event.key === 'ArrowRight') event.preventDefault();
    });
  });
  for (const [selector, added] of [['#email', '.au'], ['#number', '99']]) {
    const old = await valueOf(selector);
    await type(selector, added);
    assert.equal(await valueOf(selector), old + added, selector);
  }
  assert.ok(!(await page.evaluate(() => window.keys)).includes('ArrowRight'));
});

// the recipe that references/step-file.md gives for replacing a value
test('select all and Backspace, then type, replaces a value', async () => {
  await page.setContent(PAGE);
  for (const selector of ['#text', '#area']) {
    await run({ action: 'click', target: selector });
    await run({ action: 'press', key: 'ControlOrMeta+A' });
    await run({ action: 'press', key: 'Backspace' });
    await type(selector, 'new value');
    assert.equal(await valueOf(selector), 'new value');
  }
});
