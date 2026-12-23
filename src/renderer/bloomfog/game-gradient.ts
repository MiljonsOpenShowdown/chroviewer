import { Color, Mesh, ShaderMaterial, type Object3D, type Vector2, type Vector4 } from 'three';

import type { EnvironmentBackgroundGradient } from '../environment/environment-runtime';

const RAMP_WIDTH = 128;

interface LiveGradient {
  gradient: EnvironmentBackgroundGradient;
  /** Linear, black while the lights or Chroma hide it */
  readTint: () => Color;
}

/**
 * The game draws a light driven background gradient into the fog, not behind the scene. Takes it over from its
 * environment mesh, which then only carries the live colour.
 */
export function takeLiveGradient(root: Object3D): LiveGradient | null {
  let mesh: Mesh | null = null;
  root.traverse((object) => {
    if (mesh === null && object instanceof Mesh && object.name.endsWith(':background-gradient')) mesh = object;
  });
  return mesh === null ? null : liveGradient(mesh);
}

function liveGradient(mesh: Mesh): LiveGradient | null {
  const material = mesh.material;
  if (!(material instanceof ShaderMaterial)) return null;
  const colors = material.uniforms._GradientColors?.value as Vector4[] | undefined;
  const stops = material.uniforms._GradientStops?.value as Vector2[] | undefined;
  const tint = material.uniforms._TintColor?.value as Color | undefined;
  if (colors === undefined || stops === undefined || tint === undefined) return null;
  const count = Math.min(Number(material.uniforms._GradientCount?.value), colors.length);
  const srgb = colors.map(({ x, y, z }) => new Color(x, y, z).convertLinearToSRGB());
  const color = new Color();
  const ramp = new Uint8Array(RAMP_WIDTH * 4).fill(255);
  for (let pixel = 0; pixel < RAMP_WIDTH; pixel++) {
    const t = pixel / (RAMP_WIDTH - 1);
    let index = count - 2;
    while (index >= 0 && t < (stops[index]?.x ?? 0)) index--;
    const from = stops[index];
    const to = stops[index + 1];
    const start = srgb[index];
    const end = srgb[index + 1];
    // Below the first stop the game takes the last colour
    if (from === undefined || to === undefined || start === undefined || end === undefined) {
      color.copy(srgb[count - 1] ?? color);
    } else {
      const blend = ((t - from.x) / Math.max(to.x - from.x, 1e-4)) ** from.y;
      color.lerpColors(start, end, blend);
    }
    for (const [channel, value] of color.toArray().entries()) {
      ramp[pixel * 4 + channel] = Math.round(Math.min(Math.max(value, 0), 1) * 255);
    }
  }
  mesh.layers.disableAll();
  // The lights write the colour in gamma
  tint.convertLinearToSRGB();
  const linear = new Color();
  const black = new Color(0, 0, 0);
  return {
    gradient: { ramp, tint: [1, 1, 1, 1] },
    readTint: () => {
      for (let node: Object3D | null = mesh; node !== null; node = node.parent) if (!node.visible) return black;
      return linear.copy(tint).convertSRGBToLinear();
    },
  };
}
