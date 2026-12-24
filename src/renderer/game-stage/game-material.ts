// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/material/{mod,render_state}.rs and env/materials.rs, changed for WebGL2/three.js
import {
  AddEquation,
  AlwaysDepth,
  AlwaysStencilFunc,
  BackSide,
  type BlendingEquation,
  type BlendingSrcFactor,
  CustomBlending,
  DecrementStencilOp,
  DecrementWrapStencilOp,
  type DepthModes,
  DoubleSide,
  DstAlphaFactor,
  DstColorFactor,
  EqualDepth,
  EqualStencilFunc,
  FrontSide,
  GreaterDepth,
  GreaterEqualDepth,
  GreaterEqualStencilFunc,
  GreaterStencilFunc,
  IncrementStencilOp,
  IncrementWrapStencilOp,
  InvertStencilOp,
  KeepStencilOp,
  LessDepth,
  LessEqualDepth,
  LessEqualStencilFunc,
  LessStencilFunc,
  MaxEquation,
  MinEquation,
  NeverDepth,
  NeverStencilFunc,
  NoBlending,
  NotEqualDepth,
  NotEqualStencilFunc,
  OneFactor,
  OneMinusDstAlphaFactor,
  OneMinusDstColorFactor,
  OneMinusSrcAlphaFactor,
  OneMinusSrcColorFactor,
  ReplaceStencilOp,
  ReverseSubtractEquation,
  ShaderMaterial,
  SrcAlphaFactor,
  SrcAlphaSaturateFactor,
  SrcColorFactor,
  type StencilFunc,
  type StencilOp,
  SubtractEquation,
  ZeroFactor,
  ZeroStencilOp,
} from 'three';

import type { MaterialFamily } from '../environment/types';
import { ENVIRONMENT_STENCIL_MASK } from '../materials/score-occluder-stencil';
import { buildCustomParticles } from './custom-particles-material';
import {
  buildClouds,
  buildCloudsOpaque,
  buildLightning,
  buildRain,
  buildSpectrogram,
  buildUnlitSpectrogram,
  buildWaterLit,
} from './effect-materials';
import { buildFakeGlow, buildNeon, buildSprite3, type GameLightMaterialData } from './light-materials';
import type {
  GamePassState,
  GameShaderBuild,
  GameStageMaterialContext,
  GameStageResources,
  GameStencil,
} from './material-entry';
import { buildSimpleLit } from './simple-lit-material';
import { buildDepthOnly, buildGlowing, buildMirror } from './surface-materials';

type StageBuilder = (
  data: GameLightMaterialData,
  context: GameStageMaterialContext,
  stage: GameStageResources,
) => GameShaderBuild;

const SHADERS: Partial<Record<string, { family: MaterialFamily; build: StageBuilder }>> = {
  'Custom/SimpleLit': { family: 'lit', build: buildSimpleLit },
  'Custom/CustomParticles': { family: 'customParticles', build: buildCustomParticles },
  'Custom/ParametricBoxFakeGlow': { family: 'fakeGlow', build: buildFakeGlow },
  'Custom/Mirror': { family: 'mirror', build: buildMirror },
  'Custom/SetDepthOnly': { family: 'depthOnly', build: buildDepthOnly },
  'Custom/SimpleStencil': { family: 'stencil', build: buildDepthOnly },
  'Custom/TransparentNeonLight': { family: 'lightTubeTransparent', build: buildNeon },
  'Custom/OpaqueNeonLight': { family: 'lightTubeOpaque', build: buildNeon },
  'Custom/Parametric3SliceSprite': { family: 'lit', build: buildSprite3 },
  'Custom/Spectrogram': { family: 'lit', build: buildSpectrogram },
  'Custom/WaterLit': { family: 'lit', build: buildWaterLit },
  'Custom/CloudsLitTransparent': { family: 'lit', build: buildClouds },
  'Custom/Rain': { family: 'lit', build: buildRain },
  'Custom/Glowing': { family: 'lit', build: buildGlowing },
  'Custom/SimpleLightning': { family: 'lit', build: buildLightning },
  'Custom/CloudsOpaque': { family: 'lit', build: buildCloudsOpaque },
  'Custom/UnlitSpectrogram': { family: 'lit', build: buildUnlitSpectrogram },
};

// Indexed by UnityEngine.Rendering.BlendMode
const BLEND_FACTORS: readonly BlendingSrcFactor[] = [
  ZeroFactor,
  OneFactor,
  DstColorFactor,
  SrcColorFactor,
  OneMinusDstColorFactor,
  SrcAlphaFactor,
  OneMinusSrcColorFactor,
  DstAlphaFactor,
  OneMinusDstAlphaFactor,
  SrcAlphaSaturateFactor,
  OneMinusSrcAlphaFactor,
];
// BlendOp
const BLEND_OPS: readonly BlendingEquation[] = [
  AddEquation,
  SubtractEquation,
  ReverseSubtractEquation,
  MinEquation,
  MaxEquation,
];
// CompareFunction, 0 = disabled
const DEPTH_FUNCS: readonly DepthModes[] = [
  AlwaysDepth,
  NeverDepth,
  LessDepth,
  EqualDepth,
  LessEqualDepth,
  GreaterDepth,
  NotEqualDepth,
  GreaterEqualDepth,
  AlwaysDepth,
];
const STENCIL_FUNCS: readonly StencilFunc[] = [
  AlwaysStencilFunc,
  NeverStencilFunc,
  LessStencilFunc,
  EqualStencilFunc,
  LessEqualStencilFunc,
  GreaterStencilFunc,
  NotEqualStencilFunc,
  GreaterEqualStencilFunc,
  AlwaysStencilFunc,
];
// StencilOp
const STENCIL_OPS: readonly StencilOp[] = [
  KeepStencilOp,
  ZeroStencilOp,
  ReplaceStencilOp,
  IncrementStencilOp,
  DecrementStencilOp,
  InvertStencilOp,
  IncrementWrapStencilOp,
  DecrementWrapStencilOp,
];

/** A blend that ignores the destination is folded into the alpha of a shader that supports it (BLEND_FOLD_*). */
function resolveBlend(state: GamePassState, foldable: boolean) {
  if (state.blend === undefined) return {};
  const [src, dst, srcA, dstA, op] = state.blend;
  if (src === 1 && dst === 0 && srcA === 1 && dstA === 0 && op === 0) return {};
  if (foldable && src === 1 && dst === 0 && dstA === 0 && op === 0) {
    if (srcA === 0) return { fold: 'BLEND_FOLD_A0' };
    if (srcA === 5) return { fold: 'BLEND_FOLD_A2' };
  }
  const blendSrc = BLEND_FACTORS[src];
  const blendDst = BLEND_FACTORS[dst];
  const blendSrcAlpha = BLEND_FACTORS[srcA];
  const blendDstAlpha = BLEND_FACTORS[dstA];
  if (
    blendSrc === undefined ||
    blendDst === undefined ||
    blendSrcAlpha === undefined ||
    blendDstAlpha === undefined ||
    blendDst === SrcAlphaSaturateFactor ||
    blendDstAlpha === SrcAlphaSaturateFactor
  ) {
    return {};
  }
  return { blend: { blendSrc, blendDst, blendSrcAlpha, blendDstAlpha, blendEquation: BLEND_OPS[op] ?? AddEquation } };
}

function applyStencil(material: ShaderMaterial, stencil: GameStencil) {
  const { comp, pass, fail, zFail } = stencil;
  if ((comp === 0 || comp === 8) && pass === 0 && fail === 0 && zFail === 0) return;
  material.stencilWrite = true;
  material.stencilRef = stencil.ref;
  material.stencilFuncMask = stencil.readMask & ENVIRONMENT_STENCIL_MASK;
  material.stencilWriteMask = stencil.writeMask & ENVIRONMENT_STENCIL_MASK;
  material.stencilFunc = STENCIL_FUNCS[comp] ?? AlwaysStencilFunc;
  material.stencilZPass = STENCIL_OPS[pass] ?? KeepStencilOp;
  material.stencilFail = STENCIL_OPS[fail] ?? KeepStencilOp;
  material.stencilZFail = STENCIL_OPS[zFail] ?? KeepStencilOp;
}

/** The shaders with a ShadowCaster pass, which the camera depth texture of Vivify draws. */
const DEPTH_CASTERS = ['Custom/SimpleLit', 'Custom/Spectrogram', 'Custom/Mirror'];

/** The vertex shader leaves the bounds of the mesh. */
const MOVING_DEFINES = ['SL_DISPLACEMENT', 'SL_TEX3D_LOOKUP', 'CP_DISPLACEMENT', 'CP_CURVE_Z', 'CP_BILLBOARD'];

/** Null for a shader that is not drawn. */
export function createGameStageMaterial(
  data: GameLightMaterialData,
  context: GameStageMaterialContext,
): { material: ShaderMaterial; family: MaterialFamily; renderOrder: number } | null {
  const { entry } = data;
  const stage = context.gameStage;
  const shader = entry.shader === undefined ? undefined : SHADERS[entry.shader];
  if (shader === undefined || stage === undefined) return null;
  const { vertexShader, fragmentShader, defines, uniforms, state } = shader.build(data, context, stage);
  const { fold, blend } = resolveBlend(state, fragmentShader.includes('BLEND_FOLD_A0'));
  const queue = entry.renderQueue ?? 2000;
  const transparent = queue >= 2500;
  const material = new ShaderMaterial({
    vertexShader,
    fragmentShader,
    defines: fold === undefined ? defines : { ...defines, [fold]: '1' },
    uniforms: { ...uniforms, _ColorMultiplier: { value: 1 } },
    transparent,
    depthFunc: DEPTH_FUNCS[state.depthTest] ?? AlwaysDepth,
    depthWrite: state.depthWrite,
    colorWrite: state.colorWrite,
    side: state.cull === 0 ? DoubleSide : state.cull === 1 ? BackSide : FrontSide,
    toneMapped: false,
    ...(blend === undefined ? { blending: NoBlending } : { blending: CustomBlending, ...blend }),
  });
  if (entry.stencil) applyStencil(material, entry.stencil);
  material.userData.gameStage = true;
  material.userData.castsDepth = queue <= 2500 && DEPTH_CASTERS.includes(entry.shader ?? '');
  material.userData.movesVertices =
    '_TargetPoint' in uniforms || MOVING_DEFINES.some((name) => defines[name] !== undefined && defines[name] !== '0');
  // Inside a queue the blended draws come last. Below 2500 they stay in the opaque list, among the other queues
  const renderOrder = transparent ? queue - 3000 : queue + (blend === undefined ? 0 : 0.5);
  return { material, family: shader.family, renderOrder };
}
