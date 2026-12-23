// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/material/entry.rs, changed for WebGL2/three.js
import { Color, type BufferGeometry, type IUniform, type ShaderMaterial, type Texture } from 'three';

import type { EnvironmentMaterialContext } from '../environment/materials/material-context';

/** A texture slot of a material: `tex:<slot>` in its params. */
interface GameTextureParam {
  scale?: number[];
  offset?: number[];
  tex3d?: { width?: number; height?: number; depth?: number; tilesX?: number; tilesY?: number };
}

export interface GameStencil {
  ref: number;
  readMask: number;
  writeMask: number;
  comp: number;
  pass: number;
  fail: number;
  zFail: number;
}

/** A material as the game stage packs store it. */
export interface GameMaterialEntry {
  shader?: string;
  keywords?: string[];
  linearParams?: string[];
  params?: Record<string, number | number[] | GameTextureParam | null>;
  renderQueue?: number;
  stencil?: GameStencil | null;
  color?: number[] | null;
  hasMainTex?: boolean;
}

export interface GameMaterialData {
  entry: GameMaterialEntry;
  /** Shader slot name to the index of its texture in the pack. */
  textures: Record<string, number>;
}

/** What the materials of one loaded pack share. Created once per pack and shared by every view that shows it. */
export interface GameStageResources {
  textures: readonly (Texture | undefined)[];
  geometries: ReadonlyMap<string, BufferGeometry>;
  /** Unity's default for a slot without a texture. */
  white: Texture;
  black: Texture;
  /** _LightMap1 / _LightMap2, black without. */
  lightmaps: readonly [Texture, Texture];
  /** 16 x 16 x 16 repeat noise of the game (_CutoutTex), R channel. */
  cutoutNoise: Texture;
  /** _SpectrogramData, 64 bands. */
  spectrum: IUniform<Float32Array>;
}

/** Unity enum numbers, as the material params hold them. */
export interface GamePassState {
  /** Source, destination, alpha source, alpha destination, operation. Without it the draw replaces. */
  blend?: [number, number, number, number, number];
  colorWrite: boolean;
  depthWrite: boolean;
  /** UnityEngine.Rendering.CompareFunction. */
  depthTest: number;
  /** 0 both sides, 1 front faces hidden, 2 back faces hidden. */
  cull: number;
}

export interface GameShaderBuild {
  vertexShader: string;
  fragmentShader: string;
  defines: Record<string, string>;
  uniforms: Record<string, IUniform>;
  state: GamePassState;
}

export type GameShaderBuilder = (
  data: GameMaterialData,
  context: EnvironmentMaterialContext,
  stage: GameStageResources,
) => GameShaderBuild;

export type Vec4 = [number, number, number, number];

export function hasKeyword(entry: GameMaterialEntry, keyword: string) {
  return entry.keywords?.includes(keyword) === true;
}

export function param(entry: GameMaterialEntry, name: string, fallback: number) {
  const value = entry.params?.[name];
  if (typeof value === 'number') return value;
  return Array.isArray(value) ? (value[0] ?? fallback) : fallback;
}

/** UnityEngine.Color.linear: the exact sRGB curve below 1, a plain power from 1 up. */
function gammaToLinear(value: number) {
  if (value <= 0.04045) return value / 12.92;
  return value < 1 ? Math.pow((value + 0.055) / 1.055, 2.4) : Math.pow(value, 2.2);
}

function linearToGamma(value: number) {
  if (value <= 0.0031308) return value * 12.92;
  return value < 1 ? 1.055 * Math.pow(value, 1 / 2.4) - 0.055 : Math.pow(value, 1 / 2.2);
}

/** The entry's linearParams come out linear. */
export function param4(entry: GameMaterialEntry, name: string, fallback: Vec4): Vec4 {
  const source = entry.params?.[name];
  if (!Array.isArray(source)) return [...fallback];
  const linear = entry.linearParams?.includes(name) === true;
  const at = (index: 0 | 1 | 2 | 3) => {
    const value = source[index] ?? fallback[index];
    return linear && index < 3 ? gammaToLinear(value) : value;
  };
  return [at(0), at(1), at(2), at(3)];
}

function textureParam(entry: GameMaterialEntry, slot: string): GameTextureParam {
  const value = entry.params?.[`tex:${slot}`];
  return value === null || typeof value !== 'object' || Array.isArray(value) ? {} : value;
}

/** scale.xy, offset.xy */
export function textureSt(entry: GameMaterialEntry, slot: string): Vec4 {
  const { scale, offset } = textureParam(entry, slot);
  return [scale?.[0] ?? 1, scale?.[1] ?? 1, offset?.[0] ?? 0, offset?.[1] ?? 0];
}

export function flag(entry: GameMaterialEntry, name: string) {
  return param(entry, name, 0) === 0 ? 0 : 1;
}

/** 0 object, 1 world, 2 world centered */
export function dissolveSpace(entry: GameMaterialEntry) {
  if (hasKeyword(entry, '_DISSOLVE_SPACE_WORLD_CENTERED')) return 2;
  return hasKeyword(entry, '_DISSOLVE_SPACE_WORLD') ? 1 : 0;
}

/**
 * The 2D atlas of a 3D texture (z slices in tiles of (width + 2) x (height + 2), a one texel repeat border each):
 * (width, height, depth, tilesX) and the atlas size.
 */
export function atlas3d(entry: GameMaterialEntry, slot: string): [Vec4, Vec4] {
  const { width = 1, height = 1, depth = 1, tilesX = 1, tilesY = 1 } = textureParam(entry, slot).tex3d ?? {};
  return [
    [width, height, depth, tilesX],
    [tilesX * (width + 2), tilesY * (height + 2), 0, 0],
  ];
}

/**
 * The uniforms of a color the light runtime can write: `name` holds the gamma rgb the lights use and `nameAlpha` the
 * alpha. Read them in the vertex shader with STAGE_GAMMA_TO_LINEAR and pass the linear color on as a flat varying.
 */
export function lightColorUniforms(name: string, linear: Vec4): Record<string, IUniform> {
  return {
    [name]: {
      value: new Color().setRGB(linearToGamma(linear[0]), linearToGamma(linear[1]), linearToGamma(linear[2])),
    },
    [`${name}Alpha`]: { value: linear[3] },
  };
}

/**
 * An instanced draw into the bloom fog reads the colors back in gamma and never makes them linear again. Turns that off
 * for the whole material, so the colors nobody drives change to linear here.
 */
export function keepGammaColors(material: ShaderMaterial, driven: ReadonlySet<string>) {
  material.defines.STAGE_COLOR_AS_IS = '1';
  for (const [name, uniform] of Object.entries(material.uniforms)) {
    if (driven.has(name) || material.uniforms[`${name}Alpha`] === undefined) continue;
    const value: unknown = uniform.value;
    if (value instanceof Color) value.setRGB(gammaToLinear(value.r), gammaToLinear(value.g), gammaToLinear(value.b));
  }
}

/** STAGE_COLOR_AS_IS: see keepGammaColors. */
export const STAGE_GAMMA_TO_LINEAR = /* glsl */ `
vec3 stageGammaToLinear(vec3 c) {
#ifdef STAGE_COLOR_AS_IS
  return c;
#endif
  vec3 low = c / 12.92;
  vec3 mid = pow(max((c + 0.055) / 1.055, 0.0), vec3(2.4));
  vec3 high = pow(max(c, 0.0), vec3(2.2));
  return mix(mix(high, mid, vec3(lessThan(c, vec3(1.0)))), low, vec3(lessThanEqual(c, vec3(0.04045))));
}
`;
export type GameStageMaterialContext = EnvironmentMaterialContext;
