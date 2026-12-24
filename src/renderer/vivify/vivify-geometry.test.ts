import { expect, test } from 'vite-plus/test';

import type { VivifyPack } from './pack';
import { createVivifyGeometries, vivifyMesh } from './vivify-geometry';

const input = (location: number) => ({ name: '', location, components: 4, kind: 'f' });

test('built-in meshes face outwards, clockwise as in Unity', () => {
  for (const id of [10202, 10206, 10207, 10208, 10209, 10210]) {
    const mesh = vivifyMesh({} as VivifyPack, { Builtin: id });
    const [geometry] = mesh === undefined ? [] : createVivifyGeometries(mesh, [input(0), input(1), input(4)]);
    const positions = geometry?.getAttribute('_p2vs_location0');
    const normals = geometry?.getAttribute('_p2vs_location1');
    const index = geometry?.index;
    if (positions === undefined || normals === undefined || !index) throw new Error(`no mesh ${String(id)}`);
    expect(geometry?.getAttribute('_p2vs_location4').itemSize).toBe(4);
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      let facing = 0;
      for (let k = 0; k < 3; k++) {
        const edge = (vertex: number, axis: number) =>
          positions.getComponent(vertex, axis % 3) - positions.getComponent(a, axis % 3);
        const cross = edge(b, k + 1) * edge(c, k + 2) - edge(b, k + 2) * edge(c, k + 1);
        facing += cross * (normals.getComponent(a, k) + normals.getComponent(b, k) + normals.getComponent(c, k));
      }
      expect(facing).toBeGreaterThan(0);
    }
  }
});

test('the middle of the texture is at +x of the sphere', () => {
  const mesh = vivifyMesh({} as VivifyPack, { Builtin: 10207 });
  const [geometry] = mesh === undefined ? [] : createVivifyGeometries(mesh, [input(0), input(4)]);
  const positions = geometry?.getAttribute('_p2vs_location0');
  const uvs = geometry?.getAttribute('_p2vs_location4');
  if (positions === undefined || uvs === undefined) throw new Error('no sphere');
  const front = Array.from({ length: positions.count }, (_, i) => i).filter((i) => positions.getX(i) > 0.499);
  expect(front).toHaveLength(1);
  expect(uvs.getX(front[0] ?? -1)).toBeCloseTo(0.5);
  expect(uvs.getY(front[0] ?? -1)).toBeCloseTo(0.5);
});

test('reads the attributes of a bundle mesh and adds the base vertex to the indices', () => {
  const vertices = new Float32Array(46 * 5).map((_, i) => i);
  const indices = new Uint32Array([0, 1, 2, 0, 1, 2]);
  const pack = {
    meshes: [
      {
        vertex_count: 5,
        vertices: 'v',
        indices: 'i',
        submeshes: [
          [0, 3, 0],
          [3, 3, 2],
        ],
        points: [],
      },
    ],
    bytes: (blob: unknown) => new Uint8Array((blob === 'v' ? vertices : indices).buffer),
  } as unknown as VivifyPack;
  const mesh = vivifyMesh(pack, { Bundle: 0 });
  const [first, second] = mesh === undefined ? [] : createVivifyGeometries(mesh, [input(1), input(3), input(5)]);
  expect([...(first?.index?.array ?? [])]).toEqual([0, 1, 2]);
  expect([...(second?.index?.array ?? [])]).toEqual([2, 3, 4]);
  // normal, colour and the second UV set of vertex 1
  expect([...(first?.getAttribute('_p2vs_location1').array ?? [])].slice(3, 6)).toEqual([49, 50, 51]);
  expect([...(first?.getAttribute('_p2vs_location3').array ?? [])].slice(4, 8)).toEqual([56, 57, 58, 59]);
  expect([...(first?.getAttribute('_p2vs_location5').array ?? [])].slice(4, 8)).toEqual([64, 65, 66, 67]);
});
