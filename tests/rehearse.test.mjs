import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../skills/walkthrough-video/scripts/lib/browser.mjs';
import { resolveTarget } from '../skills/walkthrough-video/scripts/lib/locate.mjs';
import { loadStepFile, walkthroughDir, workDir } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { runCli, startSampleApp, tmpProject } from './helpers.mjs';

let app;
before(async () => { app = await startSampleApp(); });
after(() => app.close());

/** A temp copy of the sample walkthrough, optionally edited. */
async function project(edit, baseUrl = app.url) {
  const dir = await tmpProject(baseUrl);
  const file = path.join(dir, 'walkthroughs', 'create-invoice.json');
  if (edit) {
    const data = JSON.parse(await readFile(file, 'utf8'));
    edit(data);
    await writeFile(file, JSON.stringify(data));
  }
  return { dir, file };
}

const report = async (dir) => JSON.parse(
  await readFile(path.join(dir, '.walkthrough/create-invoice/rehearse.json'), 'utf8'),
);

test('passes on the sample app', async () => {
  const { dir, file } = await project();
  const { code, json } = await runCli(['rehearse', file]);
  assert.equal(code, 0, JSON.stringify(json));
  assert.equal(json.steps.length, 6);
  assert.ok(json.steps.every((step) => step.ok));
  const written = await report(dir);
  assert.equal(written.ok, true);
  assert.equal(written.hash, (await loadStepFile(file)).hash);
});

test('wrong selector', async () => {
  const { dir, file } = await project((data) => {
    data.sections[0].steps[1].target = "role=button[name='Nope']";
  });
  const { code, json } = await runCli(['rehearse', file]);
  assert.equal(code, 1);
  assert.equal(json.error.code, 'TARGET_NOT_FOUND');
  assert.equal(json.error.stepId, 'new');
  assert.equal(typeof json.error.hint, 'string');
  assert.ok(json.error.hint.length > 0);
  assert.equal(json.error.details.screenshot, path.join(dir, '.walkthrough/create-invoice/fail-new.png'));
  assert.ok(existsSync(json.error.details.screenshot));
  assert.equal((await report(dir)).ok, false);
});

test('ambiguous selector', async () => {
  const { file } = await project((data) => {
    data.sections = [{
      title: 'Danger',
      steps: [
        { id: 'open', action: 'goto', url: '/danger.html' },
        { id: 'delete', action: 'click', target: "role=button[name='Delete']" },
      ],
    }];
  });
  const { code, json } = await runCli(['rehearse', file]);
  assert.equal(code, 1);
  assert.equal(json.error.code, 'TARGET_AMBIGUOUS');
  assert.equal(json.error.stepId, 'delete');
  assert.equal(json.error.details.candidates.length, 2);
});

test('below the fold', async () => {
  const { file } = await project();
  const stepFile = await loadStepFile(file);
  const step = stepFile.steps.find((s) => s.id === 'export');
  const { browser, page } = await launch(stepFile, { scale: 1 });
  try {
    await page.goto(app.url);
    const { box, cursor } = await resolveTarget(page, step);
    assert.ok(await page.evaluate(() => window.scrollY) > 0, 'expected the page to have scrolled');
    assert.ok(box.y >= 0);
    assert.ok(box.y + box.height <= stepFile.viewport.height);
    assert.equal(cursor, 'pointer');
  } finally {
    await browser.close();
  }
  assert.equal(workDir(stepFile), path.join(path.dirname(path.dirname(file)), '.walkthrough/create-invoice'));
});

test('app down', async () => {
  const gone = await startSampleApp();
  await gone.close();
  const { file } = await project(undefined, gone.url);
  const { code, json } = await runCli(['rehearse', file]);
  assert.equal(code, 1);
  assert.equal(json.error.code, 'APP_UNREACHABLE');
});

test('setup fails', async () => {
  const { file } = await project((data) => {
    data.setup = ['node -e "console.log(\'seeding\'); process.exit(3)"'];
  });
  const { code, json } = await runCli(['rehearse', file]);
  assert.equal(code, 1);
  assert.equal(json.error.code, 'SETUP_FAILED');
  assert.match(json.error.message, /process\.exit\(3\)/);
  assert.match(json.error.details.output, /seeding/);
});

async function failsAt(steps, stepId) {
  const { dir, file } = await project((data) => {
    data.sections = [{ title: 'Bad step', steps }];
  });
  const { code, json } = await runCli(['rehearse', file]);
  assert.equal(code, 1);
  assert.equal(json.error.stepId, stepId, JSON.stringify(json));
  assert.equal(json.error.details.screenshot, path.join(dir, `.walkthrough/create-invoice/fail-${stepId}.png`));
  assert.ok(existsSync(json.error.details.screenshot));
}

test('unknown key names the step', async () => {
  await failsAt([
    { id: 'open', action: 'goto', url: '/' },
    { id: 'shortcut', action: 'press', key: 'NoSuchKey' },
  ], 'shortcut');
});

test('select on a non-select element names the step', async () => {
  await failsAt([
    { id: 'open', action: 'goto', url: '/new.html' },
    { id: 'pick', action: 'select', target: 'label=Customer', value: 'Acme' },
  ], 'pick');
});

test('goto that drops the connection is APP_UNREACHABLE at that step', async () => {
  const server = createServer((request, response) => {
    if (request.url === '/drop') request.socket.destroy();
    else response.writeHead(200, { 'content-type': 'text/html' }).end('<p>up</p>');
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  try {
    const { file } = await project((data) => {
      data.sections = [{ title: 'Drop', steps: [{ id: 'drop', action: 'goto', url: '/drop' }] }];
    }, `http://127.0.0.1:${server.address().port}`);
    const { code, json } = await runCli(['rehearse', file]);
    assert.equal(code, 1);
    assert.equal(json.error.code, 'APP_UNREACHABLE', JSON.stringify(json));
    assert.equal(json.error.stepId, 'drop');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

const ignoreFile = (dir) => path.join(dir, '.gitignore');
const sessionIgnore = (dir) => path.join(dir, '.walkthrough', '.gitignore');
const outIgnore = (dir) => path.join(dir, 'walkthroughs', 'out', '.gitignore');
const passes = async (args) => {
  const { json } = await runCli(args);
  assert.equal(json.ok, true, JSON.stringify(json));
};
/** A one-step project, so that a run is quick. */
const small = () => project((data) => { data.sections = [{ title: 'Open', steps: data.sections[0].steps.slice(0, 1) }]; });
const gitInit = (dir) => execFileSync('git', ['init', '-q', dir]);
const FIRST_FRAME = ['--from-frame', '0', '--to-frame', '0'];

test('the project .gitignore is left alone, and the folders the skill writes ignore themselves', async () => {
  const { dir, file } = await small();
  gitInit(dir);
  await writeFile(ignoreFile(dir), 'node_modules');
  for (const args of [['rehearse', file], ['record', file, '--stills'], ['render', file, ...FIRST_FRAME]]) {
    await passes(args);
    assert.equal(await readFile(ignoreFile(dir), 'utf8'), 'node_modules', args[0]);
  }
  assert.equal(await readFile(sessionIgnore(dir), 'utf8'), '*\n');
  assert.equal(await readFile(outIgnore(dir), 'utf8'), '*\n');
  for (const written of ['.walkthrough/auth.json', 'walkthroughs/out/create-invoice.mp4']) {
    execFileSync('git', ['-C', dir, 'check-ignore', '--quiet', written]);
  }

  // none is made either
  await rm(ignoreFile(dir));
  await passes(['rehearse', file]);
  await passes(['record', file, '--stills']);
  await passes(['render', file, ...FIRST_FRAME]);
  assert.equal(existsSync(ignoreFile(dir)), false);
});

test('rehearse, record and render give the session folder its own .gitignore', async () => {
  const { dir, file } = await small();
  await passes(['rehearse', file]);
  assert.equal(await readFile(sessionIgnore(dir), 'utf8'), '*\n');
  for (const args of [['record', file, '--stills'], ['render', file, ...FIRST_FRAME]]) {
    await rm(sessionIgnore(dir));
    await passes(args);
    assert.equal(await readFile(sessionIgnore(dir), 'utf8'), '*\n', args[0]);
  }
  // it is all that keeps the saved session out of git, so it is rewritten, whatever it holds
  gitInit(dir);
  for (const held of ['*\n!auth.json\n', ' *\n', '# mine\n']) {
    for (const args of [['rehearse', file], ['record', file, '--stills'], ['render', file, ...FIRST_FRAME]]) {
      await writeFile(sessionIgnore(dir), held);
      await passes(args);
      assert.equal(await readFile(sessionIgnore(dir), 'utf8'), '*\n', `${args[0]} on ${JSON.stringify(held)}`);
      execFileSync('git', ['-C', dir, 'check-ignore', '-q', '.walkthrough/auth.json']);
    }
  }
  // the developer's own file in the videos' folder, say to commit them, is theirs
  await writeFile(outIgnore(dir), '!*\n');
  await passes(['render', file, ...FIRST_FRAME]);
  assert.equal(await readFile(outIgnore(dir), 'utf8'), '!*\n');
});

// frames that have no document to ask: evaluate in them never settles
const STUCK = {
  lazy: '<div style="height: 20000px"></div><iframe loading="lazy" src="/never"></iframe>',
  'never answers': '<script>addEventListener("load", () => { document.body.append(Object.assign('
    + 'document.createElement("iframe"), { src: "/never" })); });</script>',
};

test('a frame that never answers does not hang the check for hidden elements', async () => {
  let page;
  const server = createServer((request, response) => {
    if (request.url === '/never') return;
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<p id="present">up</p>${page}`);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  try {
    for (const [kind, markup] of Object.entries(STUCK)) {
      page = markup;
      const { file } = await project((data) => {
        data.hide = ['#present', '#absent'];
        data.sections = [{ title: 'Stuck', steps: [{ id: 'open', action: 'goto', url: '/' }] }];
      }, `http://127.0.0.1:${server.address().port}`);
      for (const args of [['rehearse', file], ['record', file, '--stills']]) {
        const { json } = await runCli(args, { timeout: 20_000 });
        assert.equal(json.ok, true, `${kind}: ${JSON.stringify(json)}`);
        assert.deepEqual(json.hideUnmatched, ['#absent'], `${kind}, ${args[0]}`);
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the working folder stays inside .walkthrough', () => {
  const stepFile = { path: path.join('project', 'walkthroughs', 'x.json') };
  assert.equal(walkthroughDir({ ...stepFile, name: '..' }), path.join('project', '.walkthrough'));
});

const HINT = 'Most steps waited the full settle timeout; this app never goes quiet. Set "settle": {"timeoutMs": 1500} in the step file.';

/** A page that never stops changing, and one that is still. */
async function withPages(use) {
  const server = createServer((request, response) => {
    const busy = request.url === '/busy'
      ? '<script>setInterval(() => { document.body.dataset.tick = Date.now(); }, 50);</script>' : '';
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<p>up</p>${busy}`);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  try {
    await use(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('the settle timeout of the step file is used, and steps that hit it are counted', () => withPages(async (url) => {
  const run = async (pages, timeoutMs) => {
    const { dir, file } = await project((data) => {
      data.settle = timeoutMs === undefined ? undefined : { timeoutMs };
      data.sections = [{ title: 'Busy', steps: pages.map((page, i) => ({ id: `s${i}`, action: 'goto', url: page })) }];
    }, url);
    const { json } = await runCli(['rehearse', file]);
    assert.equal(json.ok, true, JSON.stringify(json));
    return { json, dir, file };
  };

  const { json, dir, file } = await run(['/busy', '/busy'], 800);
  for (const { ms } of json.steps) assert.ok(ms >= 800 && ms < 3000, `${ms} ms`);
  assert.equal(json.settleTimeouts, 2);

  const recorded = await runCli(['record', file, '--stills']);
  assert.equal(recorded.json.ok, true, JSON.stringify(recorded.json));
  const timeline = JSON.parse(await readFile(path.join(dir, '.walkthrough/create-invoice/timeline.json'), 'utf8'));
  assert.deepEqual(timeline.settle, { timeoutMs: 800 });
  for (const { actionMs, settledMs } of timeline.steps) {
    assert.ok(settledMs - actionMs >= 799 && settledMs - actionMs < 3000, `${settledMs - actionMs} ms`);
  }

  for (const [pages, timeoutMs, count, hinted] of [
    [['/busy', '/busy'], undefined, 2, true], // the default, 5000
    [['/busy', '/busy'], 1500, 2, false], // already what the hint asks for
    [['/busy', '/busy'], 800, 2, false],
    [['/still', '/still'], 1600, 0, false],
    [['/busy'], 1600, 1, false], // half or more, but fewer than 2
    [['/busy', '/busy', '/still', '/still'], 1600, 2, true],
    [['/busy', '/busy', '/still', '/still', '/still'], 1600, 2, false],
  ]) {
    const answer = (await run(pages, timeoutMs)).json;
    const what = `${pages.join()} at ${timeoutMs}`;
    assert.equal(answer.settleTimeouts, count, what);
    assert.equal(answer.hint, hinted ? HINT : undefined, what);
  }
}));
