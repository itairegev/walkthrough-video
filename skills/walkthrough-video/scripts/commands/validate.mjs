import { fail } from '../lib/errors.mjs';
import { loadStepFile } from '../lib/stepfile.mjs';

export const options = { usage: 'Usage: cli.mjs validate <stepfile>' };

export default async function validate([file]) {
  if (!file) {
    fail('USAGE', 'No step file given', { hint: options.usage });
  }
  const stepFile = await loadStepFile(file);
  return {
    name: stepFile.name,
    sections: stepFile.sections.length,
    steps: stepFile.steps.length,
    hash: stepFile.hash,
  };
}
