import { Group, Mesh } from 'three';
import { expect, test } from 'vite-plus/test';

import { createBackgroundGradientMaterial } from '../materials/scene-materials';
import { takeLiveGradient } from './game-gradient';
import type { FogUniforms } from './pipeline';

test('takes the light driven gradient over from its mesh', () => {
  const root = new Group();
  const mesh = new Mesh(
    undefined,
    createBackgroundGradientMaterial(
      {} as FogUniforms,
      [1, 0, 0, 1],
      [
        { color: [0, 0, 0, 0], startT: 0, exp: 1 },
        { color: [0.4, 0.4, 0.4, 1], startT: 0.5, exp: 1 },
        { color: [0.2, 0.2, 0.2, 1], startT: 1, exp: 1 },
      ],
    ),
  );
  mesh.name = 'GradientBackground:background-gradient';
  root.add(mesh);
  const live = takeLiveGradient(root);
  const ramp = live?.gradient.ramp ?? new Uint8Array();
  expect([ramp[0], ramp[32 * 4], ramp[127 * 4]]).toEqual([0, 51, 51]);
  expect(live?.readTint().r).toBeCloseTo(1);
  root.visible = false;
  expect(live?.readTint().toArray()).toEqual([0, 0, 0]);
});
