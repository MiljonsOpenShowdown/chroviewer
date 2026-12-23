import type { WallInstance } from '../core/placement/map-render-data';

const minimumScale = 1e-4;

export interface WallTransform {
  position: readonly [number, number, number];
  outlineScale: readonly [number, number, number];
  coreScale: readonly [number, number, number];
}

export function wallTransform(wall: WallInstance, ahead: number, reveal: number): WallTransform {
  const nominalLength = Math.abs(wall.lengthUnits);
  const length = Math.max(nominalLength, minimumScale);
  const width = Math.max(wall.width * 0.98 * reveal, minimumScale);
  const height = Math.max(wall.height * reveal, minimumScale);
  const centerZ = -ahead - Math.min(wall.lengthUnits, 0) - nominalLength / 2;

  return {
    position: [wall.x, wall.y + (wall.height * reveal) / 2, centerZ],
    outlineScale: [width, height, length],
    coreScale: [
      Math.max((wall.width * 0.98 - 0.01) * reveal, minimumScale),
      Math.max((wall.height - 0.01) * reveal, minimumScale),
      Math.max(length - 0.01, minimumScale),
    ],
  };
}
