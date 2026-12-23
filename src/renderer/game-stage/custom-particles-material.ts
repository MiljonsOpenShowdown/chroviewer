// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/material/custom_particles.rs, changed for WebGL2/three.js
import { type ShaderMaterial, type Texture, Vector4 } from 'three';

import { COLORS_ARRAY_SIZE, CUSTOM_PARTICLES_FRAG, CUSTOM_PARTICLES_VERT } from './custom-particles-shader';
import {
  flagDefines,
  hasStageTexture,
  paramsUniform,
  passState,
  stageTextureUniforms,
  stageTimeUniform,
} from './effect-materials';
import {
  dissolveSpace,
  flag,
  hasKeyword,
  lightColorUniforms,
  param,
  param4,
  textureSt,
  type GameMaterialEntry,
  type GameShaderBuilder,
  type Vec4,
} from './material-entry';

const NO_VECTOR: Vec4 = [0, 0, 0, 0];
/** The place of m_a in _Params. */
const PARAMS_A = 6;

/** Unity's enum floats with 0 to last as their valid values. */
function choice(value: number, last: number) {
  let result = 0;
  while (result < last && value > result + 0.5) result++;
  return result;
}

function customParticlesParams(entry: GameMaterialEntry, wantsTexture: boolean, mainTexture: boolean): Vec4[] {
  const number = (name: string, fallback: number) => param(entry, name, fallback);
  const vector = (name: string, fallback = NO_VECTOR) => param4(entry, name, fallback);
  const on = (name: string, fallback = 0) => (number(name, fallback) > 0.5 ? 1 : 0);
  const keyword = (name: string) => (hasKeyword(entry, name) ? 1 : 0);
  const panning = vector('_UvPanning');
  const maskPanning = vector('_MaskPanning');
  const mask2Panning = vector('_Mask2Panning');
  const displacementPanning = vector('_DisplacementPanning');
  const distortionPanning = vector('_DistortionPanning');
  const distortionAxes = vector('_DistortionAxes', [1, 1, 1, 1]);
  const secondaryPanning = vector('_SecondaryColorPanning');
  const padding = vector('_CustomPadding');
  const dissolveAxis = vector('_DissolveAxisVector', [0, 1, 0, 0]);
  const resolution = vector('_PixelateResolution', [64, 64, 0, 0]);
  const whiteBoost = keyword('_WHITEBOOSTTYPE_MAINEFFECT') + keyword('_WHITEBOOSTTYPE_ALWAYS') > 0;
  return [
    vector('_Color', [1, 1, 1, 1]),
    textureSt(entry, '_MainTex'),
    textureSt(entry, '_MaskTex'),
    textureSt(entry, '_Mask2Tex'),
    [panning[0], panning[1], maskPanning[0], maskPanning[1]],
    [mask2Panning[0], mask2Panning[1], number('_TimeOffset', 0), number('_Custom_Time', 0)],
    [
      number('_Intensity', 1),
      // _UseMainTex without a texture: assigned at runtime (burn marks, video), empty until then
      wantsTexture && !mainTexture ? 0 : number('_AlphaMultiplier', 1),
      on('_SquareAlpha', 1),
      wantsTexture && mainTexture ? 1 : 0,
    ],
    [on('_EnableTextureColor'), number('_AlphaChannel', 0), on('_EnableVertexColor'), number('_VertexChannels', 0)],
    [keyword('VERTEX_SQUARE_ALPHA'), on('_RedIsVertexAlpha'), number('_Billboard', 0), number('_BillboardScale', 1)],
    [number('_FogType', 0), number('_FogScale', 1), number('_FogStartOffset', 0), flag(entry, '_EnableHeightFog')],
    [
      number('_FogHeightScale', 1),
      number('_FogHeightOffset', 0),
      keyword('_WHITEBOOSTTYPE_ALWAYS'),
      number('_QuestWhiteboostMultiplier', 1),
    ],
    [
      hasKeyword(entry, 'REMAP_WHITEBOOST_START') ? number('_WhiteboostRemapStart', 0) : 0,
      whiteBoost ? number('_BloomMultiplier', 1) : 1,
      keyword('NOISE_DITHERING'),
      hasKeyword(entry, '_CUTOUTTYPE_ALPHA_CLIP') ? number('_CutoutThreshold', number('_Cutout', 0.5)) : -1,
    ],
    [on('_EnableMask'), on('_MaskRedIsAlpha'), number('_MaskBlend', 0), number('_MaskStrength', 1)],
    [on('_EnableMask2'), on('_Mask2RedIsAlpha'), number('_Mask2Blend', 0), number('_Mask2Strength', 1)],
    [
      on('_UseColor_Gradient'),
      number('_GradientPosition', 0.5),
      number('_GradientPanningSpeed', 0),
      on('_GradientUseAlpha'),
    ],
    [
      flag(entry, '_EnableViewAlignDisappear'),
      number('_ViewAlignFactor', 1.5),
      number('_ViewAlignOffset', 0),
      flag(entry, '_SquareAngleForViewAlignDisappear'),
    ],
    [number('_SpectrogramBaseValue', 0.2), number('_SpectrogramRange', 0.2), 0, 0],
    textureSt(entry, '_DisplacementTex'),
    [
      displacementPanning[0],
      displacementPanning[1],
      number('_DisplacementPanningSpeed', 1),
      number('_DisplacementStrength', 0.1),
    ],
    vector('_DisplacementAxes', [1, 1, 1, 0]),
    [
      Math.max(number('_FlipbookColumns', 1), 1),
      Math.max(number('_FlipbookRows', 1), 1),
      number('_FlipbookNonloopableFrames', 0),
      number('_FlipbookSpeed', 1),
    ],
    [number('_StartTime', 0), 0, 0, 0],
    textureSt(entry, '_DistortionTex'),
    [distortionPanning[0], distortionPanning[1], number('_DistortionStrength', 0), 0],
    [distortionAxes[0], distortionAxes[1], 0, 0],
    textureSt(entry, '_SecondaryColorTex'),
    vector('_SecondaryColor', [1, 1, 1, 1]),
    [secondaryPanning[0], secondaryPanning[1], 0, 0],
    [padding[0], padding[1], hasKeyword(entry, 'MIPMAP_BIAS') ? number('_MipmapBias', 0) : 0, 0],
    [dissolveAxis[0], dissolveAxis[1], dissolveAxis[2], number('_DissolveOffset', 0)],
    [number('_DissolveGradientWidth', 1), number('_InvertDissolve', 0), dissolveSpace(entry), 0],
    [
      number('_FlipbookColumns', 1) * resolution[0],
      number('_FlipbookRows', 1) * resolution[1],
      number('_MeshPackingId', 0),
      0,
    ],
  ];
}

/** Fills the _MainTex slot that the game fills at runtime, or empties it again. */
export function setRuntimeMainTexture(material: ShaderMaterial, entry: GameMaterialEntry, texture: Texture | null) {
  const params: Vector4 | undefined = material.uniforms._Params?.value[PARAMS_A];
  if (params !== undefined) {
    params.y = texture === null ? 0 : param(entry, '_AlphaMultiplier', 1);
    params.w = texture === null ? 0 : 1;
  }
  if (texture === null) {
    delete material.defines.CP_MAIN_TEXTURE;
    delete material.uniforms._MainTex;
  } else {
    material.defines.CP_MAIN_TEXTURE = '';
    material.uniforms._MainTex = { value: texture };
  }
  material.needsUpdate = true;
}

/**
 * Custom/CustomParticles. For a particle system the caller adds the define CP_PARTICLE, the uniform _ParticleParams and
 * the instanced attributes (see the shader). With soft particles it sets _SoftFactor from the material once the scene
 * depth is captured; 0 draws without the fade.
 */
export const buildCustomParticles: GameShaderBuilder = (data, context, stage) => {
  const { entry } = data;
  const on = (keyword: string) => hasKeyword(entry, keyword);
  const enabled = (name: string) => param(entry, name, 0) > 0.5;
  const has = (slot: string) => hasStageTexture(data, slot);
  const wantsTexture = param(entry, '_UseMainTex', 1) > 0.5;
  const mainTexture = wantsTexture && has('_MainTex');
  const mask = enabled('_EnableMask') && has('_MaskTex');
  const mask2 = enabled('_EnableMask2') && has('_Mask2Tex');
  const gradient = enabled('_UseColor_Gradient') && has('_ColorGradient');
  const displacement = on('VERTEX_DISPLACEMENT') && on('SPATIAL_DISPLACEMENT') && has('_DisplacementTex');
  const spectrogramFull = displacement && on('_SPECTROGRAM_FULL');
  const distortion = on('DISTORTION_SIMPLE') && has('_DistortionTex');
  const secondaryColor = on('SECONDARY_COLOR') && has('_SecondaryColorTex');
  const secondaryUvs = on('_SECONDARY_UVS_IMPORT');
  const soft = on('SOFT_PARTICLES') && context.sceneDepth !== undefined;
  const fog = entry.keywords?.some((keyword) => keyword.startsWith('_FOGTYPE_')) === true;
  const st = textureSt(entry, '_MainTex');
  const textures = [
    ...(mainTexture ? ['_MainTex'] : []),
    ...(mask ? ['_MaskTex'] : []),
    ...(mask2 ? ['_Mask2Tex'] : []),
    ...(gradient ? ['_ColorGradient'] : []),
    ...(displacement ? ['_DisplacementTex'] : []),
    ...(distortion ? ['_DistortionTex'] : []),
    ...(secondaryColor ? ['_SecondaryColorTex'] : []),
  ];
  return {
    vertexShader: CUSTOM_PARTICLES_VERT,
    fragmentShader: CUSTOM_PARTICLES_FRAG,
    defines: {
      CP_FOG_TYPE: String(fog ? choice(param(entry, '_FogType', 0), 3) : 0),
      CP_BILLBOARD: String(choice(param(entry, '_Billboard', 0), 3)),
      ...(enabled('_EnableVertexColor')
        ? { CP_VERTEX_CHANNELS: String(choice(param(entry, '_VertexChannels', 0), 2)) }
        : {}),
      ...(mask ? { CP_MASK_BLEND: String(choice(param(entry, '_MaskBlend', 0), 2)) } : {}),
      ...(mask2 ? { CP_MASK2_BLEND: String(choice(param(entry, '_Mask2Blend', 0), 2)) } : {}),
      ...flagDefines({
        CP_MAIN_TEXTURE: mainTexture,
        CP_GRADIENT: gradient,
        CP_VIEW_ALIGN: flag(entry, '_EnableViewAlignDisappear') === 1,
        CP_WHITE_BOOST: on('_WHITEBOOSTTYPE_ALWAYS'),
        CP_DITHER: on('NOISE_DITHERING'),
        CP_ALPHA_CLIP: on('_CUTOUTTYPE_ALPHA_CLIP'),
        CP_COLOR_ARRAY: on('COLOR_ARRAY'),
        CP_SPECTROGRAM: on('SPECTROGRAM_COLOR'),
        CP_DISPLACEMENT: displacement,
        CP_SPECTROGRAM_FULL: spectrogramFull,
        CP_CURVE_Z: on('_CURVE_VERTICES_AROUND_Z'),
        CP_DISTORTION: distortion,
        CP_SECONDARY_COLOR: secondaryColor,
        CP_CUSTOM_WRAP: on('CUSTOM_WRAPPING'),
        CP_MASK_UV2: secondaryUvs && on('SECONDARY_UVS_MASK'),
        CP_MASK2_UV2: secondaryUvs && on('SECONDARY_UVS_MASK2'),
        CP_FLIPBOOK: on('TEXTURE_FLIPBOOK'),
        CP_FLIPBOOK_BLEND: on('TEXTURE_FLIPBOOK') && !on('FLIPBOOK_BLENDING_OFF'),
        CP_DISSOLVE: on('DISSOLVE'),
        CP_PIXELATE: on('PIXELATE'),
        CP_MESH_PACKING: on('MESH_PACKING'),
        CP_SOFT: soft,
      }),
    },
    uniforms: {
      ...context.fog,
      ...stageTimeUniform(context),
      ...lightColorUniforms('_Color', param4(entry, '_Color', [1, 1, 1, 1])),
      _SpriteColor: { value: 0 },
      _TimeOffset: { value: param(entry, '_TimeOffset', 0) },
      _MainTex_ST: { value: new Vector4(...st) },
      _Params: paramsUniform(customParticlesParams(entry, wantsTexture, mainTexture)),
      ...stageTextureUniforms(data, stage, textures),
      ...(mask ? { _MaskStrength: { value: param(entry, '_MaskStrength', 1) } } : {}),
      ...(secondaryColor ? lightColorUniforms('_SecondaryColor', param4(entry, '_SecondaryColor', [1, 1, 1, 1])) : {}),
      ...(on('CUSTOM_WRAPPING')
        ? { _CustomPadding: { value: new Vector4(...param4(entry, '_CustomPadding', NO_VECTOR)) } }
        : {}),
      ...(on('TEXTURE_FLIPBOOK') ? { _StartTime: { value: param(entry, '_StartTime', 0) } } : {}),
      ...(on('MESH_PACKING') ? { _MeshPackingId: { value: -1 } } : {}),
      ...(on('COLOR_ARRAY')
        ? {
            _ColorsArray: { value: Array.from({ length: COLORS_ARRAY_SIZE }, () => new Vector4(0, 0, 0, 0)) },
            _ColorsArrayLength: { value: 0 },
            _ColorsArrayOffset: { value: 0 },
          }
        : {}),
      // Not _SpectrogramData: that name is a per renderer float of this shader
      ...(on('SPECTROGRAM_COLOR') || spectrogramFull ? { _SpectrumBands: stage.spectrum } : {}),
      ...(spectrogramFull
        ? { _UV3Scale: { value: param(entry, '_UV3Scale', 1) }, _UV3Offset: { value: param(entry, '_UV3Offset', 0) } }
        : {}),
      ...(soft ? { _SceneDepth: context.sceneDepth?.texture, _SoftFactor: { value: 0 } } : {}),
    },
    state: passState(entry, {
      src: ['_BlendSrcFactor', 1],
      dst: ['_BlendDstFactor', 1],
      srcAlpha: ['_BlendSrcFactorA', 0],
      dstAlpha: ['_BlendDstFactorA', 1],
      op: ['_BlendOp', 0],
      depthWrite: ['_CustomZWrite', 0],
      depthTest: ['_ZTest', 4],
      cull: ['_CullMode', 0],
    }),
  };
};
