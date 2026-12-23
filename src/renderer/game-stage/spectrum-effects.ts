// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/{apply,rig,spectrogram}.rs and
// crates/bsr-game/src/lights/frame.rs, changed for WebGL2/three.js: what moves with the spectrum of the song
import type { Object3D, ShaderMaterial } from 'three';

import { evaluateAnimationCurve } from '../environment/animation-curve';
import { shaderMaterialsForMpbController } from '../environment/environment-component-utils';
import type { EnvironmentSceneBuild } from '../environment/environment-scene-builder';
import type { EnvironmentData, SpectrumRowData, SpectrumTransformData } from '../environment/types';

export interface EnvironmentSpectrum {
  /** The 64 bands, also a uniform of the stage's materials. */
  bands: Float32Array;
  rows: { data: SpectrumRowData; materials: ShaderMaterial[] }[];
  transforms: { data: SpectrumTransformData; target: Object3D }[];
}

export function collectSpectrumEffects(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  bands: Float32Array,
): EnvironmentSpectrum {
  return {
    bands,
    rows: data.objects.flatMap((object) =>
      (object.components?.SpectrumRow ?? []).map((row) => ({
        data: row,
        materials: shaderMaterialsForMpbController(data, scene.objectShaderMaterials, row.MpbController),
      })),
    ),
    transforms: data.objects.flatMap((object, index) =>
      (object.components?.SpectrumTransform ?? []).flatMap((transform) => {
        const target = scene.nodes[index];
        return target === undefined ? [] : [{ data: transform, target }];
      }),
    ),
  };
}

export function applySpectrum({ bands, rows, transforms }: EnvironmentSpectrum) {
  for (const { data, materials } of rows) {
    const sample = bands[data.Band] ?? 0;
    const value =
      data.Curve === undefined ? sample : data.Multiplier.value * evaluateAnimationCurve(data.Curve, sample);
    for (const { uniforms } of materials) {
      const uniform = uniforms[data.Property];
      if (uniform !== undefined) uniform.value = value;
    }
  }
  for (const { data, target } of transforms) {
    const amount = Math.min(Math.max(bands[data.Band] ?? 0, 0), 1);
    const value = data.Min + (data.Max - data.Min) * amount;
    const written = data.Axis === 'z' ? -value : value;
    if (target.position[data.Axis] === written) continue;
    target.position[data.Axis] = written;
    target.updateMatrix();
  }
}
