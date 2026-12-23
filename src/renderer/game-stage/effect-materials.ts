// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/material/{families,pass_states,render_state}.rs, changed for WebGL2/three.js
import { Vector4, type IUniform, type Texture } from 'three';

import type { EnvironmentMaterialContext } from '../environment/materials/material-context';
import {
  CLOUDS_FRAG,
  CLOUDS_OPAQUE_FRAG,
  CLOUDS_OPAQUE_VERT,
  CLOUDS_VERT,
  LIGHTNING_FRAG,
  LIGHTNING_VERT,
  RAIN_FRAG,
  RAIN_VERT,
  SPECTROGRAM_FRAG,
  SPECTROGRAM_VERT,
  UNLIT_SPECTROGRAM_FRAG,
  UNLIT_SPECTROGRAM_VERT,
  WATER_LIT_FRAG,
  WATER_LIT_VERT,
} from './effect-shaders';
import {
  hasKeyword,
  lightColorUniforms,
  param,
  param4,
  textureSt,
  type GameMaterialData,
  type GameMaterialEntry,
  type GamePassState,
  type GameShaderBuilder,
  type GameStageMaterialContext,
  type GameStageResources,
  type Vec4,
} from './material-entry';

/** A fixed Unity enum number, or a material param with its default. */
type StateValue = number | [name: string, fallback: number];

interface PassStateSource {
  src: StateValue;
  dst: StateValue;
  /** Without the alpha factors the color ones are repeated. */
  srcAlpha?: StateValue;
  dstAlpha?: StateValue;
  op?: StateValue;
  depthWrite: StateValue;
  depthTest: StateValue;
  cull: StateValue;
}

const LESS_EQUAL = 4;
const MAX_BLEND_FACTOR = 10;

export function passState(entry: GameMaterialEntry, source: PassStateSource): GamePassState {
  const value = (state: StateValue) => {
    if (typeof state === 'number') return state;
    const authored = entry.params?.[state[0]];
    return typeof authored === 'number' ? Math.round(authored) : state[1];
  };
  const src = value(source.src);
  const dst = value(source.dst);
  const srcAlpha = source.srcAlpha === undefined ? src : value(source.srcAlpha);
  const dstAlpha = source.dstAlpha === undefined ? dst : value(source.dstAlpha);
  const authoredOp = value(source.op ?? 0);
  const op = authoredOp >= 1 && authoredOp <= 4 ? authoredOp : 0;
  const replaces = src === 1 && dst === 0 && srcAlpha === 1 && dstAlpha === 0 && op === 0;
  const known = [src, dst, srcAlpha, dstAlpha].every((factor) => factor >= 0 && factor <= MAX_BLEND_FACTOR);
  return {
    ...(replaces || !known ? {} : { blend: [src, dst, srcAlpha, dstAlpha, op] }),
    colorWrite: true,
    depthWrite: value(source.depthWrite) !== 0,
    depthTest: value(source.depthTest),
    cull: value(source.cull),
  };
}

export function paramsUniform(vectors: readonly Vec4[]): IUniform<Vector4[]> {
  return { value: vectors.map((vector) => new Vector4(...vector)) };
}

export function hasStageTexture(data: GameMaterialData, slot: string) {
  return data.textures[slot] !== undefined;
}

export function stageTextureUniforms(
  data: GameMaterialData,
  stage: GameStageResources,
  slots: readonly string[],
): Record<string, IUniform<Texture>> {
  return Object.fromEntries(
    slots.map((slot) => {
      const index = data.textures[slot];
      return [slot, { value: (index === undefined ? undefined : stage.textures[index]) ?? stage.white }];
    }),
  );
}

export function stageTimeUniform(context: EnvironmentMaterialContext) {
  return { _StageTime: context.songTime ?? { value: 0 } };
}

/** Defines without a value for the ones that are on. */
export function flagDefines(flags: Record<string, boolean>) {
  return Object.fromEntries(Object.entries(flags).flatMap(([name, on]) => (on ? [[name, '']] : [])));
}

const flag01 = (on: boolean) => (on ? 1 : 0);

function directionalLightUniforms(context: EnvironmentMaterialContext) {
  const { directions, colors, positions, radii } = context.directionalLights;
  return {
    _DirectionalLightDirections: directions,
    _DirectionalLightColors: colors,
    _DirectionalLightPositions: positions,
    _DirectionalLightRadii: radii,
  };
}

export const buildSpectrogram: GameShaderBuilder = ({ entry }, context, stage) => ({
  vertexShader: SPECTROGRAM_VERT,
  fragmentShader: SPECTROGRAM_FRAG,
  defines: flagDefines({
    SPEC_DIFFUSE: hasKeyword(entry, 'DIFFUSE'),
    SPEC_SPECULAR: hasKeyword(entry, 'SPECULAR'),
    SPEC_LIGHT_FALLOFF: hasKeyword(entry, 'LIGHT_FALLOFF'),
  }),
  uniforms: {
    ...context.fog,
    ...directionalLightUniforms(context),
    _SpectrogramData: stage.spectrum,
    _Params: paramsUniform([
      param4(entry, '_Color', [1, 1, 1, 1]),
      param4(entry, '_PeakOffset', [0, 10, 0, 0]),
      [
        param(entry, '_Metallic', 0),
        param(entry, '_Smoothness', 0),
        param(entry, '_SpecularIntensity', 1),
        param(entry, '_FogScale', 1),
      ],
      [param(entry, '_FogStartOffset', 0), 0, 0, 0],
    ]),
  },
  state: passState(entry, {
    src: 1,
    dst: 0,
    depthWrite: ['_ZWrite', 1],
    depthTest: LESS_EQUAL,
    cull: 2,
  }),
});

export const buildUnlitSpectrogram: GameShaderBuilder = ({ entry }, context, stage) => ({
  vertexShader: UNLIT_SPECTROGRAM_VERT,
  fragmentShader: UNLIT_SPECTROGRAM_FRAG,
  defines: {},
  uniforms: {
    ...context.fog,
    _SpectrogramData: stage.spectrum,
    _Params: paramsUniform([
      param4(entry, '_Color', [1, 1, 1, 1]),
      [param(entry, '_SpectrogramScale', 0.5), param(entry, '_FogStartOffset', 0), param(entry, '_FogScale', 1), 0],
    ]),
  },
  state: passState(entry, {
    src: ['_BlendSrcFactor', 1],
    dst: ['_BlendDstFactor', 10],
    srcAlpha: ['_BlendSrcFactorA', 0],
    dstAlpha: ['_BlendDstFactorA', 10],
    depthWrite: 0,
    depthTest: LESS_EQUAL,
    cull: 0,
  }),
});

/** A blend that ignores the destination: blending off and the stored alpha made in the shader. */
function foldBlend(state: GamePassState): [Record<string, string>, GamePassState] {
  const [src, dst, srcAlpha, dstAlpha, op] = state.blend ?? [];
  const foldable = src === 1 && dst === 0 && dstAlpha === 0 && op === 0 && (srcAlpha === 0 || srcAlpha === 5);
  if (!foldable) return [{}, state];
  return [flagDefines({ [srcAlpha === 0 ? 'BLEND_FOLD_A0' : 'BLEND_FOLD_A2']: true }), { ...state, blend: undefined }];
}

export const buildWaterLit: GameShaderBuilder = (data, context, stage) => {
  const { entry } = data;
  const on = (keyword: string) => hasKeyword(entry, keyword);
  const { gameStage }: GameStageMaterialContext = context;
  const probe = context.bakedReflectionProbe;
  const lightmapColors = gameStage?.lightmapColors;
  const normalMap = on('NORMAL_MAP') && hasStageTexture(data, '_NormalTexture');
  // Without a probe or lightmap the game samples black
  const usesProbe = on('REFLECTION_PROBE') && probe !== undefined;
  const usesLightmap = on('LIGHTMAP') && lightmapColors !== undefined;
  const probeBox = usesProbe && on('REFLECTION_PROBE_BOX_PROJECTION');
  const st = textureSt(entry, '_NormalTexture');
  const scroll = param4(entry, '_NormalTexScrolling', [0, 0, 0, 0]);
  const detailScroll = param4(entry, '_DetailNormalTexScrolling', [0, 0, 0, 0]);
  const sizeOffset = param4(entry, '_ReflectionProbeBoxProjectionSizeOffset', [0, 0, 0, 0]);
  const positionOffset = param4(entry, '_ReflectionProbeBoxProjectionPositionOffset', [0, 0, 0, 0]);
  const color = param4(entry, '_Color', [1, 1, 1, 1]);
  const [foldDefines, state] = foldBlend(
    passState(entry, {
      src: ['_BlendSrcFactor', 1],
      dst: ['_BlendDstFactor', 0],
      srcAlpha: ['_BlendSrcFactorA', 0],
      dstAlpha: ['_BlendDstFactorA', 0],
      depthWrite: ['_ZWrite', 1],
      depthTest: LESS_EQUAL,
      cull: ['_Cull', 2],
    }),
  );
  return {
    vertexShader: WATER_LIT_VERT,
    fragmentShader: WATER_LIT_FRAG,
    defines: {
      ...foldDefines,
      ...flagDefines({
        WL_NORMAL_MAP: normalMap,
        WL_DETAIL_NORMAL_MAP: normalMap && on('DETAIL_NORMAL_MAP'),
        WL_PROBE: usesProbe,
        WL_PROBE_BOX: probeBox,
        WL_PROBE_BOX_OFFSET: probeBox && on('REFLECTION_PROBE_BOX_PROJECTION_OFFSET'),
        WL_FOG: on('FOG'),
        WL_HEIGHT_FOG: on('FOG') && on('HEIGHT_FOG'),
        WL_DITHER: on('NOISE_DITHERING'),
        WL_Z_FADE: on('Z_FADE'),
        WL_LIGHTMAP: usesLightmap,
      }),
    },
    uniforms: {
      ...context.fog,
      ...stageTimeUniform(context),
      ...lightColorUniforms('_Color', color),
      ...(normalMap ? stageTextureUniforms(data, stage, ['_NormalTexture']) : {}),
      ...(usesProbe
        ? {
            _ReflectionProbe: { value: probe.textures[0] },
            _ReflectionProbe2: { value: probe.textures[1] },
            _ReflectionProbePosition: { value: probe.position },
            _ReflectionProbeBoxMin: { value: probe.boxMin },
            _ReflectionProbeBoxMax: { value: probe.boxMax },
            _LightProbeLightBakeId: { value: probe.lightColors },
          }
        : {}),
      ...(usesLightmap
        ? {
            _LightMap1: { value: stage.lightmaps[0] },
            _LightMap2: { value: stage.lightmaps[1] },
            _LightmapLightBakeId: { value: lightmapColors },
            _LightmapST: { value: new Vector4(1, 1, 0, 0) },
          }
        : {}),
      _Params: paramsUniform([
        color,
        [
          param(entry, '_Metallic', 0),
          param(entry, '_Smoothness', 0.5),
          param(entry, '_ReflectionProbeIntensity', 1),
          param(entry, '_FallingFogStartOffset', 0),
        ],
        [st[0], st[1], scroll[0], scroll[1]],
        [
          param(entry, '_NormalScale', 1),
          param(entry, '_NormalScaleVertical', 1),
          param(entry, '_DetailNormalTextureScale', 1),
          param(entry, '_DetailNormalIntensity', 0),
        ],
        [detailScroll[0], detailScroll[1], param(entry, '_ZFadePosition', 0), param(entry, '_ZFadeScale', 1)],
        [sizeOffset[0], sizeOffset[1], sizeOffset[2], 0],
        [positionOffset[0], positionOffset[1], positionOffset[2], 0],
        [
          param(entry, '_FogScale', 1),
          param(entry, '_FogStartOffset', 0),
          param(entry, '_FogHeightScale', 1),
          param(entry, '_FogHeightOffset', 0),
        ],
      ]),
    },
    state,
  };
};

export const buildClouds: GameShaderBuilder = (data, context, stage) => {
  const { entry } = data;
  const speeds = param4(entry, '_RotateLayerSpeeds', [0, 0, 0, 0]);
  const distortSpeed = param4(entry, '_DistortTexSpeed', [0, 0, 0, 0]);
  return {
    vertexShader: CLOUDS_VERT,
    fragmentShader: CLOUDS_FRAG,
    defines: {},
    uniforms: {
      ...context.fog,
      ...stageTimeUniform(context),
      ...directionalLightUniforms(context),
      ...stageTextureUniforms(data, stage, ['_DiffuseTexture', '_DistortTex']),
      _Params: paramsUniform([
        param4(entry, '_Color', [1, 1, 1, 1]),
        [speeds[0], speeds[1], speeds[2], param(entry, '_BackLightingBoost', 1)],
        [
          param(entry, '_VertexWaveFrequency', 4),
          param(entry, '_VertexWaveAmplitude', 0.03),
          param(entry, '_FadeBottomMin', 0),
          param(entry, '_FadeBottomMax', 1),
        ],
        [
          param(entry, '_RunwayFadeOffset', 0),
          param(entry, '_RunwayFadeScale', 1),
          param(entry, '_DistortAmount', 0),
          0,
        ],
        [distortSpeed[0], distortSpeed[1], 0, 0],
        textureSt(entry, '_DiffuseTexture'),
        textureSt(entry, '_DistortTex'),
      ]),
    },
    state: passState(entry, {
      src: ['_BlendSrcFactor', 5],
      dst: ['_BlendDstFactor', 10],
      srcAlpha: ['_BlendSrcFactorA', 0],
      dstAlpha: ['_BlendDstFactorA', 1],
      depthWrite: ['_ZWrite', 0],
      depthTest: LESS_EQUAL,
      cull: ['_Cull', 0],
    }),
  };
};

export const buildCloudsOpaque: GameShaderBuilder = (data, context, stage) => {
  const { entry } = data;
  const scroll = param4(entry, '_WorldNoiseScrolling', [0, 0, 0, 0]);
  const worldNoise = hasKeyword(entry, 'ENABLE_WORLD_NOISE');
  return {
    vertexShader: CLOUDS_OPAQUE_VERT,
    fragmentShader: CLOUDS_OPAQUE_FRAG,
    defines: flagDefines({
      CO_DIFFUSE: hasKeyword(entry, 'DIFFUSE'),
      CO_FOG: hasKeyword(entry, 'ENABLE_FOG'),
      CO_DITHER: hasKeyword(entry, 'ENABLE_NOISE_DITHERING'),
      CO_WORLD_NOISE: worldNoise,
    }),
    uniforms: {
      ...context.fog,
      ...stageTimeUniform(context),
      ...directionalLightUniforms(context),
      ...stageTextureUniforms(data, stage, ['_MainTex']),
      ...(worldNoise ? stageTextureUniforms(data, stage, ['_NoiseTex']) : {}),
      _Params: paramsUniform([
        textureSt(entry, '_MainTex'),
        textureSt(entry, '_NoiseTex'),
        [scroll[0], scroll[1], param(entry, '_Speed', 1), param(entry, '_HeightFogOffset', 0)],
        [
          param(entry, '_WorldNoiseIntensityOffset', 0),
          param(entry, '_WorldNoiseIntensityScale', 1),
          param(entry, '_FogScale', 1),
          param(entry, '_FogStartOffset', 0),
        ],
      ]),
    },
    state: passState(entry, { src: 1, dst: 0, depthWrite: 1, depthTest: LESS_EQUAL, cull: ['_Cull', 0] }),
  };
};

export const buildRain: GameShaderBuilder = (data, context, stage) => {
  const { entry } = data;
  const panning = param4(entry, '_UvPanning', [0, 0, 0, 0]);
  const color = param4(entry, '_Color', [1, 1, 1, 1]);
  return {
    vertexShader: RAIN_VERT,
    fragmentShader: RAIN_FRAG,
    defines: {},
    uniforms: {
      ...context.fog,
      ...stageTimeUniform(context),
      ...lightColorUniforms('_Color', color),
      ...stageTextureUniforms(data, stage, ['_MainTex']),
      _Params: paramsUniform([
        color,
        [
          param(entry, '_Intensity', 1),
          param(entry, '_AlphaMultiplier', 1),
          param(entry, '_AlphaFromFog', 0.5),
          param(entry, '_Speed', 1),
        ],
        [
          param(entry, '_Height', 10),
          param(entry, '_TopEnd', 1),
          param(entry, '_TopFadeScale', 1),
          param(entry, '_BottomEnd', 1),
        ],
        [param(entry, '_BottomFadeScale', 1), panning[0], panning[1], 0],
        textureSt(entry, '_MainTex'),
      ]),
    },
    state: passState(entry, {
      src: ['_BlendSrcFactor', 1],
      dst: ['_BlendDstFactor', 1],
      srcAlpha: ['_BlendSrcFactorA', 0],
      dstAlpha: ['_BlendDstFactorA', 1],
      op: ['_BlendOp', 0],
      depthWrite: 0,
      depthTest: ['_ZTest', LESS_EQUAL],
      cull: ['_CullMode', 0],
    }),
  };
};

export const buildLightning: GameShaderBuilder = (data, context, stage) => {
  const { entry } = data;
  // Not a declared property of the shader: used as serialized
  const color = param4({ ...entry, linearParams: [] }, '_Color', [1, 1, 1, 1]);
  return {
    vertexShader: LIGHTNING_VERT,
    fragmentShader: LIGHTNING_FRAG,
    defines: {},
    uniforms: {
      ...context.fog,
      ...stageTimeUniform(context),
      ...lightColorUniforms('_Color', color),
      ...stageTextureUniforms(data, stage, ['_MainTex', '_NoiseTex', '_TimingTex']),
      _TimeOffset: { value: param(entry, '_TimeOffset', 0.1) },
      _TargetPoint: { value: new Vector4(0, 0, 0, 1) },
      _Params: paramsUniform([
        color,
        [
          param(entry, '_NoiseSmallScale', 1),
          param(entry, '_SmallScaleNoiseStrength', 2),
          param(entry, '_SmallScaleNoiseScrollingSpeed', 5),
          param(entry, '_NoiseBigScale', 0.1),
        ],
        [
          param(entry, '_BigScaleNoiseStrength', 5),
          param(entry, '_BigScaleNoiseScrollingSpeed', 1),
          param(entry, '_Extrude', 1),
          param(entry, '_EdgeFadeStrength', 5),
        ],
        [
          param(entry, '_XNoiseOffsetStrength', 0.5),
          param(entry, '_ColorBoost', 1),
          param(entry, '_WhiteBoost', 0.2),
          flag01(hasKeyword(entry, 'ENABLE_TIME_OFFSET')),
        ],
        [param(entry, '_TimeOffset', 0.1), 0, 0, 0],
      ]),
    },
    state: passState(entry, {
      src: ['_BlendSrcFactor', 0],
      dst: ['_BlendDstFactor', 0],
      srcAlpha: ['_BlendSrcFactorA', 0],
      dstAlpha: ['_BlendDstFactorA', 10],
      op: ['_BlendOp', 0],
      depthWrite: 0,
      depthTest: ['_ZTest', LESS_EQUAL],
      cull: ['_CullMode', 0],
    }),
  };
};
