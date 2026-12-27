// Arguments: a command refuses what it does not know, and a flag may come before the step file.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { runCli, tmpProject } from './helpers.mjs';

const stepFileIn = (dir) => path.join(dir, 'walkthroughs', 'create-invoice.json');

async function refused(args, message) {
  const { code, json } = await runCli(args);
  assert.equal(code, 1, args.join(' '));
  assert.equal(json.error.code, 'USAGE', `${args.join(' ')}: ${JSON.stringify(json)}`);
  assert.match(json.error.message, message, args.join(' '));
  assert.match(json.error.hint, /^Usage: cli\.mjs /, args.join(' '));
}

test('unknown and misplaced flags are usage errors', async () => {
  const file = stepFileIn(await tmpProject());
  await refused(['render', file, '--no-gfi'], /Unknown flag "--no-gfi"/);
  await refused(['render', file, '--section'], /Unknown flag "--section"/);
  await refused(['validate', file, '--sections'], /Unknown flag "--sections"/);
  await refused(['rehearse', '--stills', file], /Unknown flag "--stills"/);
  await refused(['record', file, '--no-gif'], /Unknown flag "--no-gif"/);
  await refused(['login', file, '--auth', 'x'], /Unknown flag "--auth"/);
  await refused(['doctor', '--verbose'], /Unknown flag "--verbose"/);
  await refused(['inspect', 'http://localhost', '--toString'], /Unknown flag "--toString"/);
});

test('a flag that takes a value needs one, one that takes none is refused one', async () => {
  const file = stepFileIn(await tmpProject());
  await refused(['render', file, '--theme'], /--theme needs a value/);
  await refused(['render', file, '--from-frame', '--to-frame', '2'], /--from-frame needs a value/);
  await refused(['inspect', 'http://localhost', '--viewport'], /--viewport needs a value/);
  await refused(['render', file, '--sections=yes'], /--sections takes no value/);
  await refused(['render', file, '--sections', 'yes'], /Unexpected argument "yes"/);
  await refused(['validate', file, file], /Unexpected argument/);
  await refused(['doctor', 'now'], /Unexpected argument "now"/);
});

test('a flag may come before the step file', async () => {
  const file = stepFileIn(await tmpProject());
  // not rehearsed: the answer shows that the step file was found
  assert.equal((await runCli(['record', '--stills', file])).json.error.code, 'NOT_REHEARSED');
  assert.equal((await runCli(['render', '--sections', '--no-gif', file])).json.error.code, 'TIMELINE_MISMATCH');
});
