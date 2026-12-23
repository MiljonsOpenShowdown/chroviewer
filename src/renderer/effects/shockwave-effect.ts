import {
  AddEquation,
  ConstantAlphaFactor,
  CustomBlending,
  Matrix4,
  Mesh,
  OneMinusConstantAlphaFactor,
  PlaneGeometry,
  ShaderMaterial,
  Vector4,
  type Camera,
  type Texture,
} from 'three';

import { evaluateAnimationCurve, type AnimationCurveData } from '../environment/animation-curve';
import { GAME_RENDER_ORDER } from '../game-objects/object-materials';
import type { ObjectPack } from '../game-objects/object-pack';
import { hideBehindScoreOccluders } from '../materials/score-occluder-stencil';
import { SCREEN_DISPLACEMENT_LAYER } from '../mirror/planar-mirror';
import { burstsBefore, type CutBurst } from './cut-index';
import { GAME_SHOCKWAVE_FRAG, SHOCKWAVE_FRAG, SHOCKWAVE_VERT } from './cut-shaders';

const HEIGHT = 0.2;
const SIZE = 30;
const MAX_DISPLACEMENT = 0.35 / 2;
const NEAR_W = 0.01;
const SIZE_CURVE: AnimationCurveData = {
  keys: [
    { time: 0, value: 0, inSlope: 6.05862, outSlope: 6.05862 },
    { time: 0.25841, value: 0.81901, inSlope: 0.89147, outSlope: 0.89147 },
    { time: 0.99, value: 1, inSlope: -0.01187, outSlope: -0.01187 },
    { time: 1, value: 0, inSlope: 0, outSlope: 0 },
  ],
};
const ALPHA_KEYS = [
  [0, 0],
  [0.05588, 1],
  [0.56471, 0.20312],
  [0.99706, 0],
] as const;

export interface ScreenRegion {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function shockwaveAlpha(t: number) {
  for (let index = 1; index < ALPHA_KEYS.length; index++) {
    const from = ALPHA_KEYS[index - 1];
    const to = ALPHA_KEYS[index];
    if (from === undefined || to === undefined || t > to[0]) continue;
    return from[1] + ((to[1] - from[1]) * (t - from[0])) / (to[0] - from[0]);
  }
  return 0;
}

/** The floor wave of the newest cut. Like the game at its highest quality preset, a new wave replaces the last. */
export class ShockwaveEffect {
  readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;

  private readonly centerSize = new Vector4();
  private readonly rotation = { value: 0 };
  private readonly alpha = { value: 0 };
  private readonly viewProjection = new Matrix4();
  private readonly corners = [new Vector4(), new Vector4(), new Vector4(), new Vector4()];
  private readonly clipped = new Vector4();
  private readonly region: ScreenRegion = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  private size = SIZE;
  private game = false;
  private reachY = MAX_DISPLACEMENT;

  constructor(sceneTexture: { value: Texture }, sceneDepth: { value: Texture }) {
    this.mesh = new Mesh(
      new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new ShaderMaterial({
        vertexShader: SHOCKWAVE_VERT,
        fragmentShader: SHOCKWAVE_FRAG,
        uniforms: {
          _SceneTexture: sceneTexture,
          _SceneDepth: sceneDepth,
          _CenterSize: { value: this.centerSize },
          _Rotation: this.rotation,
          _Alpha: this.alpha,
        },
        transparent: true,
        blending: CustomBlending,
        blendEquation: AddEquation,
        // A constant weight, because the copy's own alpha has to move with its colour: it drives the bloom
        blendSrc: ConstantAlphaFactor,
        blendDst: OneMinusConstantAlphaFactor,
        depthWrite: false,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    // Over the HUD, which the copy also has, and never over displaced walls: those are not in the copy
    this.mesh.renderOrder = 1002;
    hideBehindScoreOccluders(this.mesh.material);
    // Not in the scene copy it samples, and not in the mirror
    this.mesh.layers.set(SCREEN_DISPLACEMENT_LAYER);
  }

  /** The game's distortion texture and depth rule instead of the ring that imitates them. */
  useGameObjects(pack: ObjectPack) {
    this.game = true;
    // The billboard's side
    this.size = SIZE * Math.SQRT1_2;
    const { material } = this.mesh;
    material.fragmentShader = GAME_SHOCKWAVE_FRAG;
    material.uniforms._DistortionTex = { value: pack.texture('distortion_wave') };
    material.needsUpdate = true;
    this.mesh.renderOrder = GAME_RENDER_ORDER.shockwave;
  }

  update(time: number, waves: readonly CutBurst[]) {
    const wave = waves[burstsBefore(waves, time) - 1];
    const t = wave === undefined ? 1 : (time - wave.time) / wave.maximumLifetime;
    const alpha = t < 1 ? shockwaveAlpha(t) : 0;
    this.mesh.visible = alpha >= 0.01;
    if (wave === undefined || !this.mesh.visible) return;
    const { x, z } = wave.note.cutPoint;
    this.centerSize.set(x, HEIGHT, -z, this.size * evaluateAnimationCurve(SIZE_CURVE, t));
    this.rotation.value = ((wave.seed % 1000) / 1000 - 0.5) * Math.PI;
    this.alpha.value = alpha;
    this.mesh.material.blendAlpha = alpha * 1.01 - 0.01;
  }

  /** Screen area (0..1) the wave covers and samples, or null when it is not on screen. */
  screenRegion(camera: Camera): ScreenRegion | null {
    if (!this.mesh.visible) return null;
    const region = this.region;
    region.minX = region.minY = Number.POSITIVE_INFINITY;
    region.maxX = region.maxY = Number.NEGATIVE_INFINITY;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const { elements } = camera.projectionMatrix;
    const aspect = this.game ? elements[5] / elements[0] : 1;
    this.reachY = MAX_DISPLACEMENT * this.alpha.value * aspect;
    const { x, y, z, w: size } = this.centerSize;
    for (let index = 0; index < 4; index++) {
      const cornerX = index === 0 || index === 3 ? -size / 2 : size / 2;
      const cornerZ = index < 2 ? -size / 2 : size / 2;
      this.corners[index]?.set(x + cornerX, y, z + cornerZ, 1).applyMatrix4(this.viewProjection);
    }
    // The camera is usually above the wave, so part of it is behind: clip each edge to the front
    for (let index = 0; index < 4; index++) {
      const corner = this.corners[index];
      const next = this.corners[(index + 1) % 4];
      if (corner === undefined || next === undefined) continue;
      if (corner.w >= NEAR_W) this.extendRegion(corner);
      if (corner.w >= NEAR_W !== next.w >= NEAR_W) {
        this.extendRegion(this.clipped.lerpVectors(corner, next, (NEAR_W - corner.w) / (next.w - corner.w)));
      }
    }
    if (region.minX >= 1 || region.minY >= 1 || region.maxX <= 0 || region.maxY <= 0) return null;
    return region;
  }

  private extendRegion({ x, y, w }: Vector4) {
    const region = this.region;
    const reach = MAX_DISPLACEMENT * this.alpha.value;
    region.minX = Math.min(region.minX, (x / w) * 0.5 + 0.5 - reach / w);
    region.minY = Math.min(region.minY, (y / w) * 0.5 + 0.5 - this.reachY / w);
    region.maxX = Math.max(region.maxX, (x / w) * 0.5 + 0.5 + reach / w);
    region.maxY = Math.max(region.maxY, (y / w) * 0.5 + 0.5 + this.reachY / w);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
