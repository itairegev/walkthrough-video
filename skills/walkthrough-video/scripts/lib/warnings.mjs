// Things a person should look at before publishing the video.
import { boxInOutput, targetCamera } from './camera.mjs';

const MAX_COMMENT = 110;
const SLACK = 0.5; // output px of rounding that does not count

const inside = (box, frame) => (
  box.x >= frame.x - SLACK && box.y >= frame.y - SLACK
  && box.x + box.width <= frame.x + frame.width + SLACK
  && box.y + box.height <= frame.y + frame.height + SLACK
);

// the schedule is part of the interface; no warning depends on timing
export function computeWarnings(stepFile, timeline, _schedule, layout) {
  const warnings = [];
  for (const step of stepFile.steps) {
    const warn = (code, message) => warnings.push({ code, stepId: step.id, message: `Step "${step.id}": ${message}` });
    const { box } = timeline.steps.find((s) => s.id === step.id);

    if (box) {
      // the box was measured before the action, so judge it through the camera that frames it,
      // not through wherever the camera is by the end of the step
      const shown = boxInOutput(box, targetCamera(stepFile, timeline, layout, step.id), layout);
      if (!inside(shown, layout.window)) warn('TARGET_CROPPED', 'the target does not fit in the picture');
    }

    if ((step.comment?.length ?? 0) > MAX_COMMENT) {
      warn('CAPTION_TOO_LONG', `the comment is over ${MAX_COMMENT} characters`);
    }
  }
  // a recording older than hide has none
  for (const selector of timeline.hideUnmatched ?? []) {
    warnings.push({
      code: 'HIDE_UNMATCHED',
      message: `The hide selector ${JSON.stringify(selector)} matched nothing while filming: check that nothing it was to hide is in the video`,
    });
  }
  return warnings;
}
