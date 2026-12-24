import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three';
import { expect, test } from 'vite-plus/test';

import type { VivifyPack } from './pack';
import { VivifySkin } from './vivify-skin';

test('skins positions and directions in root space even when a bone is outside the prefab', () => {
  const vertices = new Float32Array(46);
  vertices.set([1, 0, 0, 0, 1, 0, 1, 0, 0, -1]);
  const weights = new Float32Array(8);
  new Uint32Array(weights.buffer)[1] = 1;
  weights.set([0.25, 0.75], 4);
  const bind = new Float32Array([
    ...new Matrix4().makeTranslation(1, 0, 0).elements,
    ...new Matrix4().makeTranslation(3, 0, 0).elements,
  ]);
  const positions = { offset: 0, len: vertices.byteLength };
  const bindPoses = { offset: positions.len, len: bind.byteLength };
  const indices = { offset: bindPoses.offset + bindPoses.len, len: 0 };
  const pack = {
    meshes: [
      {
        name: 'skin',
        vertex_count: 1,
        vertices: positions,
        indices,
        submeshes: [],
        points: [],
        skin: { vertices: { offset: indices.offset, len: weights.byteLength }, bind_poses: bindPoses },
      },
    ],
    bytes: () => new Uint8Array(weights.buffer),
    floats: ({ offset }) => (offset === 0 ? vertices : bind),
  } satisfies Pick<VivifyPack, 'meshes' | 'bytes' | 'floats'>;
  const skin = new VivifySkin(pack, { mesh: 0, root: 0, bones: [1, null] }, 0);
  const shared = new BufferGeometry();
  shared.setAttribute('_p2vs_location0', new BufferAttribute(vertices.slice(0, 3), 3));
  shared.setAttribute('_p2vs_location1', new BufferAttribute(vertices.slice(3, 6), 3));
  shared.setAttribute('_p2vs_location2', new BufferAttribute(vertices.slice(6, 10), 4));
  const geometry = skin.geometry(shared);
  const root = new Matrix4().makeTranslation(10, 0, 0);
  const bone = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(10, 0, 0);
  skin.update([root, bone]);
  const position = geometry.getAttribute('_p2vs_location0');
  const normal = geometry.getAttribute('_p2vs_location1');
  const tangent = geometry.getAttribute('_p2vs_location2');
  expect(Array.from(position.array)).toEqual([-4.5, 0.5, 0]);
  expect(new Vector3().fromBufferAttribute(normal, 0).distanceTo(new Vector3(-1, 3, 0).normalize())).toBeLessThan(1e-6);
  expect(new Vector3().fromBufferAttribute(tangent, 0).distanceTo(new Vector3(3, 1, 0).normalize())).toBeLessThan(1e-6);
  expect(tangent.getW(0)).toBe(-1);
  skin.update([root, root]);
  skin.update([root, bone]);
  expect(Array.from(position.array)).toEqual([-4.5, 0.5, 0]);
  expect(Array.from(shared.getAttribute('_p2vs_location0').array)).toEqual([1, 0, 0]);
  skin.dispose();
});
