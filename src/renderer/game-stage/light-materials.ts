// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/{material/families.rs,shaders/neon.wgsl,shaders/sprite3.wgsl,shaders/fake_glow.wgsl}, changed for WebGL2/three.js
import { Vector4 } from 'three';

import { GAME_COMMON_CHUNK } from '../shaders/chunks';
import {
  flag,
  type GameMaterialData,
  type GameMaterialEntry,
  type GameShaderBuild,
  type GameStageMaterialContext,
  type GameStageResources,
  hasKeyword,
  lightColorUniforms,
  param,
  param4,
  STAGE_GAMMA_TO_LINEAR,
  type Vec4,
} from './material-entry';
import { hasTexture, paramArray, passState, type PassStateSource, textureSlots } from './simple-lit-material';
import { BLEND_FOLD_CHUNK, paramArrayChunk, UNITY_SPACE_CHUNK, UNITY_VERTEX_CHUNK } from './simple-lit-shader';

/** `tubeBox`: the mesh is the +-1 box of a tube light, scaled by its node. Otherwise the material draws a plain mesh. */
export type GameLightMaterialData = GameMaterialData & { tubeBox?: boolean };

const TRANSPARENT_NEON_STATE: PassStateSource = {
  src: ['_BlendSrcFactor', 1],
  dst: ['_BlendDstFactor', 1],
  srcA: ['_BlendSrcFactorA', 1],
  dstA: ['_BlendDstFactorA', 1],
  op: ['_BlendOp', 0],
  zwrite: 0,
  cull: ['_CullMode', 2],
};
const OPAQUE_NEON_STATE: PassStateSource = { src: 1, dst: 0, srcA: 1, dstA: 0, zwrite: 1, cull: 2 };
const SPRITE3_STATE: PassStateSource = {
  src: ['_BlendSrcFactor', 1],
  dst: ['_BlendDstFactor', 1],
  srcA: ['_BlendSrcFactorA', 1],
  dstA: ['_BlendDstFactorA', 1],
  op: ['_BlendOp', 0],
  zwrite: 0,
  ztest: ['_ZTest', 4],
  cull: ['_CullMode', 0],
};
const FAKE_GLOW_STATE: PassStateSource = {
  src: ['_BlendSrcFactor', 1],
  dst: ['_BlendDstFactor', 1],
  srcA: ['_BlendSrcFactorA', 0],
  dstA: ['_BlendDstFactorA', 1],
  zwrite: 0,
  cull: 0,
};

const NEON_PARAMS = [
  // _FogScale, _FogStartOffset, _EnableHeightFog, neon: ENABLE_WORLD_SPACE_FADE, sprite: ENABLE_Y_AXIS_BILLBOARD
  'fog',
  // _FogHeightScale, _FogHeightOffset, _WorldSpaceFadePos, _WorldSpaceFadeSlope
  'fog2',
  // _WorldNoiseScale, _WorldNoiseIntensityScale, _WorldNoiseIntensityOffset, _NoiseWarpSkewStrength
  'wn',
  // _WorldNoiseScrolling.xyz, _NoiseWarpZoomStrength
  'wn2',
] as const;

const FAKE_GLOW_PARAMS = [
  // _AngleDisappearParam, _FogScale, _FogStartOffset, white boost ALWAYS
  'a',
] as const;

// ENABLE_WORLD_NOISE brightness factor. WORLD_NOISE_WARP skews xy by the crossed axes and zooms it by depth first.
const WORLD_NOISE_CHUNK = /* glsl */ `
#ifdef LIGHT_WORLD_NOISE
uniform sampler3D _CutoutTex;
uniform float _StageTime;

float worldNoise(vec3 p) {
#ifdef LIGHT_WORLD_NOISE_WARP
  float zoom = abs(p.z * M_wn2.w) + 1.0;
  p = vec3((p.x + M_wn.w * (p.y / zoom)) / zoom, (p.y - M_wn.w * (p.x / zoom)) / zoom, p.z);
#endif
  float n = textureLod(_CutoutTex, (M_wn2.xyz * (_StageTime / 20.0) + p) * M_wn.x, 0.0).r;
  return n * M_wn.y + M_wn.z;
}
#endif
`;

const LIGHT_VERT_CHUNK = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${UNITY_VERTEX_CHUNK}
${STAGE_GAMMA_TO_LINEAR}
uniform vec3 _Color;
uniform float _ColorAlpha;
flat varying vec4 vLightColor;
varying vec3 vWorldPos;
`;

// The solid body of a tube light, or a renderer of its own mesh with a material light
const NEON_VERT = /* glsl */ `
${LIGHT_VERT_CHUNK}
uniform vec4 _AlphaWidth;
varying float vAlong;
varying vec3 vNoise;

void main() {
  mat4 world = unityWorld();
  vec3 p = toUnity(position);
#ifdef NEON_TUBE_BOX
#ifndef NEON_OPAQUE
  p.xz *= p.y > 0.5 ? _AlphaWidth.w : _AlphaWidth.z;
#endif
  vAlong = clamp(p.y * 0.5 + 0.5, 0.0, 1.0);
#else
  vAlong = clamp(p.y + 0.5, 0.0, 1.0);
#endif
  vec3 wp = (world * vec4(p, 1.0)).xyz;
  gl_Position = unityClip(wp);
  vWorldPos = wp;
  vNoise = gameNoiseCoord(gl_Position, world[3].xy);
  vLightColor = vec4(stageGammaToLinear(_Color), _ColorAlpha);
}
`;

const NEON_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${paramArrayChunk(NEON_PARAMS)}
${WORLD_NOISE_CHUNK}
${BLEND_FOLD_CHUNK}
uniform vec4 _AlphaWidth;
flat varying vec4 vLightColor;
varying vec3 vWorldPos;
varying float vAlong;
varying vec3 vNoise;

void main() {
  vec3 color = vLightColor.rgb;
  float ia = vLightColor.a;
  float sq = unityFogSqDist(vWorldPos);
  float hf = 1.0;
  if (M_fog.z > 0.5) hf = gameHeightFog(vWorldPos.y, M_fog2.x, M_fog2.y);
#ifdef NEON_OPAQUE
  // A dual fog: one visibility dims the brightness, the second lerps toward the bloom buffer
  if (gameInPrepass()) {
    float a = ia * ia;
    gl_FragColor = blendFold(vec4(color * a, a));
    return;
  }
  float a = hf * gameFogVisibility(sq, ia, M_fog.x, M_fog.y) * ia * ia;
  float fog2 = 1.0 - hf * gameFogVisibility(sq, a, M_fog.x, M_fog.y);
  // the dither joins the color before the x2 and the bloom lerp
  vec3 lit = color * a + vec3(gameBlueNoise(vNoise));
  gl_FragColor = blendFold(vec4(lit * (2.0 - fog2) + gameFogColor(gl_FragCoord.xy) * fog2, a));
#else
  float w1 = mix(_AlphaWidth.x, _AlphaWidth.y, vAlong);
  float b = pow(max(w1, 0.0), 3.0) * ia;
  float vis = gameInPrepass() ? 1.0 : hf * gameFogVisibility(sq, b, M_fog.x, M_fog.y);
  // the world noise and the world space fade come after the fog, before the squaring
#ifdef LIGHT_WORLD_NOISE
  b *= worldNoise(vWorldPos);
#endif
  if (M_fog.w > 0.5) b *= clamp((vWorldPos.y - M_fog2.z) * M_fog2.w, 0.0, 1.0);
  float r = b * b * vis;
  gl_FragColor = blendFold(vec4(color * r, r));
#endif
}
`;

// A tube light's baked glow: 4 rows x 2 sides, the cap rows reach a half width beyond the body.
// ENABLE_Y_AXIS_BILLBOARD turns the sprite about its local Y axis toward the camera
const SPRITE3_VERT = /* glsl */ `
${LIGHT_VERT_CHUNK}
${paramArrayChunk(NEON_PARAMS)}
uniform vec4 _AlphaWidth;
uniform vec4 _SizeParams;
uniform float _CapUVSize;
varying vec3 vUvq;
varying float vAlong;
varying vec3 vNoise;
varying float vAngleFade;

void main() {
  float side = position.x;
  int row = int(position.y + 0.5);
  float num = _SizeParams.y;
  float center = _SizeParams.z;
  float hw0 = _SizeParams.x;
  float yMin = -num * center;
  float yMax = num * (1.0 - center);
  float localY;
  float uvY;
  if (row == 0) {
    localY = yMin - hw0;
    uvY = 0.0;
  } else if (row == 1) {
    localY = yMin;
    uvY = _CapUVSize;
  } else if (row == 2) {
    localY = yMax;
    uvY = 1.0 - _CapUVSize;
  } else {
    localY = yMax + hw0;
    uvY = 1.0;
  }
  float along = row >= 2 ? 1.0 : 0.0;
  float startW = _AlphaWidth.z;
  float endW = _AlphaWidth.w;
  float wRow;
  if (row == 0) wRow = max(mix(endW, startW, 1.3333), 0.01 * startW);
  else if (row == 3) wRow = max(mix(startW, endW, 1.3333), 0.01 * endW);
  else wRow = mix(startW, endW, along);
  float hw = hw0 * wRow;
#ifdef SPR_ALPHA_WIDTH_SCALE
  float ws = clamp(max(_AlphaWidth.x, _AlphaWidth.y) * _ColorAlpha, 0.0, 1.0);
  float wt = clamp((ws - 0.02) / max(ws, 1e-5), 0.0, 1.0);
  hw *= wt * wt * (3.0 - 2.0 * wt);
#endif
  mat4 world = unityWorld();
  vec3 obj;
  if (M_fog.w > 0.5) {
    // the object space camera's xz, normalized
    vec3 a = world[0].xyz;
    vec3 b = world[1].xyz;
    vec3 c = world[2].xyz;
    vec3 rel = unityToCamera(world[3].xyz);
    float det = dot(a, cross(b, c));
    vec2 cam = vec2(dot(cross(b, c), rel), dot(cross(a, b), rel)) / det;
    float dl = length(cam);
    vec2 d = dl > 1e-6 ? cam / dl : vec2(0.0, 1.0);
    obj = vec3(-d.y * (side * hw), localY, d.x * (side * hw));
  } else {
    obj = vec3(side * hw, localY, 0.0);
  }
  vec3 wp = (world * vec4(obj, 1.0)).xyz;
  gl_Position = unityClip(wp);
  vWorldPos = wp;
  vUvq = vec3((side > 0.0 ? 1.0 : 0.0) * wRow, uvY, wRow);
  vAlong = along;
  vNoise = gameNoiseCoord(gl_Position, world[3].xy);
  vLightColor = vec4(stageGammaToLinear(_Color), _ColorAlpha);
  vAngleFade = 1.0;
#ifdef SPR_ANGLE_DISAPPEAR
  // fades as the camera nears the tube's axis
  vec3 axis = normalize(world[1].xyz);
  vec3 toCam = unityToCamera((world * vec4(0.0, localY, 0.0, 1.0)).xyz);
  float camDist = length(toCam);
  float ax = dot(toCam, axis);
  float perp = sqrt(max(camDist * camDist - ax * ax, 0.0));
  float tAd = clamp((perp / max(camDist, 1e-5) - 0.05) * 2.22222, 0.0, 1.0);
  vAngleFade = tAd * tAd * (3.0 - 2.0 * tAd);
#endif
}
`;

const SPRITE3_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${paramArrayChunk(NEON_PARAMS)}
${WORLD_NOISE_CHUNK}
uniform vec4 _AlphaWidth;
uniform float _WhiteBoostMultiplier;
uniform float _BloomMultiplier;
uniform sampler2D _MainTex;
flat varying vec4 vLightColor;
varying vec3 vWorldPos;
varying vec3 vUvq;
varying float vAlong;
varying vec3 vNoise;
varying float vAngleFade;

void main() {
  float w1 = mix(_AlphaWidth.x, _AlphaWidth.y, vAlong);
  float b = w1 * w1 * w1 * vLightColor.a;
  float vis = 1.0;
  if (!gameInPrepass()) {
    vis = gameFogVisibility(unityFogSqDist(vWorldPos), b, M_fog.x, M_fog.y);
    if (M_fog.z > 0.5) vis *= gameHeightFog(vWorldPos.y, M_fog2.x, M_fog2.y);
  }
  float a = vis * b;
#ifdef SPR_SQUARE_BRIGHTNESS
  a = a * a;
#endif
  a *= vAngleFade;
#ifdef LIGHT_WORLD_NOISE
  a *= worldNoise(vWorldPos);
#endif
#ifdef SPR_WORLD_SPACE_FADE
  a *= clamp((vWorldPos.y - M_fog2.z) * M_fog2.w, 0.0, 1.0);
#endif
  float ta = texture2D(_MainTex, vec2(vUvq.x / vUvq.z, vUvq.y)).a;
  a *= ta * ta;
  vec3 c = vLightColor.rgb * a;
#ifdef SPR_WHITE_BOOST
  float wb = a * a * _WhiteBoostMultiplier;
  c += vec3(wb * wb * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD);
#endif
#ifdef SPR_NOISE_DITHERING
  c += vec3((a >= 0.001 ? 1.0 : 0.0) * gameBlueNoise(vNoise));
#endif
#ifdef SPR_WHITE_BOOST
  c = clamp(c, vec3(0.0), vec3(1.0));
#endif
  gl_FragColor = vec4(c, a * _BloomMultiplier);
}
`;

// The platform outline: a double shell mesh (inner shell +-1, outer +-2) whose outer shell is pushed a constant edge
// width beyond the inner one
const FAKE_GLOW_VERT = /* glsl */ `
${LIGHT_VERT_CHUNK}
${paramArrayChunk(FAKE_GLOW_PARAMS)}
uniform vec4 _SizeParams;
varying vec2 vUv;
varying float vAngle;

void main() {
  mat4 world = unityWorld();
  vec3 position0 = toUnity(position);
  vec3 sp = _SizeParams.xyz;
  // the size floor keeps its sign
  vec3 sz = mix(min(sp, vec3(-1e-5)), max(sp, vec3(1e-5)), vec3(greaterThanEqual(sp, vec3(0.0))));
  vec3 s = sign(position0);
  vec3 p = clamp((position0 - s) * 2.0 * _SizeParams.w / sz, vec3(-2.0), vec3(2.0)) + s;
  vec3 wp = (world * vec4(p, 1.0)).xyz;
  gl_Position = unityClip(wp);
  vWorldPos = wp;
  vec3 n = normalize(unityNormal(world, toUnity(normal)));
  vAngle = min(1.0, abs(dot(normalize(unityFromCamera(wp)), n)) * M_a.x);
  vUv = uv;
  vLightColor = vec4(stageGammaToLinear(_Color), _ColorAlpha);
}
`;

const FAKE_GLOW_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${paramArrayChunk(FAKE_GLOW_PARAMS)}
#ifdef FAKE_GLOW_TEXTURE
uniform sampler2D _MainTex;
#endif
flat varying vec4 vLightColor;
varying vec3 vWorldPos;
varying vec2 vUv;
varying float vAngle;

void main() {
  // the height band always applies
  float vis = gameHeightFog(vWorldPos.y, 1.0, 0.0);
  if (!gameInPrepass()) {
    float x = max(0.0, (unityFogSqDist(vWorldPos) - M_a.z) * M_a.y - _CustomFogOffset);
    vis *= 1.0 / (1.0 + max(0.0, x * _CustomFogAttenuation));
  }
  float a = clamp(vLightColor.a * vAngle * vis, 0.0, 1.0);
#ifdef FAKE_GLOW_TEXTURE
  float ta = texture2D(_MainTex, vUv).a;
  a *= ta * ta;
#endif
  vec3 rgb = vLightColor.rgb * a;
  if (M_a.w > 0.5) {
    rgb = clamp(rgb + vec3(a * a * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD), vec3(0.0), vec3(1.0));
  }
  gl_FragColor = vec4(rgb, a);
}
`;

function neonParams(entry: GameMaterialEntry, last: number): Record<(typeof NEON_PARAMS)[number], Vec4> {
  const scroll = param4(entry, '_WorldNoiseScrolling', [0, 0, 0, 0]);
  return {
    fog: [param(entry, '_FogScale', 1), param(entry, '_FogStartOffset', 0), flag(entry, '_EnableHeightFog'), last],
    fog2: [
      param(entry, '_FogHeightScale', 1),
      param(entry, '_FogHeightOffset', 0),
      param(entry, '_WorldSpaceFadePos', 0),
      param(entry, '_WorldSpaceFadeSlope', 1),
    ],
    wn: [
      param(entry, '_WorldNoiseScale', 1),
      param(entry, '_WorldNoiseIntensityScale', 1),
      param(entry, '_WorldNoiseIntensityOffset', 0),
      param(entry, '_NoiseWarpSkewStrength', 0),
    ],
    wn2: [scroll[0], scroll[1], scroll[2], param(entry, '_NoiseWarpZoomStrength', 0)],
  };
}

function worldNoiseDefines(entry: GameMaterialEntry): Record<string, string> {
  if (!hasKeyword(entry, 'ENABLE_WORLD_NOISE')) return {};
  return hasKeyword(entry, 'WORLD_NOISE_WARP')
    ? { LIGHT_WORLD_NOISE: '1', LIGHT_WORLD_NOISE_WARP: '1' }
    : { LIGHT_WORLD_NOISE: '1' };
}

export function buildNeon(
  data: GameLightMaterialData,
  context: GameStageMaterialContext,
  stage: GameStageResources,
): GameShaderBuild {
  const { entry } = data;
  const opaque = entry.shader === 'Custom/OpaqueNeonLight';
  const defines: Record<string, string> = opaque ? { NEON_OPAQUE: '1' } : worldNoiseDefines(entry);
  if (data.tubeBox === true) defines.NEON_TUBE_BOX = '1';
  const fade = !opaque && hasKeyword(entry, 'ENABLE_WORLD_SPACE_FADE') ? 1 : 0;
  return {
    vertexShader: NEON_VERT,
    fragmentShader: NEON_FRAG,
    defines,
    state: passState(entry, opaque ? OPAQUE_NEON_STATE : TRANSPARENT_NEON_STATE),
    uniforms: {
      ...context.fog,
      ...paramArray(NEON_PARAMS, neonParams(entry, fade)),
      ...lightColorUniforms('_Color', param4(entry, '_Color', [1, 1, 1, 1])),
      _AlphaWidth: { value: new Vector4(1, 1, 1, 1) },
      _CutoutTex: { value: stage.cutoutNoise },
      _StageTime: context.songTime ?? { value: 0 },
    },
  };
}

export function buildSprite3(
  data: GameMaterialData,
  context: GameStageMaterialContext,
  stage: GameStageResources,
): GameShaderBuild {
  const { entry } = data;
  const defines = worldNoiseDefines(entry);
  for (const [keyword, define] of [
    ['ALPHA_WIDTH_SCALE', 'SPR_ALPHA_WIDTH_SCALE'],
    ['SQUARE_ALPHA', 'SPR_SQUARE_BRIGHTNESS'],
    ['_WHITEBOOSTTYPE_ALWAYS', 'SPR_WHITE_BOOST'],
    ['ENABLE_ANGLE_DISAPPEAR', 'SPR_ANGLE_DISAPPEAR'],
    ['ENABLE_NOISE_DITHERING', 'SPR_NOISE_DITHERING'],
    ['ENABLE_WORLD_SPACE_FADE', 'SPR_WORLD_SPACE_FADE'],
  ] as const) {
    if (hasKeyword(entry, keyword)) defines[define] = '1';
  }
  const billboard = hasKeyword(entry, 'ENABLE_Y_AXIS_BILLBOARD');
  const state = passState(entry, SPRITE3_STATE);
  if (billboard) state.cull = 0;
  return {
    vertexShader: SPRITE3_VERT,
    fragmentShader: SPRITE3_FRAG,
    defines,
    state,
    uniforms: {
      ...context.fog,
      ...paramArray(NEON_PARAMS, neonParams(entry, billboard ? 1 : 0)),
      ...lightColorUniforms('_Color', param4(entry, '_Color', [1, 1, 1, 1])),
      ...textureSlots(data, stage, ['_MainTex']),
      _AlphaWidth: { value: new Vector4(1, 1, 1, 1) },
      _SizeParams: { value: new Vector4(0.1, 1, 0.5, 0.2) },
      _CapUVSize: { value: param(entry, '_CapUVSize', 0.25) },
      _WhiteBoostMultiplier: { value: param(entry, '_WhiteBoostMultiplier', 1) },
      _BloomMultiplier: { value: param(entry, '_BloomMultiplier', 1) },
      _CutoutTex: { value: stage.cutoutNoise },
      _StageTime: context.songTime ?? { value: 0 },
    },
  };
}

export function buildFakeGlow(
  data: GameMaterialData,
  context: GameStageMaterialContext,
  stage: GameStageResources,
): GameShaderBuild {
  const { entry } = data;
  const whiteBoost =
    param(entry, '_EnableMainEffectWhiteBoost', 0) > 0.5 && Math.round(param(entry, '_WhiteBoostType', 0)) === 2;
  return {
    vertexShader: FAKE_GLOW_VERT,
    fragmentShader: FAKE_GLOW_FRAG,
    defines: hasTexture(data, '_MainTex') ? { FAKE_GLOW_TEXTURE: '1' } : {},
    state: passState(entry, FAKE_GLOW_STATE),
    uniforms: {
      ...context.fog,
      ...paramArray(FAKE_GLOW_PARAMS, {
        a: [
          param(entry, '_AngleDisappearParam', 1),
          param(entry, '_FogScale', 1),
          param(entry, '_FogStartOffset', 0),
          whiteBoost ? 1 : 0,
        ],
      }),
      ...lightColorUniforms('_Color', param4(entry, '_Color', [1, 1, 1, 1])),
      ...textureSlots(data, stage, ['_MainTex']),
      _SizeParams: { value: new Vector4(0.5, 0.5, 1, 0.05) },
    },
  };
}
