import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planMove } from '../skills/walkthrough-video/scripts/lib/cursor-path.mjs';

const from = { x: 100, y: 100 };

test('planMove is deterministic and lands on target', () => {
  const to = { x: 340, y: 420 }; // 400 px away
  const plan = planMove(from, to, 7);
  assert.deepEqual(planMove(from, to, 7), plan);
  assert.notDeepEqual(planMove(from, to, 8).points, plan.points);
  assert.deepEqual(plan.points[0], from);
  assert.deepEqual(plan.points.at(-1), to);
  assert.ok(Math.abs(plan.durationMs - 500) <= 1, `${plan.durationMs}`);
  // one point per 1/60 s, both ends included
  assert.equal(plan.points.length, 31);
});

test('planMove long move is curved by 3 to 10 percent', () => {
  const to = { x: 1100, y: 100 };
  for (let seed = 1; seed <= 20; seed += 1) {
    const bow = Math.max(...planMove(from, to, seed).points.map((point) => Math.abs(point.y - 100)));
    // the curve reaches half of its control point's offset
    assert.ok(bow > 14 && bow <= 50, `seed ${seed} bows ${bow}`);
  }
});

test('planMove short move is straight', () => {
  const to = { x: 130, y: 140 }; // 50 px away
  for (const { x, y } of planMove(from, to, 7).points) {
    const off = Math.abs((x - from.x) * 40 - (y - from.y) * 30) / 50;
    assert.ok(off <= 0.5, `${x},${y} is ${off} px off the line`);
    assert.ok(x >= 99.5 && x <= 130.5 && y >= 99.5 && y <= 140.5);
  }
});

test('planMove copes with no distance', () => {
  const { points } = planMove(from, from, 1);
  assert.ok(points.length > 0);
  for (const point of points) assert.deepEqual(point, from);
});
