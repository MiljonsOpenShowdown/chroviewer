import { expect, test } from 'vite-plus/test';

import { HeckWindowBaseProviders } from './base-provider';

const providers = () =>
  new HeckWindowBaseProviders(
    (name, beat) => (name === 'baseEnergy' ? [0.5] : [beat >= 1 ? 1 : 0, 0, 0]),
    (beat) => beat,
    (seconds) => seconds,
  );

test('windowed smoothing approaches a step exponentially, whatever the order of the reads', () => {
  const forward = providers();
  const backward = providers();
  expect(forward.baseProvider('baseEnergy.s4', 3)).toEqual([0.5]);
  const early = forward.baseProvider('baseHeadPosition.s2.x', 1.5)?.[0];
  const late = forward.baseProvider('baseHeadPosition.s2.x', 3)?.[0];
  expect(backward.baseProvider('baseHeadPosition.s2.x', 3)?.[0]).toBe(late);
  expect(backward.baseProvider('baseHeadPosition.s2.x', 1.5)?.[0]).toBe(early);
  // 31 steps of 1/60 s from 1 s to 1.5 s, each takes 2/60 of what is left
  expect(early).toBeCloseTo(1 - (29 / 30) ** 31, 9);
  expect(late).toBeCloseTo(1 - (29 / 30) ** 121, 9);
});
