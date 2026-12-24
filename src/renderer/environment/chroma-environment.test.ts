import { expect, test } from 'vite-plus/test';

import { parseV3ChromaEnvironment } from '../../core/chroma-environment';
import { buildChromaEnvironmentVariant } from './chroma-environment';
import type { EnvironmentData } from './types';

const black: [number, number, number] = [0, 0, 0];
const colorScheme = {
  colorLeft: black,
  colorRight: black,
  obstacleColor: black,
  envColorLeft: black,
  envColorRight: black,
  envColorWhite: black,
  envColorLeftBoost: black,
  envColorRightBoost: black,
  envColorWhiteBoost: black,
  supportsEnvironmentColorBoost: false,
};

test('moves an object with the tracks of the last entry that has a track', () => {
  const data: EnvironmentData = {
    version: 1,
    id: 'Test',
    title: 'Test',
    colorScheme,
    fogParams: { autoExposureLimit: 0, attenuation: 0, offset: 0, startY: 0, height: 0 },
    meshes: {},
    materials: {},
    objects: [
      {
        name: 'Rock',
        parent: -1,
        active: true,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        components: { ChromaIDMarker: [{ ChromaID: 'Test.[0]Rock', enabled: true }] },
      },
    ],
  };
  const { chromaEnvironment } = parseV3ChromaEnvironment({
    environment: [
      { id: 'Rock', lookupMethod: 'Contains', track: 'first' },
      { id: 'Rock', lookupMethod: 'EndsWith', track: 'last', localPosition: [1, 0, 0] },
      { id: 'Rock', lookupMethod: 'Contains', scale: [2, 2, 2] },
    ],
  });

  const variant = buildChromaEnvironmentVariant(data, chromaEnvironment);

  const wrapper = variant.data.objects[0]?.parent ?? -1;
  expect([...variant.tracks]).toEqual([['last', [wrapper]]]);
  expect(variant.data.objects[wrapper]).toMatchObject({ parent: -1, position: [1, 0, -0] });
});
