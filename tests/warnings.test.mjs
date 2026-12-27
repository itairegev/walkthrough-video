import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layout } from '../skills/walkthrough-video/scripts/lib/layout.mjs';
import { buildSchedule } from '../skills/walkthrough-video/scripts/lib/schedule.mjs';
import { computeWarnings } from '../skills/walkthrough-video/scripts/lib/warnings.mjs';
import { fixture } from './walkthrough-fixture.mjs';

function warnings(change = () => {}) {
  const { stepFile, timeline } = fixture();
  change(stepFile.steps, timeline.steps);
  const schedule = buildSchedule(stepFile, timeline);
  return computeWarnings(stepFile, timeline, schedule, layout(stepFile.viewport));
}

const found = (list) => list.map(({ code, stepId }) => `${code} ${stepId}`);
const corner = { x: 0, y: 0, width: 100, height: 40 };

test('a clean fixture has no warnings', () => {
  assert.deepEqual(warnings(), []);
});

test('a comment over 110 characters gives CAPTION_TOO_LONG', () => {
  const list = warnings((steps) => { steps[1].comment = 'x'.repeat(130); });
  assert.deepEqual(found(list), ['CAPTION_TOO_LONG new']);
  assert.deepEqual(warnings((steps) => { steps[1].comment = 'x'.repeat(110); }), []);
});

test('a target that does not fit the zoomed window gives TARGET_CROPPED', () => {
  // 800 px of a 1440 px page is wider than the 720 px that show at zoom 2
  const list = warnings((steps, timed) => {
    steps[1].zoom = 2;
    timed[1].box = { x: 320, y: 400, width: 800, height: 40 };
  });
  assert.deepEqual(found(list), ['TARGET_CROPPED new']);
});

test('TARGET_CROPPED judges a step without a cursor move once the camera has arrived', () => {
  assert.deepEqual(warnings((steps, timed) => {
    // the camera starts on the far corner, where the previous step left it
    steps[0].zoom = 2;
    timed[0].box = corner;
    steps[1].action = 'show';
    timed[1].startMs = timed[1].actionMs;
    timed[1].box = { x: 1300, y: 800, width: 100, height: 40 };
  }), []);
});

test('a navigating step is judged on its target, before the camera pulls back', () => {
  const list = warnings((steps, timed) => {
    steps[1].zoom = 2;
    timed[1].box = { x: 320, y: 400, width: 800, height: 40 };
    timed[1].navigated = true;
  });
  assert.deepEqual(found(list), ['TARGET_CROPPED new']);
});
