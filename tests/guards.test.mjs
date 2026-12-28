// What a run must not do: film signed out, hang, or end without its JSON line.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSetup } from '../skills/walkthrough-video/scripts/lib/actions.mjs';
import { launch } from '../skills/walkthrough-video/scripts/lib/browser.mjs';
import { WalkthroughError } from '../skills/walkthrough-video/scripts/lib/errors.mjs';
import { ffmpegOk } from '../skills/walkthrough-video/scripts/lib/ffmpeg.mjs';
import { loadStepFile } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { runCli, tmpDir } from './helpers.mjs';

const cli = fileURLToPath(new URL('../skills/walkthrough-video/scripts/cli.mjs', import.meta.url));

// a button for whoever has the saved session, and a click that hangs the page a little later
const PAGES = {
  '/': '<p>up</p><script>if (document.cookie.includes("sid=1") && localStorage.getItem("token")) '
    + 'document.body.append(Object.assign(document.createElement("button"), { textContent: "Account" }))</script>',
  '/hang': '<button onclick="setTimeout(() => { for (;;); }, 600)">Go</button>',
  '/hung': '<button>Go</button><script>addEventListener("load", () => setTimeout(() => { for (;;); }, 200))</script>',
};

let server;
let url;
before(async () => {
  server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[request.url] ?? '');
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const open = (page = '/') => ({ id: 'open', action: 'goto', url: page });

/** A step file in a project of its own. */
async function project(steps, extra = {}) {
  const dir = await tmpDir();
  const file = path.join(dir, 'walkthroughs', 'video.json');
  await mkdir(path.dirname(file));
  await writeFile(file, JSON.stringify({
    title: 'Case', baseUrl: url, settle: { timeoutMs: 1000 }, sections: [{ title: 'One', steps }], ...extra,
  }));
  return { dir, file, work: path.join(dir, '.walkthrough', 'video'), session: path.join(dir, '.walkthrough', 'auth.json') };
}

const AUTH = { auth: { storageState: '.walkthrough/auth.json' } };
const passes = async (args) => {
  const { json } = await runCli(args);
  assert.equal(json.ok, true, JSON.stringify(json));
  return json;
};

test('a declared session that is missing stops the run, and login is exempt', async () => {
  const { file, session } = await project([open()], AUTH);
  const { code, json } = await runCli(['rehearse', file]);
  assert.equal(code, 1);
  assert.equal(json.error.code, 'USAGE', JSON.stringify(json));
  assert.ok(json.error.message.includes(session), json.error.message);
  assert.match(json.error.hint, /login/);

  // what login asks for, since it runs before the file exists
  const { browser } = await launch(await loadStepFile(file), { scale: 1, session: 'optional' });
  await browser.close();
});

test('a saved session reaches the page in rehearse', async () => {
  const { file, session } = await project(
    [open(), { id: 'account', action: 'show', target: "role=button[name='Account']" }],
    AUTH,
  );
  await mkdir(path.dirname(session));
  await writeFile(session, JSON.stringify({
    cookies: [{ name: 'sid', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
    origins: [{ origin: url, localStorage: [{ name: 'token', value: 'x' }] }],
  }));
  await passes(['rehearse', file]);
});

test('a corrupt session file is named, and none of it is quoted', async () => {
  const { file, session } = await project([open()], AUTH);
  await mkdir(path.dirname(session));
  for (const text of ['SECRETTOKEN not json', '{"cookies":"SECRETTOKEN"}', '{"cookies":[{"name":"a","value":"SECRETTOKEN"}]}', 'null']) {
    await writeFile(session, text);
    const { json, stdout, stderr } = await runCli(['rehearse', file]);
    assert.equal(json.error?.code, 'USAGE', `${text}: ${JSON.stringify(json)}`);
    assert.ok(json.error.message.includes(session), json.error.message);
    assert.doesNotMatch(stdout + stderr, /SECRET/, text);
  }
  // login must be able to replace it
  const { browser } = await launch(await loadStepFile(file), { scale: 1, session: 'optional' });
  await browser.close();
});

test('a setup command that leaves a process behind does not hold the run', async () => {
  const { dir, file } = await project([open()], { setup: ['echo seeded > seeded.txt; sleep 60 & echo $! > pid'] });
  try {
    const started = Date.now();
    const { json } = await runCli(['rehearse', file], { timeout: 45_000 });
    assert.equal(json.ok, true, JSON.stringify(json));
    assert.ok(Date.now() - started < 45_000);
    assert.equal(await readFile(path.join(dir, 'seeded.txt'), 'utf8'), 'seeded\n');
  } finally {
    const pid = Number(await readFile(path.join(dir, 'pid'), 'utf8').catch(() => ''));
    if (pid) process.kill(pid);
  }
});

test('a setup command that does not finish fails at its time limit', async () => {
  const dir = await tmpDir();
  const started = Date.now();
  await assert.rejects(
    runSetup({ setup: ['echo waiting; sleep 60; echo done'] }, dir, { timeoutMs: 1000 }),
    (error) => error.code === 'SETUP_FAILED' && /did not finish within 1 s/.test(error.message)
      && error.details.output === 'waiting',
  );
  assert.ok(Date.now() - started < 30_000);
});

/** Rehearses on a page that stops answering; the command must end by itself. */
async function hung(steps) {
  const { file } = await project(steps);
  const { json } = await runCli(['rehearse', file], { timeout: 90_000 });
  return json;
}
const hang = [open('/hang'), { id: 'go', action: 'click', target: 'role=button' }, { id: 'pause', action: 'wait', ms: 1000 }];

test('a page that stops answering ends the step with STEP_TIMEOUT', { timeout: 120_000 }, async () => {
  const json = await hung([...hang, { id: 'key', action: 'press', key: 'Tab' }]);
  assert.equal(json.error?.code, 'STEP_TIMEOUT', JSON.stringify(json));
  assert.equal(json.error.stepId, 'key');
});

test('a target on a page that stops answering is reported, not waited for', { timeout: 120_000 }, async () => {
  const json = await hung([...hang, { id: 'look', action: 'show', target: 'role=button' }]);
  assert.equal(json.error?.code, 'TARGET_NOT_FOUND', JSON.stringify(json));
  assert.equal(json.error.stepId, 'look');
});

test('inspect of a page that stops answering ends with STEP_TIMEOUT', { timeout: 120_000 }, async () => {
  const { json } = await runCli(['inspect', `${url}/hung`], { timeout: 90_000 });
  assert.equal(json.error?.code, 'STEP_TIMEOUT', JSON.stringify(json));
});

test('ffmpeg that dies while filming stops the filming at once', async () => {
  const bin = await tmpDir();
  await symlink(process.execPath, path.join(bin, 'node'));
  await writeFile(path.join(bin, 'ffmpeg'), '#!/bin/sh\nsleep 1\necho "No space left on device" >&2\nexit 1\n');
  await chmod(path.join(bin, 'ffmpeg'), 0o755);
  const wait = (id) => ({ id, action: 'wait', ms: 1500 });
  // the last step fails, so an answer about ffmpeg means it was never reached
  const { file, work } = await project([open(), wait('a'), wait('b'), { id: 'gone', action: 'show', target: '#no-such' }]);
  await mkdir(work, { recursive: true });
  const { hash } = await loadStepFile(file);
  await writeFile(path.join(work, 'rehearse.json'), JSON.stringify({ ok: true, hash }));
  const { json } = await runCli(['record', file], { env: { ...process.env, PATH: `${bin}:/bin:/usr/bin` } });
  assert.match(json.error?.message ?? '', /ffmpeg failed \(1\): No space left/, JSON.stringify(json));
  assert.match(json.error.hint, /disk space/);
  assert.equal(existsSync(path.join(work, 'timeline.json')), false);
});

test('Ctrl-C during record prints the JSON line and removes the partial footage', { timeout: 120_000 }, async () => {
  const { file, work } = await project([open(), { id: 'long', action: 'wait', ms: 8000 }]);
  await passes(['rehearse', file]);
  const raw = path.join(work, 'raw.mp4');
  // a group of its own, to signal as a terminal does: the command and its ffmpeg together
  const child = spawn(process.execPath, [cli, 'record', file], { detached: true });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.resume();
  const closed = new Promise((resolve) => { child.on('close', (code, signal) => resolve(code ?? signal)); });
  const deadline = Date.now() + 60_000;
  while (!existsSync(raw) && Date.now() < deadline) await new Promise((done) => { setTimeout(done, 100); });
  assert.ok(existsSync(raw), 'filming did not start');
  process.kill(-child.pid, 'SIGINT');
  assert.equal(await closed, 1);
  const json = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(json.ok, false);
  assert.equal(json.error.code, 'USAGE', stdout);
  assert.match(json.error.message, /SIGINT/);
  assert.equal(existsSync(raw), false);
  assert.equal(existsSync(path.join(work, 'timeline.json')), false);
});

test('Ctrl-C during a setup command of rehearse prints the JSON line', { timeout: 60_000 }, async () => {
  const { dir, file } = await project([open()], { setup: ['touch started && sleep 30'] });
  const child = spawn(process.execPath, [cli, 'rehearse', file], { detached: true });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.resume();
  const closed = new Promise((resolve) => { child.on('close', (code, signal) => resolve(code ?? signal)); });
  const deadline = Date.now() + 30_000;
  while (!existsSync(path.join(dir, 'started')) && Date.now() < deadline) await new Promise((done) => { setTimeout(done, 100); });
  assert.ok(existsSync(path.join(dir, 'started')), 'setup did not start');
  const sent = Date.now();
  process.kill(child.pid, 'SIGINT');
  assert.equal(await closed, 1);
  assert.ok(Date.now() - sent < 10_000, 'the setup command was waited for');
  const json = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(json.error.code, 'USAGE', stdout);
  assert.match(json.error.message, /SIGINT during the setup command/);
});

test('record with a missing session keeps the earlier filming', async () => {
  const { file, work } = await project([open()]);
  await passes(['rehearse', file]);
  await passes(['record', file, '--stills']);
  const timeline = path.join(work, 'timeline.json');
  assert.ok(existsSync(timeline));
  // the same steps, now behind a session that nobody saved, with a rehearsal that still counts
  const data = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...data, ...AUTH }));
  const { hash } = await loadStepFile(file);
  await writeFile(path.join(work, 'rehearse.json'), JSON.stringify({ ok: true, hash }));
  const { json } = await runCli(['record', file, '--stills']);
  assert.equal(json.error?.code, 'USAGE', JSON.stringify(json));
  assert.match(json.error.message, /No session file/);
  assert.ok(existsSync(timeline), 'the earlier timeline was removed');
});

test('a failure that is not a bug is not called one', async () => {
  assert.doesNotMatch(new WalkthroughError('INTERNAL_ERROR', 'x').hint, /bug/);
  const dir = await tmpDir();
  await assert.rejects(
    ffmpegOk(['-i', path.join(dir, 'missing.mp4'), '-f', 'null', '-']),
    (error) => /disk space/.test(error.hint),
  );
});
