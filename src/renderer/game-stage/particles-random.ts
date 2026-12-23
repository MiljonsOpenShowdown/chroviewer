// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-particles/src/{rng,noise}.rs, changed for WebGL2/three.js
import type { Vector3 } from 'three';

/** Draws per lane. */
const STREAM_MAX = 1 << 22;
const UINT32 = 4_294_967_296;

/** murmur3 fmix32 */
function mix(hash: number) {
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85eb_ca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2_ae35);
  return hash ^ (hash >>> 16);
}

/** The stand-in for a draw that the streams of the game do not identify. */
export function hashRandom(seed: number, index: number, channel: number) {
  let hash = mix(seed ^ 0x9e37_79b9);
  hash = mix(hash ^ Math.imul(index >>> 0, 0x27d4_eb2d) ^ Math.floor(index / UINT32));
  hash = mix(hash ^ Math.imul(channel + 1, 0x1656_67b1));
  return (hash >>> 0) / UINT32;
}

type RandomState = [number, number, number, number];

/** UnityEngine.Random.InitState */
function initState(seed: number): RandomState {
  const next = (value: number) => (Math.imul(value, 1_812_433_253) + 1) | 0;
  const y = next(seed);
  const z = next(y);
  return [seed | 0, y, z, next(z)];
}

function xorshift(state: RandomState) {
  const t = state[0] ^ (state[0] << 11);
  state[0] = state[1];
  state[1] = state[2];
  state[2] = state[3];
  state[3] = state[3] ^ (state[3] >>> 19) ^ t ^ (t >>> 8);
  return state[3] >>> 0;
}

const uniform = (word: number) => (word & 0x7f_ffff) / 8_388_607;

/** The draw of a module: output n of GenerateRandom(randomSeed + constant). */
export function generateRandom(randomSeed: number, constant: number, n: number) {
  const state = initState(randomSeed + constant);
  let word = xorshift(state);
  for (let output = 0; output < n; output++) word = xorshift(state);
  return uniform(word);
}

/** The random numbers a system of the game draws one after the other, per seed. */
export class GameStreams {
  private readonly streams = new Map<number, { state: RandomState; outputs: Uint32Array; length: number }>();

  raw(seed: number, index: number) {
    if (index < 0 || index >= STREAM_MAX) return undefined;
    seed >>>= 0;
    let stream = this.streams.get(seed);
    if (stream === undefined) {
      stream = { state: initState(seed), outputs: new Uint32Array(4096), length: 0 };
      this.streams.set(seed, stream);
    }
    if (index >= stream.outputs.length) {
      const outputs = new Uint32Array(Math.min(Math.max(index + 1, stream.outputs.length * 2), STREAM_MAX));
      outputs.set(stream.outputs);
      stream.outputs = outputs;
    }
    while (stream.length <= index) stream.outputs[stream.length++] = xorshift(stream.state);
    return stream.outputs[index];
  }

  /** -1 outside the stream. */
  draw(seed: number, index: number) {
    const word = this.raw(seed, index);
    return word === undefined ? -1 : uniform(word);
  }
}

// prettier-ignore
const PERLIN = new Uint8Array([
  151, 160, 137, 91, 90, 15, 131, 13, 201, 95, 96, 53, 194, 233, 7, 225, 140, 36, 103, 30, 69, 142, 8, 99, 37, 240,
  21, 10, 23, 190, 6, 148, 247, 120, 234, 75, 0, 26, 197, 62, 94, 252, 219, 203, 117, 35, 11, 32, 57, 177, 33, 88,
  237, 149, 56, 87, 174, 20, 125, 136, 171, 168, 68, 175, 74, 165, 71, 134, 139, 48, 27, 166, 77, 146, 158, 231, 83,
  111, 229, 122, 60, 211, 133, 230, 220, 105, 92, 41, 55, 46, 245, 40, 244, 102, 143, 54, 65, 25, 63, 161, 1, 216, 80,
  73, 209, 76, 132, 187, 208, 89, 18, 169, 200, 196, 135, 130, 116, 188, 159, 86, 164, 100, 109, 198, 173, 186, 3, 64,
  52, 217, 226, 250, 124, 123, 5, 202, 38, 147, 118, 126, 255, 82, 85, 212, 207, 206, 59, 227, 47, 16, 58, 17, 182,
  189, 28, 42, 223, 183, 170, 213, 119, 248, 152, 2, 44, 154, 163, 70, 221, 153, 101, 155, 167, 43, 172, 9, 129, 22,
  39, 253, 19, 98, 108, 110, 79, 113, 224, 232, 178, 185, 112, 104, 218, 246, 97, 228, 251, 34, 242, 193, 238, 210,
  144, 12, 191, 179, 162, 241, 81, 51, 145, 235, 249, 14, 239, 107, 49, 192, 214, 31, 181, 199, 106, 157, 184, 84,
  204, 176, 115, 121, 50, 45, 127, 4, 150, 254, 138, 236, 205, 93, 222, 114, 67, 29, 24, 72, 243, 141, 128, 195, 78,
  66, 215, 61, 156, 180,
]);
// prettier-ignore
const GRADIENTS = [
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1,
  -1, 1, 1, 0, -1, 1, 0, 0, -1, 1, 0, -1, -1,
];

const permute = (index: number) => PERLIN[index & 255] ?? 0;
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const fadeSlope = (t: number) => 30 * t * t * (t - 1) * (t - 1);

const cornerValues = new Float64Array(8);
const cornerX = new Float64Array(8);
const cornerY = new Float64Array(8);
const potentialA: [number, number] = [0, 0];
const potentialB: [number, number] = [0, 0];
const potentialC: [number, number] = [0, 0];

function bilinear(a: number, b: number, c: number, d: number, u: number, v: number) {
  const low = a + (b - a) * u;
  return low + (c + (d - c) * u - low) * v;
}

/** The x and y slope of the noise. */
function perlin(x: number, y: number, z: number, frequency: number, out: [number, number]) {
  const [xx, yy, zz] = [x * frequency, y * frequency, z * frequency];
  const [ix, iy, iz] = [Math.floor(xx), Math.floor(yy), Math.floor(zz)];
  const [fx, fy, fz] = [xx - ix, yy - iy, zz - iz];
  const [xi, yi, zi] = [ix & 255, iy & 255, iz & 255];
  const a = permute(xi) + yi;
  const b = permute(xi + 1) + yi;
  const [u, v, w] = [fade(fx), fade(fy), fade(fz)];
  for (let corner = 0; corner < 8; corner++) {
    const [dx, dy, dz] = [corner & 1, (corner >> 1) & 1, corner >> 2];
    const gradient = (permute(permute((dx === 0 ? a : b) + dy) + zi + dz) & 15) * 3;
    const gx = GRADIENTS[gradient] ?? 0;
    const gy = GRADIENTS[gradient + 1] ?? 0;
    cornerX[corner] = gx;
    cornerY[corner] = gy;
    cornerValues[corner] = gx * (fx - dx) + gy * (fy - dy) + (GRADIENTS[gradient + 2] ?? 0) * (fz - dz);
  }
  const [v0 = 0, v1 = 0, v2 = 0, v3 = 0, v4 = 0, v5 = 0, v6 = 0, v7 = 0] = cornerValues;
  const slopeX = bilinear(v1 - v0, v3 - v2, v5 - v4, v7 - v6, v, w);
  const slopeY = bilinear(v2 - v0, v3 - v1, v6 - v4, v7 - v5, u, w);
  const mixed = ([c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0, c6 = 0, c7 = 0]: Float64Array) => {
    const low = bilinear(c0, c1, c2, c3, u, v);
    return low + (bilinear(c4, c5, c6, c7, u, v) - low) * w;
  };
  out[0] = frequency * (mixed(cornerX) + fadeSlope(fx) * slopeX);
  out[1] = frequency * (mixed(cornerY) + fadeSlope(fy) * slopeY);
}

/** The curl of three Perlin potentials: NoiseModule, quality High, one octave, no scroll. */
export function curlNoise(at: Vector3, frequency: number, out: Vector3) {
  const { x, y, z } = at;
  perlin(z, y, x, frequency, potentialA);
  perlin(x + 100, z, y, frequency, potentialC);
  perlin(y, x + 100, z, frequency, potentialB);
  return out.set(potentialB[0] - potentialC[1], potentialA[0] - potentialB[1], potentialC[0] - potentialA[1]);
}
