// Checks what the skill needs on this machine. Playwright is imported lazily so that
// doctor still runs, and says what to do, when it is not installed.
import { fail } from '../lib/errors.mjs';
import { hasFfmpeg, hasFfprobe } from '../lib/ffmpeg.mjs';

const MIN_NODE = 20;
const SCRIPTS = "the skill's scripts/ folder";

const ffmpegFix = process.platform === 'darwin' ? 'brew install ffmpeg' : 'sudo apt install ffmpeg';
const fontFix = process.platform === 'darwin'
  ? 'Install a font package that covers Latin and Hebrew (macOS ships them: restore them in Font Book).'
  : 'Install a font package: sudo apt install fonts-noto-core';

/** Runs in the page: the scripts whose text is only as wide as missing-glyph boxes. */
function scriptsWithoutFont() {
  const context = document.createElement('canvas').getContext('2d');
  context.font = '32px sans-serif';
  const width = (text) => context.measureText(text).width;
  return Object.entries({ Latin: 'Hamburgefonts', Hebrew: 'שלוםעולם' })
    .filter(([, text]) => width(text) === width('\uFFFF'.repeat([...text].length)))
    .map(([script]) => script);
}

async function fontsPresent(browser) {
  const page = await browser.newPage();
  return (await page.evaluate(scriptsWithoutFont)).length === 0;
}

export const options = { usage: 'Usage: cli.mjs doctor', args: 0 };

export default async function doctor() {
  const checks = [];
  const add = (name, ok, fix) => checks.push({ name, ok, fix: ok ? null : fix });

  add('node', Number(process.versions.node.split('.')[0]) >= MIN_NODE, `Install Node ${MIN_NODE} or newer.`);

  const playwright = await import('playwright').catch(() => undefined);
  add('playwright', !!playwright, `Run "npm install" in ${SCRIPTS}.`);

  // launch and font failures are findings to report, not errors of doctor itself
  const browser = await playwright?.chromium.launch().catch(() => undefined);
  add('chromium-launch', !!browser, `Run "npx playwright install chromium" in ${SCRIPTS}.`);

  add('ffmpeg', await hasFfmpeg(), ffmpegFix);
  add('ffprobe', await hasFfprobe(), ffmpegFix);

  if (browser) {
    try {
      add('fonts', await fontsPresent(browser), fontFix);
    } finally {
      await browser.close();
    }
  } else {
    add('fonts', false, 'Not checked: fix chromium-launch first, then run doctor again.');
  }

  const failed = checks.filter((check) => !check.ok).map((check) => check.name);
  if (failed.length) {
    fail('DEPENDENCY_MISSING', `Failed checks: ${failed.join(', ')}`, {
      hint: 'Apply the fix of each failed check in details.checks, then run doctor again.',
      details: { checks },
    });
  }
  return { checks };
}
