#!/usr/bin/env node
// Usage: cli.mjs <command> [args] [--flag value]
// Each command is commands/<name>.mjs, which also exports the options it takes. The last stdout line is always one JSON result.
import { readdirSync } from 'node:fs';
import { fail, WalkthroughError } from './lib/errors.mjs';

/**
 * A command's options: { usage, flags: { name: 'switch' | 'value' }, args: the most it takes }.
 * Anything else is refused: a mistyped flag must not pass for one that was not given.
 */
function parse(argv, { usage, flags = {}, args: most = 1 }) {
  const refuse = (message) => fail('USAGE', message, { hint: usage });
  const args = [];
  const given = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) {
      args.push(argv[i]);
      continue;
    }
    const [key, inline] = argv[i].slice(2).split(/=(.*)/s);
    if (!Object.hasOwn(flags, key)) refuse(`Unknown flag "--${key}"`);
    if (flags[key] === 'switch') {
      if (inline !== undefined) refuse(`--${key} takes no value`);
      given[key] = true;
      continue;
    }
    let value = inline;
    if (value === undefined && i + 1 < argv.length && !argv[i + 1].startsWith('--')) value = argv[++i];
    if (value === undefined) refuse(`--${key} needs a value`);
    given[key] = value;
  }
  if (args.length > most) refuse(`Unexpected argument "${args[most]}"`);
  return { args, flags: given };
}

function toError(error) {
  if (error instanceof WalkthroughError) return error;
  if (error.code === 'ERR_MODULE_NOT_FOUND') {
    return new WalkthroughError('DEPENDENCY_MISSING', error.message, {
      hint: 'Run "npm install" in the scripts folder of this skill.',
    });
  }
  process.stderr.write(`${error.stack}\n`);
  return new WalkthroughError('INTERNAL_ERROR', error.message, { hint: error.hint });
}

const [command, ...rest] = process.argv.slice(2);
let result;
try {
  const commands = readdirSync(new URL('./commands/', import.meta.url))
    .filter((file) => file.endsWith('.mjs'))
    .map((file) => file.slice(0, -4));
  if (!commands.includes(command)) {
    fail('USAGE', command ? `Unknown command "${command}"` : 'No command given', {
      hint: `Commands: ${commands.join(', ')}`,
    });
  }
  const { default: run, options } = await import(`./commands/${command}.mjs`);
  const { args, flags } = parse(rest, options);
  result = { ok: true, command, ...(await run(args, flags)) };
} catch (thrown) {
  const { code, message, stepId, hint, details } = toError(thrown);
  result = { ok: false, error: { code, message, stepId, hint, details } };
  process.exitCode = 1;
}
process.stdout.write(`${JSON.stringify(result)}\n`);
