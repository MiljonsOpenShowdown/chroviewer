// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/post/{fog,textures}.rs, changed for
// WebGL2/three.js
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat } from 'three';

export const GAME_FOG_FOV = 130;
export const GAME_LINE_WIDTH = 0.02;

export function gameFogUpsampleWeights(index: number, passCount: number) {
  const currentLevel = Math.min(1, (0.75 * (index + 1)) / (passCount - 1));
  const upsampled = Math.min(1, 2 - currentLevel);
  const brightness = index === 0 ? 0.25 : index === passCount - 2 ? 1.2 : 1;
  return { currentLevel: currentLevel * brightness, upsampled: upsampled * brightness };
}

const MASK_SIZE = 32;
const MASK_X = [
  0, 0, 11, 27, 44, 65, 87, 109, 134, 156, 180, 201, 219, 236, 250, 255, 255, 255, 250, 236, 220, 201, 180, 157, 134,
  110, 87, 64, 44, 27, 11, 0,
];
const maskY = (y: number) => (y === 0 || y === 31 ? 0 : y === 1 ? 186 : y === 30 ? 134 : 255);

/** The light line's mask. Row 0 is the line's start; every mip keeps a transparent border. */
export function gameLineMask() {
  const alpha = (x: number, y: number) => Math.round(((MASK_X[x] ?? 0) * maskY(y)) / 255);
  const mipmaps: { data: Uint8Array<ArrayBuffer>; width: number; height: number }[] = [];
  for (let size = MASK_SIZE, step = 1; size >= 1; size /= 2, step *= 2) {
    const data = new Uint8Array(size * size * 4).fill(255);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let sum = 0;
        if (step === 1 || (x > 0 && y > 0 && x < size - 1 && y < size - 1)) {
          for (let row = y * step; row < (y + 1) * step; row++) {
            for (let column = x * step; column < (x + 1) * step; column++) sum += alpha(column, row);
          }
        }
        data[(y * size + x) * 4 + 3] = Math.round(sum / step ** 2);
      }
    }
    mipmaps.push({ data, width: size, height: size });
  }
  const texture = new DataTexture(mipmaps[0]?.data ?? null, MASK_SIZE, MASK_SIZE, RGBAFormat);
  texture.mipmaps = mipmaps;
  texture.generateMipmaps = false;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
