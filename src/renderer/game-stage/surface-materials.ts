// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/{material/families.rs,shaders/mirror.wgsl,shaders/depth_only.wgsl,shaders/glowing.wgsl}, changed for WebGL2/three.js
import { GAME_COMMON_CHUNK } from '../shaders/chunks';
import {
  type GameMaterialData,
  type GameShaderBuild,
  type GameStageMaterialContext,
  type GameStageResources,
  hasKeyword,
  lightColorUniforms,
  param,
  param4,
  STAGE_GAMMA_TO_LINEAR,
  textureSt,
} from './material-entry';
import {
  directionalLightUniforms,
  hasTexture,
  lightmapUniforms,
  paramArray,
  passState,
  type PassStateSource,
  textureSlots,
} from './simple-lit-material';
import { BAKED_LIGHTMAP_CHUNK, paramArrayChunk, UNITY_SPACE_CHUNK, UNITY_VERTEX_CHUNK } from './simple-lit-shader';

const OPAQUE_STATE: PassStateSource = { src: 1, dst: 0, srcA: 1, dstA: 0, zwrite: 1, cull: 2 };
const SET_DEPTH_ONLY_STATE: PassStateSource = { ...OPAQUE_STATE, zwrite: ['_ZWrite', 0], colorWrite: false };
const SIMPLE_STENCIL_STATE: PassStateSource = {
  src: 0,
  dst: 1,
  srcA: 0,
  dstA: 1,
  zwrite: 0,
  cull: ['_Cull', 2],
  colorWrite: false,
};

const MIRROR_PARAMS = [
  // _ReflectionIntensity, _BumpIntensity, 0, 0
  'a',
  'normal_st',
  // _TextureScrolling.xy, _DetailNormalTexScrolling.xy
  'scroll',
  // _DetailNormalTextureScale, _DetailNormalIntensity, 0, _DirtIntensity
  'b',
  'dirt_st',
  // _FogScale, _FogStartOffset, 0, _Metallic
  'fog',
  // _TintColor (linear)
  'tint',
] as const;

const GLOWING_PARAMS = [
  // _FogStartOffset (finite), 1 = _FogStartOffset is infinite, _FogScale, 0
  'a',
] as const;

const MIRROR_VARYINGS = /* glsl */ `
varying vec3 vWorldPos;
varying vec4 vScreenPos;
varying vec3 vNoise;
#ifdef MIRROR_NORMAL
varying vec2 vUvN;
#endif
#ifdef MIRROR_DETAIL_NORMAL
varying vec2 vUvDn;
#endif
#ifdef MIRROR_DIRT
varying vec2 vUvD;
#endif
#ifdef MIRROR_LIGHTMAP
varying vec2 vUvLm;
#endif
`;

const MIRROR_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${UNITY_VERTEX_CHUNK}
${paramArrayChunk(MIRROR_PARAMS)}
${MIRROR_VARYINGS}
attribute vec2 uv1;
uniform float _StageTime;
uniform vec4 _LightmapST;

void main() {
  mat4 world = unityWorld();
  vec3 wp = (world * vec4(toUnity(position), 1.0)).xyz;
  gl_Position = unityClip(wp);
  vWorldPos = wp;
  vScreenPos = vec4((gl_Position.xy + gl_Position.ww) * 0.5, gl_Position.zw);
  // _Time.x = t / 20
  float t20 = _StageTime / 20.0;
  vec2 uvN = uv * M_normal_st.xy + M_normal_st.zw + M_scroll.xy * t20;
#ifdef MIRROR_NORMAL
  vUvN = uvN;
#endif
#ifdef MIRROR_DETAIL_NORMAL
  vUvDn = (uvN + M_scroll.zw * t20) * M_b.x;
#endif
#ifdef MIRROR_DIRT
  vUvD = uv * M_dirt_st.xy + M_dirt_st.zw;
#endif
  vNoise = gameNoiseCoord(gl_Position, world[3].xy);
#ifdef MIRROR_LIGHTMAP
  vUvLm = uv1 * _LightmapST.xy + _LightmapST.zw;
#endif
}
`;

// The reflection is rendered with the mirrored view, so it is sampled at the fragment's plain screen position; its alpha
// is the reflected scene's bloom mask
const MIRROR_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${paramArrayChunk(MIRROR_PARAMS)}
${MIRROR_VARYINGS}
uniform sampler2D _ReflectionTex;
#ifdef MIRROR_NORMAL
uniform sampler2D _NormalTex;
#endif
#ifdef MIRROR_DIRT
uniform sampler2D _DirtTex;
#endif
#ifdef MIRROR_DIFFUSE
uniform vec3 _DirectionalLightDirections[5];
uniform vec3 _DirectionalLightColors[5];
#endif
#ifdef MIRROR_LIGHTMAP
${BAKED_LIGHTMAP_CHUNK}
#endif

void main() {
  vec2 suv = vScreenPos.xy / vScreenPos.w;
  vec2 n = vec2(0.0);
#ifdef MIRROR_NORMAL
  // AG packed normal decode (x * w); plain RGB normals have w = 1
  vec4 nt = texture2D(_NormalTex, vUvN);
  n = vec2(nt.x * nt.w, nt.y) * 2.0 - 1.0;
#ifdef MIRROR_DETAIL_NORMAL
  vec4 ndt = texture2D(_NormalTex, vUvDn);
  n = mix(n, vec2(ndt.x * ndt.w, ndt.y) * 2.0 - 1.0, M_b.y);
#endif
  vec3 vv = unityFromCamera(vWorldPos);
  suv += n * M_a.y * (-(vv.y / max(length(vv), 1e-4)));
#endif
  vec4 refl = textureLod(_ReflectionTex, suv, 0.0) * (M_a.x * M_a.x);
#ifdef MIRROR_DIFFUSE
  vec3 nn = vec3(n, sqrt(1.0 - min(1.0, dot(n, n))));
  vec3 lit = vec3(0.0);
  for (int k = 0; k < 5; k++) {
    lit += max(0.0, dot(nn, toUnity(_DirectionalLightDirections[k]))) * _DirectionalLightColors[k];
  }
  refl.rgb += gameAces(lit * M_tint.rgb * (1.0 - M_fog.w));
#endif
#ifdef MIRROR_LIGHTMAP
  refl.rgb += gameAces(bakedLightmap(vUvLm) * M_tint.rgb * (1.0 - M_fog.w));
#endif
#ifdef MIRROR_DIRT
  refl *= vec4(M_b.w) * (texture2D(_DirtTex, vUvD) - 1.0) + 1.0;
#endif
  float f = 0.0;
  if (!gameInPrepass()) f = 1.0 - gameFogVisibility(unityFogSqDist(vWorldPos), 1.0, M_fog.x, M_fog.y);
  vec4 o = vec4(mix(refl.rgb, gameFogColor(gl_FragCoord.xy), f), refl.a * (1.0 - f));
  gl_FragColor = vec4(o.rgb + vec3(gameBlueNoise(vNoise)), o.a);
}
`;

const DEPTH_ONLY_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${UNITY_VERTEX_CHUNK}
void main() {
  gl_Position = unityClip((unityWorld() * vec4(toUnity(position), 1.0)).xyz);
}
`;

const DEPTH_ONLY_FRAG = /* glsl */ `
void main() {
  gl_FragColor = vec4(0.0);
}
`;

const GLOWING_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${UNITY_VERTEX_CHUNK}
${STAGE_GAMMA_TO_LINEAR}
uniform vec3 _Color;
uniform float _ColorAlpha;
flat varying vec4 vGlowColor;
varying vec3 vWorldPos;

void main() {
  vWorldPos = (unityWorld() * vec4(toUnity(position), 1.0)).xyz;
  gl_Position = unityClip(vWorldPos);
  vGlowColor = vec4(stageGammaToLinear(_Color), _ColorAlpha);
}
`;

// Chroma's preset has an infinite _FogStartOffset. In D3D11 the product is -inf (a > 0) or NaN (a = 0) and max() returns
// its other operand, so x = 0 for a >= 0
const GLOWING_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${paramArrayChunk(GLOWING_PARAMS)}
flat varying vec4 vGlowColor;
varying vec3 vWorldPos;

void main() {
  vec4 c = vGlowColor;
  if (!gameInPrepass()) {
    float k = c.a * (M_a.z - 1.0) + 1.0;
    float fog;
    if (M_a.y > 0.5) {
      if (c.a < 0.0 && k > 0.0) {
        fog = 1.0;
      } else {
        float t0 = c.a < 0.0 ? 0.0 : max(-_CustomFogOffset, 0.0);
        fog = 1.0 - 1.0 / (t0 * _CustomFogAttenuation + 1.0);
      }
    } else {
      float x = max(unityFogSqDist(vWorldPos) - c.a * M_a.x, 0.0);
      float t = max(x * k - _CustomFogOffset, 0.0);
      fog = 1.0 - 1.0 / (t * _CustomFogAttenuation + 1.0);
    }
    c = mix(c, vec4(gameFogColor(gl_FragCoord.xy), 0.0), fog);
  }
  gl_FragColor = c;
}
`;

export function buildMirror(
  data: GameMaterialData,
  context: GameStageMaterialContext,
  stage: GameStageResources,
): GameShaderBuild {
  const { entry } = data;
  const scroll = param4(entry, '_TextureScrolling', [0, 0, 0, 0]);
  const detailScroll = param4(entry, '_DetailNormalTexScrolling', [0, 0, 0, 0]);
  const defines: Record<string, string> = {};
  if (hasKeyword(entry, 'LIGHTMAP')) defines.MIRROR_LIGHTMAP = '1';
  if (hasKeyword(entry, 'DIFFUSE')) defines.MIRROR_DIFFUSE = '1';
  if (hasKeyword(entry, 'ENABLE_DIRT') && hasTexture(data, '_DirtTex')) defines.MIRROR_DIRT = '1';
  if (hasTexture(data, '_NormalTex')) {
    defines.MIRROR_NORMAL = '1';
    if (hasKeyword(entry, 'DETAIL_NORMAL_MAP')) defines.MIRROR_DETAIL_NORMAL = '1';
  }
  return {
    vertexShader: MIRROR_VERT,
    fragmentShader: MIRROR_FRAG,
    defines,
    state: passState(entry, OPAQUE_STATE),
    uniforms: {
      ...context.fog,
      ...paramArray(MIRROR_PARAMS, {
        a: [param(entry, '_ReflectionIntensity', 0.5), param(entry, '_BumpIntensity', 0.1), 0, 0],
        normal_st: textureSt(entry, '_NormalTex'),
        scroll: [scroll[0], scroll[1], detailScroll[0], detailScroll[1]],
        b: [
          param(entry, '_DetailNormalTextureScale', 1),
          param(entry, '_DetailNormalIntensity', 0),
          0,
          param(entry, '_DirtIntensity', 0),
        ],
        dirt_st: textureSt(entry, '_DirtTex'),
        fog: [param(entry, '_FogScale', 1), param(entry, '_FogStartOffset', 0), 0, param(entry, '_Metallic', 0)],
        tint: param4(entry, '_TintColor', [1, 1, 1, 1]),
      }),
      ...directionalLightUniforms(context),
      ...lightmapUniforms(context, stage),
      ...textureSlots(data, stage, ['_NormalTex', '_DirtTex']),
      _ReflectionTex: context.reflectionTexture,
      _StageTime: context.songTime ?? { value: 0 },
    },
  };
}

/** Custom/SetDepthOnly and Custom/SimpleStencil: invisible, their depth and stencil writes mask what draws after them. */
export function buildDepthOnly(data: GameMaterialData, context: GameStageMaterialContext): GameShaderBuild {
  const { entry } = data;
  return {
    vertexShader: DEPTH_ONLY_VERT,
    fragmentShader: DEPTH_ONLY_FRAG,
    defines: {},
    state: passState(entry, entry.shader === 'Custom/SimpleStencil' ? SIMPLE_STENCIL_STATE : SET_DEPTH_ONLY_STATE),
    uniforms: { ...context.fog },
  };
}

export function buildGlowing(data: GameMaterialData, context: GameStageMaterialContext): GameShaderBuild {
  const { entry } = data;
  // JSON has no infinity: the entry spells it as a string
  const start: unknown = entry.params?._FogStartOffset;
  const infinite = start === 'Infinity' || start === Number.POSITIVE_INFINITY;
  return {
    vertexShader: GLOWING_VERT,
    fragmentShader: GLOWING_FRAG,
    defines: {},
    state: passState(entry, OPAQUE_STATE),
    uniforms: {
      ...context.fog,
      ...paramArray(GLOWING_PARAMS, {
        a: [infinite ? 0 : param(entry, '_FogStartOffset', 0), infinite ? 1 : 0, param(entry, '_FogScale', 1), 0],
      }),
      ...lightColorUniforms('_Color', param4(entry, '_Color', [1, 0, 0, 0])),
    },
  };
}
