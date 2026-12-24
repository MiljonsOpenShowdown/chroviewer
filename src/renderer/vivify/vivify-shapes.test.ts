import { expect, test } from 'vite-plus/test';

import { VivifyShapes } from './vivify-shapes';

test('blend shapes add between their frames, stop at the last one, and leave nothing behind', () => {
  // both change vertex 1: +2 x at weight 50, +10 x and +4 normal z at weight 100; then +1 y at weight 100
  const changes = new Float32Array(
    [
      [0, 2, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 10, 0, 0, 0, 0, 4, 0, 0, 0],
      [0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    ].flat(),
  );
  const indices = new Uint32Array(changes.buffer);
  for (const at of [0, 10, 20]) indices[at] = 1;
  const shapes = new VivifyShapes(
    { floats: () => changes },
    {
      channels: [
        {
          hash: 1,
          frames: [
            { weight: 50, first: 0, count: 1 },
            { weight: 100, first: 1, count: 1 },
          ],
        },
        { hash: 2, frames: [{ weight: 100, first: 2, count: 1 }] },
      ],
      vertices: { offset: 0, len: 0 },
    },
    2,
  );
  const vertex = () => [...shapes.vertices.subarray(9)];
  expect(shapes.update([0])).toBe(false);
  expect(shapes.update([25, 50])).toBe(true);
  expect(vertex()).toEqual([1, 0.5, 0, 0, 0, 0, 0, 0, 0]);
  shapes.update([75]);
  // half of each frame
  expect(vertex()).toEqual([6, 0, 0, 0, 0, 2, 0, 0, 0]);
  shapes.update([300, -100]);
  expect(vertex()).toEqual([10, 0, 0, 0, 0, 4, 0, 0, 0]);
  shapes.update([0, 0]);
  expect([...shapes.vertices]).toEqual(Array(18).fill(0));
});
