// Where things sit in the output frame, in output pixels.
const OUT = { width: 1920, height: 1080 };
const BAND_HEIGHT = 180;
const PADDING = 40;
const LABEL_HEIGHT = 52;
const CAPTION_TOP = 66; // from the band's top
const CAPTION_HEIGHT = 98; // two lines at the compositor's caption size
const MIN_TEXT_WIDTH = 900; // a narrow window would squeeze the text

/** pxPerCss is how many window pixels one CSS pixel of the filmed page takes, unzoomed. */
export function layout(viewport) {
  const stage = { x: 0, y: 0, width: OUT.width, height: OUT.height - BAND_HEIGHT };
  const pxPerCss = Math.min(
    (stage.width - 2 * PADDING) / viewport.width,
    (stage.height - 2 * PADDING) / viewport.height,
  );
  const width = viewport.width * pxPerCss;
  const height = viewport.height * pxPerCss;
  // label and caption share one column: the window's, or a wider one centred under it
  const textWidth = Math.max(width, MIN_TEXT_WIDTH);
  const column = { x: (OUT.width - textWidth) / 2, width: textWidth };
  return {
    out: { ...OUT },
    band: { x: 0, y: stage.height, width: OUT.width, height: BAND_HEIGHT },
    stage,
    window: { x: (stage.width - width) / 2, y: (stage.height - height) / 2, width, height },
    label: { ...column, y: stage.height, height: LABEL_HEIGHT },
    caption: { ...column, y: stage.height + CAPTION_TOP, height: CAPTION_HEIGHT },
    pxPerCss,
  };
}
