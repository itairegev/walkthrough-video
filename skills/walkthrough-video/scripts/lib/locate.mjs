import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { sessionOf } from './browser.mjs';
import { fail } from './errors.mjs';
import { within } from './within.mjs';

const DESCRIBE_TIMEOUT_MS = 5000;

/** Step-file target to Playwright locator. Playwright has no "label=" engine of its own. */
export function toLocator(page, target) {
  return target.startsWith('label=')
    ? page.getByLabel(target.slice('label='.length), { exact: true })
    : page.locator(target);
}

/** Saves fail-<stepId>.png in the working folder; undefined when that is not possible. */
export async function failureShot(page, step) {
  const dir = sessionOf(page)?.workDir;
  if (!dir) return undefined;
  const file = path.join(dir, `fail-${step.id}.png`);
  try {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: file, timeout: 5000 });
    return file;
  } catch {
    // the screenshot is extra help: never let it replace the real error
    return undefined;
  }
}

async function describe(locator) {
  const found = (await locator.all()).slice(0, 5);
  return Promise.all(found.map(async (match) => ({
    text: await match.evaluate((el) => (el.innerText || el.getAttribute('aria-label') || el.value || '')
      .trim().slice(0, 80)),
    box: await match.boundingBox(),
  })));
}

function cursorFor(el) {
  const { cursor } = getComputedStyle(el);
  if (cursor === 'pointer') return 'pointer';
  if (cursor === 'text' || el.tagName === 'TEXTAREA') return 'text';
  if (el.tagName === 'INPUT') {
    const plain = ['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'range', 'color', 'file'];
    return plain.includes(el.type) ? 'arrow' : 'text';
  }
  return cursor === 'auto' && el.closest('a[href]') ? 'pointer' : 'arrow';
}

export async function resolveTarget(page, step, { timeoutMs = 5000 } = {}) {
  const all = toLocator(page, step.target);
  const visible = all.filter({ visible: true });
  const reject = async (code, message, matches) => fail(code, message, {
    stepId: step.id,
    details: {
      // a page that has stopped answering must not turn this report into a hang
      candidates: await within(describe(matches), DESCRIBE_TIMEOUT_MS, 'no answer').catch(() => []),
      screenshot: await failureShot(page, step),
    },
  });

  try {
    await visible.first().waitFor({ state: 'visible', timeout: timeoutMs });
  } catch (error) {
    if (error.name !== 'TimeoutError') {
      fail('TARGET_NOT_FOUND', `Bad target "${step.target}": ${error.message.split('\n')[0]}`, { stepId: step.id });
    }
    await reject('TARGET_NOT_FOUND', `No visible element matches "${step.target}"`, all);
  }
  await visible.first().scrollIntoViewIfNeeded({ timeout: timeoutMs });
  const count = await visible.count();
  if (count > 1) {
    await reject('TARGET_AMBIGUOUS', `${count} visible elements match "${step.target}"`, visible);
  }
  const box = count === 1 ? await visible.boundingBox() : null;
  if (!box) await reject('TARGET_NOT_FOUND', `"${step.target}" disappeared from the page`, all);
  return { locator: visible, box, cursor: await visible.evaluate(cursorFor) };
}
