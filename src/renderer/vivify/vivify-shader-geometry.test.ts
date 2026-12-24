import { DataTexture, RedIntegerFormat, type Texture, type WebGLRenderer } from 'three';
import { expect, test, vi } from 'vite-plus/test';

import type { VivifyGeometryProgram, VivifyPack } from './pack';
import { vivifyMesh } from './vivify-geometry';
import { VivifyShaderGeometry } from './vivify-shader-geometry';

test('geometry programs pull indexed packed words and emit non-indexed triangles', () => {
  const vertices = new Uint32Array(46 * 4);
  vertices[0] = 0xffc00001;
  const indices = new Uint32Array([0, 1, 2, 1]);
  const vertexBlob = { offset: 0, len: vertices.byteLength };
  const indexBlob = { offset: vertexBlob.len, len: indices.byteLength };
  const pack = {
    meshes: [
      {
        name: 'mesh',
        vertex_count: 4,
        vertices: vertexBlob,
        indices: indexBlob,
        submeshes: [
          [0, 3, 1],
          [3, 1, 2],
        ],
        points: [false, true],
      },
    ],
    bytes: ({ offset }: { offset: number }) => new Uint8Array(offset === 0 ? vertices.buffer : indices.buffer),
  } as unknown as VivifyPack;
  const initTexture = vi.fn();
  const renderer = { initTexture, capabilities: { maxTextureSize: 64 } } as unknown as WebGLRenderer;
  const stages = new VivifyShaderGeometry(pack, renderer);
  const program: VivifyGeometryProgram = {
    primitive_vertices: 3,
    vertices_per_triangle: 6,
    vertex_binding: 90,
    index_binding: 91,
  };
  const mesh = JSON.stringify({ Bundle: 0 });
  const triangles = stages.create(mesh, 0, program);
  const points = stages.create(mesh, 1, { ...program, primitive_vertices: 1 });
  if (triangles === undefined || points === undefined) throw new Error('test geometry missing');
  expect(triangles.index).toBeNull();
  expect(triangles.drawRange.count).toBe(6);
  expect(points.drawRange.count).toBe(6);
  expect(vivifyMesh(pack, { Bundle: 0 })?.submeshes[1]?.[1]).toBe(0);
  expect(stages.create(mesh, 0, program)).toBe(triangles);
  expect(initTexture).toHaveBeenCalledTimes(3);

  const uniforms = { vertex: { value: null as Texture | null }, index: { value: null as Texture | null } };
  stages.bind(triangles, uniforms);
  const vertex = uniforms.vertex.value;
  const index = uniforms.index.value;
  if (!(vertex instanceof DataTexture) || !(index instanceof DataTexture)) throw new Error('test textures missing');
  expect(vertex.format).toBe(RedIntegerFormat);
  expect(vertex.image.data?.[0]).toBe(0xffc00001);
  expect(Array.from(index.image.data ?? [])).toEqual([1, 2, 3]);
  stages.bind(points, uniforms);
  expect(uniforms.vertex.value).toBe(vertex);
  const pointIndices: unknown = uniforms.index.value?.image;
  expect(pointIndices).toMatchObject({ data: new Uint32Array([3]) });
  stages.dispose();
});
