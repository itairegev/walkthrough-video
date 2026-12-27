import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxInOutput, cameraAt } from '../skills/walkthrough-video/scripts/lib/camera.mjs';
import { buildFrames } from '../skills/walkthrough-video/scripts/lib/frames.mjs';
import { layout } from '../skills/walkthrough-video/scripts/lib/layout.mjs';
import { buildSchedule } from '../skills/walkthrough-video/scripts/lib/schedule.mjs';
import { fixture } from './walkthrough-fixture.mjs';

/** The fixture with a cursor that rests on each target; edit(step file, timeline) runs first. */
function build(edit = () => {}) {
  const { stepFile, timeline } = fixture();
  stepFile.title = 'Invoices';
  stepFile.steps.forEach((step) => { step.highlight = step.target !== undefined; });
  timeline.steps[1].cursorShape = 'pointer';
  timeline.cursor = Array.from({ length: 360 }, (_, i) => (i < 63 ? { x: 10, y: 10 } : { x: 660, y: 420 }));
  edit(stepFile, timeline);
  const schedule = buildSchedule(stepFile, timeline);
  const geometry = layout(stepFile.viewport);
  const { frames, cameras } = buildFrames(stepFile, timeline, schedule, geometry);
  const step = (id) => schedule.steps.find((s) => s.id === id);
  const at = (ms) => frames[Math.ceil(ms * 0.03)];
  return { stepFile, timeline, schedule, geometry, frames, cameras, step, at };
}

test('one state and one camera per output frame', () => {
  const { schedule, frames, cameras, stepFile, timeline, geometry } = build();
  assert.equal(frames.length, schedule.frames);
  assert.equal(cameras.length, schedule.frames);
  assert.deepEqual(cameras[200], cameraAt(stepFile, timeline, schedule, geometry, 200 * (1000 / 30)));
});

test('cards carry their text and nothing else', () => {
  const { frames, at } = build();
  assert.deepEqual(frames[0], { card: { kind: 'title', text: 'Invoices', opacity: 1 } });
  assert.deepEqual(at(3000), { card: { kind: 'section', text: 'Create', count: '1 / 2', opacity: 1 } });
});

test('a step with a target shows its caption from the start, with the label', () => {
  const { at, step } = build();
  const first = at(step('new').outStart);
  assert.ok(first.label.text);
  assert.equal(first.caption.text, 'Every invoice starts from this button.');
  assert.equal(first.caption.opacity, first.label.opacity);
});

test('without a target a caption waits for the settled time, also when the settling is cut', () => {
  const { at, step } = build((_, timeline) => { timeline.steps.forEach((s) => { delete s.box; }); });
  // new settles 400 ms after its action; save after 4000 ms, cut to 1000
  for (const [id, wait] of [['new', 400], ['save', 1000]]) {
    const settled = step(id).outAction + wait;
    assert.equal(at(settled - 40).caption, undefined, id);
    assert.ok(at(settled).caption.text, id);
    assert.equal(at(settled + 300).caption.opacity, 1, id);
    assert.ok(at(step(id).outStart).label.text, id);
  }
});

test('the highlight stays on a page that stays and leaves with one that goes', () => {
  const stays = build();
  assert.ok(stays.at(stays.step('new').outEnd - 40).highlight);
  const goes = build((_, timeline) => { timeline.steps[1].navigated = true; });
  const { outAction } = goes.step('new');
  assert.ok(goes.at(outAction).highlight);
  assert.equal(goes.at(outAction + 60).highlight, undefined);
  assert.equal(goes.at(outAction + 60).cursor.shape, 'arrow');
});

test('highlight: false draws none', () => {
  const { at, step } = build((stepFile) => { stepFile.steps[1].highlight = false; });
  assert.equal(at(step('new').outAction).highlight, undefined);
});

test('the cursor follows the camera and takes the shape of its target', () => {
  const { at, step, cameras, geometry } = build();
  const start = at(step('new').outStart);
  assert.equal(start.cursor.shape, 'arrow');
  const ms = step('new').outAction;
  const { cursor } = at(ms);
  const { x, y } = boxInOutput({ x: 660, y: 420, width: 0, height: 0 }, cameras[Math.ceil(ms * 0.03)], geometry);
  assert.deepEqual({ ...cursor }, { x, y, shape: 'pointer' });
});

test('only a click ripples, for 400 ms', () => {
  const { at, step } = build();
  const { outAction } = step('new');
  assert.equal(at(outAction - 40).ripple, undefined);
  assert.ok(at(outAction).ripple.radius < at(outAction + 200).ripple.radius);
  assert.ok(at(outAction + 360).ripple.radius <= 48);
  assert.equal(at(outAction + 400).ripple, undefined);
  assert.equal(at(step('open').outAction).ripple, undefined);
});

test('stills show the step\'s picture with the cursor on its target', () => {
  const { at, step, cameras, geometry } = build((_, timeline) => {
    timeline.stills = true;
    timeline.cursor = [];
    timeline.steps[1].navigated = true;
  });
  // the still of a click is taken before it, so its box stays right
  const ms = step('new').outEnd - 40;
  const frame = at(ms);
  assert.equal(frame.footage, 'new.png');
  assert.ok(frame.highlight);
  const { x, y } = boxInOutput({ x: 660, y: 420, width: 0, height: 0 }, cameras[Math.ceil(ms * 0.03)], geometry);
  assert.deepEqual([frame.cursor.x, frame.cursor.y], [x, y]);
});

const unlabel = (step) => { delete step.label; delete step.comment; };

test('label numbers count only the labelled steps, across sections', () => {
  const { at, step } = build((stepFile) => {
    stepFile.steps[0].label = 'Open the list';
    unlabel(stepFile.steps[1]);
  });
  const shown = (id) => `${at(step(id).outEnd - 40).label.index} · ${at(step(id).outEnd - 40).label.text}`;
  assert.equal(shown('open'), '1 · Open the list');
  assert.equal(shown('save'), '2 · Save it');
});

test('an unlabelled step keeps the label and caption of the step before it', () => {
  const { at, step, stepFile } = build((file) => {
    unlabel(file.steps[2]);
    file.steps[2].sectionIndex = 0;
    file.steps[2].highlight = false;
  });
  const { outStart, outEnd } = step('save');
  for (const ms of [outStart, outEnd - 40]) {
    assert.deepEqual(at(ms).label, { index: 1, text: stepFile.steps[1].label, opacity: 1 });
    assert.deepEqual(at(ms).caption, { text: stepFile.steps[1].comment, opacity: 1 });
    assert.equal(at(ms).highlight, undefined);
  }
});

test('a run of unlabelled steps carries the same text on', () => {
  const { at, step } = build((file) => {
    file.steps[0].label = 'Open the list';
    for (const i of [1, 2]) {
      unlabel(file.steps[i]);
      file.steps[i].sectionIndex = 0;
    }
  });
  assert.equal(at(step('save').outEnd - 40).label.text, 'Open the list');
  assert.equal(at(step('save').outEnd - 40).caption, undefined);
});

test('an unlabelled step takes no text from another section', () => {
  const { at, step } = build((file) => { unlabel(file.steps[2]); });
  const frame = at(step('save').outEnd - 40);
  assert.equal(frame.label, undefined);
  assert.equal(frame.caption, undefined);
});

test('stills rest the cursor on a shown target', () => {
  const { at, step, cameras, geometry } = build((file, timeline) => {
    file.steps[1].action = 'show';
    timeline.stills = true;
    timeline.cursor = [];
  });
  const ms = step('new').outEnd - 40;
  const { x, y } = boxInOutput({ x: 660, y: 420, width: 0, height: 0 }, cameras[Math.ceil(ms * 0.03)], geometry);
  assert.deepEqual([at(ms).cursor.x, at(ms).cursor.y], [x, y]);
});
