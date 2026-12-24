import {
  Camera,
  CubeDepthTexture,
  LessEqualCompare,
  LinearFilter,
  MathUtils,
  Matrix4,
  RedFormat,
  UnsignedIntType,
  Vector3,
  WebGLCubeRenderTarget,
  type Scene,
  type WebGLRenderer,
} from 'three';

import { DEPTH_TEXTURE_LAYER } from '../mirror/planar-mirror';
import type { VivifyLight } from './pack';
import { vivifyProbeFace } from './vivify-probes';
import { createCasterScene, lightShadowData, type GAME_SHADOWS } from './vivify-shadows';

/** Unity has no limit; each one draws its casters into up to six faces. */
const MAX_LIGHTS = 2;
const FACES = 6;
const MAX_MAP_SIZE = 1024;
/** What Unity takes off the distance to the light, next to the light's own bias. */
const DISTANCE_SCALE = 0.97;

/** Between Unity's world, whose cameras look along z, and ours. */
const MIRROR_Z = new Matrix4().makeScale(1, 1, -1);

interface PointLight {
  light: VivifyLight;
  /** In Unity's space. */
  position: Vector3;
  range: number;
  color: readonly number[];
  shadow?: VivifyPointShadow;
}

/** The shadows of a point light in one view. */
export interface VivifyPointShadow {
  source: PointLight;
  /** Of its first face in the scenes. */
  first: number;
  target: WebGLCubeRenderTarget & { depthTexture: CubeDepthTexture };
  size: number;
  soft: boolean;
  /** The layers that cast. */
  mask: number;
  /** From our world, by face. */
  views: Matrix4[];
  projection: Matrix4;
  /** _LightPositionRange, _LightProjectionParams and _LightShadowData */
  positionRange: number[];
  projectionParams: number[];
  data: number[];
}

/** The size on the screen of what a light reaches, in pixels. */
function screenSize({ position, range }: PointLight, eye: Vector3, projection: Matrix4, targetSize: number) {
  const [scaleX, , , , , scaleY] = projection.elements;
  const squared = eye.distanceToSquared(position) - range * range;
  const orthographic = projection.elements[15] === 1;
  if (!orthographic && squared <= 0) return targetSize;
  const radius = orthographic ? range : range / Math.sqrt(squared);
  return Math.min(radius * Math.min(scaleX, scaleY) * targetSize, targetSize);
}

/** Unity's cube shadow maps of the point lights. */
export class VivifyPointShadows {
  /** The casters of each face. */
  readonly scenes = Array.from({ length: MAX_LIGHTS * FACES }, createCasterScene);
  /** By light and size: two views of one frame can want other sizes. */
  private readonly targets = new Map<string, VivifyPointShadow['target']>();
  /** The programs of the casters have the matrices of the light themselves. */
  private readonly casterCamera = new Camera();

  constructor() {
    this.casterCamera.layers.set(DEPTH_TEXTURE_LAYER);
  }

  /** Gives shadows to the first of the lights that can have them in the view. */
  fit(
    lights: readonly PointLight[],
    { eye, projection, far }: { eye: Vector3; projection: Matrix4; far: number },
    quality: typeof GAME_SHADOWS,
    targetSize: number,
  ) {
    const shadows: VivifyPointShadow[] = [];
    const distance = Math.min(quality.shadowDistance, far);
    if (quality.shadows < 1 || distance <= 0) return shadows;
    for (const source of lights) {
      if (shadows.length === MAX_LIGHTS) break;
      const { light, position, range } = source;
      const strength = Math.min(light.shadow_strength, 1);
      const near = Math.max(light.shadow_near_plane, Math.min(0.1, 0.01 * range));
      if (strength <= 0 || near >= range || eye.distanceTo(position) - range >= distance) continue;
      const wanted =
        light.shadow_custom_resolution > 0
          ? MathUtils.ceilPowerOfTwo(light.shadow_custom_resolution)
          : MathUtils.ceilPowerOfTwo(screenSize(source, eye, projection, targetSize)) >>
            (3 - MathUtils.clamp(quality.shadowResolution, 0, 3));
      const size = MathUtils.clamp(wanted, 32, MAX_MAP_SIZE);
      const face = new Matrix4().makePerspective(-near, near, near, -near, near, range);
      // a cubemap has the top row first
      face.elements[5] *= -1;
      source.shadow = {
        source,
        first: shadows.length * FACES,
        target: this.target(shadows.length, size),
        size,
        soft: light.shadows === 2 && quality.shadows >= 2,
        mask: light.culling_mask,
        views: Array.from({ length: FACES }, (_, index) =>
          vivifyProbeFace(index, position).invert().premultiply(MIRROR_Z).multiply(MIRROR_Z),
        ),
        projection: face,
        positionRange: [position.x, position.y, position.z, 1 / range],
        // The shader turns the depth d = y / distance - x round for Unity's reversed Z. With these numbers 1 - d is
        // the depth in a map of ours.
        projectionParams: [near / (range - near), (near * range) / (range - near), light.shadow_bias, DISTANCE_SCALE],
        data: lightShadowData(strength, distance, far),
      };
      shadows.push(source.shadow);
    }
    return shadows;
  }

  private target(index: number, size: number) {
    const key = `${String(index)}/${String(size)}`;
    let target = this.targets.get(key);
    if (target === undefined) {
      const depthTexture = new CubeDepthTexture(size, UnsignedIntType);
      depthTexture.compareFunction = LessEqualCompare;
      depthTexture.minFilter = LinearFilter;
      depthTexture.magFilter = LinearFilter;
      target = Object.assign(new WebGLCubeRenderTarget(size, { format: RedFormat }), { depthTexture });
      this.targets.set(key, target);
    }
    return target;
  }

  /** Draws the visible casters. */
  render(renderer: WebGLRenderer, shadows: readonly VivifyPointShadow[]) {
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.autoClear = false;
    try {
      for (const { target, first } of shadows) {
        this.scenes.slice(first, first + FACES).forEach((scene: Scene, face) => {
          renderer.setRenderTarget(target, face);
          // only the depth is of use
          gl.drawBuffers([gl.NONE]);
          renderer.clear(false, true, false);
          if (scene.children.some(({ visible }) => visible)) renderer.render(scene, this.casterCamera);
        });
      }
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }
  }

  dispose() {
    for (const target of this.targets.values()) target.dispose();
  }
}
