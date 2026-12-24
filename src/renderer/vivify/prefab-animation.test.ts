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

test('blend shapes start at their serialized weights and follow their curves', () => {
  const channels = [
    { hash: 7, frames: [] },
    { hash: 8, frames: [] },
  ];
  const skinned = { mesh: 0, bones: [], root: null, shapes: { channels, vertices: {} }, shape_weights: [30, 40] };
  const face = { ...node(0), renderers: [{ mesh: null, materials: [], skinned }] };
  const [root, child] = pack.prefabs.a ?? [];
  const clip = pack.clips[0];
  if (root === undefined || clip === undefined) throw new Error('no prefab');
  const shaped = {
    ...pack,
    prefabs: { a: [{ ...root, animator: root.animator && { ...root.animator, paths: [[1, 2]] } }, child, face] },
    // the first key set grows by 1 per second
    clips: [{ ...clip, curves: [{ path: 1, target: { BlendShape: 8 }, comp: 0, keys: { offset: 0, len: 0 } }] }],
  } as unknown as VivifyPack;
  const animation = new PrefabAnimation(shaped, { time: 10, asset: 'a', tracks: [] });
  const weights = (time: number) => {
    animation.sample(time);
    return [...(animation.shapeWeights[2] ?? [])];
  };
  expect(weights(13)).toEqual([30, 3]);
  expect(weights(11)).toEqual([30, 1]);
  expect(animation.shapeWeights[0]).toBeUndefined();
});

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

test('plays a humanoid clip on the avatar of the animator', () => {
  const identity = [0, 0, 0, 1];
  const bone = (path: number, parent: number, t: number[]) => ({ path, parent, axes: 0, t, q: identity, s: [1, 1, 1] });
  const limits = { sgn: [1, 1, 1], min: [-1, -1, -1], max: [1, 1, 1] };
  const human = (Human: number, offset: number) => ({ path: 0, target: { Human }, comp: 0, keys: { offset, len: 0 } });
  const humanoid = {
    ...pack,
    prefabs: {
      a: [
        node(null, {
          controller: 0,
          enabled: true,
          paths: [
            [0, 0],
            [1, 1],
            [2, 2],
          ],
          avatar: 0,
        }),
        node(0),
        node(1),
      ],
    },
    avatars: [
      {
        nodes: [bone(1, -1, [0, 1, 0]), bone(2, 0, [0, 0.5, 0])],
        axes: [{ pre: identity, post: identity, ...limits }],
        // hips and spine only
        body: Array.from({ length: 25 }, (_, i) => (i === 0 ? 0 : i === 7 ? 1 : -1)),
        hands: [],
        root_t: [0, 1, 0],
        root_q: identity,
        scale: 1,
      },
    ],
    // the body along x by 1 per second from 0, 1 up; Spine Front-Back at 0.5
    clips: [{ ...pack.clips[0], curves: [human(7, 0), human(8, 4), human(42, 3)] }],
    floats: ({ offset }: { offset: number }) => new Float32Array([...curves, [0, 0, 0, 0, 1]][offset] ?? []),
  } as unknown as VivifyPack;
  const animation = new PrefabAnimation(humanoid, { time: 0, asset: 'a', tracks: [], position: [0, 0, 0] });
  animation.sample(1);
  const before = animation.position[3] ?? NaN;
  animation.sample(2);
  expect(animation.position[0]).toBe(0);
  expect((animation.position[3] ?? NaN) - before).toBeCloseTo(1);
  expect(animation.rotation[8 + 2]).toBeCloseTo(Math.sin(0.25));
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
