// What each output frame shows: one plain object per frame, which the compositor page draws as it is.
import { POINTER_ACTIONS } from './actions.mjs';
import { boxInOutput, cameraAt } from './camera.mjs';
import { isContinuation, srcFrameAt } from './schedule.mjs';

const FADE_MS = 200;
const HIGHLIGHT_GAP = 6; // output px around the box
const RIPPLE_MS = 400;
const RIPPLE_RADIUS = 48;
// a click's new page paints some frames after it; the box must be gone by then
const PAGE_LEAVES_MS = 50;

/** The name of footage frame n in the frames folder; ffmpeg writes them by FOOTAGE_PATTERN. */
export const FOOTAGE_PATTERN = '%06d.jpg';
const footageName = (n) => `${String(n).padStart(6, '0')}.jpg`;

const fade = (ms, from) => Math.min((ms - from) / FADE_MS, 1);

/** Whether the page a step's box was measured on is still in the picture. */
function boxHolds(step, filmed, stills, sinceAction) {
  const leaves = filmed.navigated || (step.action === 'scroll' && (step.x ?? step.y) !== undefined);
  // the still of a click is taken before it, every other one after the action
  return !leaves || (stills ? step.action === 'click' : sinceAction < PAGE_LEAVES_MS);
}

/** Stills have no cursor track: the cursor stands where the last pointer step put it. */
function restingCursors(stepFile, timeline) {
  let at = { x: timeline.viewport.width / 2, y: timeline.viewport.height / 2 };
  return stepFile.steps.map((step, i) => {
    const { box } = timeline.steps[i];
    if (box && POINTER_ACTIONS.has(step.action)) at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return at;
  });
}

/**
 * For each step, the index of the step whose label and caption are on screen while it plays:
 * its own, or for a continuation that of the last step with text in its section.
 */
function textSteps(steps) {
  let last;
  return steps.map((step, i) => {
    if (!isContinuation(step)) last = i;
    return steps[last]?.sectionIndex === step.sectionIndex ? last : i;
  });
}

const contains = (box, { x, y }) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;

/** Returns { frames, cameras }, one of each per output frame. The steps of both files must match. */
export function buildFrames(stepFile, timeline, schedule, layout) {
  const { sections } = stepFile;
  const resting = timeline.stills && restingCursors(stepFile, timeline);

  const cardState = ({ kind, outStart, sectionIndex }, ms) => (kind === 'title'
    ? { kind, text: stepFile.title, opacity: 1 }
    : {
      kind,
      text: sections[sectionIndex].title,
      ...(sections.length > 1 && { count: `${sectionIndex + 1} / ${sections.length}` }),
      opacity: fade(ms, outStart),
    });

  // a caption waits for its evidence: a step's target is there from the start, a result once it has settled
  const captionAt = stepFile.steps.map(({ id }, i) => {
    if (timeline.steps[i].box) return schedule.steps[i].outStart;
    const last = schedule.segments.findLast((s) => s.kind === 'play' && s.stepId === id);
    return last.outStart + timeline.steps[i].settledMs - last.srcStart;
  });

  const textFrom = textSteps(stepFile.steps);
  // labels are numbered among themselves, so that steps without one leave no gap
  let labelled = 0;
  const numbers = stepFile.steps.map((step) => (step.label?.trim() ? (labelled += 1) : undefined));

  const stepState = (n, ms, camera) => {
    const i = schedule.steps.findLastIndex((s) => s.outStart <= ms);
    const step = stepFile.steps[i];
    const filmed = timeline.steps[i];
    const { outStart, outAction } = schedule.steps[i];
    const { box } = filmed;
    const src = srcFrameAt(schedule, n);
    const place = (rect) => boxInOutput(rect, camera, layout);

    const onPage = box && boxHolds(step, filmed, timeline.stills, ms - outAction);
    const cursorCss = resting ? resting[i] : timeline.cursor[Math.min(src, timeline.cursor.length - 1)];
    const cursor = place({ ...cursorCss, width: 0, height: 0 });
    const afterCard = i === 0 || stepFile.steps[i - 1].sectionIndex !== step.sectionIndex;

    const state = {
      footage: timeline.stills ? `${step.id}.png` : footageName(Math.min(src, timeline.cursor.length - 1)),
      opacity: afterCard ? fade(ms, outStart) : 1,
      cursor: {
        x: cursor.x,
        y: cursor.y,
        shape: (onPage && contains(box, cursorCss) && filmed.cursorShape) || 'arrow',
      },
    };
    if (onPage && step.highlight) {
      const { x, y, width, height } = place(box);
      state.highlight = {
        x: x - HIGHLIGHT_GAP,
        y: y - HIGHLIGHT_GAP,
        width: width + 2 * HIGHLIGHT_GAP,
        height: height + 2 * HIGHLIGHT_GAP,
        opacity: fade(ms, outStart),
      };
    }
    const progress = (ms - outAction) / RIPPLE_MS;
    if (step.action === 'click' && progress >= 0 && progress < 1) {
      state.ripple = { x: cursor.x, y: cursor.y, radius: RIPPLE_RADIUS * progress, opacity: 1 - progress };
    }
    // carried text keeps the times of its own step, so it does not fade in again
    const t = textFrom[i];
    const { label, comment } = stepFile.steps[t];
    if (numbers[t]) state.label = { index: numbers[t], text: label, opacity: fade(ms, schedule.steps[t].outStart) };
    if (comment && ms >= captionAt[t]) state.caption = { text: comment, opacity: fade(ms, captionAt[t]) };
    return state;
  };

  const frames = [];
  const cameras = [];
  for (let n = 0; n < schedule.frames; n += 1) {
    const ms = (n * 1000) / schedule.fps;
    const segment = schedule.segments.find((s) => ms >= s.outStart && ms < s.outEnd);
    const camera = cameraAt(stepFile, timeline, schedule, layout, ms);
    cameras.push(camera);
    frames.push(segment.srcStart === undefined ? { card: cardState(segment, ms) } : stepState(n, ms, camera));
  }
  return { frames, cameras };
}
