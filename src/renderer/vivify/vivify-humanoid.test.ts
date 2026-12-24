import { expect, test } from 'vite-plus/test';

import type { VivifyAvatar, VivifyNode } from './pack';
import { BODY, HUMAN_VALUES, VivifyHumanoid, VivifyRootMotion } from './vivify-humanoid';

const DEGREES = Math.PI / 180;
const IDENTITY: [number, number, number, number] = [0, 0, 0, 1];

// body bone, parent bone, offset: arms along x, 0.3 m per part
const BONES: [bone: number, parent: number, offset: [number, number, number]][] = [
  [0, -1, [0, 1, 0]],
  [1, 0, [-0.1, 0, 0]],
  [2, 0, [0.1, 0, 0]],
  [3, 1, [0, -0.5, 0]],
  [4, 2, [0, -0.5, 0]],
  [5, 3, [0, -0.5, 0]],
  [6, 4, [0, -0.5, 0]],
  [7, 0, [0, 0.5, 0]],
  [11, 7, [0, 0.3, 0]],
  [14, 7, [-0.2, 0, 0]],
  [15, 7, [0.2, 0, 0]],
  [16, 14, [-0.3, 0, 0]],
  [17, 15, [0.3, 0, 0]],
  [18, 16, [-0.3, 0, 0]],
  [19, 17, [0.3, 0, 0]],
];

const nodeOf = (bone: number) => BONES.findIndex(([own]) => own === bone);

const avatar: VivifyAvatar = {
  name: '',
  nodes: BONES.map(([, parent, t], i) => ({
    path: i + 1,
    parent: nodeOf(parent),
    axes: 0,
    t,
    q: IDENTITY,
    s: [1, 1, 1],
  })),
  axes: [
    {
      pre: IDENTITY,
      post: IDENTITY,
      sgn: [1, 1, 1],
      min: [-40 * DEGREES, -40 * DEGREES, -90 * DEGREES],
      max: [40 * DEGREES, 40 * DEGREES, 90 * DEGREES],
    },
  ],
  body: Array.from({ length: 25 }, (_, bone) => nodeOf(bone)),
  hands: [[], []],
  root_t: [0, 1, 0],
  root_q: IDENTITY,
  scale: 1,
};

/** The avatar's nodes below an Animator at the origin, with human values on top of the rest pose. */
function pose(change: [number, number[]][]) {
  const parents = [null, ...avatar.nodes.map(({ parent }) => parent + 1)];
  const paths = new Map(avatar.nodes.map(({ path }, i) => [path, i + 1]));
  const humanoid = new VivifyHumanoid(
    avatar,
    parents.map((parent) => ({ parent }) as VivifyNode),
    0,
    paths,
  );
  const values = humanoid.rest.slice();
  for (const [index, own] of change) values.set(own, index);
  const out = {
    position: new Float32Array([0, 0, 0, ...avatar.nodes.flatMap(({ t }) => t)]),
    rotation: new Float32Array(parents.flatMap(() => IDENTITY)),
    scale: new Float32Array(parents.length * 3).fill(1),
  };
  humanoid.apply(values, out);
  return {
    hips: Array.from(out.position.subarray(3, 6)),
    rotation: (bone: number) => Array.from(out.rotation.subarray((nodeOf(bone) + 1) * 4, (nodeOf(bone) + 2) * 4)),
  };
}

const near = (actual: number[], expected: number[]) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i] ?? NaN, 5));
};

test('turns the bones by their muscles and gives half of a twist to the bone below', () => {
  // Spine Front-Back at half of 90 degrees, Left Arm Twist at 40 degrees back
  const { rotation } = pose([
    [42, [0.5]],
    [42 + 41, [-1]],
  ]);
  near(rotation(7), [0, 0, Math.sin(22.5 * DEGREES), Math.cos(22.5 * DEGREES)]);
  near(rotation(14), [-Math.sin(10 * DEGREES), 0, 0, Math.cos(10 * DEGREES)]);
  near(rotation(16), [-Math.sin(10 * DEGREES), 0, 0, Math.cos(10 * DEGREES)]);
});

test('places the hips so that the centre of mass is where the clip has the body', () => {
  near(pose([]).hips, [0, 1, 0]);
  near(pose([[BODY, [2, 1.5, 0]]]).hips, [2, 1.5, 0]);
  // both arms up: in mass times metres the left goes from -1.05 across to 1.05 up and the right from 1.275 to 1.275
  const { hips } = pose([
    [42 + 39, [-1]],
    [42 + 48, [1]],
  ]);
  near(hips, [0.225 / 82.5, 1 - 2.325 / 82.5, 0]);
});

test('splits the body of a clip in root motion and pose', () => {
  const values = (x: number, z: number, turn: number) => {
    const out = new Float32Array(HUMAN_VALUES);
    out.set([x, 3, z, 0, Math.sin(turn / 2), 0, Math.cos(turn / 2)], BODY);
    // the feet 1 and 0.9 below the body
    out.set([0, -1, 0], 14);
    out.set([0, -0.9, 0], 21);
    return out;
  };
  const split = (root: VivifyRootMotion, loops: number) => {
    const out = values(5, 9, 0);
    root.apply(out, loops);
    return [Array.from(out.subarray(0, 3)), Array.from(out.subarray(BODY, BODY + 3))];
  };
  const first = values(5, 7, 0);
  const last = values(5, 10, 0);
  const settings = {
    bake_orientation: false,
    bake_position_y: true,
    bake_position_xz: false,
    keep_original_orientation: false,
    keep_original_position_y: true,
    keep_original_position_xz: false,
    height_from_feet: false,
  };
  // no settings: on the feet at the start, and the pose has all of the motion
  expect(split(new VivifyRootMotion(first, last, false), 0)).toEqual([
    [0, 0, 0],
    [0, 1, 2],
  ]);
  expect(split(new VivifyRootMotion(first, last, false, settings), 2)).toEqual([
    [0, 0, 0],
    [0, 3, 0],
  ]);
  // 3 m per loop
  expect(split(new VivifyRootMotion(first, last, true, settings), 2)).toEqual([
    [0, 0, 8],
    [0, 3, 0],
  ]);
  // each loop turns by 90 degrees: two loops of 3 m ahead end at (3, 3), facing back
  const turned = new VivifyRootMotion(first, values(5, 10, Math.PI / 2), true, settings);
  near(split(turned, 2)[0] ?? [], [3, 0, 1]);
});
