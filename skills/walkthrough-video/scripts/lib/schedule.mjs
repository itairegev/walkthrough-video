// Maps the footage's time to the video's time: cards, played stretches and freezes. All times in ms.
const FPS = 30;
const TITLE_MS = 2000;
const SECTION_MS = 1500;
const MAX_SETTLE_MS = 1000;
const MIN_FREEZE_MS = 1200;
const CONTINUATION_FREEZE_MS = 300;

/** How long a step's label and comment take to read; 0 when it has neither. */
export function readingMs({ label = '', comment = '' }) {
  const words = `${label} ${comment}`.split(/\s+/).filter(Boolean).length;
  return words === 0 ? 0 : 800 + 300 * words;
}

/** A step with nothing to read carries on the step before it. */
export const isContinuation = (step) => readingMs(step) === 0;

export function buildSchedule(stepFile, timeline) {
  const segments = [];
  const steps = [];
  const sections = [];
  let now = 0;
  const add = (kind, ms, rest) => {
    segments.push({ kind, outStart: now, outEnd: now + ms, ...rest });
    now += ms;
  };
  const play = (stepId, srcStart, srcEnd) => add('play', srcEnd - srcStart, { srcStart, srcEnd, stepId });
  const filmed = new Map(timeline.steps.map((step) => [step.id, step]));

  add('title', TITLE_MS);
  for (const step of stepFile.steps) {
    const { sectionIndex } = step;
    if (sectionIndex !== sections.at(-1)?.index) {
      sections.push({ index: sectionIndex, title: stepFile.sections[sectionIndex].title, outStart: now });
      add('section', SECTION_MS, { sectionIndex });
    }

    const { startMs, actionMs, settledMs, endMs } = filmed.get(step.id);
    const outStart = now;
    const cutAt = actionMs + MAX_SETTLE_MS;
    // a type step settles only after its last keystroke, so cutting it would skip the typing
    if (step.action !== 'type' && settledMs > cutAt) {
      play(step.id, startMs, cutAt);
      play(step.id, settledMs, endMs);
    } else {
      play(step.id, startMs, endMs);
    }
    const freezeMs = isContinuation(step) ? CONTINUATION_FREEZE_MS : Math.max(MIN_FREEZE_MS, readingMs(step));
    add('freeze', freezeMs + step.hold, { srcStart: endMs, srcEnd: endMs, stepId: step.id });
    steps.push({ id: step.id, outStart, outAction: outStart + (actionMs - startMs), outEnd: now });
    sections.at(-1).outEnd = now;
  }

  return { fps: FPS, frames: Math.ceil((now * FPS) / 1000), segments, steps, sections };
}

/** The footage frame shown in output frame outFrame, or null on a card and past the end. */
export function srcFrameAt(schedule, outFrame) {
  const outMs = (outFrame * 1000) / schedule.fps;
  const segment = schedule.segments.find((s) => outMs >= s.outStart && outMs < s.outEnd);
  if (segment?.srcStart === undefined) return null;
  const srcMs = segment.kind === 'freeze' ? segment.srcStart : segment.srcStart + (outMs - segment.outStart);
  // the sum of two times can land a hair under a frame boundary
  return Math.floor((srcMs * schedule.fps) / 1000 + 1e-6);
}
