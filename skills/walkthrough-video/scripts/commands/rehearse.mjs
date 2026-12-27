import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runSetup, runStep } from '../lib/actions.mjs';
import { checkReachable, hideTracker, launch } from '../lib/browser.mjs';
import { fail } from '../lib/errors.mjs';
import { ignoreFolder } from '../lib/gitignore.mjs';
import { loadStepFile, projectDir, walkthroughDir, workDir } from '../lib/stepfile.mjs';

const HINTED_TIMEOUT_MS = 1500;
const NEVER_QUIET = 'Most steps waited the full settle timeout; this app never goes quiet. '
  + `Set "settle": {"timeoutMs": ${HINTED_TIMEOUT_MS}} in the step file.`;

export const options = { usage: 'Usage: cli.mjs rehearse <stepfile>' };

export default async function rehearse([file]) {
  if (!file) {
    fail('USAGE', 'No step file given', { hint: options.usage });
  }
  const stepFile = await loadStepFile(file);
  const dir = workDir(stepFile);
  const report = path.join(dir, 'rehearse.json');
  await ignoreFolder(walkthroughDir(stepFile));
  await mkdir(dir, { recursive: true });
  // an earlier pass must not survive a run that fails
  await rm(report, { force: true });

  await runSetup(stepFile, projectDir(stepFile));
  await checkReachable(stepFile.baseUrl);

  const steps = [];
  const save = (ok, more) => writeFile(report, `${JSON.stringify({ ok, hash: stepFile.hash, steps, ...more }, null, 2)}\n`);
  const { browser, page } = await launch(stepFile, { scale: 1, hide: stepFile.hide });
  const hidden = hideTracker(page, stepFile.hide);
  let settleTimeouts = 0;
  try {
    for (const step of stepFile.steps) {
      const started = Date.now();
      try {
        const { settledInTime } = await runStep(page, step, { settle: stepFile.settle });
        if (!settledInTime) settleTimeouts += 1;
      } catch (error) {
        steps.push({ id: step.id, ok: false, ms: Date.now() - started });
        await save(false);
        throw error;
      }
      steps.push({ id: step.id, ok: true, ms: Date.now() - started });
      await hidden.check();
    }
  } finally {
    await browser.close();
  }
  const hideUnmatched = hidden.unmatched();
  await save(true, { hideUnmatched });
  // no hint to a file that already waits no longer than the hint would have it
  const neverQuiet = stepFile.settle.timeoutMs > HINTED_TIMEOUT_MS
    && settleTimeouts >= 2 && 2 * settleTimeouts >= steps.length;
  return {
    name: stepFile.name,
    hash: stepFile.hash,
    report,
    steps,
    hideUnmatched,
    settleTimeouts,
    ...(neverQuiet && { hint: NEVER_QUIET }),
  };
}
