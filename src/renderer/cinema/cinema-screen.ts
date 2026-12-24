// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-shell-play/src/cinema/screen.rs, crates/bsr-engine/src/cinema/surface.rs and crates/bsr-engine/src/shaders/cinema.wgsl, changed for WebGL2/three.js
import {
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  NoBlending,
  type Object3D,
  OneFactor,
  OneMinusSrcColorFactor,
  ShaderMaterial,
  type Texture,
  Vector3,
  Vector4,
  ZeroFactor,
} from 'three';

import type { CinemaScreenConfig } from '../../core/cinema';
import type { FogUniforms } from '../bloomfog/pipeline';
import { mapPosition, mapRotation } from '../environment/chroma-environment';
import type { LoadedEnvironment } from '../environment/environment-runtime';
import type { RendererLook } from '../look';
import { materialFogUniforms } from '../materials/shared';
import { FOG_CHUNK, GAME_COMMON_CHUNK } from '../shaders/chunks';

type Vector = [number, number, number];

interface Placement {
  position: Vector;
  rotation: Vector;
  height: number;
  curvature?: number;
}

const placement = (position: Vector, pitch: number, height: number, curvature?: number): Placement => ({
  position,
  rotation: [pitch, 0, 0],
  height,
  curvature,
});

const DEFAULT_PLACEMENT = placement([0, 12.4, 67.8], -7, 25);
const PLACEMENTS: Readonly<Record<string, Placement>> = {
  LinkinParkEnvironment: placement([0, 6.2, 52.7], 0, 16, 0),
  BTSEnvironment: placement([0, 12.4, 80], -7, 25),
  OriginsEnvironment: placement([0, 12.4, 66.7], -7, 25),
  KaleidoscopeEnvironment: placement([0, -0.5, 35], 0, 12),
  InterscopeEnvironment: placement([0, 6.3, 37], 0, 12.5),
  CrabRaveEnvironment: placement([0, 5.46, 40], -5, 13),
  MonstercatEnvironment: placement([0, 5.46, 40], -5, 13),
  SkrillexEnvironment: placement([0, 1.5, 40], 0, 12),
  WeaveEnvironment: placement([0, 1.5, 21], 0, 4.3, 0),
  PyroEnvironment: placement([0, 12, 60], 0, 24, 0),
  EDMEnvironment: placement([0, 1.5, 25], 0, 8),
  LizzoEnvironment: placement([0, 8, 63], 0, 16),
  Dragons2Environment: placement([0, 5.8, 67], 0, 33),
};

/** The body of an additional screen stays where Cinema creates it. */
const NEW_BODY_DEPTH = 0.4;
const BODY_SCALE = 1.01;
/** Metres. */
const DISTANCE_STEP = 0.01;
const MAX_BRIGHTNESS = 0.92;
/** After everything opaque, so that the sky and the environment are covered. */
const BODY_RENDER_ORDER = 2999;
/** Before the other things in the game's queue 3000. */
const SCREEN_RENDER_ORDER = -0.5;

const SCREEN_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec4 vScreenPos;
void main() {
  vUv = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
  vScreenPos = vec4((gl_Position.xy + gl_Position.ww) * 0.5, gl_Position.zw);
}
`;

const SCREEN_FRAG = /* glsl */ `
uniform sampler2D _Video;
// linear scale of the picture
uniform float _Brightness;
// oval (1) or rectangular (0), radius, softness
uniform vec3 _Vignette;
// exposure, 1 / gamma, contrast, brightness - 1
uniform vec4 _Tone;
// saturation, cos(hue), sin(hue)
uniform vec3 _Hue;
varying vec2 vUv;

float ramp(float x, float softness) {
  if (softness <= 0.0) return x > 0.0 ? 1.0 : 0.0;
  return clamp(x / softness, 0.0, 1.0);
}

float vignette(vec2 uv) {
  float t;
  if (_Vignette.x > 0.5) {
    float r = clamp(_Vignette.y, 0.05, 1.0);
    vec2 q = (uv - 0.5) * sqrt(r) + 0.5;
    t = ramp(q.x * (1.0 - q.x) * q.y * (1.0 - q.y) - (1.0 - r) * 0.0625, 0.0125 * _Vignette.z);
  } else {
    vec2 p = abs(uv - 0.5) * 2.0;
    float m = max(p.x, p.y);
    float l = length(p);
    t = ramp(_Vignette.y - l - m * (m - l), _Vignette.z);
  }
  return t * t * (3.0 - 2.0 * t);
}

void main() {
  vec3 color = sRGBTransferEOTF(texture2D(_Video, vUv)).rgb * _Brightness * _Tone.x;
  color = pow(max(color, vec3(0.0)), vec3(_Tone.y));
  color = (color - 0.5) * _Tone.z + 0.5 + _Tone.w;
  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  color = vec3(luma) + _Hue.x * (color - luma);
  const vec3 k = vec3(0.57735);
  color = color * _Hue.y + cross(k, color) * _Hue.z + k * (dot(k, color) * (1.0 - _Hue.y));
  gl_FragColor = vec4(clamp(color * vignette(vUv), 0.0, 1.0), 0.0);
  #include <colorspace_fragment>
}
`;

/** Black in the fog. */
const BODY_FRAG = /* glsl */ `
${FOG_CHUNK}
varying vec3 vWorldPos;
varying vec4 vScreenPos;
void main() {
  gl_FragColor = vec4(chroFogColor(vScreenPos).rgb * chroFogAmount(vWorldPos, 1.0, 1.0), 0.0);
  #include <colorspace_fragment>
}
`;

const GAME_BODY_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
varying vec3 vWorldPos;
void main() {
  float visibility = gameFogVisibility(gameFogSqDist(vWorldPos), 1.0, 1.0, 1.0);
  gl_FragColor = vec4(gameFogColor(gl_FragCoord.xy) * (1.0 - visibility), 0.0);
  #include <colorspace_fragment>
}
`;

const srgbToLinear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

/** An arc whose middle is at the origin; without a curvature it follows a circle around the player. */
function surfacePositions(
  width: number,
  height: number,
  distance: number,
  curvature: number | undefined,
  { subsurfaces, curveY }: CinemaScreenConfig,
) {
  const length = curveY ? height : width;
  const arc =
    curvature === undefined
      ? length / Math.max(distance, 0.01)
      : (Math.min(Math.max(curvature, 0.0001), 360) * Math.PI) / 180;
  const radius = length / arc;
  const positions: number[] = [];
  for (let index = 0; index <= subsurfaces; index++) {
    const angle = (index / subsurfaces - 0.5) * arc;
    const side = Math.sin(angle) * radius;
    const depth = radius - Math.cos(angle) * radius;
    if (curveY) positions.push(-width / 2, side, depth, width / 2, side, depth);
    else positions.push(side, -height / 2, depth, side, height / 2, depth);
  }
  return positions;
}

function surface(positions: Float32BufferAttribute, { subsurfaces, curveY }: CinemaScreenConfig) {
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let index = 0; index <= subsurfaces; index++) {
    const along = index / subsurfaces;
    uvs.push(...(curveY ? [0, along, 1, along] : [along, 0, along, 1]));
    const next = index * 2;
    if (index < subsurfaces) indices.push(next, next + 2, next + 1, next + 2, next + 3, next + 1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', positions);
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

const worldPosition = new Vector3();
const distanceOf = (object: Object3D) => worldPosition.setFromMatrixPosition(object.matrixWorld).length();

/** Where Cinema puts the screen in an environment. */
export function cinemaScreenPlacement({ position, rotation }: CinemaScreenConfig, environmentId: string) {
  const defaults = PLACEMENTS[environmentId] ?? DEFAULT_PLACEMENT;
  return { position: position ?? defaults.position, rotation: rotation ?? defaults.rotation };
}

interface PlacedScreen {
  holder: Group;
  positions: Float32BufferAttribute;
  geometry: BufferGeometry;
  /** From the player, which the surface was bent for. */
  distance: number;
}

export class CinemaScreen {
  readonly root = new Group();
  /** The screen, and its size, where there is only one. */
  main: { mesh: Mesh; width: number; height: number } | null = null;
  private environment: LoadedEnvironment | null = null;
  private aspect = 0;
  private width = 0;
  private height = 0;
  private curvature: number | undefined;
  private readonly screens: PlacedScreen[] = [];
  private readonly bodies: Mesh[] = [];
  private readonly screenMaterial: ShaderMaterial;
  private readonly bodyMaterial: ShaderMaterial;
  private readonly brightness = { value: 0 };

  constructor(
    private readonly config: CinemaScreenConfig,
    texture: Texture,
    fog: FogUniforms,
    look: RendererLook,
  ) {
    const { vignette, colorCorrection } = config;
    const { exposure, gamma, contrast, brightness, saturation, hue } = colorCorrection;
    const angle = (hue * Math.PI) / 180;
    this.root.visible = false;
    this.screenMaterial = new ShaderMaterial({
      vertexShader: SCREEN_VERT,
      fragmentShader: SCREEN_FRAG,
      uniforms: {
        _Video: { value: texture },
        _Brightness: this.brightness,
        _Vignette: { value: new Vector3(vignette.oval ? 1 : 0, vignette.radius, vignette.softness) },
        _Tone: { value: new Vector4(exposure, 1 / Math.max(gamma, 1e-4), contrast, brightness - 1) },
        _Hue: { value: new Vector3(saturation, Math.cos(angle), Math.sin(angle)) },
      },
      side: DoubleSide,
      transparent: true,
      // Cinema's soft additive, written so that it also holds where the target goes above 1; no bloom mask
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcColorFactor,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
    });
    this.bodyMaterial = new ShaderMaterial({
      vertexShader: SCREEN_VERT,
      fragmentShader: look === 'game' ? GAME_BODY_FRAG : BODY_FRAG,
      uniforms: materialFogUniforms(fog),
      side: DoubleSide,
      blending: NoBlending,
    });
  }

  /** Puts the screen where Cinema does, or at the environment's objects that Chroma changes. */
  place(environment: LoadedEnvironment, aspect: number) {
    if (environment === this.environment && aspect === this.aspect) return;
    this.clear();
    this.environment = environment;
    this.aspect = aspect;
    const { config } = this;
    const { id } = environment.data;
    const defaults = PLACEMENTS[id] ?? DEFAULT_PLACEMENT;
    this.height = config.height ?? defaults.height;
    this.width = this.height * aspect;
    this.curvature = config.curvature ?? defaults.curvature;
    const { position, rotation } = cinemaScreenPlacement(config, id);
    const bodyDepth = Math.max(Math.hypot(...position) / 250, 0.05);
    const nodes = environment.cinemaScreens ?? [];
    const meshes = nodes.map((node) => this.add(node, new Group(), bodyDepth));
    for (const screen of nodes.length === 0
      ? [{ position, rotation, scale: [1, 1, 1] }, ...config.additional]
      : config.additional) {
      const holder = new Group();
      holder.position.fromArray(mapPosition(screen.position, 3));
      holder.quaternion.fromArray(mapRotation(screen.rotation));
      holder.scale.fromArray(screen.scale);
      meshes.push(this.add(this.root, holder, meshes.length === 0 ? bodyDepth : NEW_BODY_DEPTH));
    }
    const [mesh] = meshes;
    this.main = mesh === undefined || meshes.length > 1 ? null : { mesh, width: this.width, height: this.height };
  }

  private add(parent: Object3D, holder: Group, bodyDepth: number) {
    parent.add(holder);
    holder.updateWorldMatrix(true, false);
    const distance = distanceOf(holder);
    const positions = new Float32BufferAttribute(this.positionsAt(distance), 3);
    const geometry = surface(positions, this.config);
    this.screens.push({ holder, positions, geometry, distance });
    const mesh = new Mesh(geometry, this.screenMaterial);
    mesh.renderOrder = SCREEN_RENDER_ORDER;
    holder.add(mesh);
    if (this.config.opaque) {
      const body = new Mesh(geometry, this.bodyMaterial);
      body.position.z = -bodyDepth;
      body.scale.setScalar(BODY_SCALE);
      body.renderOrder = BODY_RENDER_ORDER;
      this.bodies.push(body);
      holder.add(body);
    }
    return mesh;
  }

  private positionsAt(distance: number) {
    return surfacePositions(this.width, this.height, distance, this.curvature, this.config);
  }

  /** Call when the scene has its place for the frame: a screen that Chroma moves keeps its circle around the player. */
  bend() {
    if (this.curvature !== undefined || !this.root.visible) return;
    for (const screen of this.screens) {
      const distance = distanceOf(screen.holder);
      if (!(Math.abs(distance - screen.distance) >= DISTANCE_STEP)) continue;
      screen.distance = distance;
      screen.positions.copyArray(this.positionsAt(distance));
      screen.positions.needsUpdate = true;
      screen.geometry.computeBoundingSphere();
    }
  }

  /** From 0 to 1. */
  setFade(fade: number) {
    this.root.visible = fade > 0;
    for (const { holder } of this.screens) holder.visible = fade > 0;
    this.brightness.value = srgbToLinear(MAX_BRIGHTNESS * fade);
    for (const body of this.bodies) body.visible = fade >= 1;
  }

  private clear() {
    for (const { holder, geometry } of this.screens.splice(0)) {
      holder.removeFromParent();
      geometry.dispose();
    }
    this.bodies.length = 0;
    this.main = null;
  }

  dispose() {
    this.clear();
    this.screenMaterial.dispose();
    this.bodyMaterial.dispose();
  }
}
