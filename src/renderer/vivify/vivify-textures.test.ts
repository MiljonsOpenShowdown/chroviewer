import { CompressedTexture, DataTexture, type WebGLRenderer } from 'three';
import { expect, test } from 'vite-plus/test';

import type { VivifyPack, VivifyProgram, VivifyTexture } from './pack';
import { VivifyTextures } from './vivify-textures';

test.each([true, false])(
  'uses logical mip dimensions for a block-compressed texture with native upload %s',
  (native) => {
    const mips = [
      [16, 8],
      [8, 4],
      [4, 2],
      [2, 1],
      [1, 1],
    ];
    const source: VivifyTexture = {
      name: 'rectangular',
      width: 16,
      height: 8,
      faces: 1,
      layers: 0,
      mips: mips.length,
      format: 'Bc1',
      srgb: false,
      filter: 1,
      wrap_u: 0,
      wrap_v: 0,
      aniso: 1,
      levels: mips.map(([width = 1, height = 1], level) => {
        const cols = Math.ceil(width / 4);
        const rows = Math.ceil(height / 4);
        return {
          face: 0,
          level,
          width: cols * 4,
          height: rows * 4,
          bytes_per_row: cols * 8,
          rows,
          data: { offset: 0, len: cols * rows * 8 },
        };
      }),
      render_target: null,
    };
    const slot = {
      name: '_MainTex',
      dim: 'D2',
      shadow: false,
      texture_binding: 0,
      sampler_binding: 1,
      kind: 'f',
    } as const;
    const reflection: VivifyProgram['reflection'] = {
      blocks: [],
      textures: [slot],
      inputs: [],
      samplers: [],
      d3d: true,
      geometry: null,
    };
    const pack = {
      textures: [source],
      materials: [{ textures: [{ name: slot.name, texture: 0 }] }],
      bytes: ({ len }: { len: number }) => new Uint8Array(len),
    } as unknown as VivifyPack;
    const textures = new VivifyTextures(pack, { extensions: { has: () => native } } as unknown as WebGLRenderer);
    const texture = textures.resolve(reflection, slot, 1, 0);
    expect(texture).toBeInstanceOf(native ? CompressedTexture : DataTexture);
    expect(texture.mipmaps.map(({ width, height }) => [width, height])).toEqual(mips);
    expect(texture.mipmaps.map((mip) => ('data' in mip ? mip.data.byteLength : 0))).toEqual(
      native ? [64, 16, 8, 8, 8] : [512, 128, 32, 8, 4],
    );
    expect(textures.problems).toEqual([]);
    textures.dispose();
  },
);
