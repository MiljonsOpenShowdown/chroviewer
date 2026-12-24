// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/shadows/, changed for WebGL2/three.js
import {
  Camera,
  DepthTexture,
  LessEqualCompare,
  LinearFilter,
  MathUtils,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  Scene,
  ShaderMaterial,
  UnsignedShortType,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type Box3,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from 'three';

import type { VivifyShadowSettings } from '../../core/vivify-data';
import { DEPTH_TEXTURE_LAYER } from '../mirror/planar-mirror';
import { POST_BLOOM_VERT } from '../post-bloom/shaders';
import { compileFor } from '../warm-up';
import type { VivifyLight } from './pack';

/** The game's QualitySettings: High, one cascade. Shadows are off in 1.29.1 to 1.40.8, which Vivify maps are made for,
 * and hard only from 1.41.1. */
export const GAME_SHADOWS: Record<keyof VivifyShadowSettings, number> = {
  shadows: 0,
  shadowResolution: 2,
  shadowCascades: 1,
  shadowDistance: 30,
  shadowNearPlaneOffset: 1,
  shadowCascade2Split: 0.4582,
};
const FOUR_SPLITS = [0.2793, 0.4771, 0.7431];

/** Unity goes above it for a custom resolution only. */
const MAX_MAP_SIZE = 4096;
export const MAX_CASCADES = 4;

/** From Unity's world to ours. */
const MIRROR_Z = new Vector3(1, 1, -1);

interface Cascade {
  /** From our world. */
  view: Matrix4;
  projection: Matrix4;
  /** From our world to the place in the map and the depth there. */
  toMap: Matrix4;
  /** The place of its tile in the map, in texels. */
  tile: [x: number, y: number];
  /** What it covers, in our world: the center and the squared radius. */
  sphere: Vector4;
  /** unity_LightShadowBias */
  bias: number[];
}

/** _LightShadowData: the shadows fade out before `distance`. */
export function lightShadowData(strength: number, distance: number, far: number) {
  const fade = 0.2 * distance;
  return [1 - strength, far / distance, 1 / fade, (fade - distance) / fade];
}

export function createCasterScene() {
  const scene = new Scene();
  scene.matrixWorldAutoUpdate = false;
  return scene;
}

/** The shadows of the main light in one view. */
export interface VivifyShadowFrame {
  cascades: Cascade[];
  width: number;
  height: number;
  tile: number;
  strength: number;
  soft: boolean;
  /** The layers that cast. */
  mask: number;
  /** _LightShadowData */
  data: number[];
}

/** Stable Fit: a sphere around each part of the view, which moves in whole texels. `world` is the light's, in Unity's space. */
export function fitVivifyShadows(
  { matrixWorld, projectionMatrix, near, far }: PerspectiveCamera,
  { light, world }: { light: VivifyLight; world: Matrix4 },
  quality: typeof GAME_SHADOWS,
  targetSize: number,
): VivifyShadowFrame | undefined {
  const distance = Math.min(quality.shadowDistance, far);
  const strength = Math.min(light.shadow_strength, 1);
  if (light.shadows === 0 || quality.shadows < 1 || distance <= near || strength <= 0) return undefined;

  const count = quality.shadowCascades === 2 || quality.shadowCascades === 4 ? quality.shadowCascades : 1;
  const wanted =
    light.shadow_custom_resolution > 0
      ? MathUtils.ceilPowerOfTwo(light.shadow_custom_resolution)
      : MathUtils.ceilPowerOfTwo(targetSize * 3.8) >> (3 - MathUtils.clamp(quality.shadowResolution, 0, 3));
  const width = MathUtils.clamp(wanted, 32, MAX_MAP_SIZE);
  const height = count === 2 ? width / 2 : width;
  const tile = count === 1 ? width : width / 2;

  const toLight = new Vector3().setFromMatrixColumn(world, 2).multiply(MIRROR_Z).normalize().negate();
  const right = new Vector3().setFromMatrixColumn(world, 0).multiply(MIRROR_Z);
  const up = new Vector3().crossVectors(toLight, right).normalize();
  right.crossVectors(up, toLight);

  const eye = new Vector3().setFromMatrixPosition(matrixWorld);
  const forward = new Vector3().setFromMatrixColumn(matrixWorld, 2).normalize().negate();
  const [scaleX, , , , , scaleY] = projectionMatrix.elements;
  const corner = scaleX ** -2 + scaleY ** -2;
  const orthographic = projectionMatrix.elements[15] === 1;
  const splits = count === 1 ? [] : count === 2 ? [quality.shadowCascade2Split] : FOUR_SPLITS;
  const bounds = [...splits.map((split) => split * distance), distance];
  const cascades = bounds.map((end, index): Cascade => {
    const from = Math.max(bounds[index - 1] ?? near, near);
    const to = Math.max(end, from + 1e-3);
    const middle = orthographic ? (from + to) / 2 : Math.min(((from + to) * (1 + corner)) / 2, to);
    const squared = Math.max(
      ...[from, to].map((depth) => (middle - depth) ** 2 + corner * (orthographic ? 1 : depth ** 2)),
    );
    const radius = Math.sqrt(squared);
    const center = eye.clone().addScaledVector(forward, middle);
    const texel = (2 * radius) / tile;
    // casters nearer to the light than this are put on the near plane by their shaders
    const reach = radius + Math.max(quality.shadowNearPlaneOffset, 0);
    const place = center.clone().addScaledVector(toLight, reach);
    for (const axis of [right, up]) {
      const at = center.dot(axis);
      place.addScaledVector(axis, Math.floor(at / texel) * texel - at);
    }
    const view = new Matrix4().makeBasis(right, up, toLight).setPosition(place).invert();
    const projection = new Matrix4().makeOrthographic(-radius, radius, radius, -radius, 0, reach + radius);
    const x = (index % 2) * tile;
    const y = Math.floor(index / 2) * tile;
    return {
      view,
      projection,
      toMap: new Matrix4()
        .makeScale(tile / width / 2, tile / height / 2, 0.5)
        .setPosition((x + tile / 2) / width, (y + tile / 2) / height, 0.5)
        .multiply(projection)
        .multiply(view),
      tile: [x, y],
      sphere: new Vector4(center.x, center.y, center.z, squared),
      bias: [-light.shadow_bias / (reach + radius), 1, light.shadow_normal_bias * texel, 0],
    };
  });
  return {
    cascades,
    width,
    height,
    tile,
    strength,
    soft: light.shadows === 2 && quality.shadows >= 2,
    mask: light.culling_mask,
    data: lightShadowData(strength, distance, far),
  };
}

/** Whether a box in the light's clip space can throw a shadow into the view; one before the near plane does too. */
export const castsInto = ({ min, max }: Box3) => min.x <= 1 && max.x >= -1 && min.y <= 1 && max.y >= -1 && min.z <= 1;

const COLLECT_FRAG = /* glsl */ `
uniform sampler2D _Depth;
uniform sampler2DShadow _Map;
uniform vec2 _MapTexelSize;
uniform mat4 _ViewProjectionInverse;
uniform vec4 _Spheres[${String(MAX_CASCADES)}];
uniform mat4 _ToMap[${String(MAX_CASCADES)}];
uniform float _Shadowed;
uniform bool _Soft;
varying vec2 vUv;

float lit(vec3 at) {
  if (!_Soft) return texture(_Map, at);
  float sum = 0.0;
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      vec2 texel = vec2(x, y);
      vec2 weight = 3.0 - abs(texel);
      sum += weight.x * weight.y * texture(_Map, at + vec3(texel * _MapTexelSize, 0.0));
    }
  }
  return sum / 81.0;
}

void main() {
  vec4 world = _ViewProjectionInverse * vec4(vUv * 2.0 - 1.0, 1.0 - 2.0 * texture2D(_Depth, vUv).r, 1.0);
  world /= world.w;
  float light = 1.0;
  for (int i = 0; i < ${String(MAX_CASCADES)}; i++) {
    vec3 offset = world.xyz - _Spheres[i].xyz;
    if (dot(offset, offset) >= _Spheres[i].w) continue;
    light = mix(_Shadowed, 1.0, lit((_ToMap[i] * world).xyz));
    break;
  }
  gl_FragColor = vec4(light);
}
`;

/** Unity's shadow map of the main light, and its _ShadowMapTexture: how much of that light each pixel of a view gets. */
export class VivifyShadows {
  /** The casters of each cascade. */
  readonly scenes = Array.from({ length: MAX_CASCADES }, createCasterScene);
  private readonly map: WebGLRenderTarget & { depthTexture: DepthTexture };
  /** By the depth texture of the view. */
  private readonly masks = new Map<Texture, WebGLRenderTarget>();
  private readonly uniforms = {
    _Depth: { value: null as Texture | null },
    _Map: { value: null as Texture | null },
    _MapTexelSize: { value: [0, 0] },
    _ViewProjectionInverse: { value: new Matrix4() },
    _Spheres: { value: Array.from({ length: MAX_CASCADES }, () => new Vector4()) },
    _ToMap: { value: Array.from({ length: MAX_CASCADES }, () => new Matrix4()) },
    _Shadowed: { value: 0 },
    _Soft: { value: false },
  };
  private readonly quad = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      vertexShader: POST_BLOOM_VERT,
      fragmentShader: COLLECT_FRAG,
      uniforms: this.uniforms,
      depthTest: false,
      depthWrite: false,
    }),
  );
  private readonly quadCamera = new OrthographicCamera();
  /** The programs of the casters have the matrices of the light themselves. */
  private readonly casterCamera = new Camera();

  constructor() {
    const depthTexture = new DepthTexture(1, 1, UnsignedShortType);
    depthTexture.compareFunction = LessEqualCompare;
    depthTexture.minFilter = LinearFilter;
    depthTexture.magFilter = LinearFilter;
    this.map = Object.assign(new WebGLRenderTarget(1, 1, { format: RedFormat, depthTexture }), { depthTexture });
    this.quad.frustumCulled = false;
    this.casterCamera.layers.set(DEPTH_TEXTURE_LAYER);
  }

  compile(renderer: WebGLRenderer) {
    compileFor(renderer, this.map, this.quad, this.quadCamera);
  }

  /** Draws the visible casters, then the light of each pixel of `depth`, which is the camera's. */
  render(renderer: WebGLRenderer, frame: VivifyShadowFrame, depth: Texture, camera: Camera) {
    const { map, uniforms } = this;
    const { cascades, width, height, tile } = frame;
    let mask = this.masks.get(depth);
    if (mask === undefined) {
      mask = new WebGLRenderTarget(1, 1, { format: RedFormat, depthBuffer: false });
      this.masks.set(depth, mask);
    }
    const { width: maskWidth, height: maskHeight } = depth.image as { width: number; height: number };
    mask.setSize(maskWidth, maskHeight);
    uniforms._Depth.value = depth;
    uniforms._Map.value = map.depthTexture;
    uniforms._MapTexelSize.value = [1 / width, 1 / height];
    uniforms._ViewProjectionInverse.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    uniforms._Spheres.value.forEach((sphere, i) => sphere.copy(cascades[i]?.sphere ?? new Vector4()));
    uniforms._ToMap.value.forEach((matrix, i) => matrix.copy(cascades[i]?.toMap ?? matrix));
    uniforms._Shadowed.value = 1 - frame.strength;
    uniforms._Soft.value = frame.soft;

    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.autoClear = false;
    try {
      map.setSize(width, height);
      renderer.setRenderTarget(map);
      // only the depth is of use
      gl.drawBuffers([gl.NONE]);
      renderer.clear(false, true, false);
      map.scissorTest = true;
      cascades.forEach(({ tile: [x, y] }, i) => {
        const scene = this.scenes[i];
        if (scene === undefined) return;
        map.viewport.set(x, y, tile, tile);
        // the border stays lit
        map.scissor.set(x + 1, y + 1, tile - 2, tile - 2);
        renderer.setRenderTarget(map);
        renderer.render(scene, this.casterCamera);
      });
      renderer.setRenderTarget(mask);
      renderer.render(this.quad, this.quadCamera);
    } finally {
      map.scissorTest = false;
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }
    return mask.texture;
  }

  dispose() {
    this.map.dispose();
    for (const mask of this.masks.values()) mask.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
