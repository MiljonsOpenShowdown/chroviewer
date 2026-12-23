import { expect, test } from 'vite-plus/test';

import { laneRotationTable } from './lane-rotation';

test('turns the lane only for objects after an event, except for a first event at beat 0', () => {
  const angle = laneRotationTable([
    { jsonTime: 4, rotation: -30 },
    { jsonTime: 0, rotation: 15 },
  ]);
  expect([0, 4, 4.01].map(angle)).toEqual([15, 15, -15]);

  const left = laneRotationTable([{ jsonTime: 0, rotation: -15 }]);
  expect([0, 0.01].map(left)).toEqual([0, -15]);
});
