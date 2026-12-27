// Zoom and pan over output time. A camera {scale, tx, ty} shows the window point p at p * scale + t.
// The clamp that keeps the window on the page is after testreel's approach (testreel, MIT licence).
import { isContinuation } from './schedule.mjs';

const AUTO_ZOOM = 1.5;
const MAX_ZOOM = 2;
const WIDE_TARGET = 0.6; // of the viewport's width; wider targets are not zoomed
const ZOOMED_ACTIONS = new Set(['click', 'type', 'select', 'show', 'hover']);
// these leave the page where it is; a scroll moves it under the camera
const HOLDING_ACTIONS = new Set(['press', 'wait']);
const EASE_MS = 500; // zooming out, and zooming in on a step with no cursor move
const UNZOOMED = { scale: 1, tx: 0, ty: 0 };

function zoomFor(step, box, viewport) {
  if (!box || step.zoom === 'none') return 1;
  if (typeof step.zoom === 'number') return Math.min(step.zoom, MAX_ZOOM);
  return ZOOMED_ACTIONS.has(step.action) && box.width < WIDE_TARGET * viewport.width ? AUTO_ZOOM : 1;
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/** The camera that frames a step's target: its box centred, as far as the page allows. */
export function targetCamera(stepFile, timeline, layout, id) {
  const step = stepFile.steps.find((s) => s.id === id);
  const { box } = timeline.steps.find((s) => s.id === id);
  const scale = zoomFor(step, box, stepFile.viewport);
  if (scale === 1) return UNZOOMED;
  const { window, pxPerCss } = layout;
  const shift = (size, centre) => clamp(size / 2 - centre * pxPerCss * scale, size * (1 - scale), 0);
  return {
    scale,
    tx: shift(window.width, box.x + box.width / 2),
    ty: shift(window.height, box.y + box.height / 2),
  };
}

const easeInOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3);

/** The camera on the way from one to another; progress runs from 0 to 1 and beyond. */
function between(from, to, progress) {
  if (progress >= 1) return to;
  const eased = easeInOut(progress);
  const mix = (a, b) => a + (b - a) * eased;
  return { scale: mix(from.scale, to.scale), tx: mix(from.tx, to.tx), ty: mix(from.ty, to.ty) };
}

export function cameraAt(stepFile, timeline, schedule, layout, outMs) {
  const index = schedule.steps.findLastIndex((step) => step.outStart <= outMs);
  if (index < 0) return UNZOOMED;

  const navigated = (i) => timeline.steps.find((step) => step.id === schedule.steps[i].id).navigated;
  // a step that changed the page leaves the camera on the whole of the new one
  const leftBy = (i) => (i < 0 || navigated(i) ? UNZOOMED : framedBy(i));
  // a press or wait continuation with no target has nothing to look at of its own: it stays where
  // its section was
  const framedBy = (i) => {
    const step = stepFile.steps[i];
    const { box } = timeline.steps.find((s) => s.id === step.id);
    const holds = !box && !navigated(i) && isContinuation(step) && HOLDING_ACTIONS.has(step.action)
      && stepFile.steps[i - 1]?.sectionIndex === step.sectionIndex;
    return holds ? leftBy(i - 1) : targetCamera(stepFile, timeline, layout, step.id);
  };
  const { outStart, outAction } = schedule.steps[index];
  const from = leftBy(index - 1);
  const to = framedBy(index);
  const moveMs = outAction - outStart;
  const easeMs = to.scale === 1 || moveMs === 0 ? EASE_MS : moveMs;
  const approach = (ms) => between(from, to, (ms - outStart) / easeMs);

  if (!navigated(index) || outMs <= outAction) return approach(outMs);
  return between(approach(outAction), UNZOOMED, (outMs - outAction) / EASE_MS);
}

/** Where a box measured on the page (CSS px) lands in the output frame. */
export function boxInOutput(box, camera, { window, pxPerCss }) {
  const k = pxPerCss * camera.scale;
  return {
    x: window.x + camera.tx + box.x * k,
    y: window.y + camera.ty + box.y * k,
    width: box.width * k,
    height: box.height * k,
  };
}
