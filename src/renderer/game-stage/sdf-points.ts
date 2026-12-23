// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/{rig,apply}.rs, changed for WebGL2/three.js
import { MathUtils, Vector3, Vector4 } from 'three';

import type { EnvironmentGlsFxTarget } from '../environment/environment-runtime';
import type { EnvironmentSceneBuild } from '../environment/environment-scene-builder';
import type { EnvironmentData } from '../environment/types';

/** A point whose surroundings the materials of the stage light up. Its radius comes from the effect events. */
export interface SdfPointData {
  Point: number;
  ValueBounds: [number, number];
}

const POINT_COUNT = 4;

/** SDFArrayManager: the positions and radii that all materials share. */
export function buildSdfPoints(data: EnvironmentData, scene: EnvironmentSceneBuild) {
  const points = Array.from({ length: POINT_COUNT }, () => new Vector4());
  const followed = data.objects.flatMap(({ components }, index) =>
    (components?.SdfPoint ?? []).flatMap(({ Point }) => {
      const node = scene.nodes[index];
      const point = points[Point];
      return node === undefined || point === undefined ? [] : [{ node, point }];
    }),
  );
  if (followed.length > 0) {
    for (const material of scene.materialInstances) {
      if ('uniforms' in material && isSdfUniforms(material.uniforms)) material.uniforms._SDFPointArray.value = points;
    }
  }
  const position = new Vector3();
  return {
    radiusTarget: ({ Point, ValueBounds: [min, max] }: SdfPointData): EnvironmentGlsFxTarget => {
      const point = points[Point];
      return {
        apply: (value) => {
          if (point !== undefined) point.w = MathUtils.clamp(value, min, max);
        },
        reset: () => {
          if (point !== undefined) point.w = 0;
        },
      };
    },
    /** After the nodes have their world matrices. */
    update() {
      for (const { node, point } of followed) {
        position.setFromMatrixPosition(node.matrixWorld);
        point.set(position.x, position.y, position.z, point.w);
      }
    },
  };
}

function isSdfUniforms(uniforms: unknown): uniforms is { _SDFPointArray: { value: Vector4[] } } {
  return typeof uniforms === 'object' && uniforms !== null && '_SDFPointArray' in uniforms;
}
