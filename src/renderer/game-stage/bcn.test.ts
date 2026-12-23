import { describe, expect, it } from 'vite-plus/test';

import { decodeBcn } from './bcn';

const texel = (out: Uint8Array, index: number) => [...out.subarray(index * 4, index * 4 + 4)];

describe('decodeBcn', () => {
  it('decodes the 4 and 3 color modes of bc1', () => {
    // Red and black, texels 0 to 3 use the indices 0 to 3
    const four = decodeBcn('bc1-rgba-unorm', new Uint8Array([0, 0xf8, 0, 0, 0b11100100, 0, 0, 0]), 4, 4);
    expect([0, 1, 2, 3].map((i) => texel(four, i))).toEqual([
      [255, 0, 0, 255],
      [0, 0, 0, 255],
      [170, 0, 0, 255],
      [85, 0, 0, 255],
    ]);
    const three = decodeBcn('bc1-rgba-unorm-srgb', new Uint8Array([0, 0, 0, 0xf8, 0b11100100, 0, 0, 0]), 4, 4);
    expect(texel(three, 2)).toEqual([128, 0, 0, 255]);
    expect(texel(three, 3)).toEqual([0, 0, 0, 0]);
  });

  it('decodes both bc5 channels and crops to the level size', () => {
    const block = new Uint8Array([255, 0, 2, 0, 0, 0, 0, 0, 0, 255, 2, 0, 0, 0, 0, 0]);
    const out = decodeBcn('bc5-rg-unorm', block, 2, 1);
    expect([...out]).toEqual([219, 51, 0, 255, 255, 0, 0, 255]);
  });

  it('decodes a solid bc7 mode 6 block and the reserved mode', () => {
    // Every endpoint 0x7f with its p-bit set, all indices 0
    const block = new Uint8Array([0xc0, 255, 255, 255, 255, 255, 255, 255, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect(decodeBcn('bc7-rgba-unorm', block, 4, 4).every((value) => value === 255)).toBe(true);
    expect(decodeBcn('bc7-rgba-unorm', new Uint8Array(16), 4, 4).every((value) => value === 0)).toBe(true);
  });
});
