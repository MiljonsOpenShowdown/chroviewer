// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/uniforms/, changed for WebGL2/three.js
import { Box3, Matrix4, Vector3, type PerspectiveCamera } from 'three';

import type { FogUniforms } from '../bloomfog/pipeline';
import { gammaToLinear } from '../game-stage/stage-lights';
import type { VivifyBlockMember, VivifyPack } from './pack';

type Vector = readonly [number, number, number, number];
type Block = VivifyPack['programs'][number]['reflection']['blocks'][number];

/** Unity's world has z the other way round. */
const MIRROR_Z = new Matrix4().makeScale(1, 1, -1);

/** GL.GetGPUProjectionMatrix(p, true) on D3D11 over the OpenGL projection: y flipped, clip z reversed to [0, w]. */
const D3D_CLIP = new Matrix4().set(1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -0.5, 0.5, 0, 0, 0, 1);

/** GL.LoadOrtho: x and y from 0 to 1 fill the target. */
const BLIT_PROJECTION = new Matrix4().set(2, 0, 0, -1, 0, 2, 0, -1, 0, 0, 0, 0, 0, 0, 0, 1);

const GAME_NUMBERS = [
  '_CustomFogOffset',
  '_CustomFogAttenuation',
  '_CustomFogHeightFogStartY',
  '_CustomFogHeightFogHeight',
] as const;

const SPEC_CUBE_VALUES = ['HDR', 'BoxMin', 'BoxMax', 'ProbePosition'].flatMap((name) => [
  `unity_SpecCube0_${name}`,
  `unity_SpecCube1_${name}`,
]);

const NO_BOX = new Box3(new Vector3(), new Vector3());

const matrix = () => new Float32Array(16);
const vector = () => new Float32Array(4);

/** What depends on the clip space a program was written for. */
const clipValues = () => ({
  projection: matrix(),
  projectionInverse: matrix(),
  viewProjection: matrix(),
  viewProjectionInverse: matrix(),
  modelViewProjection: matrix(),
  projectionParams: vector(),
  zBufferParams: vector(),
});

/** What follows from the world matrix of an object alone; `known` until that matrix changes. */
export interface VivifyInverse {
  matrix: Float32Array;
  /** The sign of the determinant. */
  sign: number;
  known: boolean;
}

/**
 * Unity's built-in values that change with the frame or the object. The block plans read these arrays, so set the frame
 * and the object before a block is written.
 */
export class VivifyValues {
  readonly view = matrix();
  readonly viewInverse = matrix();
  readonly cameraView = matrix();
  readonly cameraViewInverse = matrix();
  readonly cameraProjection = matrix();
  readonly cameraProjectionInverse = matrix();
  readonly object = matrix();
  readonly objectInverse = matrix();
  readonly modelView = matrix();
  readonly time = vector();
  readonly sinTime = vector();
  readonly cosTime = vector();
  readonly cameraPosition = vector();
  readonly screenParams = vector();
  readonly orthoParams = vector();
  readonly screenTexelSize = vector();
  readonly worldTransformParams = vector();
  readonly lightDirection = vector();
  readonly lightColor = vector();
  readonly worldToLight = matrix();
  /** unity_4LightPosX0, Y0, Z0 and unity_4LightAtten0. */
  readonly vertexLights = Array.from({ length: 4 }, vector);
  readonly vertexLightColors = new Float32Array(16);
  readonly ambientSky = vector();
  readonly ambientEquator = vector();
  readonly ambientGround = vector();
  /** unity_SHAr, SHAg, SHAb, SHBr, SHBg, SHBb, SHC */
  readonly sh = Array.from({ length: 7 }, vector);
  readonly ambientSh = Array.from({ length: 7 }, vector);
  /** unity_FogColor of the current draw, and what it is outside ForwardAdd. */
  readonly fogColor = vector();
  readonly sceneFogColor = vector();
  readonly fogParams = vector();
  /** unity_LightShadowBias: 0 outside a shadow map, for the camera's depth has no bias. */
  readonly shadowBias = vector();
  /** _LightShadowData and unity_ShadowFadeCenterAndType: 0 without shadows. */
  readonly shadowData = vector();
  readonly shadowFade = vector();
  /** _LightShadowData outside ForwardAdd. */
  readonly mainShadowData = vector();
  readonly lightPositionRange = vector();
  readonly lightProjectionParams = vector();
  /** What the game sets with Shader.SetGlobal*: a material property of the same name wins. */
  readonly game = new Map(
    [...GAME_NUMBERS, '_CustomFogTextureToScreenRatio', '_GlobalBlueNoiseParams'].map((name) => [name, vector()]),
  );
  /** unity_SpecCube0 and 1 of the current draw; empty where no prefab has a reflection probe. */
  private readonly specCubes: Map<string, Float32Array>;
  readonly gl = clipValues();
  readonly d3d = clipValues();

  private readonly viewMatrix = new Matrix4();
  private readonly glViewProjection = new Matrix4();
  private readonly d3dViewProjection = new Matrix4();
  private readonly work = new Matrix4();
  private readonly namedTexels: Map<string, Float32Array>;
  readonly projector = matrix();
  readonly projectorClip = matrix();

  constructor(
    namedTextures: readonly string[] = [],
    probes = false,
    private readonly pointShadows = false,
  ) {
    this.specCubes = new Map(probes ? SPEC_CUBE_VALUES.map((name) => [name, vector()]) : []);
    this.setProbe();
    this.namedTexels = new Map([...namedTextures, '_AudioTexture'].map((name) => [`${name}_TexelSize`, vector()]));
    this.setNamedTexels('_AudioTexture', 128, 64);
  }

  clearNamedTexels() {
    for (const [name, value] of this.namedTexels) if (name !== '_AudioTexture_TexelSize') value.fill(0);
  }

  setNamedTexels(name: string, width: number, height: number) {
    const value = this.namedTexels.get(`${name}_TexelSize`);
    if (value !== undefined) set(value, 1 / width, 1 / height, width, height);
  }

  setFrame(camera: PerspectiveCamera, time: number, width: number, height: number) {
    const { work, viewMatrix } = this;
    const { near, far, projectionMatrix } = camera;
    this.setView(camera.matrixWorldInverse, projectionMatrix);
    for (let i = 0; i < 3; i++) this.cameraPosition[i] = this.viewInverse[12 + i] ?? 0;
    work.multiplyMatrices(MIRROR_Z, viewMatrix).toArray(this.cameraView);
    work.invert().toArray(this.cameraViewInverse);
    this.cameraProjection.set(this.gl.projection);
    this.cameraProjectionInverse.set(this.gl.projectionInverse);

    set(this.gl.projectionParams, 1, near, far, 1 / far);
    // the D3D projection is flipped, as into a render texture
    set(this.d3d.projectionParams, -1, near, far, 1 / far);
    const ratio = far / near;
    set(this.gl.zBufferParams, 1 - ratio, ratio, (1 - ratio) / far, ratio / far);
    set(this.d3d.zBufferParams, ratio - 1, 1, (ratio - 1) / far, 1 / far);
    set(this.time, time / 20, time, time * 2, time * 3);
    set(this.sinTime, Math.sin(time / 8), Math.sin(time / 4), Math.sin(time / 2), Math.sin(time));
    set(this.cosTime, Math.cos(time / 8), Math.cos(time / 4), Math.cos(time / 2), Math.cos(time));
    const [scaleX, , , , , scaleY] = projectionMatrix.elements;
    if (projectionMatrix.elements[15] === 1) set(this.orthoParams, 1 / scaleX, 1 / scaleY, 0, 1);
    else this.orthoParams.fill(0);
    this.setScreenSize(width, height);
  }

  /** The matrices to draw with, from our world. What describes the camera itself stays. */
  setView(worldToView: Matrix4, projection: Matrix4) {
    this.viewMatrix.multiplyMatrices(worldToView, MIRROR_Z).toArray(this.view);
    this.work.copy(this.viewMatrix).invert().toArray(this.viewInverse);
    this.setProjection(projection);
  }

  /** After setFrame: _LightShadowData of the main light, undefined without shadows, and whether any light has some. */
  setShadows(data: readonly number[] | undefined, any: boolean) {
    this.mainShadowData.set(data ?? [0, 0, 0, 0]);
    this.shadowData.set(this.mainShadowData);
    this.shadowFade.fill(0);
    if (!any) return;
    this.shadowFade.set(this.cameraPosition);
    this.shadowFade[3] = 1;
  }

  setScreenSize(width: number, height: number) {
    set(this.screenParams, width, height, 1 + 1 / width, 1 + 1 / height);
    set(this.screenTexelSize, 1 / width, 1 / height, width, height);
  }

  /** After setFrame: the bloom fog and the dither of the view. */
  setGameValues(fog: FogUniforms) {
    for (const name of GAME_NUMBERS) this.game.get(name)?.fill(fog[name].value, 0, 1);
    this.game.get('_CustomFogTextureToScreenRatio')?.set(fog._CustomFogTextureToScreenRatio.value.toArray());
    const noise = fog._GameBlueNoiseTex?.value.image as { width: number; height: number } | undefined;
    const [width = 0, height = 0] = this.screenParams;
    if (noise !== undefined) this.game.get('_GlobalBlueNoiseParams')?.set([width / noise.width, height / noise.height]);
  }

  private setProjection(projection: Matrix4) {
    const { work, viewMatrix } = this;
    projection.toArray(this.gl.projection);
    work.copy(projection).invert().toArray(this.gl.projectionInverse);
    this.glViewProjection.multiplyMatrices(projection, viewMatrix).toArray(this.gl.viewProjection);
    work.copy(this.glViewProjection).invert().toArray(this.gl.viewProjectionInverse);
    work.multiplyMatrices(D3D_CLIP, projection).toArray(this.d3d.projection);
    work.invert().toArray(this.d3d.projectionInverse);
    this.d3dViewProjection.multiplyMatrices(D3D_CLIP, this.glViewProjection).toArray(this.d3d.viewProjection);
    work.copy(this.d3dViewProjection).invert().toArray(this.d3d.viewProjectionInverse);
  }

  /** After setFrame: the matrices of Graphics.Blit. What describes the camera itself stays. */
  setBlit() {
    this.viewMatrix.identity().toArray(this.view);
    this.viewMatrix.toArray(this.viewInverse);
    this.setProjection(BLIT_PROJECTION);
    this.setObject(this.viewMatrix);
  }

  /** `world` is in Unity's space. Reads or fills `inverse`. */
  setObject(world: Matrix4, inverse?: VivifyInverse) {
    const { work } = this;
    world.toArray(this.object);
    if (inverse?.known === true) {
      this.objectInverse.set(inverse.matrix);
      this.worldTransformParams[3] = inverse.sign;
    } else {
      const sign = world.determinant() < 0 ? -1 : 1;
      work.copy(world).invert().toArray(this.objectInverse);
      this.worldTransformParams[3] = sign;
      if (inverse !== undefined) {
        inverse.matrix.set(this.objectInverse);
        inverse.sign = sign;
        inverse.known = true;
      }
    }
    work.multiplyMatrices(this.viewMatrix, world).toArray(this.modelView);
    work.multiplyMatrices(this.glViewProjection, world).toArray(this.gl.modelViewProjection);
    work.multiplyMatrices(this.d3dViewProjection, world).toArray(this.d3d.modelViewProjection);
  }

  /** Both cubemaps are those of one probe; without one its values are those of the default reflection. */
  setProbe(probe?: { intensity: number; box: Box3; position: Vector3; projects: boolean }) {
    if (this.specCubes.size === 0) return;
    const { min, max } = probe?.box ?? NO_BOX;
    const { x, y, z } = probe?.position ?? NO_BOX.min;
    for (const cube of ['unity_SpecCube0', 'unity_SpecCube1']) {
      this.specCubes.get(`${cube}_HDR`)?.set([probe?.intensity ?? 1, 1, 0, 0]);
      // w: how much of the first cubemap shows
      this.specCubes.get(`${cube}_BoxMin`)?.set([min.x, min.y, min.z, 1]);
      this.specCubes.get(`${cube}_BoxMax`)?.set([max.x, max.y, max.z, 1]);
      this.specCubes.get(`${cube}_ProbePosition`)?.set([x, y, z, probe?.projects === true ? 1 : 0]);
    }
  }

  setPointLight(position: { x: number; y: number; z: number }, range: number, color: readonly number[]) {
    const inverseRange = 1 / Math.max(range, 1e-4);
    set(this.lightDirection, position.x, position.y, position.z, 1);
    this.lightColor.set(color);
    this.work
      .makeScale(inverseRange, inverseRange, inverseRange)
      .setPosition(-position.x * inverseRange, -position.y * inverseRange, -position.z * inverseRange)
      .toArray(this.worldToLight);
  }

  /** The value of a built-in matrix, or undefined for a name that is none. */
  matrix(name: string, d3d: boolean): Float32Array | undefined {
    const clip = d3d ? this.d3d : this.gl;
    switch (name) {
      case 'unity_ObjectToWorld':
      case 'unity_MatrixPreviousM':
        return this.object;
      case 'unity_WorldToObject':
      case 'unity_MatrixPreviousMI':
        return this.objectInverse;
      case 'unity_MatrixV':
      case 'unity_StereoMatrixV':
        return this.view;
      case 'unity_MatrixInvV':
      case 'unity_StereoMatrixInvV':
        return this.viewInverse;
      case 'unity_WorldToCamera':
      case 'unity_StereoWorldToCamera':
        return this.cameraView;
      case 'unity_CameraToWorld':
      case 'unity_StereoCameraToWorld':
        return this.cameraViewInverse;
      case 'unity_MatrixVP':
      case 'unity_StereoMatrixVP':
      case 'unity_MatrixPreviousVP':
      case 'unity_MatrixNonJitteredVP':
        return clip.viewProjection;
      case 'unity_MatrixInvVP':
        return clip.viewProjectionInverse;
      case 'glstate_matrix_projection':
      case 'unity_StereoMatrixP':
        return clip.projection;
      case 'unity_MatrixInvP':
        return clip.projectionInverse;
      // OpenGL-style on every device
      case 'unity_CameraProjection':
        return this.cameraProjection;
      case 'unity_CameraInvProjection':
        return this.cameraProjectionInverse;
      case 'unity_MatrixMV':
      case 'glstate_matrix_modelview0':
        return this.modelView;
      case 'unity_MatrixMVP':
      case 'glstate_matrix_mvp':
        return clip.modelViewProjection;
      case 'unity_WorldToLight':
      case '_LightMatrix0':
        return this.worldToLight;
      case 'unity_Projector':
      case '_Projector':
        return this.projector;
      case 'unity_ProjectorClip':
      case '_ProjectorClip':
        return this.projectorClip;
      default:
        return undefined;
    }
  }

  vector(name: string, d3d: boolean): Float32Array | undefined {
    const clip = d3d ? this.d3d : this.gl;
    switch (name) {
      case '_Time':
        return this.time;
      case '_SinTime':
        return this.sinTime;
      case '_CosTime':
        return this.cosTime;
      case '_WorldSpaceCameraPos':
      case 'unity_StereoWorldSpaceCameraPos':
        return this.cameraPosition;
      case '_ProjectionParams':
        return clip.projectionParams;
      case 'unity_OrthoParams':
        return this.orthoParams;
      case '_ScreenParams':
        return this.screenParams;
      case '_ZBufferParams':
        return clip.zBufferParams;
      case 'unity_WorldTransformParams':
        return this.worldTransformParams;
      case '_WorldSpaceLightPos0':
        return this.lightDirection;
      case '_LightColor0':
        return this.lightColor;
      case 'unity_4LightPosX0':
        return this.vertexLights[0];
      case 'unity_4LightPosY0':
        return this.vertexLights[1];
      case 'unity_4LightPosZ0':
        return this.vertexLights[2];
      case 'unity_4LightAtten0':
        return this.vertexLights[3];
      case 'unity_LightColor':
        return this.vertexLightColors;
      case 'unity_AmbientSky':
        return this.ambientSky;
      case 'unity_AmbientEquator':
        return this.ambientEquator;
      case 'unity_AmbientGround':
        return this.ambientGround;
      case 'unity_FogColor':
        return this.fogColor;
      case 'unity_FogParams':
        return this.fogParams;
      case 'unity_LightShadowBias':
        return this.shadowBias;
      case '_LightShadowData':
        return this.shadowData;
      case 'unity_ShadowFadeCenterAndType':
        return this.shadowFade;
      case '_LightPositionRange':
        return this.pointShadows ? this.lightPositionRange : undefined;
      case '_LightProjectionParams':
        return this.pointShadows ? this.lightProjectionParams : undefined;
      case 'unity_SHAr':
        return this.sh[0];
      case 'unity_SHAg':
        return this.sh[1];
      case 'unity_SHAb':
        return this.sh[2];
      case 'unity_SHBr':
        return this.sh[3];
      case 'unity_SHBg':
        return this.sh[4];
      case 'unity_SHBb':
        return this.sh[5];
      case 'unity_SHC':
        return this.sh[6];
      case '_CameraDepthTexture_TexelSize':
      case '_LastCameraDepthTexture_TexelSize':
        return this.screenTexelSize;
      default:
        return this.namedTexels.get(name) ?? this.specCubes.get(name);
    }
  }

  isPerObject(value: Float32Array) {
    return (
      value === this.object ||
      value === this.projector ||
      value === this.projectorClip ||
      value === this.objectInverse ||
      value === this.modelView ||
      value === this.gl.modelViewProjection ||
      value === this.d3d.modelViewProjection ||
      value === this.worldTransformParams ||
      value === this.lightDirection ||
      value === this.lightColor ||
      value === this.fogColor ||
      value === this.worldToLight ||
      value === this.lightPositionRange ||
      value === this.lightProjectionParams ||
      (this.pointShadows && value === this.shadowData) ||
      value === this.vertexLightColors ||
      this.vertexLights.some((source) => source === value) ||
      this.sh.some((source) => source === value) ||
      [...this.specCubes.values()].includes(value)
    );
  }
}

function set(out: Float32Array, x: number, y: number, z: number, w: number) {
  out[0] = x;
  out[1] = y;
  out[2] = z;
  out[3] = w;
}

const HDR_DECODE: Vector = [1, 1, 0, 0];

const CONSTANTS: Partial<Record<string, Vector>> = {
  // a fixed frame time, so that a frame depends on the song time only
  unity_DeltaTime: [1 / 60, 60, 1 / 60, 60],
  unity_LODFade: HDR_DECODE,
  unity_StereoScaleOffset: HDR_DECODE,
  unity_SpecCube0_HDR: HDR_DECODE,
  unity_SpecCube1_HDR: HDR_DECODE,
  unity_Lightmap_HDR: HDR_DECODE,
  unity_DynamicLightmap_HDR: HDR_DECODE,
  unity_RenderingLayer: [1, 0, 0, 0],
  unity_ProbesOcclusion: [1, 1, 1, 1],
  // a realtime light selects x: zero would black out a ForwardBase pass
  unity_OcclusionMaskSelector: [1, 0, 0, 0],
  unity_SpecCube0_BoxMin: [0, 0, 0, 1],
  unity_SpecCube0_BoxMax: [0, 0, 0, 1],
  unity_SpecCube1_BoxMin: [0, 0, 0, 1],
  unity_SpecCube1_BoxMax: [0, 0, 0, 1],
  // one eye, no instancing
  unity_StereoEyeIndex: [0, 0, 0, 0],
  _StereoActiveEye: [0, 0, 0, 0],
  unity_BaseInstanceID: [0, 0, 0, 0],
  _StereoCameraEyeOffset: [0, 0, 0, 0],
  // the RenderSettings of every scene of the game
  unity_IndirectSpecColor: [0, 0, 0, 1],
};

/** The names that Unity or the game (Shader.SetGlobal* in its HMRendering and Main) gives a value. */
const ENGINE_NAMES =
  /^(unity_|glstate_|_(LightMatrix0|LightShadowData|LightSplits(Near|Far)|LightPositionRange|LightProjectionParams|DirectionalLight(Directions|Positions|Radii|Colors)|PointLight(Positions|Colors)|ActiveLineLightsCount|LineLight(Points|Dirs|DirLengths|Colors)|GlobalRandomValue|GlobalLightTintColor|ReflectionProbe(BoundsMin|BoundsMax|Position)|TrackLaneYPosition|SpawnRotation|SongTime|SpectrogramData)$)|_TexelSize$/;

/** 0 in Unity without a probe volume and without box projection. */
const ENGINE_ZEROS = /^unity_(ProbeVolume|SpecCube[01]_ProbePosition$)/;

/** Whether an unresolved uniform has a value in the game; a name that nobody sets is 0 there too. */
export const vivifyMissesValue = (name: string) => ENGINE_NAMES.test(name) && !ENGINE_ZEROS.test(name);

const linear = ([r, g, b, a]: Vector): Vector => [gammaToLinear(r), gammaToLinear(g), gammaToLinear(b), a];

const COLOR = 0;
const HDR = 16;
const GAMMA = 32;

/** Unity's linear-space material sheet: saved values, then the shader's defaults, then 0. */
function materialValue(pack: VivifyPack, materialIndex: number, name: string): Vector | undefined {
  const material = pack.materials[materialIndex];
  if (material === undefined) return undefined;
  const property = pack.shaders[material.shader ?? -1]?.props.find((entry) => entry.name === name);
  // a saved value of a property that the shader does not declare is not used
  if (property !== undefined) {
    const { kind, flags } = property;
    const gamma = (flags & GAMMA) !== 0 && kind >= 1 && kind <= 3;
    const float = material.floats.find(([key]) => key === name)?.[1];
    if (float !== undefined) return [gamma ? gammaToLinear(float) : float, 0, 0, 0];
    const color = material.colors.find(([key]) => key === name)?.[1];
    // [HDR] colours are saved linear
    if (color !== undefined) return (kind === COLOR && (flags & HDR) === 0) || gamma ? linear(color) : color;
  }
  if (name.endsWith('_ST')) {
    const entry = material.textures.find((texture) => texture.name === name.slice(0, -3));
    if (entry !== undefined) return [...entry.scale, ...entry.offset];
  }
  if (name.endsWith('_TexelSize')) {
    const index = material.textures.find((texture) => texture.name === name.slice(0, -10))?.texture;
    const texture = pack.textures[index ?? -1];
    if (texture !== undefined) return [1 / texture.width, 1 / texture.height, texture.width, texture.height];
  }
  if (property === undefined) return undefined;
  const { kind, flags, default: value } = property;
  if (kind === COLOR) return (flags & HDR) === 0 ? linear(value) : value;
  if ((flags & GAMMA) === 0) return value;
  if (kind === 1) return linear(value);
  return kind === 2 || kind === 3 ? [gammaToLinear(value[0]), value[1], value[2], value[3]] : value;
}

/** A uniform buffer seen as each kind of value. */
export interface VivifyBlockMemory {
  bytes: Uint8Array;
  floats: Float32Array;
  ints: Int32Array;
  uints: Uint32Array;
}

export function vivifyBlockMemory(buffer: ArrayBuffer): VivifyBlockMemory {
  return {
    bytes: new Uint8Array(buffer),
    floats: new Float32Array(buffer),
    ints: new Int32Array(buffer),
    uints: new Uint32Array(buffer),
  };
}

function writeWord(memory: VivifyBlockMemory, word: number, kind: VivifyBlockMember['kind'], value: number) {
  if (kind === 'i') memory.ints[word] = value;
  else if (kind === 'u') memory.uints[word] = value;
  else memory.floats[word] = value;
}

/** Copies source[from..from + count] to a place in the block. */
interface CopyOp {
  word: number;
  kind: VivifyBlockMember['kind'];
  source: Float32Array;
  from: number;
  count: number;
}

/** One uniform block of a program with one material. */
export interface VivifyBlockPlan {
  size: number;
  /** All values that never change. */
  template: Uint8Array;
  ops: CopyOp[];
  /** The members an animator writes, with the material's own value. */
  properties: Map<string, { member: VivifyBlockMember; value: Vector }>;
  /** The same for every object of a frame. */
  shared: boolean;
  /** Members without a real value: Unity gives them one, or nobody does. */
  unresolved: string[];
}

/** A value that is written over the material's own; bit i of `mask` is component i. */
export interface VivifyPropertySource {
  value: Float32Array;
  mask: number;
  /** In gamma space. */
  color: boolean;
}

/** Where the sources write in the blocks of a shader. */
export function vivifyBlockProperties(
  blocks: readonly { plan: number }[],
  plans: readonly VivifyBlockPlan[],
  sources: readonly (readonly [name: string, source: VivifyPropertySource])[],
) {
  return blocks.flatMap(({ plan }, block) =>
    sources.flatMap(([name, source]) => {
      const property = plans[plan]?.properties.get(name);
      return property === undefined ? [] : [{ block, property, source }];
    }),
  );
}

function memberWords({ offset, count, stride }: VivifyBlockMember, size: number, defaultStride: number) {
  const words: number[] = [];
  for (let i = 0; i < Math.max(count, 1); i++) {
    const at = offset + i * (stride > 0 ? stride : defaultStride);
    if (at < size) words.push(at / 4);
  }
  return words;
}

const memberComponents = (member: VivifyBlockMember) => Math.min(Math.max(member.components, 1), 4);

export function planVivifyBlock(
  pack: VivifyPack,
  programIndex: number,
  block: Block,
  material: number,
  values: VivifyValues,
  /** Names of the properties that animators write. */
  animated: ReadonlySet<string>,
): VivifyBlockPlan {
  const reflection = pack.programs[programIndex]?.reflection;
  const d3d = reflection?.d3d ?? false;
  const size = Math.ceil(Math.max(block.size, 16) / 16) * 16;
  const memory = vivifyBlockMemory(new ArrayBuffer(size));
  const plan: VivifyBlockPlan = {
    size,
    template: memory.bytes,
    ops: [],
    properties: new Map(),
    shared: false,
    unresolved: [],
  };
  const copy = (member: VivifyBlockMember, word: number, source: Float32Array, from: number, count: number) => {
    // a member never runs past its block
    plan.ops.push({ word, kind: member.kind, source, from, count: Math.min(count, size / 4 - word) });
  };
  for (const member of block.members) {
    const { name } = member;
    if (name === 'vivify_frame') continue;
    // HLSLcc writes a matrix as an array of its columns
    const columns = name.startsWith('hlslcc_mtx4x4');
    if (columns || member.components === 16) {
      const source = values.matrix(columns ? name.slice(13) : name, d3d);
      if (source === undefined) plan.unresolved.push(columns ? name.slice(13) : name);
      else
        memberWords(member, size, columns ? 16 : 64).forEach((word, i) => {
          copy(member, word, source, columns ? (i % 4) * 4 : 0, columns ? 4 : 16);
        });
      continue;
    }
    const components = memberComponents(member);
    const words = memberWords(member, size, 16);
    const own = materialValue(pack, material, name);
    const source = values.vector(name, d3d) ?? (own === undefined ? values.game.get(name) : undefined);
    if (source !== undefined) {
      words.forEach((word, i) => copy(member, word, source, name === 'unity_LightColor' ? i * 4 : 0, components));
      continue;
    }
    const decodes = name.endsWith('_HDR') && reflection?.textures.some((texture) => texture.name === name.slice(0, -4));
    const constant = CONSTANTS[name] ?? (decodes === true ? HDR_DECODE : undefined);
    const value = constant ?? own;
    if (value === undefined) plan.unresolved.push(name);
    if (constant === undefined && animated.has(name))
      plan.properties.set(name, { member, value: value ?? [0, 0, 0, 0] });
    if (value === undefined) continue;
    for (const word of words) {
      for (let c = 0; c < components && word + c < size / 4; c++)
        writeWord(memory, word + c, member.kind, value[c] ?? 0);
    }
  }
  plan.shared = plan.properties.size === 0 && !plan.ops.some(({ source }) => values.isPerObject(source));
  return plan;
}

/** Writes the block at a byte offset, which is a multiple of 16. */
export function writeVivifyBlock({ template, ops }: VivifyBlockPlan, memory: VivifyBlockMemory, offset: number) {
  memory.bytes.set(template, offset);
  const base = offset / 4;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op === undefined) continue;
    const { word, kind, source, from, count } = op;
    if (kind === 'i' || kind === 'u')
      for (let c = 0; c < count; c++) writeWord(memory, base + word + c, kind, source[from + c] ?? 0);
    else for (let c = 0; c < count; c++) memory.floats[base + word + c] = source[from + c] ?? 0;
  }
}

/** An animated value over the material's own. */
export function writeVivifyProperty(
  { member, value: own }: { member: VivifyBlockMember; value: Vector },
  { value, mask, color }: VivifyPropertySource,
  memory: VivifyBlockMemory,
  offset: number,
) {
  const components = memberComponents(member);
  const stride = member.stride > 0 ? member.stride : 16;
  for (let c = 0; c < components; c++) {
    let component = own[c] ?? 0;
    if ((mask >> c) & 1) {
      component = value[c] ?? 0;
      if (color && c < 3) component = gammaToLinear(component);
    }
    for (let i = 0; i < Math.max(member.count, 1); i++) {
      writeWord(memory, (offset + member.offset + i * stride) / 4 + c, member.kind, component);
    }
  }
}
