// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/shaders/simple_lit.wgsl, changed for WebGL2/three.js
import { GAME_COMMON_CHUNK } from '../shaders/chunks';
import { STAGE_GAMMA_TO_LINEAR } from './material-entry';

/** Unity space from scene space and back. */
export const UNITY_SPACE_CHUNK = /* glsl */ `
vec3 toUnity(vec3 v) {
  return vec3(v.xy, -v.z);
}

vec3 unityToCamera(vec3 p) {
  return toUnity(gameToCamera(toUnity(p)));
}

vec3 unityFromCamera(vec3 p) {
  return -unityToCamera(p);
}

float unityFogSqDist(vec3 p) {
  return gameFogSqDist(toUnity(p));
}
`;

/** Vertex stage, after UNITY_SPACE_CHUNK. */
export const UNITY_VERTEX_CHUNK = /* glsl */ `
mat4 unityWorld() {
  mat4 world = modelMatrix;
  world[0].z = -world[0].z;
  world[1].z = -world[1].z;
  world[2].xy = -world[2].xy;
  world[3].z = -world[3].z;
  return world;
}

// The inverse transpose up to a positive factor: normalize the result
vec3 unityNormal(mat4 world, vec3 n) {
  vec3 x = world[0].xyz;
  vec3 y = world[1].xyz;
  vec3 z = world[2].xyz;
  vec3 yz = cross(y, z);
  vec3 result = yz * n.x + cross(z, x) * n.y + cross(x, y) * n.z;
  return dot(x, yz) < 0.0 ? -result : result;
}

vec4 unityClip(vec3 worldPos) {
  return projectionMatrix * viewMatrix * vec4(toUnity(worldPos), 1.0);
}
`;

/** LIGHTMAP variants: every channel a bake group weighted by its _LightmapLightBakeId, times 2^2.2. */
export const BAKED_LIGHTMAP_CHUNK = /* glsl */ `
uniform sampler2D _LightMap1;
uniform sampler2D _LightMap2;
uniform vec4 _LightmapLightBakeId[6];

vec3 bakedLightmap(vec2 uv) {
  vec3 l1 = texture2D(_LightMap1, uv).rgb;
  vec3 l2 = texture2D(_LightMap2, uv).rgb;
  vec3 lm = l1.r * _LightmapLightBakeId[0].rgb + l1.g * _LightmapLightBakeId[1].rgb + l1.b * _LightmapLightBakeId[2].rgb;
  lm += l2.r * _LightmapLightBakeId[3].rgb + l2.g * _LightmapLightBakeId[4].rgb + l2.b * _LightmapLightBakeId[5].rgb;
  return lm * 4.59479332;
}
`;

/** A blend that does not depend on the destination, drawn with blending off: the value it would store. */
export const BLEND_FOLD_CHUNK = /* glsl */ `
vec4 blendFold(vec4 c) {
#if defined(BLEND_FOLD_A0)
  return vec4(c.rgb, 0.0);
#elif defined(BLEND_FOLD_A2)
  float a = clamp(c.a, 0.0, 1.0);
  return vec4(c.rgb, a * a);
#else
  return c;
#endif
}
`;

/** M_<name> is the vec4 of that name in the uniform array _M, in the order of names. */
export function paramArrayChunk(names: readonly string[]) {
  return `uniform vec4 _M[${names.length}];\n${names.map((name, index) => `#define M_${name} _M[${index}]`).join('\n')}\n`;
}

/** The fields of simple_lit.wgsl's Params, in its order. */
export const SIMPLE_LIT_PARAMS = [
  // unused: the color is the uniform _Color
  'color',
  'nominal_diffuse',
  // unused: _PrivatePointLightColor
  'ppl_color',
  // Unity space, w = POINT_LIGHT_IS_LOCAL
  'ppl_pos',
  'diffuse_st',
  // _Metallic, _Smoothness, _SpecularIntensity, _AmbientMinimalValue
  'a',
  // _AmbientMultiplier, _EnableDiffuse, _EnableSpecular, _EnableLightFalloff
  'b',
  // _PrivatePointLight, _PrivatePointLightIntensity, _InputUvMultiplier.xy
  'c',
  // _BothSidesDiffuseMultiplier, _GroundFadeScale, _GroundFadeOffset, _FogSoftenOffset
  'd',
  // _ReflectionProbeIntensity, _ReflectionProbeGrayscale, _ColoredMetalMultiplier, _WhiteOffset
  'e',
  // _ReflectionProbeBoxProjectionSizeOffset.xyz, _AntiflickerStrength
  'f',
  // _ReflectionProbeBoxProjectionPositionOffset.xyz, _AntiflickerDistanceScale
  'g',
  // _AntiflickerDistanceOffset, _OcclusionIntensity, _OcclusionDetailIntensity (uniform), _FogSoften
  'h',
  // _FogScale, _FogStartOffset, _EnableHeightFog, FOG keyword
  'fog',
  // _FogHeightScale, _FogHeightOffset, _EnableNoiseDithering, live clock (1)
  'fog2',
  // unused: _EmissionTexColor
  'em_tex_color',
  'em_tex_st',
  'em_mask_st',
  // _EmissionTexSpeed.xy, _EmissionMaskSpeed.xy
  'em_speed',
  // _EmissionBrightness (uniform), _EmissionMaskIntensity (uniform), _EmissionTexBloomIntensity,
  // _EmissionTexWhiteboostMultiplier
  'em_a',
  // _MainEffectFogSuppression, _TimeOffset (uniform), has an emission mask, _SecondaryEmissionMaskIntensity (uniform)
  'em_b',
  // unused: _EmissionColor
  'em_color',
  // _EmissionThreshold, _EmissionStrength, _EmissionBloomIntensity, _VERTEX_WHITEBOOSTTYPE_ALWAYS
  'em_v',
  'em_sec_st',
  'em_sec_speed',
  // _ColorFogMultiplier, _ColorFogHighlightMultiplier (FOG_COLOR_HIGHLIGHT), _ColorFogInfluence, _ColorFogMax
  'color_fog',
  'dirt_st',
  'dist_st',
  // _DistortionAxes.xy, _DistortionPanning.xy
  'dist',
  // unused: _DisplacementAxisMultiplier, _DisplacementStrength
  'disp',
  // _DistortionStrength (uniform), _SpectrogramData (uniform), _SphericalNormalOffsetIntensity, 0
  'disp2',
  // _SphericalNormalOffsetCenter.xyz
  'sph',
  'mpm_st',
  'dd_st',
  // _AdditiveUVOffset.xy (_SECONDARY_UVS_ADDITIVE_OFFSET)
  'sec_uv',
  'par_st',
  // _ParallaxTexSpeed.xy, _Layers (at most 8), _StartOffset
  'par_a',
  // _OffsetStep, _ParallaxIntensity, _ParallaxIntensity_Step, _IridescenceTiling
  'par_b',
  // unused: _ParallaxColor
  'par_color',
  // _IridescenceAxesMultiplier.xyz, _IridescenceColorInfluence (uniform)
  'irid',
  // _LookupMaxScale, _LookupRotationMultiplier, _LookupRadialDisplacementScale, _LookupXYZDisplacementScale
  'lk_a',
  // _LookupEmissiveModulationStrength
  'lk_b',
  'lk_scale_map',
  'lk_rot_map',
  'lk_radial_map',
  'lk_x_map',
  'lk_y_map',
  'lk_z_map',
  'lk_emis_map',
  // _SDFPointIntensity, _SDFNegativeIntensity, _SDFNoiseIntensity (uniform), _SDFNoiseScale (uniform)
  'sdf_a',
  'sdf_off',
  'sdf_pan',
  // the 3D atlas of _SDFNoiseTex: width, height, depth, tilesX
  'atl6',
  'atl6b',
  // the 3D atlas of _VertexDisplacement3DTexture
  'atl7',
  'atl7b',
  // _EmissionGradientPanningSpeed, _EmissionGradientPosition (uniform), _EmissionGradientIntensity (uniform), 0
  'grad',
  'grad_st',
  // _VertexDisplacementMaskMultiplier, _VertexDisplacementMaskOffset, _VertexDisplacement3DTexScale
  'vd',
  'vd_st',
  'vd_speed',
  'vd3_off',
  'vd3_pan',
  // _RimOffset, _RimScale, _RimCameraDistanceOffset, _RimCameraDistanceScale
  'rim',
  // _RimDarkening, _RimSmoothness
  'rim2',
  // unused: _RimLightColor
  'rim_light',
  // _RimLightIntensity, _RimLightEdgeStart, _RimLightBloomIntensity
  'rim_light2',
  // _DissolveAxisVector.xyz, _DissolveOffset
  'dissolve',
  // _DissolveStartValue, _DissolveEndValue, _DissolveProgress (uniform), _InvertDissolve
  'dissolve2',
  // a = 0 without DISSOLVE_COLOR
  'dissolve_color',
  // _DissolveColorIntensity, _CutColorFalloff, _CutColorBacksideFalloff, space (0 object, 1 world, 2 world centered)
  'dissolve3',
  // _ThresholdAngle
  'em_angle',
  // _FlipbookColumns, _FlipbookRows, _FlipbookNonloopableFrames, _FlipbookSpeed
  'flipbook',
  // unused: _StartTime
  'flipbook2',
] as const;

/** Slots of _ColorsArray: the one material that reads it uses 7. */
export const SIMPLE_LIT_COLOR_SLOTS = 16;

// A Texture3D from its atlas (slice k in tile (k mod tilesX, k / tilesX), each tile with a one texel repeat border). The
// atlas is upside down in the pack, hence v = 1 - v.
const ATLAS_3D_CHUNK = /* glsl */ `
vec4 atlasSlice(sampler2D t, vec4 dims, vec2 atlas, float z, vec2 f) {
  float ty = floor(z / dims.w);
  vec2 tile = vec2(z - ty * dims.w, ty) * (dims.xy + 2.0);
  vec2 uv = (tile + 1.0 + f * dims.xy) / atlas;
  return textureLod(t, vec2(uv.x, 1.0 - uv.y), 0.0);
}

vec4 atlas3d(sampler2D t, vec4 dims, vec2 atlas, vec3 uvw) {
  vec2 f = fract(uvw.xy);
  float zf = uvw.z * dims.z - 0.5;
  float z0 = floor(zf);
  float tz = zf - z0;
  float za = z0 - floor(z0 / dims.z) * dims.z;
  float zb = za + 1.0 - floor((za + 1.0) / dims.z) * dims.z;
  return mix(atlasSlice(t, dims, atlas, za, f), atlasSlice(t, dims, atlas, zb, f), tz);
}
`;

const VARYINGS = /* glsl */ `
#if defined(SL_DIRT_OCC_SEC_UV) || defined(SL_EM_MASK_UV2) || defined(SL_SEC_EM_MASK_UV2)
#define SL_UV2
#endif
#if defined(SL_RIMLIGHT_LERP) || defined(SL_RIMLIGHT_ADDITIVE)
#define SL_RIMLIGHT
#endif
#if (defined(SL_EMISSION) && !defined(SL_COLOR_ARRAY)) || defined(SL_EMISSION_FLIPBOOK)
#define SL_EMISSION_TEX_COLOR
#endif
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vPplWorld;
varying vec3 vNoise;
flat varying vec3 vBaseColor;
flat varying vec3 vPplColor;
#ifdef SL_EMISSION_TEX_COLOR
flat varying vec4 vEmissionTexColor;
#endif
#ifdef SL_VERTEX_EMISSION
flat varying vec4 vEmissionColor;
#endif
#ifdef SL_PARALLAX
flat varying vec4 vParallaxColor;
#endif
#ifdef SL_RIMLIGHT
flat varying vec4 vRimLightColor;
#endif
#ifdef SL_LIGHTMAP
varying vec2 vUvLm;
#endif
#ifdef SL_UV2
varying vec2 vUv2;
#endif
#ifdef SL_TEX3D_EMISSION
varying float vLkEmis;
#endif
#ifdef SL_COLOR_ARRAY
varying vec4 vArrayColor;
#endif
#ifdef SL_RIM_DIM
varying float vRimDim;
#endif
#ifdef SL_EMISSION_ANGLE
varying float vEmAngle;
#endif
#ifdef SL_EMISSION_FLIPBOOK
varying vec2 vFbUv;
varying vec4 vFbW;
#endif
#ifdef SL_DISSOLVE
varying vec3 vDissolvePos;
#endif
uniform float _StageTime;
uniform float _TimeOffset;
`;

export const SIMPLE_LIT_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${UNITY_VERTEX_CHUNK}
${STAGE_GAMMA_TO_LINEAR}
${paramArrayChunk(SIMPLE_LIT_PARAMS)}
${VARYINGS}
attribute vec4 color;
attribute vec2 uv1;
uniform vec3 _Color;
uniform vec3 _PrivatePointLightColor;
uniform vec3 _EmissionTexColor;
uniform float _EmissionTexColorAlpha;
uniform vec3 _EmissionColor;
uniform float _EmissionColorAlpha;
uniform vec3 _ParallaxColor;
uniform float _ParallaxColorAlpha;
uniform vec3 _RimLightColor;
uniform float _RimLightColorAlpha;
uniform float _DisplacementStrength;
uniform vec3 _DisplacementAxisMultiplier;
uniform float _SpectrogramData;
uniform float _StartTime;
uniform float _MeshPackingId;
uniform vec4 _LightmapST;
#ifdef SL_VDISP_MASK
uniform sampler2D _VertexDisplacementMask;
#endif
#ifdef SL_VDISP_MASK_3D
uniform sampler2D _VertexDisplacement3DTexture;
${ATLAS_3D_CHUNK}
#endif
#ifdef SL_TEX3D_LOOKUP
// The grid cell's TextureProcessor3D texel (0 to 1) and _LookupGridObjectSpacePivot (scene space)
uniform vec4 _LookupTexel;
uniform vec3 _LookupGridObjectSpacePivot;
#endif
#ifdef SL_COLOR_ARRAY
uniform vec4 _ColorsArray[${SIMPLE_LIT_COLOR_SLOTS}];
uniform float _ColorsArrayOffset;
uniform float _ColorsArrayLength;
#endif

void main() {
  mat4 world = unityWorld();
  vec3 localPos = toUnity(position);
  vec3 localNormal = toUnity(normal);
  vec3 op = localPos;
#ifdef SL_DISPLACEMENT
  float dispS = _DisplacementStrength;
  vec3 dispAxes = toUnity(_DisplacementAxisMultiplier);
  // VERTEXDISPLACEMENT_MASK pans on _TimeOffset alone: every masked material has _CUSTOM_TIME_FREEZE
#if defined(SL_VDISP_MASK)
  vec2 uvVm = uv1 * M_vd_st.xy + M_vd_st.zw + (M_vd_speed.xy * (0.05 * _TimeOffset)) * M_vd_st.xy;
  vec3 vdM = textureLod(_VertexDisplacementMask, uvVm, 0.0).xyz * M_vd.x + M_vd.y;
#elif defined(SL_VDISP_MASK_3D)
  vec3 uvwVm = (world * vec4(localPos, 1.0)).xyz * M_vd.z + M_vd3_pan.xyz * (0.1 * _TimeOffset) + M_vd3_off.xyz;
  vec3 vdM = atlas3d(_VertexDisplacement3DTexture, M_atl7, M_atl7b.xy, uvwVm).xyz * M_vd.x + M_vd.y;
#else
  vec3 vdM = vec3(1.0);
#endif
#ifdef SL_DISPLACEMENT_SPATIAL
#ifdef SL_DISPLACEMENT_BIDIR
  vec3 dispV = color.xyz * 2.0 - 1.0;
#else
  vec3 dispV = color.xyz * dispS;
#endif
  op += dispV * vdM * dispAxes * dispS;
#else
  float dispK = color.z * dispS;
#ifdef SL_SPECTRO_FLAT
  dispK *= _SpectrogramData;
#endif
  op += dispK * vdM * dispAxes * localNormal;
#endif
#endif
  vec3 on = localNormal;
#ifdef SL_TEX3D_LOOKUP
  vec4 lkT = _LookupTexel * 2.0 - 1.0;
  float lkScl = pow(M_lk_a.x, dot(M_lk_scale_map, lkT));
  float lkAng = 6.28318977 * M_lk_a.y * dot(M_lk_rot_map, lkT);
  float lkS = sin(lkAng);
  float lkC = cos(lkAng);
  vec3 lkP = op * lkScl;
  op = vec3(lkC * lkP.x - lkS * lkP.y, lkS * lkP.x + lkC * lkP.y, lkP.z);
  on = vec3(lkC * on.x - lkS * on.y, lkS * on.x + lkC * on.y, on.z);
  // radial: from the pivot toward the object origin (the 1e-3 is the game's)
  vec3 lkPv = vec3(0.001) - toUnity(_LookupGridObjectSpacePivot);
  float lkPd = length(lkPv);
  vec3 lkPn = lkPd > 1e-8 ? lkPv / lkPd : vec3(0.0);
  float lkRad = lkPd * pow(M_lk_a.z, dot(M_lk_radial_map, lkT)) - lkPd;
  op += lkPn * lkRad + M_lk_a.w * vec3(dot(M_lk_x_map, lkT), dot(M_lk_y_map, lkT), dot(M_lk_z_map, lkT));
#endif
#ifdef SL_SPH_NORMAL
  on = on * (1.0 - M_disp2.z) + (op + M_sph.xyz) * M_disp2.z;
#endif
  vec3 wp = (world * vec4(op, 1.0)).xyz;
  gl_Position = unityClip(wp);
  vWorldPos = wp;
  // Normalized per vertex; without PRECISE_NORMAL the fragment takes the interpolated (shorter) vector as it is
  vWorldNormal = normalize(unityNormal(world, on));
#ifdef SL_RIM_DIM
  float rdNv = dot(normalize(unityToCamera(wp)), vWorldNormal);
#ifdef SL_RIM_DIM_INVERT
  vRimDim = clamp(M_rim.x + rdNv, 0.0, 1.0);
#else
  vRimDim = clamp(1.0 + M_rim.x - rdNv, 0.0, 1.0);
#endif
#endif
#ifdef SL_EMISSION_ANGLE
  float eaNv = abs(dot(normalize(unityToCamera(wp)), vWorldNormal));
  float eaT = clamp((eaNv - 0.05) * (1.0 / (M_em_angle.x - 0.05)), 0.0, 1.0);
  vEmAngle = eaT * eaT * (3.0 - 2.0 * eaT);
#endif
#ifdef SL_EMISSION_FLIPBOOK
  // The first playthrough runs to the end, then loops past the nonloopable frames
  float cols = M_flipbook.x;
  float rows = M_flipbook.y;
  float nonloop = M_flipbook.z;
  float total = trunc(cols * rows);
  float loopN = trunc(total - nonloop);
  float tt = _StageTime + _TimeOffset - _StartTime;
  float ft = M_flipbook.w * tt;
  float x = ft - nonloop;
  float sd = loopN * x >= -(loopN * x) ? loopN : -loopN;
  float fr = ft < total ? ft : sd * fract(x / sd) + nonloop;
  float q = floor(fr) / cols;
  float col = (q >= -q ? fract(abs(q)) : -fract(abs(q))) * cols;
  float row = rows - 1.0 - floor(fr / cols);
  vFbUv = (vec2(col, row) + uv) / vec2(cols, rows);
  float f = fract(fr);
#ifdef SL_EMISSION_FLIPBOOK_BLEND
  vec4 w = vec4(
    max(1.0 - 3.0 * f, 0.0),
    max(1.0 - abs(3.0 * f - 1.0), 0.0),
    max(1.0 - abs(3.0 * f - 2.0), 0.0),
    max(3.0 * f - 2.0, 0.0)
  );
#else
  vec4 w = f < 0.25
    ? vec4(1.0, 0.0, 0.0, 0.0)
    : f < 0.5 ? vec4(0.0, 1.0, 0.0, 0.0) : f < 0.75 ? vec4(0.0, 0.0, 1.0, 0.0) : vec4(0.0, 0.0, 0.0, 1.0);
#endif
  vFbW = 0.01 >= uv.x + uv.y ? vec4(0.0) : w;
#endif
  vUv = uv;
  vColor = color;
  vPplWorld = M_ppl_pos.w > 0.5 ? (world * vec4(M_ppl_pos.xyz, 1.0)).xyz : M_ppl_pos.xyz;
  vNoise = gameNoiseCoord(gl_Position, world[3].xy);
  vBaseColor = stageGammaToLinear(_Color);
  vPplColor = stageGammaToLinear(_PrivatePointLightColor);
#ifdef SL_EMISSION_TEX_COLOR
  vEmissionTexColor = vec4(stageGammaToLinear(_EmissionTexColor), _EmissionTexColorAlpha);
#endif
#ifdef SL_VERTEX_EMISSION
  vEmissionColor = vec4(stageGammaToLinear(_EmissionColor), _EmissionColorAlpha);
#endif
#ifdef SL_PARALLAX
  vParallaxColor = vec4(stageGammaToLinear(_ParallaxColor), _ParallaxColorAlpha);
#endif
#ifdef SL_RIMLIGHT
  vRimLightColor = vec4(stageGammaToLinear(_RimLightColor), _RimLightColorAlpha);
#endif
#ifdef SL_LIGHTMAP
  vUvLm = uv1 * _LightmapST.xy + _LightmapST.zw;
#endif
#ifdef SL_UV2
  vUv2 = uv1;
#endif
#ifdef SL_TEX3D_EMISSION
  vLkEmis = 0.5 * M_lk_b.x * (1.0 + dot(M_lk_emis_map, lkT));
#endif
#ifdef SL_COLOR_ARRAY
  int caN = min(int(_ColorsArrayLength), ${SIMPLE_LIT_COLOR_SLOTS});
  vArrayColor = vec4(0.0);
  if (caN > 0) {
    vec4 slot = _ColorsArray[clamp(int(floor(uv1.x * 10.0 + uv1.y + _ColorsArrayOffset + 0.5)), 0, caN - 1)];
    vArrayColor = vec4(stageGammaToLinear(slot.rgb), slot.a);
  }
#endif
#ifdef SL_DISSOLVE
  vDissolvePos = M_dissolve3.w > 1.5 ? wp - world[3].xyz : M_dissolve3.w > 0.5 ? wp : op;
#endif
#ifdef SL_MESH_PACKING
  // Renderers share one packed mesh: the vertices of another _MeshPackingId collapse
  if (_MeshPackingId >= 0.0 && abs(uv1.y - _MeshPackingId) > 0.1) gl_Position = vec4(0.0);
#endif
}
`;

export const SIMPLE_LIT_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${paramArrayChunk(SIMPLE_LIT_PARAMS)}
${VARYINGS}
${BLEND_FOLD_CHUNK}
uniform vec3 _DirectionalLightDirections[5];
uniform vec3 _DirectionalLightColors[5];
uniform vec3 _DirectionalLightPositions[5];
uniform float _DirectionalLightRadii[5];
uniform float _EmissionBrightness;
uniform float _EmissionMaskIntensity;
uniform float _SecondaryEmissionMaskIntensity;
uniform float _DistortionStrength;
uniform float _OcclusionDetailIntensity;
uniform float _IridescenceColorInfluence;
uniform float _EmissionGradientPosition;
uniform float _EmissionGradientIntensity;
uniform float _SDFNoiseIntensity;
uniform float _SDFNoiseScale;
uniform float _DissolveProgress;
#ifdef SL_DIFFUSE_TEX
uniform sampler2D _DiffuseTexture;
#endif
#if (defined(SL_EMISSION) && !defined(SL_MPM_EMISSION) && !defined(SL_EMISSION_SDF)) || defined(SL_EMISSION_FLIPBOOK)
uniform sampler2D _EmissionTex;
#endif
#ifdef SL_EMISSION
uniform sampler2D _EmissionMask;
#endif
#ifdef SL_SEC_EMISSION_MASK
uniform sampler2D _SecondaryEmissionMask;
#endif
#ifdef SL_DIRT_OCCLUSION
uniform sampler2D _DirtTex;
#endif
#ifdef SL_DISTORTION
uniform sampler2D _DistortionTex;
#endif
#ifdef SL_MPM
uniform sampler2D _MetalSmoothnessTex;
#endif
#ifdef SL_EMISSION_SDF
uniform sampler2D _SDFNoiseTex;
// Scene space position, sqrtRadius
uniform vec4 _SDFPointArray[4];
${ATLAS_3D_CHUNK}
#endif
#ifdef SL_OCCL_DETAIL
uniform sampler2D _DirtDetailTex;
#endif
#ifdef SL_EMISSION_GRADIENT
uniform sampler2D _EmissionGradientTex;
#endif
#ifdef SL_PARALLAX
uniform sampler2D _ParallaxMap;
#endif
#ifdef SL_LIGHTMAP
${BAKED_LIGHTMAP_CHUNK}
#endif
#ifdef SL_REFLECTION_PROBE
uniform samplerCube _ReflectionProbeTexture1;
uniform samplerCube _ReflectionProbeTexture2;
uniform vec3 _ReflectionProbePosition;
uniform vec3 _ReflectionProbeBoundsMin;
uniform vec3 _ReflectionProbeBoundsMax;
uniform vec4 _LightProbeLightBakeId[6];
#endif

void main() {
#ifdef SL_DISSOLVE
#if defined(SL_CULL_FRONT)
  // three draws a BackSide material with the winding swapped
  bool frontFacing = !gl_FrontFacing;
#elif defined(SL_CULL_NONE)
  // the mirrored view swaps the winding
  bool frontFacing = gl_FrontFacing != (determinant(mat3(viewMatrix)) < 0.0);
#else
  bool frontFacing = gl_FrontFacing;
#endif
  vec3 dsAxis = M_dissolve.xyz * inversesqrt(dot(M_dissolve.xyz, M_dissolve.xyz));
#ifdef SL_DISSOLVE_PROGRESS
  vec3 dsDir = dsAxis * (_DissolveProgress < -0.001 ? -1.0 : 1.0);
  float dsOff = abs(_DissolveProgress) * (M_dissolve2.y - M_dissolve2.x) + M_dissolve2.x;
#else
  vec3 dsDir = dsAxis;
  float dsOff = M_dissolve.w;
#endif
  float dissolveD = (dot(vDissolvePos, dsDir) - dsOff) * (M_dissolve2.w > 0.5 ? -1.0 : 1.0);
  if (dissolveD < 0.0) discard;
#endif
#ifdef SL_PRECISE_NORMAL
  vec3 n = normalize(vWorldNormal);
#else
  vec3 n = vWorldNormal;
#endif
  float metallic = M_a.x;
  vec2 uvBase = vUv * M_c.zw;
#ifdef SL_MPM
  vec4 mpm = texture2D(_MetalSmoothnessTex, uvBase * M_mpm_st.xy + M_mpm_st.zw);
#endif
#if defined(SL_MPM_SMOOTH_A)
  float s = mpm.a * M_a.y;
#elif defined(SL_MPM_SMOOTH_G)
  float s = (1.0 - mpm.g) * M_a.y;
#else
  float s = M_a.y;
#endif
  float s2 = s * s;
  float s4 = s2 * s2;
  bool enableDiffuse = M_b.y > 0.5;
  bool enableSpecular = M_b.z > 0.5;
  bool falloff = M_b.w > 0.5;
  vec3 diffuseSum = vec3(0.0);
  vec3 specSum = vec3(0.0);
  vec3 view = normalize(unityFromCamera(vWorldPos));
  vec3 r = view - 2.0 * dot(view, n) * n;
  for (int k = 0; k < 5; k++) {
    vec3 dir = toUnity(_DirectionalLightDirections[k]);
    vec3 lightCol = _DirectionalLightColors[k];
    float fall = 1.0;
    if (falloff) {
      vec3 dp = vWorldPos - toUnity(_DirectionalLightPositions[k]);
      float rad = _DirectionalLightRadii[k];
      fall = 1.0 / (dot(dp, dp) / max(rad * rad, 1e-6) * 25.0 + 1.0);
    }
    if (enableDiffuse) {
      float dnl = dot(n, dir);
#ifdef SL_BOTH_SIDES
      dnl = dnl < 0.0 ? dnl * -M_d.x : dnl;
#else
      dnl = max(0.0, dnl);
#endif
      diffuseSum += dnl * lightCol * fall;
    }
    if (enableSpecular) {
      vec3 ddv = dir - r;
      float w = clamp(1.0 - dot(ddv, ddv) * 250.0 * s4, 0.0, 1.0);
      w = w * w;
      w = w * w;
      w = w * w;
      specSum += lightCol * (w * 500.0 * s4) * fall;
    }
  }
  vec3 baseColor = vBaseColor;
  if (M_c.x > 0.5) {
    vec3 l = vPplWorld - vWorldPos;
    float d2 = max(1e-5, dot(l, l));
#ifdef SL_BOTH_SIDES
    diffuseSum += (abs(dot(n, l * inversesqrt(d2))) / d2) * vPplColor * M_c.y;
#else
    diffuseSum += (max(0.0, dot(n, l * inversesqrt(d2))) / d2) * vPplColor * M_c.y;
#endif
  }
#ifdef SL_LIGHTMAP
  // The lightmap is the diffuse: no LIGHTMAP material enables DIFFUSE or SPECULAR
  diffuseSum += bakedLightmap(vUvLm);
#endif
  vec3 albedo = baseColor;
#ifdef SL_VERTEX_COLOR
  albedo *= vColor.rgb;
#endif
  vec3 difTint = vec3(1.0);
#ifdef SL_DIFFUSE_TEX
  difTint = texture2D(_DiffuseTexture, uvBase * M_diffuse_st.xy + M_diffuse_st.zw).rgb;
  albedo *= difTint;
#endif
#ifdef SL_GROUND_FADE
  float gFade = 1.0 - clamp(-vWorldPos.y * M_d.y + M_d.z, 0.0, 1.0);
  albedo *= gFade;
#endif
#ifdef SL_DIRT_OCCLUSION
#ifdef SL_DIRT_OCC_SEC_UV
  vec2 uvDo = vUv2 * M_dirt_st.xy + M_dirt_st.zw;
#else
  vec2 uvDo = uvBase * M_dirt_st.xy + M_dirt_st.zw;
#endif
  float dirtOcc = mix(1.0, texture2D(_DirtTex, uvDo).r, M_h.y);
#endif
  vec3 col;
  if (enableSpecular) {
    vec3 f0 = mix(vec3(0.04), enableDiffuse ? albedo * diffuseSum : albedo, metallic) * M_a.z;
#ifdef SL_GROUND_FADE
    f0 *= gFade;
#endif
#ifdef SL_DIRT_OCC_SPEC
    f0 *= dirtOcc;
#endif
    col = albedo * diffuseSum * (0.96 * (1.0 - metallic)) + f0 * specSum;
  } else {
    col = albedo * (1.0 - metallic) * diffuseSum;
  }
  vec3 ambient = albedo * max(vec3(M_a.w), M_nominal_diffuse.rgb * M_b.x);
#ifdef SL_REFLECTION_PROBE
#ifdef SL_PROBE_STATIC
  // REFLECTION_STATIC: the game's ray is worldPos + worldNormal, unnormalized
  vec3 pd = vWorldPos + n;
#else
  vec3 pd = r;
#endif
#ifdef SL_PROBE_BOX
  vec3 pbA = toUnity(_ReflectionProbeBoundsMin);
  vec3 pbB = toUnity(_ReflectionProbeBoundsMax);
  vec3 pbMin = min(pbA, pbB);
  vec3 pbMax = max(pbA, pbB);
  vec3 pbOrigin = toUnity(_ReflectionProbePosition);
#ifdef SL_PROBE_BOX_OFFSET
  pbMin -= M_f.xyz;
  pbMax += M_f.xyz;
  pbOrigin += M_g.xyz;
#endif
  vec3 pbBound = mix(pbMin, pbMax, vec3(greaterThan(pd, vec3(0.0))));
  vec3 pbT3 = (pbBound - vWorldPos) / pd;
  vec3 sampleDir = pd * min(pbT3.z, min(pbT3.y, pbT3.x)) + (vWorldPos - pbOrigin);
#else
  vec3 sampleDir = pd;
#endif
#if defined(SL_ANTIFLICKER) || defined(SL_RIM_DIM)
  float cameraDistance = length(vWorldPos - toUnity(gameCameraPosition()));
#endif
#ifdef SL_ANTIFLICKER
  // Within the distance band, screen space normal variance raises the roughness
  float aff = clamp((M_h.x - cameraDistance) * M_g.w, 0.0, 1.0) * M_f.w;
  vec3 dnx = dFdx(n);
  vec3 dny = dFdy(n);
  float afM = min(max(dot(dnx, dnx), dot(dny, dny)), 1.0);
  float pS = mix(s, min(1.0 - pow(afM, 0.333), s), aff);
#else
  float pS = s;
#endif
#ifdef SL_RIM_DIM
  float rimF = (max(0.0, cameraDistance - M_rim.z) * M_rim.w + M_rim.y) * vRimDim;
  pS = clamp(pS - M_rim2.y * rimF, 0.0, 1.0);
#endif
  float pr = 1.0 - pS;
  float pMip = pr * (1.7 - 0.7 * pr) * 6.0;
  vec3 pc1 = textureLod(_ReflectionProbeTexture1, sampleDir, pMip).rgb;
  vec3 pc2 = textureLod(_ReflectionProbeTexture2, sampleDir, pMip).rgb;
  // Per channel a bake group: min(c, .5) * bakeId.rgb + (max(c - .5, 0) * bakeId.w)^2, summed
  vec3 pLow = min(pc1, vec3(0.5));
  vec3 pSq = max(pc1 - 0.5, vec3(0.0))
    * vec3(_LightProbeLightBakeId[0].w, _LightProbeLightBakeId[1].w, _LightProbeLightBakeId[2].w);
  pSq *= pSq;
  vec3 probe = pLow.x * _LightProbeLightBakeId[0].rgb + vec3(pSq.x);
  probe += pLow.y * _LightProbeLightBakeId[1].rgb + vec3(pSq.y);
  probe += pLow.z * _LightProbeLightBakeId[2].rgb + vec3(pSq.z);
  pLow = min(pc2, vec3(0.5));
  pSq = max(pc2 - 0.5, vec3(0.0))
    * vec3(_LightProbeLightBakeId[3].w, _LightProbeLightBakeId[4].w, _LightProbeLightBakeId[5].w);
  pSq *= pSq;
  probe += pLow.x * _LightProbeLightBakeId[3].rgb + vec3(pSq.x);
  probe += pLow.y * _LightProbeLightBakeId[4].rgb + vec3(pSq.y);
  probe += pLow.z * _LightProbeLightBakeId[5].rgb + vec3(pSq.z);
  probe = clamp(probe * 2.0, vec3(0.0), vec3(1.0)) * M_e.x;
  vec3 pBase = baseColor;
#ifdef SL_VERTEX_COLOR
  pBase *= vColor.rgb;
#endif
#ifdef SL_DIFFUSE_TEX
  pBase *= difTint;
#endif
#ifdef SL_PROBE_PRECISE
  float pLuma = dot(vec3(0.33), probe);
  float pK = metallic * metallic * 2.5 + 1.0;
  float pT = clamp(metallic - (pLuma * pK) * (pLuma * pK) * 0.1, 0.0, 1.0);
  float pCmax = max(pBase.r, max(pBase.g, pBase.b));
  float pSat = (pCmax - min(pBase.r, min(pBase.g, pBase.b))) / max(pCmax, 1e-5);
  float pG = pSat * metallic;
  probe = mix(probe, vec3(pLuma * pK), max(pG, M_e.y));
  probe *= (pT * max(pSat, 0.95)) * (pBase * (pG * M_e.z + 1.0) - 1.0) + 1.0;
  probe *= max((1.0 - pSat) * M_e.w * max(M_e.z, 1.0) * pBase * metallic, vec3(1.0));
  ambient *= (1.0 + pSat) * (1.0 - metallic);
#else
#ifdef SL_GROUND_FADE
  vec3 pCol = pBase * gFade;
#else
  vec3 pCol = pBase;
#endif
  probe *= mix(vec3(1.0), pCol, metallic) * (2.0 * (0.2 + 0.8 * metallic));
#endif
#ifdef SL_RIM_DIM
  probe *= 1.0 - M_rim2.x * rimF;
#endif
  probe *= pS;
#ifdef SL_GROUND_FADE
  probe *= gFade;
#endif
  col += ambient;
  col += probe;
#else
  col += ambient;
#endif
  float rimBloom = 0.0;
#ifdef SL_RIMLIGHT
  float rimD = 1.0 - abs(dot(n, view));
  float rimK = clamp((rimD - M_rim_light2.y) * (1.0 / (1.0 - M_rim_light2.y)), 0.0, 1.0);
  rimK = rimK * rimK * (3.0 - 2.0 * rimK);
  float rimI = M_rim_light2.x * vRimLightColor.a;
#ifdef SL_RIMLIGHT_ADDITIVE
  col += vRimLightColor.rgb * (rimK * rimI * rimI);
#else
  col = mix(col, vRimLightColor.rgb * rimI, rimK);
#endif
  rimBloom = rimI * rimK * M_rim_light2.z;
#endif
  vec2 uvSec = uvBase + M_sec_uv.xy;
#ifdef SL_MPM_OCCLUSION
  col *= mix(1.0, mpm.b, M_h.y);
#endif
#ifdef SL_OCCL_DETAIL
#ifdef SL_OCCL_DETAIL_SEC_UV
  vec2 uvDd = uvSec * M_dd_st.xy + M_dd_st.zw;
#else
  vec2 uvDd = uvBase * M_dd_st.xy + M_dd_st.zw;
#endif
  float detOcc = mix(1.0, texture2D(_DirtDetailTex, uvDd).r, _OcclusionDetailIntensity);
#ifdef SL_OCCL_BEFORE_EMISSION
  col *= detOcc;
#endif
#endif
#if defined(SL_DIRT_OCCLUSION) && defined(SL_OCCL_BEFORE_EMISSION) && !defined(SL_DIRT_OCC_SPEC)
  col *= dirtOcc;
#endif
#ifdef SL_ACES_BEFORE_EMISSIVE
  col = gameAces(col);
#endif
  float bloomA = rimBloom;
  float fogScaleMul = 1.0;
  // _TimeOffset alone with _CUSTOM_TIME_FREEZE (fog2.w = 0); the emission chain runs on _Time.x = t / 20
  float tPan = _TimeOffset + _StageTime * M_fog2.w;
  float tE = 0.05 * tPan;
#ifdef SL_EMISSION
#ifdef SL_DISTORTION
  vec2 uvD = uvBase * M_dist_st.xy + M_dist_st.zw + (M_dist.zw * tPan) * M_dist_st.xy * 0.1;
  vec2 dTex = texture2D(_DistortionTex, uvD).xy;
  vec2 uvE0 = uvBase + (dTex * (_DistortionStrength * 0.1) * M_dist.xy) * 2.0 - 1.0;
#else
  vec2 uvE0 = uvBase;
#endif
#if defined(SL_MPM_EMISSION)
  vec2 eTex = vec2(mpm.g);
#elif defined(SL_EMISSION_SDF)
  float sdfAdd = 0.0;
  float sdfNeg = 1.0;
  for (int k = 0; k < 4; k++) {
    vec4 sdfPoint = _SDFPointArray[k];
    vec3 dS = vWorldPos - toUnity(sdfPoint.xyz);
    float sS = max(abs(sdfPoint.w) - pow(max(dot(dS, dS), 1e-12), 0.25), 0.0);
    if (sdfPoint.w < 0.0) {
      sdfNeg *= clamp(1.0 - sS * M_sdf_a.y, 0.0, 1.0);
    } else {
      sdfAdd += sS * M_sdf_a.x;
    }
  }
  vec3 uvwS = vWorldPos * _SDFNoiseScale + M_sdf_pan.xyz * tPan + M_sdf_off.xyz;
  vec2 eTex = vec2(sdfAdd * sdfNeg + atlas3d(_SDFNoiseTex, M_atl6, M_atl6b.xy, uvwS).x * _SDFNoiseIntensity);
#else
#ifdef SL_EMISSION_SEC_UV
  vec2 uvT = uvSec * M_em_tex_st.xy + M_em_tex_st.zw + (M_em_speed.xy * tE) * M_em_tex_st.xy;
#else
  vec2 uvT = uvE0 * M_em_tex_st.xy + M_em_tex_st.zw + (M_em_speed.xy * tE) * M_em_tex_st.xy;
#endif
  vec2 eTex = texture2D(_EmissionTex, uvT).xy;
#endif
#ifdef SL_EM_MASK_UV2
  vec2 uvM = vUv2 * M_em_mask_st.xy + M_em_mask_st.zw + (M_em_speed.zw * tE) * M_em_mask_st.xy;
#else
  vec2 uvM = uvBase * M_em_mask_st.xy + M_em_mask_st.zw + (M_em_speed.zw * tE) * M_em_mask_st.xy;
#endif
  vec2 mTex = texture2D(_EmissionMask, uvM).xy;
#ifdef SL_EMISSION_MASK_ADD
  vec2 mE = vec2(1.0);
  if (M_em_b.z > 0.5) eTex += mTex * _EmissionMaskIntensity;
#else
  vec2 mE = M_em_b.z > 0.5 ? mTex * _EmissionMaskIntensity + (1.0 - _EmissionMaskIntensity) : vec2(1.0);
#endif
#ifdef SL_SEC_EMISSION_MASK
#ifdef SL_SEC_EM_MASK_UV2
  vec2 uvSm = vUv2 * M_em_sec_st.xy + M_em_sec_st.zw + (M_em_sec_speed.xy * tE) * M_em_sec_st.xy;
#else
  vec2 uvSm = uvBase * M_em_sec_st.xy + M_em_sec_st.zw + (M_em_sec_speed.xy * tE) * M_em_sec_st.xy;
#endif
  vec2 sTex = texture2D(_SecondaryEmissionMask, uvSm).xy;
  mE *= sTex * _SecondaryEmissionMaskIntensity + (1.0 - _SecondaryEmissionMaskIntensity);
#endif
  vec2 eE = eTex * mE * _EmissionBrightness;
#ifdef SL_EMISSION_ANGLE
  eE *= vEmAngle;
#endif
#ifdef SL_VE_MULT_ADD
  eE *= vColor.a;
#endif
#ifdef SL_COLOR_ARRAY
  vec4 eTint = vArrayColor;
#else
  vec4 eTint = vEmissionTexColor;
#endif
#ifdef SL_TEX3D_EMISSION
  eTint.a *= vLkEmis;
#endif
  float wbE = eE.y * eE.y * eTint.a;
#ifdef SL_EMISSION_GRADIENT
  float gradV = fract(_EmissionGradientPosition + M_grad.x * tE);
  vec3 gradC = texture2D(_EmissionGradientTex, vec2(eE.y * M_grad_st.x, gradV * M_grad_st.y)).rgb;
  col += clamp(eE.x * gradC, vec3(0.0), vec3(1.0)) * _EmissionGradientIntensity;
  bloomA = M_em_a.z * _EmissionGradientIntensity;
#else
#ifdef SL_EMISSION_WB
  float wbT = wbE * M_em_a.w;
  col += clamp(
    eTint.rgb * (eE.x * eTint.a) + vec3(wbT * wbT * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD),
    vec3(0.0),
    vec3(1.0)
  );
#else
  col += eTint.rgb * (eE.x * eTint.a);
#endif
  bloomA = wbE * 3.5 * M_em_a.z;
#endif
  fogScaleMul = 1.0 - M_em_b.x * eE.x * eTint.a;
#endif
#ifdef SL_EMISSION_FLIPBOOK
  vec4 fbT = texture2D(_EmissionTex, vFbUv * M_em_tex_st.xy + M_em_tex_st.zw);
  float fbE = dot(fbT, vFbW) * _EmissionBrightness;
  col += vEmissionTexColor.rgb * (fbE * vEmissionTexColor.a);
  bloomA = fbE * fbE * vEmissionTexColor.a * 3.5 * M_em_a.z;
  fogScaleMul = 1.0 - M_em_b.x * fbE * vEmissionTexColor.a;
#endif
#ifdef SL_VERTEX_EMISSION
  float kE = clamp((vColor.g - M_em_v.x) / max(1e-5, 1.0 - M_em_v.x), 0.0, 1.0);
  kE = kE * kE * (3.0 - 2.0 * kE) * M_em_v.y;
  vec4 cE = vEmissionColor * vEmissionColor.a;
  float bE = kE * cE.a;
  float wbA = bE * vColor.a * M_em_v.w;
  col += clamp(
    cE.rgb * kE + vec3(wbA * wbA * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD),
    vec3(0.0),
    vec3(1.0)
  );
#ifdef SL_VE_MULT_ADD
  bloomA += vColor.g * vColor.g * vEmissionColor.a * M_em_v.z;
#else
  bloomA += vColor.a * vColor.a * vEmissionColor.a * M_em_v.z;
#endif
  fogScaleMul -= M_em_b.x * bE;
#endif
#ifdef SL_PARALLAX
  // _Layers samples along the (reflected) view; PARALLAX_IRIDESCENCE cycles a rainbow's channels per layer
  vec2 uvPar = uvBase * M_par_st.xy + M_par_st.zw + ((0.05 * tPan) * M_par_a.xy) * M_par_st.xy;
#ifdef SL_PARALLAX_REFL
  vec2 dirP = r.xy;
#else
  vec2 dirP = view.xy;
#endif
#ifdef SL_PARALLAX_IRID
  float ph = fract(dot(r, M_irid.xyz) * M_par_b.w);
  vec3 kIr = clamp(abs(fract(vec3(ph) + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, vec3(0.0), vec3(1.0));
  vec3 rainbow = kIr * kIr * (3.0 - 2.0 * kIr);
  vec3 acc = vec3(0.0);
#else
  float acc = 0.0;
#endif
  for (int ip = 0; ip < 8; ip++) {
    float fi = float(ip);
    if (fi >= M_par_a.z) break;
    float sP = texture2D(_ParallaxMap, uvPar + (M_par_b.x * fi + M_par_a.w) * dirP).r;
    float wP = M_par_b.z * fi + M_par_b.y;
#ifdef SL_PARALLAX_IRID
    vec3 cL = ip == 0
      ? rainbow.rgb
      : ip == 1 ? rainbow.gbr : ip == 2 ? rainbow.bgr : ip == 3 ? rainbow.rbg : ip == 4 ? rainbow.grb : rainbow.brg;
    acc += (wP * sP) * cL;
#else
    acc += wP * sP;
#endif
  }
#ifdef SL_PARALLAX_IRID
  float lum = (acc.r + acc.g + acc.b) * 0.5;
  col += mix(acc, vec3(lum) * vParallaxColor.rgb, _IridescenceColorInfluence) * vParallaxColor.a;
#else
#ifdef SL_PARALLAX_MASK_VCOL
  acc *= vColor.g;
#endif
  col += acc * vParallaxColor.rgb;
#endif
#endif
#if defined(SL_DIRT_OCCLUSION) && !defined(SL_OCCL_BEFORE_EMISSION)
  col *= dirtOcc;
  bloomA *= dirtOcc;
#endif
#if defined(SL_OCCL_DETAIL) && !defined(SL_OCCL_BEFORE_EMISSION)
  col *= detOcc;
  bloomA *= detOcc;
#endif
#ifndef SL_ACES_BEFORE_EMISSIVE
  col = gameAces(col);
#endif
  // A variant without the FOG keyword has no fog at all; inside the pre-pass the fog goes toward black
  float fogS = 0.0;
  if (M_fog.w > 0.5) {
    float sqF = unityFogSqDist(vWorldPos);
    float vis = gameFogVisibility(sqF, 1.0, M_fog.x * fogScaleMul, M_fog.y);
    if (M_fog.z > 0.5) {
#ifdef SL_FOG_SOFTEN
      float dF = sqrt(sqF);
      vis *= gameHeightFog(vWorldPos.y, M_fog2.x / (0.01 * M_h.w * dF), M_fog2.y - 0.001 * M_d.w * dF);
#else
      vis *= gameHeightFog(vWorldPos.y, M_fog2.x, M_fog2.y);
#endif
    }
    fogS = 1.0 - vis;
  }
  vec3 haze = gameInPrepass() ? vec3(0.0) : gameFogColor(gl_FragCoord.xy);
#ifdef SL_COLOR_BY_FOG
  float mF = max(haze.r, max(haze.g, haze.b));
  float hlF = min(M_color_fog.w, mF * mF * mF * M_color_fog.y * mF);
  vec3 fogC = min(vec3(M_color_fog.w), haze * M_color_fog.x * (1.0 + hlF));
  col = mix(col * M_color_fog.z + fogC, fogC, fogS);
#else
  col = mix(col, haze, fogS);
#endif
  bloomA *= 1.0 - fogS;
  col += vec3(gameBlueNoise(vNoise) * M_fog2.z);
#ifdef SL_DISSOLVE
  // DISSOLVE_COLOR's cut edge, after the fog and the dither
  float cutK = clamp(1.0 - dissolveD * M_dissolve3.y * (frontFacing ? 1.0 : M_dissolve3.z), 0.0, 1.0);
  cutK = cutK * cutK * cutK * M_dissolve_color.a;
  col = mix(col, M_dissolve3.x * M_dissolve_color.rgb, cutK);
  bloomA += cutK;
#endif
  gl_FragColor = blendFold(vec4(col, bloomA));
}
`;
