import { describe, expect, test } from 'vite-plus/test';

import type { VivifyNode, VivifyPack } from './pack';
import { PrefabAnimation } from './prefab-animation';

const node = (parent: number | null, animator: VivifyNode['animator'] = null): VivifyNode => ({
  name: '',
  parent,
  active: true,
  position: [1, 2, 3],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  renderers: [],
  animator,
  layer: 0,
  position_only: false,
});

// keys: time, then the cubic a, b, c, e
const curves = [
  [0, 0, 0, 1, 0],
  [0, 0, 0, 0, 90],
  [0, 0, 0, 0, 1, 2, 0, 0, 0, 0],
  [0, 0, 0, 0, 0.5],
];

const pack = {
  prefabs: { a: [node(null, { controller: 0, enabled: true, paths: [[1, 0]], avatar: null }), node(0)] },
  materials: [],
  controllers: [
    {
      name: '',
      params: [],
      layers: [
        {
          default_state: 0,
          weight: 1,
          any_state: [],
          states: [{ clip: 0, speed: 1, cycle_offset: 0, looped: false, transitions: [], speed_param: null }],
        },
      ],
    },
  ],
  clips: [
    {
      name: '',
      start: 0,
      stop: 4,
      looped: false,
      pptr: [],
      curves: [
        { path: 1, target: 'Position', comp: 0, keys: { offset: 0, len: 0 } },
        { path: 1, target: 'Euler', comp: 1, keys: { offset: 1, len: 0 } },
        { path: 1, target: 'Active', comp: 0, keys: { offset: 2, len: 0 } },
        { path: 1, target: { MaterialColor: '_Color' }, comp: 3, keys: { offset: 3, len: 0 } },
      ],
    },
  ],
  floats: ({ offset }: { offset: number }) => new Float32Array(curves[offset] ?? []),
} as unknown as VivifyPack;

const create = () => new PrefabAnimation(pack, { time: 10, destroyed: 20, asset: 'a', tracks: [], scale: [2, 2, 2] });

test('blends the two states of a cross-fade', () => {
  const state = (clip: number) => ({
    clip,
    speed: 1,
    cycle_offset: 0,
    looped: false,
    transitions: [],
    speed_param: null,
  });
  const toSecond = {
    dest: 1,
    duration: 1,
    offset: 0,
    exit_time: 0,
    has_exit_time: false,
    fixed_duration: true,
    can_self: false,
    conditions: [{ mode: 1, param: 7, threshold: 0 }],
  };
  const clip = (offset: number) => ({
    name: '',
    start: 0,
    stop: 4,
    looped: false,
    pptr: [],
    curves: [{ path: 1, target: 'Position' as const, comp: 0, keys: { offset, len: 0 } }],
  });
  const fading = {
    ...pack,
    controllers: [
      {
        name: '',
        params: [{ hash: 7, name: 'go', kind: 9, default: 0 }],
        layers: [{ default_state: 0, weight: 1, any_state: [toSecond], states: [state(0), state(1)] }],
      },
    ],
    // constant 0.5 and constant 90
    clips: [clip(3), clip(1)],
  };
  const animation = new PrefabAnimation(fading, { time: 0, asset: 'a', tracks: [] }, [
    { hash: 7, writes: [], triggers: [[1, true]] },
  ]);
  animation.sample(1.5);
  expect(animation.position[0]).toBeCloseTo((0.5 + 90) / 2);
});

const values = (animation: PrefabAnimation) => [
  [...animation.position],
  [...animation.rotation],
  [...animation.scale],
  [...animation.active],
  animation.materials.map(({ value, mask }) => [...value, mask]),
];

describe('PrefabAnimation', () => {
  test('samples the curves on the song clock between spawn and destroy', () => {
    const animation = create();
    expect(animation.sample(9.9)).toBe(false);
    expect(animation.sample(11)).toBe(true);
    expect([...animation.position]).toEqual([1, 2, 3, 1, 2, 3]);
    expect(animation.rotation[1]).toBeCloseTo(Math.SQRT1_2);
    expect([...animation.scale]).toEqual([2, 2, 2, 1, 1, 1]);
    expect([...animation.active]).toEqual([1, 1]);
    expect(animation.materials).toMatchObject([{ node: 0, name: '_Color', color: true, mask: 8 }]);
    expect(animation.materials[0]?.value[3]).toBe(0.5);
    animation.sample(13);
    // the child of an inactive node is inactive
    expect([...animation.active]).toEqual([0, 0]);
    expect(animation.sample(20)).toBe(false);
  });

  test('gives the same values after a seek as after playing', () => {
    const played = create();
    for (let time = 10; time <= 11.5; time += 0.25) played.sample(time);
    const seeked = create();
    seeked.sample(17);
    seeked.sample(11.5);
    expect(values(seeked)).toEqual(values(played));
  });
});
