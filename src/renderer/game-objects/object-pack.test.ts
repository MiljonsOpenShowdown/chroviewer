import { expect, test } from 'vite-plus/test';

import { parseObjectPack } from './object-pack';

function packFile() {
  // One triangle: position, normal, tangent, uv per vertex
  const vertices = new Float32Array(3 * 12);
  vertices.set([1, 2, 3, 0, 0, 1, 1, 0, 0, -1, 0.25, 0.75]);
  const header = new TextEncoder().encode(
    JSON.stringify({
      meshes: ['note_cube', 'saber_blade'].map((name) => ({
        name,
        baseVertex: 0,
        vertexCount: 3,
        firstIndex: 0,
        indexCount: 3,
      })),
      textures: [
        {
          name: 'sparkle',
          format: 'r8unorm',
          dimension: '2d',
          levels: [{ offset: 152, size: 4, width: 2, height: 2, layers: 1 }],
          filter: 1,
          aniso: 1,
          wrapU: 1,
          wrapV: 1,
          wrapW: 1,
        },
      ],
      vertices: [0, 144],
      indices: [144, 6],
    }),
  );
  const start = Math.ceil((16 + header.length) / 16) * 16;
  const file = new Uint8Array(start + 156);
  file.set(new TextEncoder().encode('BSOBJ'));
  new DataView(file.buffer).setUint32(8, 1, true);
  new DataView(file.buffer).setUint32(12, header.length, true);
  file.set(header, 16);
  file.set(new Uint8Array(vertices.buffer), start);
  file.set(new Uint8Array(new Uint16Array([0, 1, 2]).buffer), start + 144);
  file.set([1, 2, 3, 4], start + 152);
  return file.buffer;
}

test('reads meshes into scene space and textures as they are stored', () => {
  const pack = parseObjectPack(packFile());
  const cube = pack.geometry('note_cube');
  expect(Array.from(cube.getAttribute('position').array.slice(0, 3))).toEqual([1, 2, -3]);
  expect(Array.from(cube.index?.array ?? [])).toEqual([0, 2, 1]);
  // Turned from along y to along the hand's -z
  expect(Array.from(pack.geometry('saber_blade').getAttribute('position').array.slice(0, 3))).toEqual([1, 3, 2]);

  const texture = pack.texture('sparkle');
  expect(texture).toBe(pack.texture('sparkle'));
  expect(texture.image).toMatchObject({ width: 2, height: 2, data: new Uint8Array([1, 2, 3, 4]) });
  expect(() => parseObjectPack(new ArrayBuffer(32))).toThrow('BSOBJ');
});
