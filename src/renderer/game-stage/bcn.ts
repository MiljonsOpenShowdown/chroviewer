// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-pack/src/bcn.rs, changed for WebGL2/three.js

// Row-major RGBA8 texels of the block that is being decoded
const texels = new Uint8Array(64);
const palette = new Uint8Array(16);
const values = new Uint8Array(8);
const endpoints = new Uint8Array(24);
const pBits = new Uint8Array(6);
const indices = new Uint8Array(16);
const indices2 = new Uint8Array(16);

type BlockDecoder = (data: Uint8Array, at: number) => void;

/** Ties to even. */
function roundDiv(n: number, d: number) {
  const quotient = Math.floor(n / d);
  const twice = 2 * (n - quotient * d);
  return twice > d || (twice === d && (quotient & 1) === 1) ? quotient + 1 : quotient;
}

/** fourColors: the color block of BC3, which has no 3 color mode. */
function colorBlock(data: Uint8Array, at: number, fourColors: boolean) {
  const byte = (index: number) => data[at + index] ?? 0;
  const c0 = byte(0) | (byte(1) << 8);
  const c1 = byte(2) | (byte(3) << 8);
  const four = fourColors || c0 > c1;
  for (let channel = 0; channel < 3; channel++) {
    const shift = channel === 0 ? 11 : channel === 1 ? 5 : 0;
    const max = channel === 1 ? 63 : 31;
    const a = (c0 >> shift) & max;
    const c = (c1 >> shift) & max;
    palette[channel] = roundDiv(255 * a, max);
    palette[4 + channel] = roundDiv(255 * c, max);
    palette[8 + channel] = four ? roundDiv(255 * (2 * a + c), 3 * max) : roundDiv(255 * (a + c), 2 * max);
    palette[12 + channel] = four ? roundDiv(255 * (a + 2 * c), 3 * max) : 0;
  }
  palette[3] = palette[7] = palette[11] = 255;
  palette[15] = four ? 255 : 0;
  for (let i = 0; i < 16; i++) {
    const entry = ((byte(4 + (i >> 2)) >> (2 * (i & 3))) & 3) * 4;
    for (let channel = 0; channel < 4; channel++) texels[i * 4 + channel] = palette[entry + channel] ?? 0;
  }
}

/** BC4 block: the alpha of BC3 and the channels of BC5. */
function valueBlock(data: Uint8Array, at: number, channel: number) {
  const byte = (index: number) => data[at + index] ?? 0;
  const r0 = byte(0);
  const r1 = byte(1);
  const steps = r0 > r1 ? 7 : 5;
  values[0] = r0;
  values[1] = r1;
  for (let i = 2; i <= steps; i++) values[i] = roundDiv((steps + 1 - i) * r0 + (i - 1) * r1, steps);
  if (steps === 5) {
    values[6] = 0;
    values[7] = 255;
  }
  for (let half = 0; half < 2; half++) {
    const bits = byte(2 + half * 3) | (byte(3 + half * 3) << 8) | (byte(4 + half * 3) << 16);
    for (let i = 0; i < 8; i++) texels[(half * 8 + i) * 4 + channel] = values[(bits >> (3 * i)) & 7] ?? 0;
  }
}

// subsets, partition, rotation, index selection, color, alpha, endpoint p, shared p, index and second index bits
const BC7_MODES = [
  [3, 4, 0, 0, 4, 0, 1, 0, 3, 0],
  [2, 6, 0, 0, 6, 0, 0, 1, 3, 0],
  [3, 6, 0, 0, 5, 0, 0, 0, 2, 0],
  [2, 6, 0, 0, 7, 0, 1, 0, 2, 0],
  [1, 0, 2, 1, 5, 6, 0, 0, 2, 3],
  [1, 0, 2, 0, 7, 8, 0, 0, 2, 2],
  [1, 0, 0, 0, 7, 7, 1, 0, 4, 0],
  [2, 6, 0, 0, 5, 5, 1, 0, 2, 0],
] as const;

const BC7_WEIGHTS2 = [0, 21, 43, 64];
const BC7_WEIGHTS3 = [0, 9, 18, 27, 37, 46, 55, 64];
const BC7_WEIGHTS4 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];

function bc7Weights(bits: number) {
  if (bits === 2) return BC7_WEIGHTS2;
  return bits === 3 ? BC7_WEIGHTS3 : BC7_WEIGHTS4;
}

function bc7Subset(subsets: number, partition: number, i: number) {
  if (subsets === 2) return ((P2[partition] ?? 0) >> i) & 1;
  return subsets === 3 ? ((P3[partition] ?? 0) >>> (2 * i)) & 3 : 0;
}

/** Anchors store their index with one bit less. */
function bc7Anchor(subsets: number, partition: number, i: number) {
  if (i === 0) return true;
  if (subsets === 2) return i === A2[partition];
  return subsets === 3 && (i === A3[0][partition] || i === A3[1][partition]);
}

const lerp = (a: number, b: number, weight: number) => ((64 - weight) * a + weight * b + 32) >> 6;

function bc7Block(data: Uint8Array, at: number) {
  const first = data[at] ?? 0;
  const mode = 31 - Math.clz32(first & -first);
  const layout = BC7_MODES[mode];
  // The reserved encoding
  if (layout === undefined) {
    texels.fill(0);
    return;
  }
  const [subsets, partBits, rotBits, selBits, colorBits, alphaBits, endpointP, sharedP, indexBits, index2Bits] = layout;
  let position = mode + 1;
  const read = (count: number) => {
    const byte = at + (position >> 3);
    const value = (((data[byte] ?? 0) | ((data[byte + 1] ?? 0) << 8)) >> (position & 7)) & ((1 << count) - 1);
    position += count;
    return value;
  };
  const partition = read(partBits);
  const rotation = read(rotBits);
  const selection = read(selBits);
  const count = subsets * 2;
  // R of every endpoint, then G, B, A
  for (let channel = 0; channel < 3; channel++) {
    for (let e = 0; e < count; e++) endpoints[e * 4 + channel] = read(colorBits);
  }
  if (alphaBits > 0) for (let e = 0; e < count; e++) endpoints[e * 4 + 3] = read(alphaBits);
  if (endpointP > 0) for (let e = 0; e < count; e++) pBits[e] = read(1);
  else if (sharedP > 0) for (let s = 0; s < subsets; s++) pBits[2 * s] = pBits[2 * s + 1] = read(1);
  const extra = endpointP + sharedP;
  for (let e = 0; e < count; e++) {
    for (let channel = 0; channel < 4; channel++) {
      const stored = channel < 3 ? colorBits : alphaBits;
      if (stored === 0) {
        endpoints[e * 4 + channel] = 255;
        continue;
      }
      const bits = stored + extra;
      const raw = endpoints[e * 4 + channel] ?? 0;
      const value = (extra > 0 ? (raw << 1) | (pBits[e] ?? 0) : raw) << (8 - bits);
      endpoints[e * 4 + channel] = value | (value >> bits);
    }
  }
  for (let i = 0; i < 16; i++) indices[i] = read(indexBits - (bc7Anchor(subsets, partition, i) ? 1 : 0));
  if (index2Bits > 0) for (let i = 0; i < 16; i++) indices2[i] = read(index2Bits - (i === 0 ? 1 : 0));
  const weights = bc7Weights(indexBits);
  const weights2 = bc7Weights(index2Bits);
  for (let i = 0; i < 16; i++) {
    const e0 = bc7Subset(subsets, partition, i) * 8;
    const primary = weights[indices[i] ?? 0] ?? 0;
    const secondary = index2Bits > 0 ? (weights2[indices2[i] ?? 0] ?? 0) : primary;
    // Mode 4 index selection 1 swaps the color and alpha index sets
    const colorWeight = selection === 0 ? primary : secondary;
    const alphaWeight = selection === 0 ? secondary : primary;
    const out = i * 4;
    for (let channel = 0; channel < 4; channel++) {
      const weight = channel < 3 ? colorWeight : alphaWeight;
      texels[out + channel] = lerp(endpoints[e0 + channel] ?? 0, endpoints[e0 + 4 + channel] ?? 0, weight);
    }
    if (rotation > 0) {
      const alpha = texels[out + 3] ?? 0;
      texels[out + 3] = texels[out + rotation - 1] ?? 0;
      texels[out + rotation - 1] = alpha;
    }
  }
}

// D3D11 spec BC7 partition tables: the subset per texel, the anchors of subsets 1 and 2

const P2 = [
  0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00,
  0xfff0, 0xf000, 0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c,
  0x17e8, 0x0ff0, 0x718e, 0x399c, 0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a, 0x73ce, 0x13c8,
  0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660, 0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c,
  0x9336, 0x9cc6, 0x817e, 0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22,
];

const A2 = [
  15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2, 15,
  15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15,
];

const P3 = [
  0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050, 0xaa550000,
  0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250, 0xa5945040, 0x0a425054,
  0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500, 0x0050a4a4, 0xaaa59090, 0x14696914,
  0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200, 0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424,
  0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50, 0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0,
  0x69286928, 0x44aaaa44, 0x66666600, 0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580,
  0xaa141414, 0x96960000, 0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44,
  0x2a4a5254,
];

const A3 = [
  [
    3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5, 15, 15, 8, 15, 3, 5,
    6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5, 10, 8, 13, 15, 12, 3, 3,
  ],
  [
    15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6, 10, 15, 15, 10, 8,
    15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8,
  ],
] as const;

function blockDecoder(format: string): [blockBytes: number, decode: BlockDecoder] {
  switch (format) {
    case 'bc1-rgba-unorm':
    case 'bc1-rgba-unorm-srgb':
      return [8, (data, at) => colorBlock(data, at, false)];
    case 'bc3-rgba-unorm':
    case 'bc3-rgba-unorm-srgb':
      return [
        16,
        (data, at) => {
          colorBlock(data, at + 8, true);
          valueBlock(data, at, 3);
        },
      ];
    case 'bc5-rg-unorm':
      return [
        16,
        (data, at) => {
          for (let i = 0; i < 16; i++) {
            texels[i * 4 + 2] = 0;
            texels[i * 4 + 3] = 255;
          }
          valueBlock(data, at, 0);
          valueBlock(data, at + 8, 1);
        },
      ];
    case 'bc7-rgba-unorm':
    case 'bc7-rgba-unorm-srgb':
      return [16, bc7Block];
    default:
      throw new Error(`Not a supported block compressed format: ${format}`);
  }
}

/** One mip level to RGBA8 with the arithmetic of the D3D11 spec (exact lerps, ties to even). */
export function decodeBcn(format: string, data: Uint8Array, width: number, height: number) {
  const [blockBytes, decode] = blockDecoder(format);
  const columns = Math.ceil(width / 4);
  const rows = Math.ceil(height / 4);
  if (data.length < columns * rows * blockBytes) throw new Error(`${format}: ${width} x ${height} needs more data`);
  const out = new Uint8Array(width * height * 4);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      decode(data, (row * columns + column) * blockBytes);
      const x = column * 4;
      const rowBytes = Math.min(4, width - x) * 4;
      for (let y = 0; y < Math.min(4, height - row * 4); y++) {
        const target = ((row * 4 + y) * width + x) * 4;
        for (let i = 0; i < rowBytes; i++) out[target + i] = texels[y * 16 + i] ?? 0;
      }
    }
  }
  return out;
}
