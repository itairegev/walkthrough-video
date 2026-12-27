import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Ajv from 'ajv';
import { fail } from './errors.mjs';
import { isContinuation } from './schedule.mjs';

export const DEFAULT_SETTLE_MS = 5000;

const schema = JSON.parse(await readFile(new URL('../../schemas/walkthrough.schema.json', import.meta.url), 'utf8'));
const validate = new Ajv({ allErrors: true }).compile(schema);

/** Turns ajv errors into one line that names the offending field and step. */
function describe(errors, data) {
  let stepId;
  const messages = errors
    // "if" only repeats the error its "then" branch already reported
    .filter((error) => error.keyword !== 'if')
    .map((error) => {
      const at = /^\/sections\/(\d+)\/steps\/(\d+)/.exec(error.instancePath);
      const id = at && data.sections[at[1]].steps[at[2]]?.id;
      stepId ??= id || undefined;
      const { additionalProperty: extra, allowedValues } = error.params;
      return [
        error.instancePath || '(top level)',
        id ? `(step "${id}")` : '',
        allowedValues ? `${error.message}: ${allowedValues.join(', ')}` : error.message,
        extra ? `"${extra}"` : '',
      ].filter(Boolean).join(' ');
    });
  return { message: messages.join('; '), stepId };
}

/** The folder that holds the step file's walkthroughs/ folder; setup and auth paths start here. */
export function projectDir(stepFile) {
  let dir = path.dirname(stepFile.path);
  while (dir !== path.dirname(dir)) {
    if (path.basename(dir) === 'walkthroughs') return path.dirname(dir);
    dir = path.dirname(dir);
  }
  return path.dirname(stepFile.path);
}

/** The project's folder for working files and the saved session. */
export function walkthroughDir(stepFile) {
  return path.join(projectDir(stepFile), '.walkthrough');
}

/** Where the working files of one video go: <project>/.walkthrough/<name>/ */
export function workDir(stepFile) {
  return path.join(walkthroughDir(stepFile), stepFile.name);
}

export async function loadStepFile(filePath) {
  const resolved = path.resolve(filePath);
  // names the video and its working folder, so it must be a name that a folder can have
  // not basename(resolved, '.json'), which leaves a file named ".json" its whole name
  const name = path.basename(resolved).replace(/\.json$/, '');
  if (['', '.', '..'].includes(name)) {
    fail('STEPFILE_INVALID', `The step file's name before ".json" cannot be "${name}": ${resolved}`, {
      hint: 'Rename the step file, for example to create-invoice.json.',
    });
  }
  let bytes;
  let data;
  try {
    bytes = await readFile(resolved);
  } catch (error) {
    fail('STEPFILE_INVALID', `Cannot read step file ${resolved}: ${error.message}`, {
      hint: 'Check the path to the step file.',
    });
  }
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    fail('STEPFILE_INVALID', `${resolved} is not valid JSON: ${error.message}`);
  }
  if (!validate(data)) {
    const { message, stepId } = describe(validate.errors, data);
    fail('STEPFILE_INVALID', message, { stepId });
  }

  const steps = [];
  const seen = new Set();
  const sections = data.sections.map((section, sectionIndex) => ({
    title: section.title,
    steps: section.steps.map((raw) => {
      if (seen.has(raw.id)) fail('STEPFILE_INVALID', `duplicate step id "${raw.id}"`, { stepId: raw.id });
      seen.add(raw.id);
      const step = {
        // a step with nothing to read points at nothing, unless it says so
        highlight: raw.target !== undefined && !isContinuation(raw),
        zoom: 'auto',
        hold: 0,
        ...raw,
        index: steps.length + 1,
        sectionIndex,
      };
      steps.push(step);
      return step;
    }),
  }));

  return {
    name,
    path: resolved,
    hash: createHash('sha256').update(bytes).digest('hex'),
    title: data.title,
    baseUrl: data.baseUrl,
    viewport: data.viewport ?? { width: 1440, height: 900 },
    ...(data.auth && { auth: data.auth }),
    setup: data.setup ?? [],
    hide: data.hide ?? [],
    settle: { timeoutMs: DEFAULT_SETTLE_MS, ...data.settle },
    theme: data.theme ?? 'default',
    sections,
    steps,
  };
}
