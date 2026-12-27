import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layout } from '../skills/walkthrough-video/scripts/lib/layout.mjs';
import { buildSchedule, readingMs, srcFrameAt } from '../skills/walkthrough-video/scripts/lib/schedule.mjs';
import { fixture } from './walkthrough-fixture.mjs';

const { stepFile, timeline } = fixture();
const schedule = buildSchedule(stepFile, timeline);
const of = (id, kind, from = schedule) => from.segments.filter((s) => s.stepId === id && s.kind === kind);
const length = (s) => s.outEnd - s.outStart;

test('schedule starts with title and section cards', () => {
  const [title, section] = schedule.segments;
  assert.deepEqual(title, { kind: 'title', outStart: 0, outEnd: 2000 });
  assert.deepEqual(section, { kind: 'section', outStart: 2000, outEnd: 3500, sectionIndex: 0 });
});

test('segments are contiguous and frames cover them', () => {
  schedule.segments.slice(1).forEach((s, i) => assert.equal(s.outStart, schedule.segments[i].outEnd));
  const total = schedule.segments.at(-1).outEnd;
  assert.equal(schedule.fps, 30);
  assert.equal(schedule.frames, Math.ceil((total * 30) / 1000));
});

test('long settle is cut to 1000 ms', () => {
  // save: actionMs 5000, settledMs 9000, endMs 9400
  const played = of('save', 'play').map((s) => [s.srcStart, s.srcEnd]);
  assert.deepEqual(played, [[4000, 6000], [9000, 9400]]);
  for (const s of of('save', 'play')) assert.equal(length(s), s.srcEnd - s.srcStart);
});

test('a short settle plays whole', () => {
  assert.deepEqual(of('new', 'play').map((s) => [s.srcStart, s.srcEnd]), [[1500, 2900]]);
});

test('typing plays whole, other actions are still cut', () => {
  const afterAction = (action) => {
    const { stepFile: file, timeline: filmed } = fixture();
    // save: actionMs 5000, settledMs 9000, endMs 9400
    file.steps[2].action = action;
    const built = buildSchedule(file, filmed);
    return of('save', 'play', built)
      .reduce((sum, s) => sum + Math.max(0, Math.min(s.srcEnd, 9000) - Math.max(s.srcStart, 5000)), 0);
  };
  assert.equal(afterAction('type'), 4000);
  assert.equal(afterAction('click'), 1000);
});

test('freeze uses reading time', () => {
  const [freeze] = of('new', 'freeze');
  assert.equal(length(freeze), 3800);
  assert.equal(freeze.srcStart, 2900);
  const held = fixture();
  held.stepFile.steps[1].hold = 1000;
  assert.equal(length(of('new', 'freeze', buildSchedule(held.stepFile, held.timeline))[0]), 4800);
});

test('a step with nothing to read freezes 300 ms plus its hold', () => {
  assert.equal(readingMs(stepFile.steps[0]), 0);
  assert.equal(length(of('open', 'freeze')[0]), 300);
  const held = fixture();
  held.stepFile.steps[0].hold = 1000;
  assert.equal(length(of('open', 'freeze', buildSchedule(held.stepFile, held.timeline))[0]), 1300);
});

test('a step with only a label or only a comment keeps the full freeze', () => {
  for (const text of [{ label: 'Open' }, { comment: 'Open' }]) {
    const file = fixture();
    Object.assign(file.stepFile.steps[0], text);
    assert.equal(length(of('open', 'freeze', buildSchedule(file.stepFile, file.timeline))[0]), 1200);
  }
});

test('steps and sections carry their output times', () => {
  const [open, second, save] = schedule.steps;
  assert.deepEqual(open, { id: 'open', outStart: 3500, outAction: 3500, outEnd: 4700 });
  assert.deepEqual(second, { id: 'new', outStart: 4700, outAction: 5300, outEnd: 9900 });
  assert.equal(save.outStart, 11400); // after the second section card
  assert.equal(save.outAction, 12400);
  assert.deepEqual(schedule.sections, [
    { index: 0, title: 'Create', outStart: 2000, outEnd: 9900 },
    { index: 1, title: 'Save', outStart: 9900, outEnd: save.outEnd },
  ]);
});

test('srcFrameAt is monotonic and null on cards', () => {
  let last = -1;
  for (let frame = 0; frame < schedule.frames; frame += 1) {
    const ms = (frame * 1000) / 30;
    const { kind } = schedule.segments.find((s) => ms >= s.outStart && ms < s.outEnd);
    const src = srcFrameAt(schedule, frame);
    if (kind === 'title' || kind === 'section') {
      assert.equal(src, null);
    } else {
      assert.ok(Number.isInteger(src) && src >= last, `frame ${frame}: ${src} after ${last}`);
      last = src;
    }
  }
  assert.equal(srcFrameAt(schedule, 105), 3); // 3500 ms is open's startMs, 100
  assert.equal(last, 282); // save's endMs, 9400
  assert.equal(srcFrameAt(schedule, schedule.frames), null);
});

test('layout places the window in the stage', () => {
  const l = layout({ width: 1440, height: 900 });
  assert.deepEqual(l.out, { width: 1920, height: 1080 });
  assert.deepEqual(l.band, { x: 0, y: 900, width: 1920, height: 180 });
  assert.deepEqual(l.stage, { x: 0, y: 0, width: 1920, height: 900 });
  assert.deepEqual(l.window, { x: 304, y: 40, width: 1312, height: 820 });
  assert.deepEqual(l.label, { x: 304, y: 900, width: 1312, height: 52 });
  assert.deepEqual(l.caption, { x: 304, y: 966, width: 1312, height: 98 });
});

test('label and caption keep a readable width, centred, under a narrow window', () => {
  const { window, label, caption } = layout({ width: 800, height: 1000 });
  assert.ok(window.width < 900);
  for (const { x, width } of [label, caption]) assert.deepEqual([x, width], [510, 900]);
});

test('layout fits other viewports (Review Focus 5)', () => {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1024, height: 1024 }]) {
    const { window: w, stage } = layout(viewport);
    assert.ok(w.x - stage.x >= 40 - 1e-9 && w.y - stage.y >= 40 - 1e-9);
    assert.ok(stage.width - (w.x + w.width) >= 40 - 1e-9);
    assert.ok(stage.height - (w.y + w.height) >= 40 - 1e-9);
    assert.ok(Math.abs(w.width / w.height - viewport.width / viewport.height) < 0.001);
  }
});
