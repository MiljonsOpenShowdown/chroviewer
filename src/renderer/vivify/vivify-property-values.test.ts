import { expect, test } from 'vite-plus/test';

import { vector4Points } from '../../core/animation/point-definition';
import type { VivifyMap, VivifyPrefabEvent } from '../../core/vivify-data';
import type { VivifyPack } from './pack';
import { vivifyAnimatorInputs, VivifyPropertyValues } from './vivify-property-values';

// at 120 BPM a second is 2 beats; the provider gives the beat it is read at
const providers = { context: { baseProvider: (_: string, beat: number) => [beat, 1, 1, 1] }, songBpm: 120 };

test('a material value from a base provider is read at the event time, with its operation', () => {
  const points = vector4Points([['baseX', [2, 2, 2, 2, 'opMul']]]);
  const values = [{ time: 1, duration: 2, points: [...points, ...points] }];
  const map = {
    materialWrites: new Map([['m.mat', new Map([['_V', { type: 'Vector', values, textures: [] }]])]]),
    globalWrites: new Map(),
  } as unknown as VivifyMap;
  const pack = { materialNames: { 'm.mat': 0 }, materials: [], shaders: [] } as unknown as VivifyPack;
  const properties = new VivifyPropertyValues(map, pack, providers);
  const source = properties.source(0, '_V');
  properties.update(2);
  expect([...(source?.value ?? [])]).toEqual([8, 2, 2, 2]);
  // after the event the value of its end stays
  properties.update(10);
  expect(source?.value[0]).toBe(12);
});

test('an animator value from a base provider is read at its own time', () => {
  const inputs = vivifyAnimatorInputs(
    [
      {
        time: 1,
        duration: 1,
        id: 'a',
        properties: [
          { name: 'speed', type: 'Float', points: [...vector4Points([['baseX']]), ...vector4Points([['baseX']])] },
        ],
      },
    ],
    { id: 'a', time: 0 } as VivifyPrefabEvent,
    { controllers: [{ params: [{ name: 'speed', hash: 7 }] }] } as unknown as VivifyPack,
    providers,
  );
  const writes = inputs[0]?.writes ?? [];
  expect(writes[0]).toEqual([1, 2]);
  expect(writes.at(-1)).toEqual([2, 4]);
});
