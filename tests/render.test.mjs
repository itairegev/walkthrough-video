import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { openCompositor, planRender } from '../skills/walkthrough-video/scripts/commands/render.mjs';
import { boxInOutput } from '../skills/walkthrough-video/scripts/lib/camera.mjs';
import { ffmpeg, probe } from '../skills/walkthrough-video/scripts/lib/ffmpeg.mjs';
import { loadStepFile, workDir } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { runCli, startSampleApp, tmpProject, tmpDir } from './helpers.mjs';

const SHORT = ['--from-frame', '0', '--to-frame', '2'];

let app;
let file; // the filmed step file
let pristine; // its text as filmed
let full; // the CLI's answer to a whole render

async function filmed({ flags = [], change } = {}) {
  const stepFile = path.join(await tmpProject(app.url), 'walkthroughs', 'create-invoice.json');
  if (change) {
    const data = JSON.parse(await readFile(stepFile, 'utf8'));
    change(data);
    await writeFile(stepFile, JSON.stringify(data));
  }
  for (const args of [['rehearse', stepFile], ['record', stepFile, ...flags]]) {
    const { json } = await runCli(args);
    assert.equal(json.ok, true, JSON.stringify(json));
  }
  return stepFile;
}

/** Rewrites the filmed step file: always the original plus this edit. */
async function edit(change = () => {}) {
  const data = JSON.parse(pristine);
  change(data);
  await writeFile(file, JSON.stringify(data));
}
const editStep = (id, change) => edit((data) => {
  Object.assign(data.sections.flatMap((section) => section.steps).find((step) => step.id === id), change);
});
const setComment = (id, comment) => editStep(id, { comment });

/** Opens the compositor on the step file as it is now, the way render does, and closes it after use. */
async function compositor(use) {
  const plan = await planRender(await loadStepFile(file));
  const { browser, page } = await openCompositor(plan);
  const step = (id) => plan.schedule.steps.find((s) => s.id === id);
  const seek = (ms) => page.evaluate((n) => window.seek(n), Math.ceil(ms * 0.03));
  // from the timeline, so that the test does not lean on the code it checks
  const settled = (id) => {
    const { actionMs, settledMs } = plan.timeline.steps.find((s) => s.id === id);
    return step(id).outAction + settledMs - actionMs;
  };
  try {
    await use({ ...plan, page, step, seek, settled });
  } finally {
    await browser.close();
  }
}

const rectOf = (page, id) => page.locator(id).evaluate((el) => el.getBoundingClientRect().toJSON());

before(async () => {
  app = await startSampleApp();
  file = await filmed();
  pristine = await readFile(file, 'utf8');
  const { json, stderr } = await runCli(['render', file]);
  assert.equal(json.ok, true, JSON.stringify(json));
  assert.equal(stderr, '');
  full = json;
});
after(() => app.close());

test('renders the expected video', async () => {
  const { schedule } = await planRender(await loadStepFile(file));
  const video = await probe(full.output);
  assert.equal(full.output, path.join(path.dirname(file), 'out', 'create-invoice.mp4'));
  assert.equal(`${video.width}x${video.height}`, '1920x1080');
  assert.equal(video.fps, 30);
  assert.equal(video.frames, schedule.frames);
  assert.equal(full.frames, schedule.frames);
  assert.ok(Math.abs(video.duration - schedule.frames / 30) < 0.1);
  assert.ok(Math.abs(full.durationMs - video.duration * 1000) < 100);
  // yuvj420p here would mean full range
  assert.equal(video.pixFmt, 'yuv420p');
  assert.deepEqual(full.warnings, []);
});

test('page colours survive the encoding', async () => {
  const { schedule, timeline, layout, cameras } = await planRender(await loadStepFile(file));
  const frame = Math.ceil(schedule.steps.find((s) => s.id === 'new').outAction * 0.03);
  const button = boxInOutput(timeline.steps.find((s) => s.id === 'new').box, cameras[frame], layout);
  const colour = async (x, y, width, height) => {
    const out = path.join(await tmpDir(), 'pixel.rgb');
    const crop = [width, height, x, y].map(Math.round).join(':');
    const { code, stderr } = await ffmpeg([
      '-i', full.output, '-vf', `select=eq(n\\,${frame}),crop=${crop},scale=1:1:flags=area+accurate_rnd+full_chroma_int+full_chroma_inp`,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', out,
    ]);
    assert.equal(code, 0, stderr);
    return [...await readFile(out)];
  };
  // the inside of the button's left edge, and the page beside it; neither has text
  const inside = await colour(button.x + 6, button.y + button.height / 4, 6, button.height / 2);
  const beside = await colour(button.x - 60, button.y, 30, button.height);
  for (const [seen, expected] of [[inside, [0x3b, 0x4f, 0xd8]], [beside, [0xf5, 0xf6, 0xf8]]]) {
    seen.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= 5, `${seen} vs ${expected}`));
  }
});

test('label and caption are on screen for step "new"', () => compositor(async ({ page, step, seek, timeline, layout, cameras }) => {
  const { outAction } = step('new');
  await seek(outAction);
  assert.equal(await page.locator('#wt-label').textContent(), '2 · Start a new invoice');
  assert.equal(await page.locator('#wt-caption').textContent(), 'Every invoice starts from this button.');
  assert.equal(await page.locator('#wt-highlight').isVisible(), true);
  const target = boxInOutput(timeline.steps.find((s) => s.id === 'new').box, cameras[Math.ceil(outAction * 0.03)], layout);
  const rect = await rectOf(page, '#wt-highlight');
  for (const gap of [
    target.x - rect.x,
    target.y - rect.y,
    rect.right - target.x - target.width,
    rect.bottom - target.y - target.height,
  ]) assert.ok(gap >= 0 && gap <= 6.05, `gap ${gap}`);

  const chip = await rectOf(page, '#wt-label');
  assert.ok(chip.top >= layout.window.y + layout.window.height, 'the label is below the window');
  assert.ok(chip.bottom <= (await rectOf(page, '#wt-caption')).top, 'the caption is below the label');
}));

test('caption is not shown before its evidence', async () => {
  await setComment('open', 'This is your list of invoices.');
  await compositor(async ({ page, step, seek, settled }) => {
    const caption = page.locator('#wt-caption');
    await seek(step('open').outStart);
    assert.equal(await page.locator('#wt-window').isVisible(), true);
    assert.equal(await caption.textContent(), '');
    await seek(settled('open') - 34);
    assert.equal(await caption.textContent(), '');
    await seek(settled('open'));
    assert.equal(await caption.textContent(), 'This is your list of invoices.');
    // a step with a target has its evidence on screen already
    await seek(step('new').outStart);
    assert.equal(await caption.textContent(), 'Every invoice starts from this button.');
  });
});

test('cards', async () => {
  await edit();
  await compositor(async ({ page, schedule, seek }) => {
    await seek(0);
    assert.match(await page.locator('#wt-card').textContent(), /Create your first invoice/);
    assert.equal(await page.locator('#wt-card').isVisible(), true);
    for (const id of ['window', 'cursor', 'highlight', 'label', 'caption']) {
      assert.equal(await page.locator(`#wt-${id}`).isVisible(), false, id);
    }
    await seek(schedule.sections[1].outStart + 500);
    assert.match(await page.locator('#wt-card').textContent(), /Export your data/);
    await seek(schedule.steps[0].outStart);
    assert.equal(await page.locator('#wt-card').isVisible(), false);
  });
});

test('re-render after wording edit does not film again', async () => {
  await setComment('customer', 'Pick anyone you have billed before.');
  const dir = workDir(await loadStepFile(file));
  const times = () => Promise.all(['raw.mp4', 'frames/000000.jpg'].map(async (name) => (await stat(path.join(dir, name))).mtimeMs));
  const earlier = await times();
  const { json } = await runCli(['render', file, ...SHORT]);
  assert.equal(json.ok, true, JSON.stringify(json));
  assert.deepEqual(await times(), earlier);
  await compositor(async ({ page, seek, settled }) => {
    await seek(settled('customer'));
    assert.equal(await page.locator('#wt-caption').textContent(), 'Pick anyone you have billed before.');
  });
});

test('structure edit is refused (Review Focus 4)', async () => {
  await edit((data) => { data.sections[0].steps.splice(3, 1); });
  const removed = await runCli(['render', file]);
  assert.equal(removed.code, 1);
  assert.equal(removed.json.error.code, 'TIMELINE_MISMATCH');
  assert.match(removed.json.error.message, /"amount"/);
  assert.match(removed.json.error.hint, /record/);

  await edit((data) => { data.sections[1].steps.push({ id: 'extra', action: 'wait', ms: 1 }); });
  assert.match((await runCli(['render', file])).json.error.message, /"extra"/);

  await edit((data) => { data.sections[0].steps.reverse(); });
  assert.equal((await runCli(['render', file])).json.error.code, 'TIMELINE_MISMATCH');

  await edit((data) => { data.viewport.width = 1280; });
  assert.equal((await runCli(['render', file])).json.error.code, 'TIMELINE_MISMATCH');
});

test('the label starts from the edge its text starts from', async () => {
  for (const [label, edge] of [['פתיחת חשבונית חדשה', 'right'], ['Start a new invoice', 'left']]) {
    await editStep('new', { label });
    await compositor(async ({ page, step, seek, layout }) => {
      await seek(step('customer').outAction);
      await seek(step('new').outAction);
      const { x, width } = layout.caption;
      const chip = await rectOf(page, '#wt-label');
      const column = { left: x, right: x + width };
      assert.ok(Math.abs(chip[edge] - column[edge]) <= 1, `${label}: ${chip[edge]} vs ${column[edge]}`);
      assert.ok(chip.width < width / 2);
      await seek(step('customer').outAction);
      assert.ok(Math.abs((await rectOf(page, '#wt-label')).left - x) <= 1, 'an English label after it');
    });
  }
});

test('a step that would be filmed otherwise is refused, by name', async () => {
  for (const [id, change] of [['new', { target: "role=button[name='Export CSV']" }], ['amount', { value: '99' }]]) {
    await editStep(id, change);
    const { json } = await runCli(['render', file, ...SHORT]);
    assert.equal(json.error?.code, 'TIMELINE_MISMATCH', id);
    assert.match(json.error.message, new RegExp(`"${id}"`));
    assert.match(json.error.hint, /rehearse and record again/);
  }
  await editStep('amount', { comment: 'Any amount.', label: 'Amount', zoom: 'none', hold: 10, highlight: false });
  assert.equal((await runCli(['render', file, ...SHORT])).json.ok, true);
});

test('a recording without step signatures is refused', async () => {
  await edit();
  const timelinePath = path.join(workDir(await loadStepFile(file)), 'timeline.json');
  const recorded = await readFile(timelinePath, 'utf8');
  const old = JSON.parse(recorded);
  old.steps.forEach((step) => { delete step.signature; });
  await writeFile(timelinePath, JSON.stringify(old));
  try {
    const { json } = await runCli(['render', file, ...SHORT]);
    assert.equal(json.error?.code, 'TIMELINE_MISMATCH');
    assert.match(json.error.hint, /rehearse and record again/);
  } finally {
    await writeFile(timelinePath, recorded);
  }
});

test('a change to hide after filming is refused', async () => {
  await edit((data) => { data.hide = ['.account']; });
  const { json } = await runCli(['render', file, ...SHORT]);
  assert.equal(json.error?.code, 'TIMELINE_MISMATCH');
  assert.match(json.error.message, /hide/);
  assert.match(json.error.hint, /rehearse and record again/);
  await edit((data) => { data.hide = []; });
  assert.equal((await runCli(['render', file, ...SHORT])).json.ok, true);
});

test('a change to the settle timeout after filming is refused', async () => {
  await edit((data) => { data.settle = { timeoutMs: 1500 }; });
  const { json } = await runCli(['render', file, ...SHORT]);
  assert.equal(json.error?.code, 'TIMELINE_MISMATCH');
  assert.match(json.error.message, /settle/);
  assert.match(json.error.hint, /rehearse and record again/);
  // the default, written out, is what was filmed
  await edit((data) => { data.settle = { timeoutMs: 5000 }; });
  assert.equal((await runCli(['render', file, ...SHORT])).json.ok, true);
});

test('a recording without a settle timeout was filmed with the default', async () => {
  await edit();
  const timelinePath = path.join(workDir(await loadStepFile(file)), 'timeline.json');
  const recorded = await readFile(timelinePath, 'utf8');
  const old = JSON.parse(recorded);
  delete old.settle;
  await writeFile(timelinePath, JSON.stringify(old));
  try {
    assert.equal((await runCli(['render', file, ...SHORT])).json.ok, true);
    await edit((data) => { data.settle = { timeoutMs: 1500 }; });
    const { json } = await runCli(['render', file, ...SHORT]);
    assert.equal(json.error?.code, 'TIMELINE_MISMATCH');
    assert.match(json.error.message, /"settle.timeoutMs" 5000/);
  } finally {
    await writeFile(timelinePath, recorded);
  }
});

test('Hebrew caption (Review Focus 3)', async () => {
  const inBand = async (page, { band }) => {
    const { x, y, right, bottom } = await rectOf(page, '#wt-caption');
    assert.ok(x >= band.x && y >= band.y && right <= band.x + band.width && bottom <= band.y + band.height);
  };
  await setComment('new', 'כל חשבונית מתחילה מהכפתור הזה.');
  await compositor(async ({ page, seek, settled, layout }) => {
    await seek(settled('new'));
    assert.equal(await page.locator('#wt-caption').evaluate((el) => getComputedStyle(el).direction), 'rtl');
    await inBand(page, layout);
  });

  // the longest caption without a warning fits at full size, on two lines
  await setComment('new', 'Every invoice starts from this button, and it is kept as a draft until you save it and then send it to them.'.padEnd(110, '.'));
  await compositor(async ({ page, seek, settled }) => {
    await seek(settled('new'));
    const seen = await page.locator('#wt-caption').evaluate((el) => ({
      size: el.style.fontSize, lines: el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight), clipped: el.scrollHeight > el.clientHeight,
    }));
    assert.deepEqual({ ...seen, lines: Math.round(seen.lines) }, { size: '', lines: 2, clipped: false });
  });

  // three times what fits at full size
  await setComment('new', 'כל חשבונית מתחילה מהכפתור הזה. '.repeat(12).trim());
  await compositor(async ({ page, seek, settled, layout }) => {
    await seek(settled('new'));
    await inBand(page, layout);
  });

  await setComment('new', 'x'.repeat(130));
  const { json } = await runCli(['render', file, ...SHORT]);
  assert.deepEqual(json.warnings.map(({ code, stepId }) => [code, stepId]), [['CAPTION_TOO_LONG', 'new']]);
});

test('frame range and theme arguments', async () => {
  await edit();
  const { json } = await runCli(['render', file, '--from-frame', '100', '--to-frame', '104', '--theme', 'default']);
  assert.equal(json.frames, 5);
  assert.equal((await probe(json.output)).frames, 5);
  for (const flags of [
    ['--from-frame', '9', '--to-frame', '3'],
    ['--to-frame', '999999'],
    ['--from-frame'],
    ['--from-frame', 'x'],
    ['--theme', 'nope'],
    ['--theme', '../themes/default'],
  ]) assert.equal((await runCli(['render', file, ...flags])).json.error.code, 'USAGE', flags.join(' '));
});

test('a preview has its own file', async () => {
  await edit();
  const earlier = await readFile(full.output);
  const { json } = await runCli(['render', file, ...SHORT]);
  assert.equal(json.output, full.output.replace(/mp4$/, 'preview.mp4'));
  assert.equal((await probe(json.output)).frames, 3);
  assert.ok(earlier.equals(await readFile(full.output)));
});

test('a failed render is quick, says why and keeps the earlier video', async () => {
  await edit();
  const earlier = await readFile(full.output);
  // ffmpeg cannot write to a folder
  const partial = full.output.replace(/mp4$/, 'partial.mp4');
  await mkdir(partial);
  try {
    const started = Date.now();
    const { json } = await runCli(['render', file]);
    assert.equal(json.ok, false);
    assert.match(json.error.message, /ffmpeg failed.*Is a directory/);
    assert.doesNotMatch(json.error.message, /frame=|bitrate=/);
    // a failure that only came after every frame was drawn would take longer than this
    assert.ok(Date.now() - started < 20_000, `${Date.now() - started} ms`);
  } finally {
    await rm(partial, { recursive: true });
  }

  const bin = await tmpDir();
  await symlink(process.execPath, path.join(bin, 'node'));
  const { json } = await runCli(['render', file], { env: { ...process.env, PATH: bin } });
  assert.equal(json.error.code, 'DEPENDENCY_MISSING');
  assert.ok(earlier.equals(await readFile(full.output)));
  assert.deepEqual((await readdir(path.dirname(full.output))).filter((name) => name.includes('partial')), []);
});

test('a project path with a percent sign renders', async () => {
  await edit();
  const project = path.join(await tmpDir(), '100% of %d');
  await cp(path.dirname(path.dirname(file)), project, { recursive: true });
  await rm(path.join(project, '.walkthrough', 'create-invoice', 'frames'), { recursive: true });
  const { json } = await runCli(['render', path.join(project, 'walkthroughs', 'create-invoice.json'), ...SHORT]);
  assert.equal(json.ok, true, JSON.stringify(json));
  assert.equal(path.dirname(json.output), path.join(project, 'walkthroughs', 'out'));
  assert.equal((await probe(json.output)).frames, 3);
});

test('stills render', async () => {
  // a goto, a click that leaves the page and a typing step are enough
  const stills = await filmed({
    flags: ['--stills'],
    change: (data) => { data.sections = [{ ...data.sections[0], steps: data.sections[0].steps.slice(0, 3) }]; },
  });
  const { json } = await runCli(['render', stills]);
  assert.equal(json.ok, true, JSON.stringify(json));
  const { schedule } = await planRender(await loadStepFile(stills));
  const video = await probe(json.output);
  assert.equal(video.frames, schedule.frames);
  assert.equal(`${video.width}x${video.height}`, '1920x1080');
  assert.equal(existsSync(path.join(workDir(await loadStepFile(stills)), 'raw.mp4')), false);
});

test('a change to baseUrl, setup or auth after filming is refused, by field', async () => {
  for (const [field, value] of [
    ['baseUrl', 'http://localhost:1'],
    ['setup', ['echo other']],
    ['auth', { storageState: '.walkthrough/auth.json' }],
  ]) {
    await edit((data) => { data[field] = value; });
    const { json } = await runCli(['render', file, ...SHORT]);
    assert.equal(json.error?.code, 'TIMELINE_MISMATCH', `${field}: ${JSON.stringify(json)}`);
    assert.match(json.error.message, new RegExp(`"${field}"`));
    assert.match(json.error.hint, /rehearse and record again/);
  }
  await edit((data) => { data.setup = []; });
  assert.equal((await runCli(['render', file, ...SHORT])).json.ok, true);
});

test('a recording without baseUrl, setup or auth is accepted', async () => {
  const timelinePath = path.join(workDir(await loadStepFile(file)), 'timeline.json');
  const recorded = await readFile(timelinePath, 'utf8');
  const old = JSON.parse(recorded);
  delete old.baseUrl;
  delete old.setup;
  delete old.auth;
  await writeFile(timelinePath, JSON.stringify(old));
  try {
    await edit((data) => {
      data.baseUrl = 'http://localhost:1';
      data.setup = ['echo other'];
      data.auth = { storageState: '.walkthrough/auth.json' };
    });
    assert.equal((await runCli(['render', file, ...SHORT])).json.ok, true);
  } finally {
    await writeFile(timelinePath, recorded);
  }
});

test('the compositor is offline and reads only files', async () => {
  await edit();
  const requested = [];
  const plan = await planRender(await loadStepFile(file));
  const { browser, page } = await openCompositor(plan, { onRequest: (request) => requested.push(request.url()) });
  try {
    for (let n = 0; n < plan.schedule.frames; n += 30) await page.evaluate((frame) => window.seek(frame), n);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    assert.ok(requested.length > 3, `${requested}`);
    for (const url of requested) assert.match(url, /^file:/);
  } finally {
    await browser.close();
  }
});
