// Curved, eased mouse path. Idea from webreel (https://github.com/vercel-labs/webreel).
const POINT_MS = 1000 / 60;
const STRAIGHT_BELOW_PX = 80;

/** Two numbers in [0, 1) that depend only on the seed (mulberry32). */
function randomPair(seed) {
  let state = seed | 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return [next(), next()];
}

/** Fast start, long soft landing. */
const ease = (t) => (t <= 0.4 ? 0.5 * (t / 0.4) ** 2 : 0.5 + 0.5 * (1 - (1 - (t - 0.4) / 0.6) ** 3));

/** Points 1/60 s apart, from and to included. The same seed gives the same path. */
export function planMove(from, to, seed) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const durationMs = 180 + 16 * Math.sqrt(distance);

  const [size, side] = randomPair(seed);
  // a share of the distance, so the perpendicular (-dy, dx) needs no normalising
  const bend = distance < STRAIGHT_BELOW_PX ? 0 : (0.03 + 0.07 * size) * (side < 0.5 ? -1 : 1);
  const control = {
    x: from.x + dx / 2 - dy * bend,
    y: from.y + dy / 2 + dx * bend,
  };

  const last = Math.ceil(durationMs / POINT_MS);
  const points = [];
  for (let i = 0; i < last; i += 1) {
    const t = ease((i * POINT_MS) / durationMs);
    const at = (axis) => from[axis] + 2 * (1 - t) * t * (control[axis] - from[axis]) + t ** 2 * (to[axis] - from[axis]);
    points.push({ x: at('x'), y: at('y') });
  }
  points.push({ x: to.x, y: to.y });
  return { durationMs, points };
}
