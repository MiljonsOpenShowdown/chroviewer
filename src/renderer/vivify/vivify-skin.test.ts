import { BufferAttribute, BufferGeometry, Matrix4, type WebGLRenderer } from 'three';
import { expect, test, vi } from 'vite-plus/test';

import type { VivifyPack } from './pack';
import { VivifySkinning } from './vivify-skin';

const skinned = { mesh: 0, root: 0, bones: [null, 1, null] };

/** One vertex on bones 1 (0.25) and 2 (0.75); bone 0 is not used, bone 2 is outside the prefab. */
function setUp() {
  const vertices = new Float32Array(46);
  vertices.set([1, 0, 0, 0, 1, 0, 1, 0, 0, -1]);
  const weights = new Float32Array(8);
  new Uint32Array(weights.buffer).set([1, 2, 0, 0]);
  weights.set([0.25, 0.75], 4);
  const bind = new Float32Array([
    ...new Matrix4().makeTranslation(100, 0, 0).elements,
    ...new Matrix4().makeTranslation(1, 0, 0).elements,
    ...new Matrix4().makeTranslation(3, 0, 0).elements,
  ]);
  // the first word is the index of the vertex
  const shape = new Float32Array([0, ...Array<number>(9).fill(3)]);
  const pack = {
    meshes: [
      {
        name: 'skin',
        vertex_count: 1,
        vertices: { offset: 0, len: vertices.byteLength },
        indices: { offset: 0, len: 0 },
        submeshes: [],
        points: [],
        skin: { vertices: { offset: 0, len: weights.byteLength }, bind_poses: { offset: 1, len: bind.byteLength } },
      },
    ],
    bytes: () => new Uint8Array(weights.buffer),
    floats: ({ offset }) => [vertices, bind, shape][offset] ?? bind,
  } satisfies Pick<VivifyPack, 'meshes' | 'bytes' | 'floats'>;

  const uploads: ArrayBufferView[] = [];
  let changes = new Float32Array();
  const draws = vi.fn();
  const bufferData = (_: number, data: ArrayBufferView | number) => {
    if (typeof data !== 'number') uploads.push(data);
  };
  let texels = new Float32Array();
  const calls: Record<string, unknown> = {
    bufferData,
    drawArrays: draws,
    bufferSubData: (...args: unknown[]) => {
      changes = (args[2] as Float32Array<ArrayBuffer>).slice();
    },
    getProgramParameter: () => true,
    texSubImage2D: (...args: unknown[]) => {
      texels = (args[8] as Float32Array<ArrayBuffer>).slice();
    },
  };
  // every other call makes an object; the constants do not matter
  const gl = new Proxy(calls, {
    get: (target, name: string) => target[name] ?? (/^[A-Z]/.test(name) ? 0 : () => ({})),
  });
  const state = { useProgram: vi.fn(), activeTexture: vi.fn(), bindTexture: vi.fn(), pixelStorei: vi.fn() };
  const renderer = { getContext: () => gl, state } as unknown as WebGLRenderer;
  return { skinning: new VivifySkinning(renderer, pack), uploads, draws, texels: () => texels, changes: () => changes };
}

const root = new Matrix4().makeTranslation(10, 0, 0);
const bone = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(10, 0, 0);

test('the vertices and the bone rows give the vertex in root space, also with a bone outside the prefab', () => {
  const { skinning, uploads, texels } = setUp();
  skinning.update(skinning.acquire(skinned, 0, null), [root, bone], {});
  skinning.flush();
  const [floats] = uploads;
  if (!(floats instanceof Float32Array)) throw new Error('no vertices');
  expect(floats).toHaveLength(18);
  expect(Array.from(floats.subarray(0, 10))).toEqual([1, 0, 0, 0, 1, 0, 1, 0, 0, -1]);
  // the unused bone has no place in the table
  expect(Array.from(new Uint32Array(floats.buffer).subarray(10, 14))).toEqual([0, 1, 0, 0]);
  const weights = floats.subarray(14);
  // the same sum as in the shader: rows of the blended matrix, times the vertex
  const rows = Array.from(
    { length: 12 },
    (_, i) => (texels()[i] ?? 0) * (weights[0] ?? 0) + (texels()[12 + i] ?? 0) * (weights[1] ?? 0),
  );
  const move = (x: number, y: number, z: number, w: number) =>
    [0, 4, 8].map((r) => (rows[r] ?? 0) * x + (rows[r + 1] ?? 0) * y + (rows[r + 2] ?? 0) * z + (rows[r + 3] ?? 0) * w);
  // bone 1: (1 + 1) turned to y = 2. Bone 2 has only its bind pose: 1 + 3 - 10 = -6
  const expected = [
    [move(1, 0, 0, 1), [-4.5, 0.5, 0]],
    [move(0, 1, 0, 0), [-0.25, 0.75, 0]],
    [move(1, 0, 0, 0), [0.75, 0.25, 0]],
  ] as const;
  for (const [actual, wanted] of expected) wanted.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 6));
});

test('blend shapes are added before the bones, and a skin is written again when only their weights change', () => {
  const { skinning, draws, changes } = setUp();
  const frames = [{ weight: 100, first: 0, count: 1 }];
  const shapes = { channels: [{ hash: 1, frames }], vertices: { offset: 2, len: 40 } };
  const skin = skinning.acquire({ ...skinned, shapes }, 0, null);
  const pose = {};
  const show = (weight: number) => {
    skinning.update(skin, [root, bone], pose, [weight]);
    skinning.flush();
    return draws.mock.calls.length;
  };
  expect(show(0)).toBe(1);
  expect(show(50)).toBe(2);
  // half of the change of vertex 0, which is all threes
  expect(Array.from(changes())).toEqual(Array(9).fill(1.5));
  expect(show(50)).toBe(2);
  expect(show(0)).toBe(3);
});

test('views share a skin, which is written once for each pose', () => {
  const { skinning, draws } = setUp();
  const skin = skinning.acquire(skinned, 0, 'a');
  expect(skinning.acquire(skinned, 0, 'a')).toBe(skin);
  const show = (worlds: Matrix4[]) => {
    skinning.update(skin, worlds, {});
    skinning.flush();
    return draws.mock.calls.length;
  };
  expect(show([root, bone])).toBe(1);
  // the other view, at the same time
  expect(show([root.clone(), bone.clone()])).toBe(1);
  // a camera at another time, then the first time again
  expect(show([root, root])).toBe(2);
  expect(show([root, bone])).toBe(3);

  const shared = new BufferGeometry();
  shared.setAttribute('_p2vs_location0', new BufferAttribute(new Float32Array(3), 3));
  shared.setAttribute('_p2vs_location3', new BufferAttribute(new Float32Array(4), 4));
  const geometry = skin.geometry(shared);
  expect(geometry.getAttribute('_p2vs_location0')).not.toBe(shared.getAttribute('_p2vs_location0'));
  expect(geometry.getAttribute('_p2vs_location3')).toBe(shared.getAttribute('_p2vs_location3'));

  skinning.release(skin);
  expect(skinning.acquire(skinned, 0, 'a')).toBe(skin);
  skinning.release(skin);
  skinning.release(skin);
  expect(skinning.acquire(skinned, 0, 'a')).not.toBe(skin);
});
