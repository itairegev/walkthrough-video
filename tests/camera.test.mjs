import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxInOutput, cameraAt } from '../skills/walkthrough-video/scripts/lib/camera.mjs';
import { layout } from '../skills/walkthrough-video/scripts/lib/layout.mjs';
import { buildSchedule } from '../skills/walkthrough-video/scripts/lib/schedule.mjs';
import { fixture } from './walkthrough-fixture.mjs';

/** The fixture after change(steps, timelineSteps), with a camera and the step times by id. */
function scene(change = () => {}) {
  const { stepFile, timeline } = fixture();
  change(stepFile.steps, timeline.steps);
  const schedule = buildSchedule(stepFile, timeline);
  const frame = layout(stepFile.viewport);
  const at = (ms) => cameraAt(stepFile, timeline, schedule, frame, ms);
  const times = Object.fromEntries(schedule.steps.map((s) => [s.id, s]));
  return { timeline, schedule, frame, at, times };
}

const centre = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const still = { scale: 1, tx: 0, ty: 0 };

test('camera centres a small target at 1.5', () => {
  const { timeline, frame, at, times } = scene();
  const camera = at(times.new.outAction);
  assert.equal(camera.scale, 1.5);
  const got = centre(boxInOutput(timeline.steps[1].box, camera, frame));
  const want = centre(frame.window);
  // the box centre is near enough the page centre that nothing clamps
  assert.ok(Math.abs(got.x - want.x) < 1 && Math.abs(got.y - want.y) < 1, JSON.stringify(got));
});

test('boxInOutput maps page pixels into the window', () => {
  const { frame } = scene();
  const box = boxInOutput({ x: 144, y: 90, width: 288, height: 180 }, still, frame);
  assert.deepEqual(
    Object.values(box).map(Math.round),
    [435, 122, 262, 164],
  );
});

test('camera clamps at the page edge', () => {
  const topLeft = scene((_, steps) => { steps[1].box = { x: 0, y: 0, width: 100, height: 40 }; });
  const camera = topLeft.at(topLeft.times.new.outAction);
  assert.equal(camera.scale, 1.5);
  assert.ok(camera.tx === 0 && camera.ty === 0);

  const bottomRight = scene((_, steps) => { steps[1].box = { x: 1340, y: 860, width: 100, height: 40 }; });
  const far = bottomRight.at(bottomRight.times.new.outAction);
  const { window } = bottomRight.frame;
  assert.equal(far.tx, window.width * -0.5);
  assert.equal(far.ty, window.height * -0.5);
});

test('the window never shows outside the page while the camera moves', () => {
  const { schedule, frame, at } = scene((_, steps) => { steps[1].box = { x: 0, y: 860, width: 100, height: 40 }; });
  for (let ms = 0; ms < schedule.segments.at(-1).outEnd; ms += 1000 / 30) {
    const { scale, tx, ty } = at(ms);
    assert.ok(tx <= 1e-9 && tx >= frame.window.width * (1 - scale) - 1e-9, `tx at ${ms}`);
    assert.ok(ty <= 1e-9 && ty >= frame.window.height * (1 - scale) - 1e-9, `ty at ${ms}`);
  }
});

test('zoom in eases over the cursor move and holds', () => {
  const { at, times } = scene();
  const { outStart, outAction, outEnd } = times.new;
  assert.deepEqual(at(outStart), still);
  assert.equal(at((outStart + outAction) / 2).scale, 1.25);
  assert.ok(at(outStart + (outAction - outStart) / 4).scale < 1.125);
  assert.deepEqual(at(outEnd - 1), at(outAction));
});

test('no zoom for a wide target, a step without a box, other actions or "none"', () => {
  const wide = scene((_, steps) => { steps[1].box.width = 0.6 * 1440; });
  assert.deepEqual(wide.at(wide.times.new.outAction), still);
  const bare = scene((_, steps) => { delete steps[1].box; });
  assert.deepEqual(bare.at(bare.times.new.outAction), still);
  const wait = scene((steps) => { steps[1].action = 'waitFor'; });
  assert.deepEqual(wait.at(wait.times.new.outAction), still);
  const none = scene((steps) => { steps[1].zoom = 'none'; });
  assert.deepEqual(none.at(none.times.new.outAction), still);
});

test('an explicit zoom wins over the automatic one', () => {
  const s = scene((steps, timed) => {
    steps[1].action = 'waitFor';
    steps[1].zoom = 1.8;
    timed[1].box.width = 1000;
  });
  assert.equal(s.at(s.times.new.outAction).scale, 1.8);
});

test('camera never exceeds 2', () => {
  for (const zoom of [2, 3]) {
    const { schedule, at } = scene((steps) => { steps[1].zoom = zoom; });
    let peak = 0;
    for (let ms = 0; ms < schedule.segments.at(-1).outEnd; ms += 1000 / 30) peak = Math.max(peak, at(ms).scale);
    assert.equal(peak, 2);
  }
});

test('consecutive zoomed steps do not zoom out', () => {
  const { at, times } = scene();
  for (let ms = times.new.outAction; ms <= times.save.outAction; ms += 1000 / 30) {
    assert.ok(at(ms).scale >= 1.5, `scale ${at(ms).scale} at ${ms}`);
  }
  assert.notEqual(at(times.save.outAction).tx, at(times.new.outAction).tx);
});

test('zooms out over 500 ms when the next step is not zoomed', () => {
  const { at, times } = scene((steps) => { steps[2].zoom = 'none'; });
  const { outStart } = times.save; // its cursor move lasts 1000 ms
  assert.equal(at(outStart).scale, 1.5);
  assert.equal(at(outStart + 250).scale, 1.25);
  assert.deepEqual(at(outStart + 500), still);
});

test('a zoomed step without a cursor move eases in over 500 ms', () => {
  const { at, times } = scene((steps, timed) => {
    steps[1].action = 'show';
    timed[1].startMs = timed[1].actionMs;
  });
  const { outStart } = times.new;
  assert.deepEqual(at(outStart), still);
  assert.equal(at(outStart + 250).scale, 1.25);
  assert.equal(at(outStart + 500).scale, 1.5);
});

test('holds the previous camera during a section card', () => {
  const { schedule, at, times } = scene();
  const card = schedule.segments.find((s) => s.kind === 'section' && s.sectionIndex === 1);
  for (const ms of [card.outStart, (card.outStart + card.outEnd) / 2, card.outEnd - 1]) {
    assert.deepEqual(at(ms), at(times.new.outAction));
  }
});

test('a zoomed step that navigates zooms out after its action and stays out', () => {
  const { at, times } = scene((_, timed) => { timed[1].navigated = true; });
  const { outAction, outEnd } = times.new;
  assert.equal(at(outAction).scale, 1.5);
  assert.equal(at(outAction + 250).scale, 1.25);
  assert.ok(at(outAction + 125).scale > 1.375); // eased, not linear
  for (let ms = outAction + 500; ms < outEnd; ms += 1000 / 30) assert.deepEqual(at(ms), still);
  assert.deepEqual(at(outEnd), still);

  // the next zoomed step starts from the whole page
  const next = times.save;
  assert.deepEqual(at(next.outStart), still);
  assert.equal(at((next.outStart + next.outAction) / 2).scale, 1.25);
  assert.equal(at(next.outAction).scale, 1.5);
});

test('a step that does not navigate keeps its zoom to the end', () => {
  const { at, times } = scene();
  assert.equal(at(times.new.outAction + 500).scale, 1.5);
  assert.equal(at(times.new.outEnd).scale, 1.5);
});

/** A zoomed step, a press with nothing to read, a zoomed step, all in one section. */
const around = (change = () => {}) => scene((steps, filmed) => {
  Object.assign(steps[0], { action: 'click', label: 'First' });
  filmed[0].box = { x: 100, y: 100, width: 120, height: 40 };
  Object.assign(steps[1], { action: 'press', label: undefined, comment: undefined });
  delete filmed[1].box;
  steps[2].sectionIndex = 0;
  change(steps, filmed);
});

/** Every camera while step id plays. */
const during = ({ at, times }, id) => {
  const cameras = [];
  for (let ms = times[id].outStart; ms < times[id].outEnd; ms += 1000 / 30) cameras.push(at(ms));
  return cameras;
};

test('a continuation without a target holds the camera', () => {
  const view = around();
  const { at, times } = view;
  const held = at(times.open.outEnd - 1);
  assert.equal(held.scale, 1.5);
  for (const camera of during(view, 'new')) assert.deepEqual(camera, held);
  // the next zoomed step pans there without zooming out
  for (const camera of during(view, 'save')) assert.equal(camera.scale, 1.5);
});

test('a wait continuation without a target holds the camera too', () => {
  const view = around((steps) => { Object.assign(steps[1], { action: 'wait', ms: 500 }); });
  const held = view.at(view.times.open.outEnd - 1);
  assert.equal(held.scale, 1.5);
  for (const camera of during(view, 'new')) assert.deepEqual(camera, held);
});

test('a run of continuations holds it too', () => {
  const view = around((steps, filmed) => {
    Object.assign(steps[2], { action: 'press', label: undefined, comment: undefined });
    delete filmed[2].box;
  });
  const held = view.at(view.times.open.outEnd - 1);
  for (const camera of during(view, 'save')) assert.deepEqual(camera, held);
});

test('a scroll without a target moves the page, so it does not hold the camera', () => {
  const view = around((steps) => { Object.assign(steps[1], { action: 'scroll', y: 400 }); });
  const { at, times } = view;
  assert.equal(at(times.open.outEnd - 1).scale, 1.5);
  assert.deepEqual(at(times.new.outEnd - 1), still);
});

test('a continuation that navigated still zooms out', () => {
  const { at, times } = around((_, filmed) => { filmed[1].navigated = true; });
  assert.deepEqual(at(times.new.outEnd - 1), still);
});

test('a labelled step without a target still zooms out', () => {
  const { at, times } = around((steps) => { steps[1].label = 'Press Enter'; });
  assert.deepEqual(at(times.new.outEnd - 1), still);
});

test('a continuation does not hold the camera of another section', () => {
  const { at, times } = around((steps) => {
    steps[1].sectionIndex = 1;
    steps[2].sectionIndex = 1;
  });
  assert.deepEqual(at(times.new.outEnd - 1), still);
});
