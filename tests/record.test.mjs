import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { appendFile, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../skills/walkthrough-video/scripts/lib/browser.mjs';
import { FrameRecorder } from '../skills/walkthrough-video/scripts/lib/capture.mjs';
import { ffmpeg, probe } from '../skills/walkthrough-video/scripts/lib/ffmpeg.mjs';
import { loadStepFile, workDir } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { readTimeline, sampleCursor, stepSignature } from '../skills/walkthrough-video/scripts/lib/timeline.mjs';
import { runCli, startSampleApp, tmpProject, tmpDir } from './helpers.mjs';

let app;
let stepFile;
let dir;
let raw;
let timeline;
const byId = (id) => timeline.steps.find((step) => step.id === id);

async function rehearsed() {
  const file = path.join(await tmpProject(app.url), 'walkthroughs', 'create-invoice.json');
  const { json } = await runCli(['rehearse', file]);
  assert.equal(json.ok, true, JSON.stringify(json));
  return file;
}

// one filming serves every test on the footage
before(async () => {
  app = await startSampleApp();
  const file = await rehearsed();
  const { json } = await runCli(['record', file]);
  assert.equal(json.ok, true, JSON.stringify(json));
  stepFile = await loadStepFile(file);
  dir = workDir(stepFile);
  raw = await probe(path.join(dir, 'raw.mp4'));
  timeline = await readTimeline(dir);
});
after(() => app.close());

test('record refuses without rehearsal', async () => {
  const file = path.join(await tmpProject(app.url), 'walkthroughs', 'create-invoice.json');
  const first = await runCli(['record', file]);
  assert.equal(first.code, 1);
  assert.equal(first.json.error.code, 'NOT_REHEARSED');

  await runCli(['rehearse', file]);
  await appendFile(file, '\n');
  const edited = await runCli(['record', file]);
  assert.equal(edited.code, 1);
  assert.equal(edited.json.error.code, 'NOT_REHEARSED');
});

test('record produces footage and timeline', () => {
  assert.equal(`${raw.width}x${raw.height}`, '2880x1800');
  assert.equal(raw.fps, 30);
  assert.equal(timeline.cursor.length, raw.frames);
  assert.ok(Math.abs(timeline.durationMs - raw.duration * 1000) < 1);
  assert.deepEqual(timeline.steps.map((step) => step.id), stepFile.steps.map((step) => step.id));
  let previousEnd = 0;
  for (const step of timeline.steps) {
    assert.ok(step.startMs >= previousEnd, `${step.id} starts before the step before it ended`);
    assert.ok(step.startMs <= step.actionMs, step.id);
    assert.ok(step.actionMs <= step.settledMs, step.id);
    assert.equal(step.endMs, step.settledMs + 400);
    previousEnd = step.endMs;
  }
  assert.equal(timeline.hash, stepFile.hash);
  assert.deepEqual(
    [timeline.version, timeline.fps, timeline.scale, timeline.viewport],
    [1, 30, 2, { width: 1440, height: 900 }],
  );
  assert.equal(byId('customer').typed, 'Acme Ltd');
  assert.equal(byId('customer').cursorShape, 'text');
  assert.equal(byId('new').cursorShape, 'pointer');
  assert.equal(byId('open').box, undefined);
  assert.deepEqual(timeline.steps.map((step) => step.signature), stepFile.steps.map(stepSignature));
});

test('box matches the page', async () => {
  const { browser, page } = await launch(stepFile, { scale: 1 });
  try {
    await page.goto(app.url);
    const rect = await page.locator('#new-invoice').evaluate((el) => el.getBoundingClientRect().toJSON());
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(byId('new').box[key] - rect[key]) <= 2, `${key}: ${byId('new').box[key]} vs ${rect[key]}`);
    }
  } finally {
    await browser.close();
  }
});

test('cursor is on the target when the step acts', () => {
  for (const { id, box, actionMs } of timeline.steps.filter((step) => step.box)) {
    const { x, y } = timeline.cursor[Math.ceil(actionMs * 0.03)];
    assert.ok(Math.abs(x - (box.x + box.width / 2)) < 1 && Math.abs(y - (box.y + box.height / 2)) < 1, `${id}: ${x},${y}`);
  }
});

/** Mean RGB of the footage inside box at ms; a 4 px strip along the inside of its left edge has no text. */
async function colourAt(ms, box) {
  const out = path.join(await tmpDir(), 'pixel.rgb');
  const crop = [8, box.height, (box.x + 4) * 2, (box.y + box.height / 4) * 2].map(Math.round).join(':');
  const { code, stderr } = await ffmpeg([
    '-i', path.join(dir, 'raw.mp4'),
    '-vf', `select=eq(n\\,${Math.floor(ms * 0.03)}),crop=${crop},scale=1:1:flags=area`,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', out,
  ]);
  assert.equal(code, 0, stderr);
  return [...await readFile(out)];
}

test('footage shows each page at the time the timeline says', async () => {
  const accent = [0x3b, 0x4f, 0xd8];
  const near = (colour) => colour.every((value, i) => Math.abs(value - accent[i]) <= 8);
  const { box: newButton, startMs, actionMs } = byId('new');
  const save = byId('save');
  assert.ok(near(await colourAt(startMs, newButton)), 'list page, before the click');
  assert.ok(near(await colourAt(actionMs, newButton)), 'list page, at the click');
  assert.ok(near(await colourAt(save.startMs, save.box)), 'form page');
  assert.ok(!near(await colourAt(save.startMs, newButton)), 'form page has no New invoice button');
  assert.ok(near(await colourAt(save.settledMs, newButton)), 'list page again, after the page load');
  assert.ok(!near(await colourAt(save.settledMs, save.box)), 'list page has no Save button');
});

test('navigation mid-flow', () => {
  assert.equal(byId('save').navigated, true);
  assert.equal(byId('customer').navigated, false);
  assert.ok(timeline.durationMs >= timeline.steps.at(-1).endMs);
  const { box } = byId('export');
  assert.ok(box.x >= 0 && box.x + box.width <= 1440, JSON.stringify(box));
  assert.ok(box.y >= 0 && box.y + box.height <= 900, JSON.stringify(box));
});

test('scroll is recorded', () => {
  assert.equal(byId('new').scrollY, 0);
  assert.ok(byId('export').scrollY > 0);
});

test('stills mode', async () => {
  const file = await rehearsed();
  const { json } = await runCli(['record', file, '--stills']);
  assert.equal(json.ok, true, JSON.stringify(json));
  const work = workDir(await loadStepFile(file));
  const frames = path.join(work, 'frames');
  assert.deepEqual((await readdir(frames)).sort(), stepFile.steps.map((step) => `${step.id}.png`).sort());
  const png = await probe(path.join(frames, 'save.png'));
  assert.equal(`${png.width}x${png.height}`, '2880x1800');
  assert.equal(existsSync(path.join(work, 'raw.mp4')), false);
  const stills = await readTimeline(work);
  assert.equal(stills.stills, true);
  assert.deepEqual(stills.cursor, []);
  assert.deepEqual(stills.steps.map((step) => step.id), stepFile.steps.map((step) => step.id));
  assert.deepEqual(stills.steps.map((step) => step.box), timeline.steps.map((step) => step.box));
});

test('recorder settles when the browser goes away', { timeout: 20000 }, async () => {
  const { browser, page } = await launch(stepFile);
  const outPath = path.join(await tmpDir(), 'raw.mp4');
  const recorder = new FrameRecorder(page, { outPath });
  await recorder.start();
  await browser.close();
  await assert.rejects(recorder.stop(), /page closed/);
});

test('sampleCursor holds the last position between moves', () => {
  const track = [{ t: 0, x: 1, y: 1 }, { t: 40, x: 2, y: 2 }, { t: 50, x: 3, y: 3 }];
  assert.deepEqual(
    sampleCursor(track, 4, 30),
    [{ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 3, y: 3 }, { x: 3, y: 3 }],
  );
});

// on every page, on the second page only, on none
const HIDE = ['.account', 'select', '#no-such-element'];
const NOT_CSS = ['div[', '[data-x', 'a { color: red } b', 'div /*'];
const visibility = (page) => page.locator('.account').evaluate((el) => getComputedStyle(el).visibility);

test('hidden elements stay hidden after a navigating click, with all that is in them', async () => {
  const { browser, page } = await launch(stepFile, { scale: 1, hide: HIDE });
  try {
    await page.goto(app.url);
    assert.equal(await visibility(page), 'hidden');
    await page.locator('#new-invoice').click();
    await page.waitForURL(/new\.html/);
    assert.equal(await visibility(page), 'hidden');
    const inner = await page.locator('.account').evaluate((el) => {
      el.innerHTML = '<b style="visibility: visible">still private</b>';
      return getComputedStyle(el.firstChild).visibility;
    });
    assert.equal(inner, 'hidden');
  } finally {
    await browser.close();
  }
});

/** The sample cut down to opening the list and going to the new invoice page. */
async function twoPages(hide) {
  const file = path.join(await tmpProject(app.url), 'walkthroughs', 'create-invoice.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.hide = hide;
  data.sections = [{ title: 'Open', steps: data.sections[0].steps.slice(0, 2) }];
  await writeFile(file, JSON.stringify(data));
  return file;
}

test('a selector that is not CSS stops rehearse and record before any step', async () => {
  const file = await twoPages(['.account', ...NOT_CSS]);
  const { hash } = await loadStepFile(file);
  const work = workDir(await loadStepFile(file));
  const refused = async (command) => {
    const { json } = await runCli([command, file]);
    assert.equal(json.error?.code, 'STEPFILE_INVALID', `${command}: ${JSON.stringify(json)}`);
    for (const selector of NOT_CSS) assert.ok(json.error.message.includes(JSON.stringify(selector)), json.error.message);
    assert.ok(!json.error.message.includes('.account'));
  };
  await refused('rehearse');
  assert.equal(existsSync(path.join(work, 'rehearse.json')), false);
  // as if it had passed, so that record gets as far as the browser
  await writeFile(path.join(work, 'rehearse.json'), JSON.stringify({ ok: true, hash }));
  await refused('record');
  for (const name of ['raw.mp4', 'timeline.json', 'frames']) assert.equal(existsSync(path.join(work, name)), false, name);
});

test('rehearse and record hide what the step file lists, and report what matched nothing', async () => {
  const file = await twoPages(HIDE);
  const work = workDir(await loadStepFile(file));
  const json = {};
  for (const args of [['rehearse', file], ['record', file, '--stills'], ['render', file, '--from-frame', '0', '--to-frame', '2']]) {
    json[args[0]] = (await runCli(args)).json;
    assert.equal(json[args[0]].ok, true, JSON.stringify(json[args[0]]));
  }
  assert.deepEqual(json.rehearse.hideUnmatched, ['#no-such-element']);
  assert.deepEqual(json.record.hideUnmatched, ['#no-such-element']);
  assert.deepEqual(JSON.parse(await readFile(path.join(work, 'rehearse.json'), 'utf8')).hideUnmatched, ['#no-such-element']);
  assert.deepEqual((await readTimeline(work)).hide, HIDE);
  assert.deepEqual(json.render.warnings.map((w) => w.code), ['HIDE_UNMATCHED']);
  assert.match(json.render.warnings[0].message, /"#no-such-element"/);

  // the right end of the top bar, where the account's name is, is one colour
  const pixels = path.join(work, 'corner.gray');
  const { code, stderr } = await ffmpeg(['-i', path.join(work, 'frames', 'open.png'),
    '-vf', 'crop=600:80:2200:20,format=gray', '-f', 'rawvideo', pixels]);
  assert.equal(code, 0, stderr);
  assert.equal(new Set(await readFile(pixels)).size, 1);
});

test('with nothing to hide, nothing is unmatched', async () => {
  const file = await twoPages([]);
  assert.deepEqual((await runCli(['rehearse', file])).json.hideUnmatched, []);
  assert.deepEqual((await runCli(['record', file, '--stills'])).json.hideUnmatched, []);
});

test('show moves the cursor to its target without clicking it', async () => {
  const file = path.join(await tmpProject(app.url), 'walkthroughs', 'create-invoice.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.sections = [{
    title: 'Look',
    steps: [
      { id: 'open', action: 'goto', url: '/' },
      { id: 'look', action: 'show', target: "role=button[name='New invoice']", label: 'Look here' },
    ],
  }];
  await writeFile(file, JSON.stringify(data));
  for (const args of [['rehearse', file], ['record', file]]) {
    const { json } = await runCli(args);
    assert.equal(json.ok, true, JSON.stringify(json));
  }
  const filmed = await readTimeline(workDir(await loadStepFile(file)));
  const { box, startMs, actionMs, navigated } = filmed.steps[1];
  const { x, y } = filmed.cursor[Math.ceil(actionMs * 0.03)];
  assert.ok(startMs < actionMs, `${startMs} ${actionMs}`);
  assert.ok(x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height, `${x},${y}`);
  assert.equal(navigated, false);
});
