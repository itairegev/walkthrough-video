import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { planRender } from '../skills/walkthrough-video/scripts/commands/render.mjs';
import { ffmpeg, probe } from '../skills/walkthrough-video/scripts/lib/ffmpeg.mjs';
import { buildClip, buildContactSheet, buildGif, sheetFrames, slug } from '../skills/walkthrough-video/scripts/lib/outputs.mjs';
import { loadStepFile } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { runCli, startSampleApp, tmpProject, tmpDir } from './helpers.mjs';

const CELL = { width: 474, height: 266, gap: 6, margin: 3 };

let app;
let file; // the sample, filmed; its second section has a Hebrew title
let result; // the CLI's answer to `render --sections`
let plan;
let out;

async function filmed({ flags = [], change }) {
  const stepFile = path.join(await tmpProject(app.url), 'walkthroughs', 'create-invoice.json');
  const data = JSON.parse(await readFile(stepFile, 'utf8'));
  change(data);
  await writeFile(stepFile, JSON.stringify(data));
  for (const args of [['rehearse', stepFile], ['record', stepFile, ...flags]]) {
    const { json } = await runCli(args);
    assert.equal(json.ok, true, JSON.stringify(json));
  }
  return stepFile;
}

async function render(args) {
  const { json, stderr } = await runCli(['render', ...args]);
  assert.equal(json.ok, true, JSON.stringify(json));
  assert.equal(stderr, '');
  return json;
}

/** The given frames of a video, or a part of a picture, as one RGB buffer each. */
async function pixels(input, { frames = [0], crop, width, height }) {
  const raw = path.join(await tmpDir(), 'frames.rgb');
  const filters = [
    `select=${frames.map((n) => `eq(n\\,${n})`).join('+')}`,
    crop && `crop=${crop}`,
    `scale=${width}:${height}:flags=lanczos+accurate_rnd`,
    'format=rgb24',
  ].filter(Boolean).join(',');
  const { code, stderr } = await ffmpeg(['-i', input, '-vf', filters, '-fps_mode', 'passthrough', '-f', 'rawvideo', raw]);
  assert.equal(code, 0, stderr);
  const bytes = await readFile(raw);
  const size = width * height * 3;
  assert.equal(bytes.length, size * frames.length, `frames ${frames} of ${input}`);
  return frames.map((_, i) => bytes.subarray(i * size, (i + 1) * size));
}

/** Mean difference per channel, 0 to 255. */
const difference = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;

const firstFrameAt = (ms) => Math.ceil(ms * 0.03 - 1e-6);

const exists = (name) => stat(path.join(out, name)).then(() => true, () => false);

before(async () => {
  app = await startSampleApp();
  file = await filmed({ change: (data) => { data.sections[1].title = 'ייצוא הנתונים'; } });
  result = await render([file, '--sections']);
  plan = await planRender(await loadStepFile(file));
  out = path.dirname(result.output);
});
after(() => app.close());

test('gif exists and is small enough', async () => {
  assert.equal(result.gif, path.join(out, 'create-invoice.gif'));
  const gif = await probe(result.gif);
  assert.equal(gif.width, 960);
  assert.equal(gif.height, 540);
  const seconds = plan.schedule.frames / 30;
  assert.ok(Math.abs(gif.frames - seconds * 12) <= 2, `${gif.frames} frames for ${seconds} s`);
  assert.ok(Math.abs(gif.duration - seconds) < 0.2, `${gif.duration} s, the video is ${seconds} s`);
  const { size } = await stat(result.gif);
  assert.ok(size < 15 * 1024 * 1024, `${size} bytes`);
});

test('gif keeps the page colours', async () => {
  const ms = plan.schedule.steps.find((s) => s.id === 'open').outEnd - 500;
  const [video] = await pixels(result.output, { frames: [firstFrameAt(ms)], width: 96, height: 54 });
  const [gif] = await pixels(result.gif, { frames: [Math.round((ms * 12) / 1000)], width: 96, height: 54 });
  assert.ok(difference(video, gif) < 3, `${difference(video, gif)}`);
});

test('contact sheet has one cell per step plus cards', async () => {
  const { schedule, stepFile } = plan;
  assert.equal(result.contactSheet, path.join(out, 'create-invoice-contact.jpg'));
  assert.equal(result.cells, stepFile.steps.length + stepFile.sections.length + 1);
  const sheet = await probe(result.contactSheet);
  assert.equal(sheet.width, 1920);
  const rows = Math.ceil(result.cells / 4);
  assert.equal(sheet.height, rows * CELL.height + (rows - 1) * CELL.gap + 2 * CELL.margin);

  // in video order: the title card, then each section's card and its steps
  const card = (segment) => firstFrameAt((segment.outStart + segment.outEnd) / 2);
  const cards = schedule.segments.filter((s) => s.kind === 'section').map(card);
  // a click that left its page is shown at the click itself, with the highlight still on that page
  const leftByClick = (i) => stepFile.steps[i].action === 'click' && plan.timeline.steps[i].navigated;
  assert.deepEqual(stepFile.steps.filter((_s, i) => leftByClick(i)).map((s) => s.id), ['new', 'save']);
  // a caption without a target waits for the page to settle, then fades in over 200 ms
  const captionFull = ({ id, outStart }) => {
    const i = stepFile.steps.findIndex((s) => s.id === id);
    if (plan.timeline.steps[i].box || !stepFile.steps[i].comment) return 0;
    const played = schedule.segments.findLast((s) => s.kind === 'play' && s.stepId === id);
    return Math.max(outStart, played.outStart + plan.timeline.steps[i].settledMs - played.srcStart) + 200;
  };
  const step = (times) => firstFrameAt(leftByClick(stepFile.steps.findIndex((s) => s.id === times.id))
    ? times.outAction : Math.max(Math.min(times.outAction + 300, times.outEnd - 34), captionFull(times)));
  const expected = [card(schedule.segments[0])];
  stepFile.sections.forEach((_, i) => {
    expected.push(cards[i], ...schedule.steps.filter((_s, n) => stepFile.steps[n].sectionIndex === i).map(step));
  });
  const frames = await pixels(result.output, { frames: expected, width: CELL.width, height: CELL.height });
  for (const [i, frame] of frames.entries()) {
    const x = CELL.margin + (i % 4) * (CELL.width + CELL.gap);
    const y = CELL.margin + Math.floor(i / 4) * (CELL.height + CELL.gap);
    const [cell] = await pixels(result.contactSheet, {
      crop: `${CELL.width}:${CELL.height}:${x}:${y}:exact=1`, width: CELL.width, height: CELL.height,
    });
    const seen = frames.map((other) => difference(cell, other));
    assert.ok(seen[i] < 3, `cell ${i} differs from frame ${expected[i]} by ${seen[i]}`);
    assert.equal(seen[i], Math.min(...seen), `cell ${i} is closer to another moment: ${seen}`);
    assert.ok(difference(frame, cell) < 3);
  }
});

test('every cell of a step with a caption shows it in full', async () => {
  // the sample's goto has a comment and no target: its caption waits for the page to settle
  const { stepFile, frames } = plan;
  assert.ok(stepFile.steps[0].comment && !stepFile.steps[0].target);
  const shots = sheetFrames(plan).map((n) => frames[n]).filter((frame) => !frame.card);
  assert.equal(shots.length, stepFile.steps.length);
  for (const [i, { id, comment, target }] of stepFile.steps.entries()) {
    assert.equal(shots[i].caption?.text, comment, id);
    assert.equal(shots[i].caption.opacity, 1, id);
    // the target is still marked, also on a click that left its page
    if (target) assert.ok(shots[i].highlight, id);
  }
});

/** The frame chosen for the one step of a made-up plan; its action is at 0, so the old shot is frame 9 (0 when the click left). */
function shot(states, { navigated = false } = {}) {
  const frames = Array.from({ length: 40 }, (_, n) => states[n] ?? {});
  const [chosen] = sheetFrames({
    schedule: {
      fps: 30,
      segments: [{ kind: 'freeze', outStart: 0, outEnd: 1000, stepId: 'a' }],
      steps: [{ id: 'a', outStart: 0, outAction: 0, outEnd: 1000 }],
    },
    stepFile: { steps: [{ id: 'a', action: 'click' }] },
    timeline: { steps: [{ id: 'a', navigated }] },
    frames,
  });
  return chosen + 0; // frameAt(0) is -0
}

const half = { opacity: 0.5 };
const full = { opacity: 1 };
const highlight = { opacity: 1 };

test('a cell does not give up the highlight for a full caption', () => {
  const states = { 9: { highlight, caption: half }, 10: { caption: full }, 12: { highlight, caption: full } };
  assert.equal(shot(states), 12);
});

test('a cell stays at its usual moment when no later frame of the step will do', () => {
  assert.equal(shot({ 9: { highlight, caption: half }, 10: { caption: full } }), 9);
  // frame 30 is past the step
  assert.equal(shot({ 9: { caption: half }, 30: { caption: full } }), 9);
});

test('a click that left its page, without a highlight, is not moved on to the new one', () => {
  assert.equal(shot({ 0: { caption: half }, 6: { caption: full } }, { navigated: true }), 0);
  // with a highlight, the frame that still has it is on the old page
  assert.equal(shot({ 0: { highlight, caption: half }, 1: { highlight, caption: full } }, { navigated: true }), 1);
});

test('section clips', async () => {
  const { sections } = plan.schedule;
  assert.deepEqual(result.sections, [
    { title: 'Create an invoice', output: path.join(out, 'create-invoice-01-create-an-invoice.mp4') },
    { title: 'ייצוא הנתונים', output: path.join(out, 'create-invoice-02-section.mp4') },
  ]);
  for (const [i, { output }] of result.sections.entries()) {
    const { outStart, outEnd } = sections[i];
    const clip = await probe(output);
    assert.ok(Math.abs(clip.duration * 1000 - (outEnd - outStart)) < 100, `${clip.duration} s for ${outEnd - outStart} ms`);
    assert.equal(clip.pixFmt, 'yuv420p');
    assert.equal(`${clip.width}x${clip.height}`, '1920x1080');
    assert.equal(clip.fps, 30);
    const bytes = await readFile(output);
    assert.ok(bytes.indexOf('moov') < bytes.indexOf('mdat'), 'faststart');

    // the card fades in, so a clip that began one frame early or late would not match
    const start = firstFrameAt(outStart);
    const size = { width: 480, height: 270 };
    const [first, third] = await pixels(output, { frames: [0, 3], ...size });
    const video = await pixels(result.output, { frames: [start - 1, start, start + 1, start + 2, start + 3, start + 4], ...size });
    const near = (frame) => video.map((other) => difference(frame, other));
    assert.ok(near(first)[1] < 1 && near(first)[1] === Math.min(...near(first)), `${near(first)}`);
    assert.ok(near(third)[4] < 1 && near(third)[4] === Math.min(...near(third)), `${near(third)}`);
    assert.equal(clip.frames, firstFrameAt(outEnd) - start);
    assert.equal(Math.round(clip.duration * 30), clip.frames);
  }
});

test('section titles become file names', () => {
  assert.equal(slug('  Export: your data (CSV) — 2x!  '), 'export-your-data-csv-2x');
  assert.equal(slug('Export ייצוא'), 'export');
  assert.equal(slug('ייצוא הנתונים'), 'section');
  assert.equal(slug('../..'), 'section');
  // composed and decomposed accents give one name
  for (const form of ['NFC', 'NFD']) assert.equal(slug('Créer une facture'.normalize(form)), 'creer-une-facture', form);
  assert.equal(slug('a'.repeat(200)), 'a'.repeat(60));
  assert.equal(slug(`${'a'.repeat(59)} bcd`), 'a'.repeat(59));
});

test('a clip keeps every frame, its last one too', async () => {
  const dir = await tmpDir();
  for (const [from, to] of [[0, 1], [0, 60], [60, 90]]) {
    const clip = path.join(dir, `${from}-${to}.mp4`);
    await buildClip(result.output, clip, { from, to, fps: 30 });
    const { frames, duration } = await probe(clip);
    assert.equal(frames, to - from, `${from}-${to}`);
    assert.ok(Math.abs(duration - (to - from) / 30) < 0.001, `${from}-${to}: ${duration} s`);
  }
});

test('a preview leaves the other outputs alone', async () => {
  const names = (await readdir(out)).filter((name) => name !== 'create-invoice.preview.mp4').sort();
  const times = () => Promise.all(names.map(async (name) => (await stat(path.join(out, name))).mtimeMs));
  const earlier = await times();
  const json = await render([file, '--sections', '--from-frame', '0', '--to-frame', '2']);
  for (const key of ['gif', 'contactSheet', 'cells', 'sections']) assert.equal(json[key], undefined, key);
  assert.deepEqual((await readdir(out)).sort(), [...names, 'create-invoice.preview.mp4'].sort());
  assert.deepEqual(await times(), earlier);
});

test('a failed output keeps the earlier file', async () => {
  const dir = await tmpDir();
  const builds = {
    gif: (target) => buildGif(result.output, target),
    jpg: (target) => buildContactSheet(result.output, target, [0, 1]),
    mp4: (target) => buildClip(result.output, target, { from: 0, to: 2, fps: 30 }),
  };
  for (const [extension, build] of Object.entries(builds)) {
    const target = path.join(dir, `earlier.${extension}`);
    await writeFile(target, 'earlier');
    // ffmpeg cannot write to a folder
    await mkdir(path.join(dir, `earlier.partial.${extension}`));
    await assert.rejects(build(target), /ffmpeg failed/, extension);
    assert.equal(await readFile(target, 'utf8'), 'earlier', extension);
  }
  // the GIF's palette goes, also when the GIF fails
  assert.deepEqual((await readdir(dir)).filter((name) => name.includes('palette')), []);
});

test('outputs can be written under a path with a percent sign', async () => {
  const dir = path.join(await tmpDir(), '100% of %d');
  await mkdir(dir);
  await buildContactSheet(result.output, path.join(dir, 'a-%03d.jpg'), [0, 60, 90]);
  assert.deepEqual(await readdir(dir), ['a-%03d.jpg']);
  const clip = path.join(dir, 'b-%d.mp4');
  await buildClip(result.output, clip, { from: 0, to: 30, fps: 30 });
  await buildGif(clip, path.join(dir, 'b-%d.gif'));
  assert.equal((await probe(path.join(dir, 'b-%d.gif'))).width, 960);
  assert.deepEqual((await readdir(dir)).sort(), ['a-%03d.jpg', 'b-%d.gif', 'b-%d.mp4']);
});

test('one section still gets a clip, and --no-gif writes no GIF', async () => {
  const stills = await filmed({
    flags: ['--stills'],
    change: (data) => { data.sections = [{ ...data.sections[0], steps: data.sections[0].steps.slice(0, 2) }]; },
  });
  const json = await render([stills, '--sections', '--no-gif']);
  out = path.dirname(json.output);
  assert.equal(json.gif, undefined);
  assert.equal(await exists('create-invoice.gif'), false);
  assert.equal(json.cells, 4);
  assert.deepEqual(json.sections.map((s) => path.basename(s.output)), ['create-invoice-01-create-an-invoice.mp4']);
  assert.deepEqual((await readdir(out)).sort(), [
    '.gitignore', 'create-invoice-01-create-an-invoice.mp4', 'create-invoice-contact.jpg', 'create-invoice.mp4',
  ]);

  // a GIF that cannot be written does not take the other outputs with it
  const others = ['create-invoice-01-create-an-invoice.mp4', 'create-invoice-contact.jpg'];
  for (const name of others) await rm(path.join(out, name));
  await mkdir(path.join(out, 'create-invoice.partial.gif'));
  const failed = await runCli(['render', stills, '--sections']);
  assert.equal(failed.json.ok, false);
  assert.match(failed.json.error.message, /^The GIF failed: ffmpeg failed/);
  assert.equal(failed.json.error.details.failed, path.join(out, 'create-invoice.gif'));
  for (const name of others) assert.equal(await exists(name), true, name);
  assert.equal(await exists('create-invoice.gif'), false);
});

test('a full render removes its own earlier gif and clips, and nothing else', async () => {
  const stills = await filmed({
    flags: ['--stills'],
    change: (data) => { data.sections = [{ ...data.sections[0], steps: data.sections[0].steps.slice(0, 1) }]; },
  });
  const made = await render([stills, '--sections']);
  const dir = path.dirname(made.output);
  const stale = ['create-invoice-02-old-name.mp4', 'create-invoice-07-section.mp4'];
  const others = [
    'notes.txt', 'other.gif', 'other-01-intro.mp4', 'create-invoice-old.mp4', 'create-invoice-01-cut.mov',
    // the outputs of a video whose own name starts like a clip of this one
    'create-invoice-02-b.mp4', 'create-invoice-02-b-contact.jpg', 'create-invoice-02-b.gif',
    'create-invoice-02-b-01-s.mp4',
  ];
  for (const name of [...stale, ...others]) await writeFile(path.join(dir, name), name);
  const left = async () => (await readdir(dir)).sort();
  const before = await left();

  await render([stills, '--no-gif', '--from-frame', '0', '--to-frame', '0']);
  assert.deepEqual(await left(), [...before, 'create-invoice.preview.mp4'].sort());

  const clip = 'create-invoice-01-create-an-invoice.mp4';
  const removed = (names) => before.filter((name) => !names.includes(name)).concat('create-invoice.preview.mp4').sort();
  await render([stills, '--sections']);
  assert.deepEqual(await left(), removed(stale));
  await render([stills, '--no-gif']);
  assert.deepEqual(await left(), removed([...stale, 'create-invoice.gif', clip]));
});
