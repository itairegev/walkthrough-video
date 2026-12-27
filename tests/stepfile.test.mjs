import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { loadStepFile } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { runCli, sampleWalkthrough, tmpDir } from './helpers.mjs';

async function stepFileWith(steps, extra = {}) {
  const dir = await tmpDir();
  const file = path.join(dir, 'case.json');
  await writeFile(file, JSON.stringify({
    title: 'Case',
    baseUrl: 'http://localhost:3000',
    sections: [{ title: 'One', steps }],
    ...extra,
  }));
  return file;
}

const open = { id: 'open', action: 'goto', url: '/' };

function invalid(...fragments) {
  return (error) => {
    assert.equal(error.code, 'STEPFILE_INVALID');
    for (const fragment of fragments) assert.match(error.message, new RegExp(fragment));
    return true;
  };
}

test('loads the sample walkthrough', async () => {
  const stepFile = await loadStepFile(sampleWalkthrough);
  assert.equal(stepFile.name, 'create-invoice');
  assert.equal(stepFile.steps.length, 6);
  assert.equal(stepFile.steps[1].index, 2);
  assert.equal(stepFile.steps[1].highlight, true);
  assert.equal(stepFile.steps[0].highlight, false);
  assert.equal(stepFile.steps[1].zoom, 'auto');
  assert.equal(stepFile.steps[1].hold, 0);
  assert.equal(stepFile.steps[5].sectionIndex, 1);
  assert.match(stepFile.hash, /^[0-9a-f]{64}$/);
});

test('applies top-level defaults', async () => {
  const stepFile = await loadStepFile(await stepFileWith([open]));
  assert.deepEqual(stepFile.viewport, { width: 1440, height: 900 });
  assert.deepEqual(stepFile.setup, []);
  assert.equal(stepFile.theme, 'default');
});

test('rejects unknown field', async () => {
  const file = await stepFileWith([open], { colour: 'red' });
  await assert.rejects(loadStepFile(file), invalid('colour'));
});

test('rejects duplicate step ids', async () => {
  const file = await stepFileWith([open, { ...open }]);
  await assert.rejects(loadStepFile(file), invalid('duplicate', 'open'));
});

test('rejects zoom above 2', async () => {
  const file = await stepFileWith([{ ...open, zoom: 3 }]);
  await assert.rejects(loadStepFile(file), invalid('zoom'));
});

test('rejects click without target', async () => {
  const file = await stepFileWith([{ id: 'go', action: 'click' }]);
  await assert.rejects(loadStepFile(file), invalid('target', 'go'));
});

test('rejects a file that is not JSON', async () => {
  const file = await stepFileWith([open]);
  await writeFile(file, '{ nope');
  await assert.rejects(loadStepFile(file), invalid('JSON'));
});

test('validate command prints one JSON line', async () => {
  const { code, json, stdout } = await runCli(['validate', sampleWalkthrough]);
  assert.equal(code, 0);
  assert.equal(json.ok, true);
  assert.equal(json.command, 'validate');
  assert.equal(stdout.trim().split('\n').length, 1);
});

test('validate command reports an invalid file', async () => {
  const { code, json } = await runCli(['validate', await stepFileWith([open], { colour: 'red' })]);
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'STEPFILE_INVALID');
  assert.ok(json.error.hint);
});

test('unknown command is a JSON error line', async () => {
  const { code, json } = await runCli(['frobnicate']);
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'USAGE');
  assert.match(json.error.message, /frobnicate/);
  assert.ok(json.error.hint);
});

test('validate without a step file is a usage error', async () => {
  const { code, json } = await runCli(['validate']);
  assert.equal(code, 1);
  assert.equal(json.error.code, 'USAGE');
});

test('hide is an optional list of selectors', async () => {
  const load = async (change) => {
    const data = JSON.parse(await readFile(sampleWalkthrough, 'utf8'));
    change(data);
    const file = path.join(await tmpDir(), 'video.json');
    await writeFile(file, JSON.stringify(data));
    return loadStepFile(file);
  };
  assert.deepEqual((await load(() => {})).hide, []);
  assert.deepEqual((await load((data) => { data.hide = ['nextjs-portal', '#badge']; })).hide, ['nextjs-portal', '#badge']);
  for (const hide of ['#badge', [''], [1]]) {
    await assert.rejects(load((data) => { data.hide = hide; }), { code: 'STEPFILE_INVALID' }, JSON.stringify(hide));
  }
});

test('a step file name that is no folder name is refused', async () => {
  const dir = await tmpDir();
  const text = await readFile(sampleWalkthrough, 'utf8');
  for (const name of ['.json', '..json', '...json']) {
    const file = path.join(dir, name);
    await writeFile(file, text);
    await assert.rejects(loadStepFile(file), (error) => error.code === 'STEPFILE_INVALID' && /name/.test(error.message), name);
  }
  const dotted = path.join(dir, '....json');
  await writeFile(dotted, text);
  assert.equal((await loadStepFile(dotted)).name, '...');
});

test('an unlabelled step is highlighted only when it says so', async () => {
  const click = (id, extra) => ({ id, action: 'click', target: '#a', ...extra });
  const { steps } = await loadStepFile(await stepFileWith([
    click('bare'), click('labelled', { label: 'A' }), click('commented', { comment: 'A' }), click('asked', { highlight: true }),
  ]));
  assert.deepEqual(steps.map((step) => step.highlight), [false, true, true, true]);
});

test('settle.timeoutMs is a whole number from 0 to 30000, 5000 unless set', async () => {
  const load = async (extra) => loadStepFile(await stepFileWith([open], extra));
  assert.deepEqual((await load({})).settle, { timeoutMs: 5000 });
  assert.deepEqual((await load({ settle: {} })).settle, { timeoutMs: 5000 });
  for (const timeoutMs of [0, 30000]) assert.deepEqual((await load({ settle: { timeoutMs } })).settle, { timeoutMs });
  for (const settle of [{ timeoutMs: -1 }, { timeoutMs: 1.5 }, { timeoutMs: 30001 }, { timeoutMs: '5' }, { quietMs: 1 }, 1500]) {
    await assert.rejects(load({ settle }), { code: 'STEPFILE_INVALID' }, JSON.stringify(settle));
  }
});

test('a mistyped action lists the actions, a step without one asks only for it', async () => {
  const message = async (step) => loadStepFile(await stepFileWith([step])).then(
    () => assert.fail('loaded'),
    (error) => error.message,
  );
  const mistyped = await message({ id: 'a', action: 'clik', target: '#a' });
  assert.match(mistyped, /allowed values: goto, click, type, press, select, hover, scroll, wait, waitFor, show/);
  const missing = await message({ id: 'a', target: '#a' });
  assert.equal(missing, '/sections/0/steps/0 (step "a") must have required property \'action\'');
});
