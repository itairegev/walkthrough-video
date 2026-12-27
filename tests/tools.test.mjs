import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import { saveOriginState, sessionFileFor } from '../skills/walkthrough-video/scripts/commands/login.mjs';
import { launch } from '../skills/walkthrough-video/scripts/lib/browser.mjs';
import { ffmpeg, hasFfmpeg, probe } from '../skills/walkthrough-video/scripts/lib/ffmpeg.mjs';
import { resolveTarget } from '../skills/walkthrough-video/scripts/lib/locate.mjs';
import { loadStepFile } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { runCli, startSampleApp, tmpProject, tmpDir } from './helpers.mjs';

const CHECKS = ['node', 'playwright', 'chromium-launch', 'ffmpeg', 'ffprobe', 'fonts'];

let app;
before(async () => { app = await startSampleApp(); });
after(() => app.close());

const tmp = tmpDir;

async function sampleStepFile() {
  const dir = await tmpProject(app.url);
  return loadStepFile(path.join(dir, 'walkthroughs', 'create-invoice.json'));
}

test('doctor passes here', async () => {
  const { code, json } = await runCli(['doctor']);
  assert.equal(code, 0, JSON.stringify(json));
  assert.deepEqual(json.checks.map((check) => check.name), CHECKS);
  assert.deepEqual(json.checks.filter((check) => !check.ok), []);
});

test('doctor reports missing ffmpeg', async () => {
  // a PATH with node and nothing else
  const bin = await tmp();
  await symlink(process.execPath, path.join(bin, 'node'));
  const { code, json } = await runCli(['doctor'], { env: { ...process.env, PATH: bin } });
  assert.equal(code, 1);
  assert.equal(json.error.code, 'DEPENDENCY_MISSING', JSON.stringify(json));
  const { checks } = json.error.details;
  assert.deepEqual(checks.map((check) => check.name), CHECKS);
  const failed = checks.filter((check) => !check.ok);
  assert.deepEqual(failed.map((check) => check.name), ['ffmpeg', 'ffprobe']);
  const fix = process.platform === 'darwin' ? /brew install ffmpeg/ : /apt install ffmpeg/;
  for (const check of failed) assert.match(check.fix, fix);
});

test('ffmpeg encodes piped frames and probe reads them back', async () => {
  assert.equal(await hasFfmpeg(), true);
  const out = path.join(await tmp(), 'out.mp4');
  async function* frames() {
    for (let i = 0; i < 15; i += 1) yield Buffer.alloc(64 * 48 * 3, i * 10);
  }
  const result = await ffmpeg(
    ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '64x48', '-framerate', '30', '-i', 'pipe:0', '-pix_fmt', 'yuv420p', out],
    { stdin: frames() },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await probe(out), { width: 64, height: 48, pixFmt: 'yuv420p', fps: 30, duration: 0.5, frames: 15 });
});

test('ffmpeg reports a failed run and passes on a frame source error', async () => {
  const { code, stderr } = await ffmpeg(['-i', path.join(await tmp(), 'missing.mp4'), '-f', 'null', '-'], {
    stdin: Buffer.alloc(8 * 1024 * 1024),
  });
  assert.notEqual(code, 0);
  assert.match(stderr, /missing\.mp4/);

  async function* broken() {
    yield Buffer.alloc(64 * 48 * 3);
    throw new Error('screenshot failed');
  }
  await assert.rejects(
    ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '64x48', '-i', 'pipe:0', '-f', 'null', '-'], { stdin: broken() }),
    /screenshot failed/,
  );
});

test('ffmpeg rejects a frame stream that is destroyed part-way', async () => {
  const out = path.join(await tmp(), 'out.mp4');
  const source = new Readable({ read() {} });
  for (let i = 0; i < 3; i += 1) source.push(Buffer.alloc(64 * 48 * 3));
  setTimeout(() => source.destroy(), 200);
  await assert.rejects(
    ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '64x48', '-i', 'pipe:0', out], { stdin: source }),
    { code: 'ERR_STREAM_PREMATURE_CLOSE' },
  );
});

test('ffmpeg that stops reading early still succeeds', async () => {
  async function* endless() {
    for (;;) yield Buffer.alloc(64 * 48 * 3);
  }
  const { code, stderr } = await ffmpeg(
    ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '64x48', '-i', 'pipe:0', '-frames:v', '3', '-f', 'null', '-'],
    { stdin: endless() },
  );
  assert.equal(code, 0, stderr);
});

test('inspect lists the sample app', async () => {
  const { code, json } = await runCli(['inspect', app.url]);
  assert.equal(code, 0, JSON.stringify(json));
  const button = json.controls.find((control) => control.role === 'button' && control.name === 'New invoice');
  assert.equal(button?.locator, "role=button[name='New invoice']", JSON.stringify(json.controls));
  assert.ok(button.box.width > 0 && button.box.height > 0);

  const { browser, page } = await launch(await sampleStepFile(), { scale: 1 });
  try {
    await page.goto(app.url);
    await resolveTarget(page, { id: 'new', target: button.locator });
  } finally {
    await browser.close();
  }
});

test('inspect locators all resolve: labels, quotes, unnamed, hidden', async () => {
  const html = `<!doctype html><meta charset="utf-8">
    <label for="c">Customer</label><input id="c">
    <label>Qty <input type="number"></label>
    <label for="p">Password</label><input id="p" type="password">
    <input placeholder="Search here">
    <div><button></button></div>
    <button aria-label="Say 'hi': \\o/">x</button>
    <a href="/y">Docs</a>
    <div role="tablist"><div role="tab">Billing</div></div>
    <button style="display:none">Hidden</button>
    <button style="visibility:hidden">Invisible</button>`;
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(html);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    const { code, json } = await runCli(['inspect', url, '--viewport', '800x600']);
    assert.equal(code, 0, JSON.stringify(json));
    assert.equal(json.url, url);
    const listed = json.controls.map(({ role, name, locator }) => [role, name, locator]);
    const unnamed = listed.find(([role, name]) => role === 'button' && name === '');
    assert.ok(unnamed, JSON.stringify(listed));
    assert.ok(!unnamed[2].startsWith('role='), unnamed[2]);
    assert.deepEqual(listed.filter((entry) => entry !== unnamed), [
      ['textbox', 'Customer', 'label=Customer'],
      ['spinbutton', 'Qty', 'label=Qty'],
      ['textbox', 'Password', 'label=Password'],
      ['textbox', 'Search here', "role=textbox[name='Search here']"],
      ['button', "Say 'hi': \\o/", "role=button[name='Say \\'hi\\': \\\\o/']"],
      ['link', 'Docs', "role=link[name='Docs']"],
      ['tab', 'Billing', "role=tab[name='Billing']"],
    ]);

    const { browser, page } = await launch(await sampleStepFile(), { scale: 1 });
    try {
      await page.goto(url);
      for (const { locator } of json.controls) await resolveTarget(page, { id: 'x', target: locator });
    } finally {
      await browser.close();
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

/** Serves one HTML page for the length of fn. */
async function withPage(html, fn) {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(html);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  try {
    await fn(`http://127.0.0.1:${server.address().port}/`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** Inspects url, then resolves every returned locator and returns the id or text it lands on. */
async function inspectAndResolve(url) {
  const { code, json } = await runCli(['inspect', url]);
  assert.equal(code, 0, JSON.stringify(json));
  const { browser, page } = await launch(await sampleStepFile(), { scale: 1 });
  try {
    await page.goto(url);
    const controls = [];
    for (const control of json.controls) {
      const { locator, box } = await resolveTarget(page, { id: 'x', target: control.locator });
      assert.deepEqual(box, control.box, `${control.locator} lands on another element`);
      controls.push({ ...control, id: await locator.getAttribute('id') });
    }
    return controls;
  } finally {
    await browser.close();
  }
}

test('inspect tells two Delete buttons apart', async () => {
  const controls = await inspectAndResolve(`${app.url}/danger.html`);
  const deletes = controls.filter((control) => control.name === 'Delete');
  assert.equal(deletes.length, 2);
  assert.notEqual(deletes[0].locator, deletes[1].locator);
});

test('a label= locator does not catch a longer label', async () => {
  const html = `<!doctype html>
    <label for="amount">Amount</label><input id="amount">
    <label for="tax">Tax amount</label><input id="tax">`;
  await withPage(html, async (url) => {
    const controls = await inspectAndResolve(url);
    assert.deepEqual(controls.map(({ name, locator, id }) => [name, locator, id]), [
      ['Amount', 'label=Amount', 'amount'],
      ['Tax amount', 'label=Tax amount', 'tax'],
    ]);
  });
});

test('inspect stays unique where no CSS path is: two shadow roots', async () => {
  const html = `<!doctype html><div></div><div></div><script>
    for (const host of document.querySelectorAll('div')) {
      host.attachShadow({ mode: 'open' }).innerHTML = '<button>Delete</button>';
    }
  </script>`;
  await withPage(html, async (url) => {
    const controls = await inspectAndResolve(url);
    assert.equal(controls.length, 2);
    assert.notEqual(controls[0].locator, controls[1].locator);
  });
});

test('inspect rejects bad arguments', async () => {
  for (const args of [[], ['not a url'], [app.url, '--viewport', 'big'], [app.url, '--auth', '/no/such.json']]) {
    const { code, json } = await runCli(['inspect', ...args]);
    assert.equal(code, 1);
    assert.equal(json.error.code, 'USAGE', `${args}: ${JSON.stringify(json)}`);
  }
});

test('saveOriginState filters and protects', async () => {
  const dir = await tmp();
  await writeFile(path.join(dir, '.gitignore'), 'node_modules');
  const out = path.join(dir, '.walkthrough', 'auth.json');
  await mkdir(path.dirname(out));
  // an older, readable file must end up owner-only too
  await writeFile(out, '{}', { mode: 0o644 });

  const { browser, context, page } = await launch(await sampleStepFile(), { scale: 1 });
  try {
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<p>ok</p>' }));
    for (const origin of ['http://app.example.com', 'http://other.test']) {
      await page.goto(origin);
      await page.evaluate(() => localStorage.setItem('token', 'x'));
    }
    const cookie = (domain) => ({ name: 'sid', value: 'secret', domain, path: '/' });
    await context.addCookies([
      'app.example.com', '.example.com', 'other.test', 'sub.app.example.com', 'ple.com',
    ].map(cookie));

    const counts = await saveOriginState(context, 'http://app.example.com', out);
    await saveOriginState(context, 'http://app.example.com', out);

    assert.deepEqual(counts, { cookies: 2, origins: 1 });
    const state = JSON.parse(await readFile(out, 'utf8'));
    assert.deepEqual(state.cookies.map((c) => c.domain).sort(), ['.example.com', 'app.example.com']);
    assert.deepEqual(state.origins.map((o) => o.origin), ['http://app.example.com']);
    assert.equal((await stat(out)).mode & 0o777, 0o600);
    // the project's own file is not the skill's to change
    assert.equal(await readFile(path.join(dir, '.gitignore'), 'utf8'), 'node_modules');
    // outside a repository too
    assert.equal(await readFile(path.join(dir, '.walkthrough', '.gitignore'), 'utf8'), '*\n');

    // in a repository, git ignores the session without a line in the project's own file
    const repo = await tmp();
    execFileSync('git', ['init', '-q', repo]);
    const session = path.join(repo, '.walkthrough', 'auth.json');
    await saveOriginState(context, 'http://app.example.com', session);
    for (const project of ['node_modules\n', undefined]) {
      if (project) await writeFile(path.join(repo, '.gitignore'), project);
      else await rm(path.join(repo, '.gitignore'), { force: true });
      execFileSync('git', ['-C', repo, 'check-ignore', '--quiet', '.walkthrough/auth.json']);
    }

    // what saving a session does to the folder's own file, whatever it held
    for (const held of ['*\n!auth.json\n', ' *\n']) {
      await writeFile(path.join(repo, '.walkthrough', '.gitignore'), held);
      await saveOriginState(context, 'http://app.example.com', session);
      assert.equal(await readFile(path.join(repo, '.walkthrough', '.gitignore'), 'utf8'), '*\n', JSON.stringify(held));
      execFileSync('git', ['-C', repo, 'check-ignore', '-q', '.walkthrough/auth.json']);
    }

    const outside = path.join(dir, 'auth.json');
    await assert.rejects(saveOriginState(context, 'http://app.example.com', outside), { code: 'USAGE' });
    await assert.rejects(stat(outside), { code: 'ENOENT' });
  } finally {
    await browser.close();
  }
});

test('login needs a step file that will load the session it saves', async () => {
  const stepFile = await sampleStepFile();
  assert.throws(() => sessionFileFor(stepFile), (error) => {
    assert.equal(error.code, 'USAGE');
    assert.ok(error.message.includes('"auth": { "storageState": ".walkthrough/auth.json" }'), error.message);
    return true;
  });
  const project = path.dirname(path.dirname(stepFile.path));
  assert.equal(
    sessionFileFor({ ...stepFile, auth: { storageState: '.walkthrough/auth.json' } }),
    path.join(project, '.walkthrough', 'auth.json'),
  );
  assert.throws(() => sessionFileFor({ ...stepFile, auth: { storageState: 'e2e/auth.json' } }), { code: 'USAGE' });
});

test('login without a terminal is a usage error', async () => {
  const { code, json } = await runCli(['login', 'walkthroughs/any.json']);
  assert.equal(code, 1);
  assert.equal(json.error.code, 'USAGE', JSON.stringify(json));
  assert.match(json.error.message, /terminal/);
});

test('range, colour and file inputs keep the arrow', async () => {
  const html = '<!doctype html><input id="range" type="range"><input id="color" type="color">'
    + '<input id="file" type="file"><input id="text">';
  await withPage(html, async (url) => {
    const { browser, page } = await launch(await sampleStepFile(), { scale: 1 });
    try {
      await page.goto(url);
      const shapes = [];
      for (const id of ['range', 'color', 'file', 'text']) {
        shapes.push((await resolveTarget(page, { id, target: `#${id}` })).cursor);
      }
      assert.deepEqual(shapes, ['arrow', 'arrow', 'arrow', 'text']);
    } finally {
      await browser.close();
    }
  });
});

test('inspect leaves out a control that it has no locator for', async () => {
  // the dot is part of the element's name, and reads as a class in a selector
  const html = '<!doctype html><x-a.b role="button">Go</x-a.b><x-a.b role="button">Go</x-a.b><button>Other</button>';
  await withPage(html, async (url) => {
    const controls = await inspectAndResolve(url);
    assert.deepEqual(controls.map((control) => control.name), ['Other']);
  });
});
