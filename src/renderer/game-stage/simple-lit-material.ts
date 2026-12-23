// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/material/{simple_lit,pass_states,render_state}.rs, changed for WebGL2/three.js
import { type IUniform, Vector3, Vector4 } from 'three';

import {
  atlas3d,
  dissolveSpace,
  flag,
  type GameMaterialData,
  type GameMaterialEntry,
  type GamePassState,
  type GameShaderBuild,
  type GameStageMaterialContext,
  type GameStageResources,
  hasKeyword,
  lightColorUniforms,
  param,
  param4,
  textureSt,
  type Vec4,
} from './material-entry';
import { SIMPLE_LIT_COLOR_SLOTS, SIMPLE_LIT_FRAG, SIMPLE_LIT_PARAMS, SIMPLE_LIT_VERT } from './simple-lit-shader';

/** A constant, or a material param with its default. */
type PassValue = number | [name: string, fallback: number];

/** A ShaderLab pass state; alpha factors of -1 repeat the color ones. */
export interface PassStateSource {
  src: PassValue;
  dst: PassValue;
  srcA: PassValue;
  dstA: PassValue;
  op?: PassValue;
  zwrite: PassValue;
  ztest?: PassValue;
  cull: PassValue;
  colorWrite?: boolean;
}

const SIMPLE_LIT_STATE: PassStateSource = {
  src: ['_BlendSrcFactor', 1],
  dst: ['_BlendDstFactor', 0],
  srcA: ['_BlendSrcFactorA', -1],
  dstA: ['_BlendDstFactorA', -1],
  zwrite: ['_ZWrite', 1],
  ztest: ['_ZTest', 4],
  cull: ['_Cull', 2],
};

export function passState(entry: GameMaterialEntry, source: PassStateSource): GamePassState {
  const value = (of: PassValue) => {
    if (typeof of === 'number') return of;
    const stored = entry.params?.[of[0]];
    return typeof stored === 'number' ? Math.round(stored) : of[1];
  };
  const src = value(source.src);
  const dst = value(source.dst);
  const srcA = value(source.srcA);
  const dstA = value(source.dstA);
  return {
    blend: [src, dst, srcA === -1 ? src : srcA, dstA === -1 ? dst : dstA, value(source.op ?? 0)],
    colorWrite: source.colorWrite ?? true,
    depthWrite: value(source.zwrite) !== 0,
    depthTest: value(source.ztest ?? 4),
    cull: value(source.cull),
  };
}

export function hasTexture(data: GameMaterialData, slot: string) {
  return data.textures[slot] !== undefined;
}

export function textureSlots(data: GameMaterialData, stage: GameStageResources, slots: readonly string[]) {
  const uniforms: Record<string, IUniform> = {};
  for (const slot of slots) {
    const index = data.textures[slot];
    uniforms[slot] = { value: (index === undefined ? undefined : stage.textures[index]) ?? stage.white };
  }
  return uniforms;
}

/** The uniform _M of paramArrayChunk. A flat array, as three would copy a Vector4 list on every material change. */
export function paramArray<Name extends string>(names: readonly Name[], params: Record<Name, Vec4>) {
  return { _M: { value: new Float32Array(names.flatMap((name) => params[name])) } };
}

export function directionalLightUniforms(context: GameStageMaterialContext) {
  const { directions, colors, positions, radii } = context.directionalLights;
  return {
    _DirectionalLightDirections: directions,
    _DirectionalLightColors: colors,
    _DirectionalLightPositions: positions,
    _DirectionalLightRadii: radii,
  };
}

const NO_BAKE_COLORS = Array.from({ length: 6 }, () => new Vector4());
const NO_PROBE_VECTOR = new Vector3();

export function lightmapUniforms(context: GameStageMaterialContext, stage: GameStageResources) {
  return {
    _LightMap1: { value: stage.lightmaps[0] },
    _LightMap2: { value: stage.lightmaps[1] },
    _LightmapLightBakeId: { value: context.gameStage?.lightmapColors ?? NO_BAKE_COLORS },
    _LightmapST: { value: new Vector4(1, 1, 0, 0) },
  };
}

function simpleLitDefines(data: GameMaterialData, state: GamePassState) {
  const { entry } = data;
  const on = (keyword: string) => hasKeyword(entry, keyword);
  const has = (slot: string) => hasTexture(data, slot);
  const defines: Record<string, string> = {};
  const def = (name: string) => {
    defines[name] = '1';
  };
  if (on('BOTH_SIDES_DIFFUSE')) def('SL_BOTH_SIDES');
  if (on('_ACES_APPROACH_BEFORE_EMISSIVE')) def('SL_ACES_BEFORE_EMISSIVE');
  if (on('_VERTEXMODE_COLOR')) def('SL_VERTEX_COLOR');
  if (on('PRECISE_NORMAL')) def('SL_PRECISE_NORMAL');
  if (on('DIFFUSE_TEXTURE') && has('_DiffuseTexture')) def('SL_DIFFUSE_TEX');
  if (on('GROUND_FADE')) def('SL_GROUND_FADE');
  if (on('REFLECTION_PROBE')) {
    def('SL_REFLECTION_PROBE');
    if (on('REFLECTION_PROBE_BOX_PROJECTION')) def('SL_PROBE_BOX');
    if (on('REFLECTION_PROBE_BOX_PROJECTION_OFFSET')) def('SL_PROBE_BOX_OFFSET');
    if (on('REFLECTION_STATIC')) def('SL_PROBE_STATIC');
    if (on('_PROBE_CALCULATION_PRECISE')) def('SL_PROBE_PRECISE');
    if (on('SPECULAR_ANTIFLICKER')) def('SL_ANTIFLICKER');
  }
  // The packed map: smoothness, B occlusion, G emission
  const packedMap = on('METAL_SMOOTHNESS_TEXTURE') && has('_MetalSmoothnessTex');
  if (packedMap) {
    def('SL_MPM');
    if (on('OCCLUSION') && on('_OCCLUSION_SOURCE_MPM_B')) def('SL_MPM_OCCLUSION');
    if (on('_SMOOTHNESS_TEXTURE_MPM_A')) def('SL_MPM_SMOOTH_A');
    else if (on('_SMOOTHNESS_TEXTURE_MPM_G_ROUGHNESS')) def('SL_MPM_SMOOTH_G');
  }
  const packedEmission = packedMap && on('_EMISSION_TEXTURE_SOURCE_MPM_G');
  const sdfEmission = on('_EMISSION_TEXTURE_SOURCE_SDF') && !packedMap;
  const emission = on('_EMISSIONTEXTURE_SIMPLE') && (has('_EmissionTex') || packedEmission || sdfEmission);
  if (emission) {
    def('SL_EMISSION');
    if (packedEmission) def('SL_MPM_EMISSION');
    else if (sdfEmission) def('SL_EMISSION_SDF');
    if (on('_MASKBLEND_ADD')) def('SL_EMISSION_MASK_ADD');
    if (on('SECONDARY_UVS_EMISSION')) def('SL_EMISSION_SEC_UV');
    if (on('_SECONDARY_UVS_IMPORT')) {
      if (on('SECONDARY_UVS_EMISSION_MASK') && on('EMISSION_MASK') && has('_EmissionMask')) def('SL_EM_MASK_UV2');
      if (on('SECONDARY_UVS_EMISSION_MASK2') && on('SECONDARY_EMISSION_MASK') && has('_SecondaryEmissionMask')) {
        def('SL_SEC_EM_MASK_UV2');
      }
    }
    if (on('_EMISSIONCOLORTYPE_WHITEBOOST')) def('SL_EMISSION_WB');
    if (on('SECONDARY_EMISSION_MASK') && has('_SecondaryEmissionMask')) def('SL_SEC_EMISSION_MASK');
  }
  if (on('_VERTEXMODE_EMISSION') || on('_VERTEXMODE_EMISSIVE_MULT_ADD')) {
    def('SL_VERTEX_EMISSION');
    if (on('_VERTEXMODE_EMISSIVE_MULT_ADD')) def('SL_VE_MULT_ADD');
  }
  if (on('COLOR_BY_FOG')) def('SL_COLOR_BY_FOG');
  if (on('MESH_PACKING')) def('SL_MESH_PACKING');
  if (emission && on('COLOR_ARRAY')) def('SL_COLOR_ARRAY');
  if (emission && on('DISTORTION_SIMPLE') && on('_DISTORTION_TARGET_EMISSIONTEX') && has('_DistortionTex')) {
    def('SL_DISTORTION');
  }
  const occlusionDetail = on('OCCLUSION_DETAIL') && has('_DirtDetailTex');
  if (on('_VERTEXMODE_DISPLACEMENT')) {
    def('SL_DISPLACEMENT');
    if (on('VERTEXDISPLACEMENT_MASK') && !occlusionDetail) {
      if (on('_VERTEXDISPLACEMENT_MASK_SOURCE_3D_TEXTURE')) {
        if (has('_VertexDisplacement3DTexture')) def('SL_VDISP_MASK_3D');
      } else if (has('_VertexDisplacementMask')) def('SL_VDISP_MASK');
    }
    if (on('DISPLACEMENT_SPATIAL')) {
      def('SL_DISPLACEMENT_SPATIAL');
      if (on('DISPLACEMENT_BIDIRECTIONAL')) def('SL_DISPLACEMENT_BIDIR');
    }
    if (on('_SPECTROGRAM_FLAT')) def('SL_SPECTRO_FLAT');
  }
  if (on('USE_SPHERICAL_NORMAL_OFFSET')) def('SL_SPH_NORMAL');
  if (on('HEIGHT_FOG_DEPTH_SOFTEN')) def('SL_FOG_SOFTEN');
  if (on('TEXTURE3D_LOOKUP')) {
    def('SL_TEX3D_LOOKUP');
    if (on('TEXTURE3D_EMISSION') && emission) def('SL_TEX3D_EMISSION');
  }
  if (on('LIGHTMAP')) def('SL_LIGHTMAP');
  const dirtOcclusion = on('OCCLUSION') && !on('_OCCLUSION_SOURCE_MPM_B') && has('_DirtTex');
  if (dirtOcclusion) {
    def('SL_DIRT_OCCLUSION');
    if (on('SPECULAR')) def('SL_DIRT_OCC_SPEC');
    if (on('SECONDARY_UVS_OCCLUSION') && on('_SECONDARY_UVS_IMPORT')) def('SL_DIRT_OCC_SEC_UV');
  }
  if (occlusionDetail) {
    def('SL_OCCL_DETAIL');
    if (on('SECONDARY_UVS_OCCLUSION_DETAIL')) def('SL_OCCL_DETAIL_SEC_UV');
  }
  // _PARALLAX_FLEXIBLE_REFLECTED alone compiles the feature out
  const parallax = on('_PARALLAX_FLEXIBLE') && has('_ParallaxMap');
  if (parallax) {
    def('SL_PARALLAX');
    if (on('_PARALLAX_FLEXIBLE_REFLECTED')) def('SL_PARALLAX_REFL');
    if (on('_PARALLAX_MASKING_VERTEX_COLOR')) def('SL_PARALLAX_MASK_VCOL');
    if (on('PARALLAX_IRIDESCENCE')) def('SL_PARALLAX_IRID');
  }
  if (emission && !parallax && on('_EMISSIONCOLORTYPE_GRADIENT') && has('_EmissionGradientTex')) {
    def('SL_EMISSION_GRADIENT');
  }
  if (on('OCCLUSION_BEFORE_EMISSION') && (dirtOcclusion || occlusionDetail)) def('SL_OCCL_BEFORE_EMISSION');
  if (on('_EMISSIONTEXTURE_FLIPBOOK') && has('_EmissionTex')) {
    def('SL_EMISSION_FLIPBOOK');
    if (!on('FLIPBOOK_BLENDING_OFF')) def('SL_EMISSION_FLIPBOOK_BLEND');
  }
  if (on('DISSOLVE')) {
    def('SL_DISSOLVE');
    if (on('DISSOLVE_PROGRESS')) def('SL_DISSOLVE_PROGRESS');
    if (state.cull === 0) def('SL_CULL_NONE');
    if (state.cull === 1) def('SL_CULL_FRONT');
  }
  if (on('ENABLE_EMISSION_ANGLE_DISAPPEAR') && emission) def('SL_EMISSION_ANGLE');
  if (on('ENABLE_RIM_DIM') && on('REFLECTION_PROBE')) {
    def('SL_RIM_DIM');
    if (on('INVERT_RIM_DIM')) def('SL_RIM_DIM_INVERT');
  }
  if (on('_RIMLIGHT_ADDITIVE')) def('SL_RIMLIGHT_ADDITIVE');
  else if (on('_RIMLIGHT_LERP')) def('SL_RIMLIGHT_LERP');
  return defines;
}

function simpleLitParams(
  entry: GameMaterialEntry,
  has: (slot: string) => boolean,
  defines: Record<string, string>,
): Record<(typeof SIMPLE_LIT_PARAMS)[number], Vec4> {
  const on = (keyword: string) => hasKeyword(entry, keyword);
  const p = (name: string, fallback: number) => param(entry, name, fallback);
  const p4 = (name: string, fallback: Vec4 = [0, 0, 0, 0]) => param4(entry, name, fallback);
  const st = (slot: string) => textureSt(entry, slot);
  const ONES: Vec4 = [1, 1, 1, 1];
  const inputUv = p4('_InputUvMultiplier', [1, 1, 0, 0]);
  const addUv: Vec4 = on('_SECONDARY_UVS_ADDITIVE_OFFSET') ? p4('_AdditiveUVOffset') : [0, 0, 0, 0];
  const pointLight = p4('_PrivatePointLightPosition');
  const boxSize = p4('_ReflectionProbeBoxProjectionSizeOffset');
  const boxPosition = p4('_ReflectionProbeBoxProjectionPositionOffset');
  const speed = p4('_EmissionTexSpeed');
  const maskSpeed = p4('_EmissionMaskSpeed');
  const secondarySpeed = p4('_SecondaryEmissionMaskSpeed');
  const distortionAxes = p4('_DistortionAxes', [1, 1, 0, 0]);
  const distortionPanning = p4('_DistortionPanning');
  const displacementAxes = p4('_DisplacementAxisMultiplier', ONES);
  const sphericalCenter = p4('_SphericalNormalOffsetCenter');
  const parallaxSpeed = p4('_ParallaxTexSpeed');
  const iridescenceAxes = p4('_IridescenceAxesMultiplier', [1, 2, 3, 0]);
  const sdfOffset = p4('_SDFNoiseOffset');
  const sdfPanning = p4('_SDFNoisePanning');
  const displacementSpeed = p4('_VertexDisplacementMaskSpeed');
  const dissolveAxis = p4('_DissolveAxisVector', [0, 1, 0, 0]);
  const dissolveColor = p4('_DissolveColor', ONES);
  const [atl6, atl6b] = atlas3d(entry, '_SDFNoiseTex');
  const [atl7, atl7b] = atlas3d(entry, '_VertexDisplacement3DTexture');
  const animated =
    defines.SL_EMISSION !== undefined || defines.SL_VERTEX_EMISSION !== undefined || defines.SL_PARALLAX !== undefined;
  return {
    color: p4('_Color', ONES),
    nominal_diffuse: p4('_NominalDiffuseLevel'),
    ppl_color: p4('_PrivatePointLightColor'),
    ppl_pos: [pointLight[0], pointLight[1], pointLight[2], flag(entry, '_PointLightPositionLocal')],
    diffuse_st: st('_DiffuseTexture'),
    a: [p('_Metallic', 0), p('_Smoothness', 0), p('_SpecularIntensity', 1), p('_AmbientMinimalValue', 0)],
    b: [
      p('_AmbientMultiplier', 1),
      flag(entry, '_EnableDiffuse'),
      flag(entry, '_EnableSpecular'),
      flag(entry, '_EnableLightFalloff'),
    ],
    c: [flag(entry, '_PrivatePointLight'), p('_PrivatePointLightIntensity', 1), inputUv[0], inputUv[1]],
    d: [
      p('_BothSidesDiffuseMultiplier', 1),
      p('_GroundFadeScale', 1),
      p('_GroundFadeOffset', 1),
      p('_FogSoftenOffset', 0),
    ],
    e: [
      p('_ReflectionProbeIntensity', 1),
      p('_ReflectionProbeGrayscale', 0),
      p('_ColoredMetalMultiplier', 0),
      p('_WhiteOffset', 0),
    ],
    f: [boxSize[0], boxSize[1], boxSize[2], p('_AntiflickerStrength', 0)],
    g: [boxPosition[0], boxPosition[1], boxPosition[2], p('_AntiflickerDistanceScale', 0)],
    h: [
      p('_AntiflickerDistanceOffset', 0),
      p('_OcclusionIntensity', 1),
      p('_OcclusionDetailIntensity', 0),
      p('_FogSoften', 1),
    ],
    fog: [p('_FogScale', 1), p('_FogStartOffset', 0), flag(entry, '_EnableHeightFog'), on('FOG') ? 1 : 0],
    fog2: [
      p('_FogHeightScale', 1),
      p('_FogHeightOffset', 0),
      on('NOISE_DITHERING') ? 1 : flag(entry, '_EnableNoiseDithering'),
      animated && !on('_CUSTOM_TIME_FREEZE') ? 1 : 0,
    ],
    em_tex_color: p4('_EmissionTexColor', ONES),
    em_tex_st: st('_EmissionTex'),
    em_mask_st: st('_EmissionMask'),
    em_speed: [speed[0], speed[1], maskSpeed[0], maskSpeed[1]],
    em_a: [
      p('_EmissionBrightness', 1),
      p('_EmissionMaskIntensity', 1),
      p('_EmissionTexBloomIntensity', 1),
      p('_EmissionTexWhiteboostMultiplier', 1),
    ],
    em_b: [
      p('_MainEffectFogSuppression', p('_EmissionFogSuppression', 0)),
      p('_TimeOffset', 0),
      on('EMISSION_MASK') && has('_EmissionMask') ? 1 : 0,
      p('_SecondaryEmissionMaskIntensity', 1),
    ],
    em_color: p4('_EmissionColor', ONES),
    em_v: [
      p('_EmissionThreshold', 0),
      p('_EmissionStrength', 1),
      p('_EmissionBloomIntensity', 1),
      on('_VERTEX_WHITEBOOSTTYPE_ALWAYS') ? 1 : 0,
    ],
    em_sec_st: st('_SecondaryEmissionMask'),
    em_sec_speed: [secondarySpeed[0], secondarySpeed[1], 0, 0],
    color_fog: [
      p('_ColorFogMultiplier', 1),
      on('FOG_COLOR_HIGHLIGHT') ? p('_ColorFogHighlightMultiplier', 0) : 0,
      p('_ColorFogInfluence', 1),
      p('_ColorFogMax', 1),
    ],
    dirt_st: st('_DirtTex'),
    dist_st: st('_DistortionTex'),
    dist: [distortionAxes[0], distortionAxes[1], distortionPanning[0], distortionPanning[1]],
    disp: [displacementAxes[0], displacementAxes[1], displacementAxes[2], p('_DisplacementStrength', 0)],
    disp2: [p('_DistortionStrength', 0), p('_SpectrogramData', 0), p('_SphericalNormalOffsetIntensity', 0), 0],
    sph: [sphericalCenter[0], sphericalCenter[1], sphericalCenter[2], 0],
    mpm_st: st('_MetalSmoothnessTex'),
    dd_st: st('_DirtDetailTex'),
    sec_uv: [addUv[0], addUv[1], 0, 0],
    par_st: st('_ParallaxMap'),
    par_a: [parallaxSpeed[0], parallaxSpeed[1], Math.min(p('_Layers', 3), 8), p('_StartOffset', 0)],
    par_b: [
      p('_OffsetStep', 0),
      p('_ParallaxIntensity', 1),
      p('_ParallaxIntensity_Step', 0),
      p('_IridescenceTiling', 0.25),
    ],
    par_color: p4('_ParallaxColor', ONES),
    irid: [iridescenceAxes[0], iridescenceAxes[1], iridescenceAxes[2], p('_IridescenceColorInfluence', 0)],
    lk_a: [
      p('_LookupMaxScale', 1),
      p('_LookupRotationMultiplier', 0),
      p('_LookupRadialDisplacementScale', 1),
      p('_LookupXYZDisplacementScale', 0),
    ],
    lk_b: [p('_LookupEmissiveModulationStrength', 1), 0, 0, 0],
    lk_scale_map: p4('_LookupScaleMapping'),
    lk_rot_map: p4('_LookupRotationMapping'),
    lk_radial_map: p4('_LookupRadialDisplacementMapping'),
    lk_x_map: p4('_LookupXDisplacementMapping'),
    lk_y_map: p4('_LookupYDisplacementMapping'),
    lk_z_map: p4('_LookupZDisplacementMapping'),
    lk_emis_map: p4('_LookupEmissiveMapping'),
    sdf_a: [
      p('_SDFPointIntensity', 1),
      p('_SDFNegativeIntensity', 0.5),
      p('_SDFNoiseIntensity', 0),
      p('_SDFNoiseScale', 0),
    ],
    sdf_off: [sdfOffset[0], sdfOffset[1], sdfOffset[2], 0],
    sdf_pan: [sdfPanning[0], sdfPanning[1], sdfPanning[2], 0],
    atl6,
    atl6b,
    atl7,
    atl7b,
    grad: [
      p('_EmissionGradientPanningSpeed', 0),
      p('_EmissionGradientPosition', 0),
      p('_EmissionGradientIntensity', 1),
      0,
    ],
    grad_st: st('_EmissionGradientTex'),
    vd: [
      p('_VertexDisplacementMaskMultiplier', 1),
      p('_VertexDisplacementMaskOffset', 0),
      p('_VertexDisplacement3DTexScale', 1),
      0,
    ],
    vd_st: st('_VertexDisplacementMask'),
    vd_speed: [displacementSpeed[0], displacementSpeed[1], 0, 0],
    vd3_off: p4('_VertexDisplacement3DTexOffset'),
    vd3_pan: p4('_VertexDisplacement3DTexPanning'),
    rim: [p('_RimOffset', 0), p('_RimScale', 1), p('_RimCameraDistanceOffset', 0), p('_RimCameraDistanceScale', 0)],
    rim2: [p('_RimDarkening', 0), p('_RimSmoothness', 0), 0, 0],
    rim_light: p4('_RimLightColor', ONES),
    rim_light2: [p('_RimLightIntensity', 1), p('_RimLightEdgeStart', 0), p('_RimLightBloomIntensity', 0), 0],
    dissolve: [dissolveAxis[0], dissolveAxis[1], dissolveAxis[2], p('_DissolveOffset', 0)],
    dissolve2: [
      p('_DissolveStartValue', 0),
      p('_DissolveEndValue', 0),
      p('_DissolveProgress', 0),
      p('_InvertDissolve', 0),
    ],
    dissolve_color: [dissolveColor[0], dissolveColor[1], dissolveColor[2], on('DISSOLVE_COLOR') ? dissolveColor[3] : 0],
    dissolve3: [
      p('_DissolveColorIntensity', 1),
      p('_CutColorFalloff', 1),
      p('_CutColorBacksideFalloff', 1),
      dissolveSpace(entry),
    ],
    em_angle: [p('_ThresholdAngle', 1), 0, 0, 0],
    flipbook: [
      Math.max(p('_FlipbookColumns', 1), 1),
      Math.max(p('_FlipbookRows', 1), 1),
      p('_FlipbookNonloopableFrames', 0),
      p('_FlipbookSpeed', 1),
    ],
    flipbook2: [p('_StartTime', 0), 0, 0, 0],
  };
}

export function buildSimpleLit(
  data: GameMaterialData,
  context: GameStageMaterialContext,
  stage: GameStageResources,
): GameShaderBuild {
  const { entry } = data;
  const state = passState(entry, SIMPLE_LIT_STATE);
  const defines = simpleLitDefines(data, state);
  const m = simpleLitParams(entry, (slot) => hasTexture(data, slot), defines);
  const probe = context.bakedReflectionProbe;
  return {
    vertexShader: SIMPLE_LIT_VERT,
    fragmentShader: SIMPLE_LIT_FRAG,
    defines,
    state,
    uniforms: {
      ...context.fog,
      ...paramArray(SIMPLE_LIT_PARAMS, m),
      ...directionalLightUniforms(context),
      ...lightmapUniforms(context, stage),
      ...lightColorUniforms('_Color', m.color),
      ...lightColorUniforms('_PrivatePointLightColor', m.ppl_color),
      ...lightColorUniforms('_EmissionTexColor', m.em_tex_color),
      ...lightColorUniforms('_EmissionColor', m.em_color),
      ...lightColorUniforms('_ParallaxColor', m.par_color),
      ...lightColorUniforms('_RimLightColor', m.rim_light),
      ...textureSlots(data, stage, [
        '_DiffuseTexture',
        '_EmissionTex',
        '_EmissionMask',
        '_SecondaryEmissionMask',
        '_DirtTex',
        '_DistortionTex',
        '_MetalSmoothnessTex',
        '_SDFNoiseTex',
        '_DirtDetailTex',
        '_VertexDisplacementMask',
        '_VertexDisplacement3DTexture',
        '_ParallaxMap',
        '_EmissionGradientTex',
      ]),
      // three binds a black cube for null
      _ReflectionProbeTexture1: { value: probe?.textures[0] ?? null },
      _ReflectionProbeTexture2: { value: probe?.textures[1] ?? null },
      _ReflectionProbePosition: { value: probe?.position ?? NO_PROBE_VECTOR },
      _ReflectionProbeBoundsMin: { value: probe?.boxMin ?? NO_PROBE_VECTOR },
      _ReflectionProbeBoundsMax: { value: probe?.boxMax ?? NO_PROBE_VECTOR },
      _LightProbeLightBakeId: { value: probe?.lightColors ?? NO_BAKE_COLORS },
      _StageTime: context.songTime ?? { value: 0 },
      _TimeOffset: { value: m.em_b[1] },
      _EmissionBrightness: { value: m.em_a[0] },
      _EmissionMaskIntensity: { value: m.em_a[1] },
      _SecondaryEmissionMaskIntensity: { value: m.em_b[3] },
      _DistortionStrength: { value: m.disp2[0] },
      _DisplacementStrength: { value: m.disp[3] },
      _DisplacementAxisMultiplier: { value: new Vector3(m.disp[0], m.disp[1], -m.disp[2]) },
      _SpectrogramData: { value: m.disp2[1] },
      _StartTime: { value: m.flipbook2[0] },
      _OcclusionDetailIntensity: { value: m.h[2] },
      _IridescenceColorInfluence: { value: m.irid[3] },
      _EmissionGradientPosition: { value: m.grad[1] },
      _EmissionGradientIntensity: { value: m.grad[2] },
      _SDFNoiseIntensity: { value: m.sdf_a[2] },
      _SDFNoiseScale: { value: m.sdf_a[3] },
      _DissolveProgress: { value: m.dissolve2[2] },
      _MeshPackingId: { value: -1 },
      _SDFPointArray: { value: Array.from({ length: 4 }, () => new Vector4()) },
      // Mid grey is the neutral texel: no scale, turn or offset
      _LookupTexel: { value: new Vector4(0.5, 0.5, 0.5, 0.5) },
      _LookupGridObjectSpacePivot: { value: new Vector3() },
      _ColorsArray: { value: Array.from({ length: SIMPLE_LIT_COLOR_SLOTS }, () => new Vector4()) },
      _ColorsArrayOffset: { value: 0 },
      _ColorsArrayLength: { value: 0 },
    },
  };
}
