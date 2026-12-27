// A hand-written step file and timeline of three steps, shaped as loadStepFile and record write them.
export function fixture() {
  const viewport = { width: 1440, height: 900 };
  const step = (index, sectionIndex, rest) => ({ index, sectionIndex, zoom: 'auto', hold: 0, ...rest });
  const steps = [
    step(1, 0, { id: 'open', action: 'goto', url: '/' }),
    // label and comment together are 10 words
    step(2, 0, { id: 'new', action: 'click', target: '#new', label: 'Start a new invoice', comment: 'Every invoice starts from this button.' }),
    step(3, 1, { id: 'save', action: 'click', target: '#save', label: 'Save it', comment: 'It joins the list.' }),
  ];
  const sections = [
    { title: 'Create', steps: steps.slice(0, 2) },
    { title: 'Save', steps: steps.slice(2) },
  ];
  const at = (id, startMs, actionMs, settledMs, box) => ({
    id, navigated: false, scrollY: 0, startMs, actionMs, settledMs, endMs: settledMs + 400, ...(box && { box }),
  });
  return {
    stepFile: { viewport, sections, steps },
    timeline: {
      version: 1,
      fps: 30,
      viewport,
      scale: 2,
      durationMs: 12000,
      cursor: [],
      steps: [
        at('open', 100, 100, 600),
        at('new', 1500, 2100, 2500, { x: 600, y: 400, width: 120, height: 40 }),
        at('save', 4000, 5000, 9000, { x: 900, y: 600, width: 120, height: 40 }),
      ],
    },
  };
}
