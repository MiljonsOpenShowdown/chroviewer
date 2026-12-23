import {
  AddEquation,
  CustomBlending,
  DoubleSide,
  NoBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ShaderMaterial,
  SrcAlphaFactor,
  Vector4,
  ZeroFactor,
  type BlendingDstFactor,
  type ShaderMaterialParameters,
  type Texture,
} from 'three';

import type { Rgb } from '../../core/colors';
import { NOTE_Y_OFFSET } from '../../core/placement/grid';
import type { FogUniforms } from '../bloomfog/pipeline';
import type { ArcMaterialSettings } from '../materials/map-object-materials';
import { writeScoreOccluderStencil } from '../materials/score-occluder-stencil';
import { linearColor } from '../materials/shared';
import type { ObjectPack } from './object-pack';
import {
  GAME_ARC_FRAG,
  GAME_ARC_VERT,
  GAME_ARROW_FRAG,
  GAME_ARROW_VERT,
  GAME_GLOW_FRAG,
  GAME_GLOW_VERT,
  GAME_HEADSET_FRAG,
  GAME_HEADSET_VERT,
  GAME_NOTE_FRAG,
  GAME_NOTE_VERT,
  GAME_SABER_FRAG,
  GAME_SABER_VERT,
  GAME_SPAWN_FLASH_FRAG,
  GAME_SPAWN_FLASH_VERT,
  GAME_TRAIL_FRAG,
  GAME_TRAIL_VERT,
  GAME_WALL_FRAG,
  GAME_WALL_VERT,
} from './object-shaders';

// Their render queues from 3000 on, in order. The HUD panels use 999 and 1000, the shockwave 1002.
export const GAME_RENDER_ORDER = {
  spawnFlash: 1000.5,
  wallCore: 1001,
  shockwave: 1002,
  glow: 1005,
  arc: 1007,
  wallCoreLow: 1010,
  sparkles: 1011,
  flyingScore: 1020,
} as const;

function opaqueMaterial(parameters: ShaderMaterialParameters) {
  return writeScoreOccluderStencil(new ShaderMaterial({ side: DoubleSide, ...parameters }));
}

/** One, `destination`; the bloom mask in the alpha channel stays. */
function glowMaterial(destination: BlendingDstFactor, parameters: ShaderMaterialParameters) {
  return new ShaderMaterial({
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendEquation: AddEquation,
    blendSrc: OneFactor,
    blendDst: destination,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneFactor,
    ...parameters,
  });
}

function noteMaterial(fog: FogUniforms, pack: ObjectPack, defines: Record<string, string>) {
  return opaqueMaterial({
    defines,
    vertexShader: GAME_NOTE_VERT,
    fragmentShader: GAME_NOTE_FRAG,
    uniforms: {
      ...fog,
      _ReflectionCube: { value: pack.texture('notes_reflection') },
      _CutoutNoise: { value: pack.texture('cutout_noise') },
    },
  });
}

/** NoteHD, also for chain heads and links. */
export function createGameNoteMaterial(fog: FogUniforms, pack: ObjectPack) {
  return noteMaterial(fog, pack, {
    SMOOTHNESS: '0.95',
    RIM_SCALE: '2.0',
    RIM_OFFSET: '-0.1',
    RIM_DISTANCE_OFFSET: '5.0',
    FOG_HEIGHT_SCALE: '2.5',
  });
}

/** BombNoteHD: no rim and no height fog. */
export function createGameBombMaterial(fog: FogUniforms, pack: ObjectPack) {
  return noteMaterial(fog, pack, { GAME_BOMB: '', SMOOTHNESS: '1.0', FOG_HEIGHT_SCALE: '0.0' });
}

/** NoteDebrisHD: both sides drawn, cut along `instancePlane`, no fog. */
export function createGameDebrisMaterial(fog: FogUniforms, pack: ObjectPack) {
  return noteMaterial(fog, pack, {
    GAME_DEBRIS: '',
    SMOOTHNESS: '0.95',
    RIM_SCALE: '1.0',
    RIM_OFFSET: '-0.2',
    RIM_DISTANCE_OFFSET: '7.0',
  });
}

export function createGameArrowMaterial(fog: FogUniforms, pack: ObjectPack) {
  return opaqueMaterial({
    vertexShader: GAME_ARROW_VERT,
    fragmentShader: GAME_ARROW_FRAG,
    uniforms: { ...fog, _CutoutNoise: { value: pack.texture('cutout_noise') } },
  });
}

export function createGameArrowGlowMaterial(fog: FogUniforms, pack: ObjectPack) {
  return glowMaterial(OneFactor, {
    vertexShader: GAME_GLOW_VERT,
    fragmentShader: GAME_GLOW_FRAG,
    uniforms: { ...fog, _GlowTex: { value: pack.texture('arrow_glow') } },
  });
}

export function createGameCircleGlowMaterial(fog: FogUniforms, pack: ObjectPack) {
  return glowMaterial(OneMinusSrcAlphaFactor, {
    defines: { GAME_CIRCLE_GLOW: '' },
    vertexShader: GAME_GLOW_VERT,
    fragmentShader: GAME_GLOW_FRAG,
    uniforms: { ...fog, _GlowTex: { value: pack.texture('circle_glow') } },
  });
}

export function createGameSpawnFlashMaterial(pack: ObjectPack) {
  return glowMaterial(OneFactor, {
    vertexShader: GAME_SPAWN_FLASH_VERT,
    fragmentShader: GAME_SPAWN_FLASH_FRAG,
    uniforms: { _StripeTex: { value: pack.texture('gradient_stripe') } },
  });
}

/** Same uniform names as createArcMaterial, plus the saber attraction. */
export function createGameArcMaterial(
  fog: FogUniforms,
  pack: ObjectPack,
  color: Rgb,
  settings: ArcMaterialSettings & { noodle: boolean; secondsPerBeat: number },
) {
  const linear = linearColor(color);
  return glowMaterial(OneFactor, {
    defines: { ARC_BASE_Y: NOTE_Y_OFFSET.toFixed(4) },
    vertexShader: GAME_ARC_VERT,
    fragmentShader: GAME_ARC_FRAG,
    uniforms: {
      ...fog,
      _ArcColor: { value: new Vector4(linear.r, linear.g, linear.b, 1) },
      _ArcNoise: { value: pack.texture('mist_noise') },
      _Attraction: { value: new Vector4(0, 0, -1000, 0) },
      _SecondsPerBeat: { value: settings.secondsPerBeat },
      _PlaybackBeat: { value: settings.headBeat - settings.hjdBeats },
      _StartBeat: { value: settings.headBeat },
      _EndBeat: { value: settings.tailBeat },
      _JumpBeats: { value: settings.hjdBeats },
      _TravelPerBeat: { value: settings.unitsPerBeat },
      _CurveLength: { value: settings.pathLength },
      _StartFadeDistance: { value: settings.headFadeLength },
      _EndFadeDistance: { value: settings.tailFadeLength },
      _NoiseSeed: { value: settings.random },
      _ClockSeconds: { value: 0 },
      _ArcDrop: { value: settings.disableGravity ? 0 : 0.6 },
      _LaneClamp: { value: settings.noodle ? 0 : 1 },
      _NoodleDissolve: { value: 1 },
    },
  });
}

export function createGameWallFrameMaterial(fog: FogUniforms, pack: ObjectPack) {
  return opaqueMaterial({
    defines: { WALL_FRAME: '' },
    vertexShader: GAME_WALL_VERT,
    fragmentShader: GAME_WALL_FRAG,
    uniforms: { ...fog, _CutoutNoise: { value: pack.texture('cutout_noise') } },
  });
}

/** ObstacleCoreHD: bends the copy of the scene. */
export function createGameWallCoreMaterial(fog: FogUniforms, pack: ObjectPack, sceneTexture: { value: Texture }) {
  return opaqueMaterial({
    defines: { WALL_CORE_GRAB: '' },
    vertexShader: GAME_WALL_VERT,
    fragmentShader: GAME_WALL_FRAG,
    uniforms: {
      ...fog,
      _CutoutNoise: { value: pack.texture('cutout_noise') },
      _WallSceneTexture: sceneTexture,
      _WallNoiseTexture: { value: pack.texture('displacement_noise') },
      _WallDisplacementStrength: { value: 0.25 },
      _WallTintToWhite: { value: 0.75 },
    },
    // Opaque, but drawn among the transparent objects, after the scene it covers
    transparent: true,
    blending: NoBlending,
  });
}

/** ObstacleCoreLW, without screen displacement: tinted fog that clears the bloom mask. */
export function createGameWallCoreLowMaterial(fog: FogUniforms, pack: ObjectPack) {
  return opaqueMaterial({
    vertexShader: GAME_WALL_VERT,
    fragmentShader: GAME_WALL_FRAG,
    uniforms: { ...fog, _CutoutNoise: { value: pack.texture('cutout_noise') } },
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendEquation: AddEquation,
    blendSrc: SrcAlphaFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: ZeroFactor,
  });
}

export function createGameSaberMaterial(
  fog: FogUniforms,
  pack: ObjectPack,
  part: 'edges' | 'blade' | 'handle',
  clock: { value: number },
) {
  return opaqueMaterial({
    defines: { [`SABER_${part.toUpperCase()}`]: '' },
    vertexShader: GAME_SABER_VERT,
    fragmentShader: GAME_SABER_FRAG,
    uniforms: {
      ...fog,
      _Color: { value: linearColor([1, 1, 1]) },
      _HandleColor: { value: linearColor([1, 1, 1]) },
      _SaberNoise: { value: part === 'blade' ? pack.texture('saber_noise') : null },
      _ClockSeconds: clock,
    },
  });
}

export function createGameTrailMaterial(pack: ObjectPack) {
  return glowMaterial(OneFactor, {
    vertexShader: GAME_TRAIL_VERT,
    fragmentShader: GAME_TRAIL_FRAG,
    uniforms: { _TrailTexture: { value: pack.trailTexture() } },
  });
}

export function createGameHeadsetMaterial(color: Rgb) {
  return opaqueMaterial({
    vertexShader: GAME_HEADSET_VERT,
    fragmentShader: GAME_HEADSET_FRAG,
    uniforms: { _Color: { value: linearColor(color) } },
  });
}
