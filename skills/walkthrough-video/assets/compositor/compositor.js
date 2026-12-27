// Draws one output frame at a time. Every number comes from window.__WT, computed by render.
const { layout, cameras, frames, framesDir } = window.__WT;
const byId = (id) => document.getElementById(`wt-${id}`);
const [stage, footage, marks, highlight, ripple, cursor, label, caption, card] = [
  'window', 'footage', 'marks', 'highlight', 'ripple', 'cursor', 'label', 'caption', 'card',
].map(byId);

// the point of each cursor picture (32 px wide) that sits on the cursor's position
const HOTSPOTS = { arrow: [4, 3], pointer: [12, 3], text: [16, 16] };
const CURSOR_SCALE = 1.25; // at zoom 1
const MARKS_OVERHANG = 12;
const MIN_FONT = 16;

function place(element, { x, y, width, height }) {
  Object.assign(element.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
}

place(stage, layout.window);
Object.assign(label.style, {
  top: `${layout.label.y}px`,
  maxWidth: `${layout.label.width}px`,
  height: `${layout.label.height}px`,
  lineHeight: `${layout.label.height}px`,
});
Object.assign(caption.style, {
  left: `${layout.caption.x}px`,
  top: `${layout.caption.y}px`,
  width: `${layout.caption.width}px`,
  maxHeight: `${layout.caption.height}px`,
});
{
  const { x, y, width, height } = layout.window;
  const sides = [y, layout.out.width - x - width, layout.out.height - y - height, x];
  marks.style.clipPath = `inset(${sides.map((side) => `${side - MARKS_OVERHANG}px`).join(' ')} round 20px)`;
}

/** Shrinks the text until it fits the element's own limits. */
function fit(element) {
  element.style.fontSize = '';
  let size = parseFloat(getComputedStyle(element).fontSize);
  const overflows = () => element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;
  while (size > MIN_FONT && overflows()) {
    size -= 1;
    element.style.fontSize = `${size}px`;
  }
}

/** Shows element when there is state for it. */
function show(element, state) {
  element.hidden = !state;
  if (state) element.style.opacity = state.opacity ?? 1;
  return Boolean(state);
}

async function setImage(img, url) {
  if (img.src !== url) img.src = url;
  await img.decode();
}

function drawCard(state) {
  if (!show(card, state)) return;
  card.dataset.kind = state.kind;
  const [count, text] = card.children;
  count.hidden = !state.count;
  count.textContent = state.count ?? '';
  text.textContent = state.text;
  fit(text);
}

function drawLabel(state) {
  if (!show(label, state)) return;
  const number = document.createElement('span');
  number.className = 'number';
  number.textContent = state.index;
  label.replaceChildren(number, ` · ${state.text}`);
  // dir="auto" has found the text's direction; the label starts from that side of its column
  const { x, width } = layout.label;
  const rtl = getComputedStyle(label).direction === 'rtl';
  label.style.left = rtl ? 'auto' : `${x}px`;
  label.style.right = rtl ? `${layout.out.width - x - width}px` : 'auto';
  fit(label);
}

function drawCaption(state) {
  caption.textContent = state?.text ?? '';
  if (show(caption, state)) fit(caption);
}

function drawMarks({ highlight: box, ripple: ring, cursor: at }, { scale }) {
  if (show(highlight, box)) {
    Object.assign(highlight.style, {
      transform: `translate(${box.x}px, ${box.y}px)`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
  }
  if (show(ripple, ring)) {
    Object.assign(ripple.style, {
      transform: `translate(${ring.x - ring.radius}px, ${ring.y - ring.radius}px)`,
      width: `${ring.radius * 2}px`,
      height: `${ring.radius * 2}px`,
    });
  }
  if (show(cursor, at)) {
    const [x, y] = HOTSPOTS[at.shape];
    const size = CURSOR_SCALE * scale;
    cursor.style.transform = `translate(${at.x - x * size}px, ${at.y - y * size}px) scale(${size})`;
  }
}

/** Draws output frame n; resolves when its pictures are decoded and everything is in place. */
window.seek = async (n) => {
  const frame = frames[n];
  const camera = cameras[n];
  drawCard(frame.card);
  drawLabel(frame.label);
  drawCaption(frame.caption);
  drawMarks(frame, camera);
  // the page's marks come and go with it
  marks.style.opacity = frame.opacity ?? 1;
  if (!show(stage, frame.footage && { opacity: frame.opacity })) return;
  footage.style.transform = `translate(${camera.tx}px, ${camera.ty}px) scale(${camera.scale})`;
  await Promise.all([
    setImage(footage, `${framesDir}/${frame.footage}`),
    setImage(cursor, new URL(`../cursors/${frame.cursor.shape}.svg`, document.baseURI).href),
  ]);
};
