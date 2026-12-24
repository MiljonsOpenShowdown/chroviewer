// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/pipelines/, changed for WebGL2/three.js
import {
  AddEquation,
  AlwaysDepth,
  AlwaysStencilFunc,
  CustomBlending,
  DecrementStencilOp,
  DecrementWrapStencilOp,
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
  SrcAlphaFactor,
  SrcAlphaSaturateFactor,
  SrcColorFactor,
  SubtractEquation,
  ZeroFactor,
  ZeroStencilOp,
  type BlendingDstFactor,
  type ShaderMaterialParameters,
} from 'three';

import { ENVIRONMENT_STENCIL_MASK } from '../materials/score-occluder-stencil';
import type { VivifyPass } from './pack';

// Each table is in the order of Unity's enum
const FACTORS = [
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
const EQUATIONS = [AddEquation, SubtractEquation, ReverseSubtractEquation, MinEquation, MaxEquation];
const DEPTH_FUNCS = [
  AlwaysDepth,
  NeverDepth,
  LessDepth,
  EqualDepth,
  LessEqualDepth,
  GreaterDepth,
  NotEqualDepth,
  GreaterEqualDepth,
];
const STENCIL_FUNCS = [
  AlwaysStencilFunc,
  NeverStencilFunc,
  LessStencilFunc,
  EqualStencilFunc,
  LessEqualStencilFunc,
  GreaterStencilFunc,
  NotEqualStencilFunc,
  GreaterEqualStencilFunc,
];
const STENCIL_OPS = [
  KeepStencilOp,
  ZeroStencilOp,
  ReplaceStencilOp,
  IncrementStencilOp,
  DecrementStencilOp,
  InvertStencilOp,
  IncrementWrapStencilOp,
  DecrementWrapStencilOp,
];

const CULL_OFF = 0;
export const CULL_FRONT = 1;

/** Unity draws the queues above this one back to front. */
export const LAST_OPAQUE_QUEUE = 2500;

export function vivifyRenderState(
  { blend, zwrite, ztest, cull, offset, stencil }: VivifyPass['state'],
  queue: number,
): ShaderMaterialParameters {
  const parameters: ShaderMaterialParameters = {
    transparent: queue > LAST_OPAQUE_QUEUE,
    blending: NoBlending,
    depthTest: true,
    depthWrite: zwrite,
    depthFunc: DEPTH_FUNCS[ztest] ?? AlwaysDepth,
    // VivifyScene culls the front itself: BackSide would also turn gl_FrontFacing around
    side: cull === CULL_OFF ? DoubleSide : FrontSide,
    forceSinglePass: true,
  };
  if (blend !== null) {
    const factor = (value: number) => FACTORS[value] ?? OneFactor;
    const equation = (value: number) => EQUATIONS[value] ?? AddEquation;
    parameters.blending = CustomBlending;
    parameters.blendSrc = factor(blend[0]);
    parameters.blendDst = factor(blend[1]) as BlendingDstFactor;
    parameters.blendSrcAlpha = factor(blend[2]);
    parameters.blendDstAlpha = factor(blend[3]) as BlendingDstFactor;
    parameters.blendEquation = equation(blend[4]);
    parameters.blendEquationAlpha = equation(blend[5]);
  }
  if (offset[0] !== 0 || offset[1] !== 0) {
    parameters.polygonOffset = true;
    parameters.polygonOffsetFactor = offset[0];
    parameters.polygonOffsetUnits = Math.trunc(offset[1]);
  }
  if (stencil !== null) {
    // three.js has one state for both faces
    const [compare, pass, fail, depthFail] = cull === CULL_FRONT ? stencil.back : stencil.front;
    parameters.stencilWrite = true;
    parameters.stencilRef = stencil.reference & 0xff;
    parameters.stencilFuncMask = stencil.read_mask & ENVIRONMENT_STENCIL_MASK;
    parameters.stencilWriteMask = stencil.write_mask & ENVIRONMENT_STENCIL_MASK;
    parameters.stencilFunc = STENCIL_FUNCS[compare] ?? AlwaysStencilFunc;
    parameters.stencilZPass = STENCIL_OPS[pass] ?? KeepStencilOp;
    parameters.stencilFail = STENCIL_OPS[fail] ?? KeepStencilOp;
    parameters.stencilZFail = STENCIL_OPS[depthFail] ?? KeepStencilOp;
  }
  return parameters;
}

/**
 * The reference draws the queues in these segments, and Vivify last in each: [first queue, end, renderOrder]. The orders
 * of the environment are queue (opaque) and queue - 3000 (transparent); the others are GAME_RENDER_ORDER's.
 */
const SEGMENTS = [
  [0, 2100, 2099.6],
  [2100, 2501, 2500.6],
  [2501, 2601, -399.9],
  [2601, 3003, 1000.6],
  [3003, 3004, 1001.1],
  [3004, 3006, 1005.1],
  [3006, 3008, 1007.1],
  [3008, 3502, 1011.1],
  [3502, 5001, 1021.1],
] as const;
const SEGMENT_WIDTH = 0.3;

const QUEUES = 5001;
/** Below the orders of the environment. */
const BEHIND = -1000;

/**
 * `distance` to the camera sorts the transparent queues, `index` keeps the order of what is left equal. A sorting layer
 * or order goes before the queue: behind or in front of all that has none.
 */
export function vivifyRenderOrder(
  queue: number,
  distance: number,
  index: number,
  [layer, sortingOrder]: readonly [layer: number, order: number] = [0, 0],
) {
  const value = Math.min(Math.max(queue, 0), 5000);
  const sorting = layer * 65536 + sortingOrder;
  if (sorting !== 0) {
    const near = value <= LAST_OPAQUE_QUEUE ? 0 : 0.9 * (1 - distance / (distance + 100));
    return sorting * QUEUES + (sorting < 0 ? BEHIND : 0) + value + near + index * 1e-6;
  }
  const [first, end, order] = SEGMENTS.find((segment) => value < segment[1]) ?? SEGMENTS[0];
  const step = SEGMENT_WIDTH / (end - first);
  const base = order + (value - first) * step;
  if (value <= LAST_OPAQUE_QUEUE) return base + index * 1e-9;
  return base + step * 0.9 * (1 - distance / (distance + 100)) + index * 1e-12;
}
