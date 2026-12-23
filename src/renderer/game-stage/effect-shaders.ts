// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/shaders/{spectrogram,unlit_spectrogram,water_lit,clouds,clouds_opaque,rain,lightning}.wgsl, changed for WebGL2/three.js
import { GAME_COMMON_CHUNK } from '../shaders/chunks';
import { STAGE_GAMMA_TO_LINEAR } from './material-entry';

// The scene is Unity space with z negated. The stage shaders convert at once and do all maths in Unity space
export const UNITY_SPACE_CHUNK = /* glsl */ `
vec3 unityVector(vec3 v) {
  return vec3(v.xy, -v.z);
}

mat4 unityMatrix(mat4 m) {
  return mat4(
    m[0].x, m[0].y, -m[0].z, m[0].w,
    m[1].x, m[1].y, -m[1].z, m[1].w,
    -m[2].x, -m[2].y, m[2].z, m[2].w,
    m[3].x, m[3].y, -m[3].z, m[3].w
  );
}

vec3 toCamera(vec3 worldPos) {
  return unityVector(gameToCamera(unityVector(worldPos)));
}

vec3 fromCamera(vec3 worldPos) {
  return -toCamera(worldPos);
}

float fogSqDist(vec3 worldPos) {
  return gameFogSqDist(unityVector(worldPos));
}
`;

// The inverse transpose of the model matrix without its scale: normalize the result
const UNITY_VERTEX_CHUNK = /* glsl */ `
${UNITY_SPACE_CHUNK}
vec4 clipPosition(vec3 worldPos) {
  return projectionMatrix * viewMatrix * vec4(unityVector(worldPos), 1.0);
}

vec3 worldNormal(mat4 world, vec3 n) {
  vec3 c0 = cross(world[1].xyz, world[2].xyz);
  vec3 c1 = cross(world[2].xyz, world[0].xyz);
  vec3 c2 = cross(world[0].xyz, world[1].xyz);
  return normalize((c0 * n.x + c1 * n.y + c2 * n.z) * (dot(world[0].xyz, c0) < 0.0 ? -1.0 : 1.0));
}
`;

const SPECTROGRAM_PARAMS = /* glsl */ `
uniform vec4 _Params[4];
#define m_color _Params[0]
#define m_peak _Params[1]
#define m_a _Params[2]
#define m_b _Params[3]
`;

export const SPECTROGRAM_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_VERTEX_CHUNK}
${SPECTROGRAM_PARAMS}
uniform float _SpectrogramData[64];
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vNoise;

void main() {
  mat4 world = unityMatrix(modelMatrix);
  int band = min(int(max(uv.x * 63.0, 0.0)), 63);
  float s = _SpectrogramData[band];
  vec3 op = unityVector(position) - (1.0 - s) * m_peak.xyz * uv.y;
  vec3 wp = (world * vec4(op, 1.0)).xyz;
  gl_Position = clipPosition(wp);
  vWorldPos = wp;
  vWorldNormal = worldNormal(world, unityVector(normal));
  vNoise = gameNoiseCoord(gl_Position, world[3].xy);
}
`;

export const SPECTROGRAM_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${SPECTROGRAM_PARAMS}
uniform vec3 _DirectionalLightDirections[5];
uniform vec3 _DirectionalLightColors[5];
uniform vec3 _DirectionalLightPositions[5];
uniform float _DirectionalLightRadii[5];
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vNoise;

void main() {
  vec3 col = vec3(0.0);
  #ifdef SPEC_DIFFUSE
  {
    vec3 n = normalize(vWorldNormal);
    vec3 view = normalize(fromCamera(vWorldPos));
    vec3 r = view - 2.0 * dot(view, n) * n;
    float s2 = m_a.y * m_a.y;
    float s4 = s2 * s2;
    vec3 diff = vec3(0.0);
    vec3 spec = vec3(0.0);
    for (int k = 0; k < 5; k++) {
      float fall = 1.0;
      #ifdef SPEC_LIGHT_FALLOFF
      vec3 dp = vWorldPos - unityVector(_DirectionalLightPositions[k]);
      float rad = _DirectionalLightRadii[k];
      fall = 1.0 / (dot(dp, dp) / max(rad * rad, 1e-6) * 25.0 + 1.0);
      #endif
      vec3 dir = unityVector(_DirectionalLightDirections[k]);
      diff += max(dot(n, dir), 0.0) * _DirectionalLightColors[k] * fall;
      vec3 dd = dir - r;
      float w = clamp(1.0 - dot(dd, dd) * 500.0 * s4 * 0.5, 0.0, 1.0);
      w = w * w;
      w = w * w;
      w = w * w;
      spec += _DirectionalLightColors[k] * w * fall * s4 * 500.0;
    }
    #ifdef SPEC_SPECULAR
    vec3 f0 = mix(vec3(0.04), diff * m_color.rgb, m_a.x) * m_a.z;
    col = diff * m_color.rgb * (0.96 - 0.96 * m_a.x) + f0 * spec;
    #else
    col = diff * m_color.rgb * (1.0 - m_a.x);
    #endif
  }
  #endif
  col = gameAces(col);
  float vis = gameFogVisibility(fogSqDist(vWorldPos), 1.0, m_a.w, m_b.x) * gameHeightFog(vWorldPos.y, 1.0, 0.0);
  vec3 fogTarget = gameInPrepass() ? vec3(0.0) : gameFogColor(gl_FragCoord.xy);
  col = mix(col, fogTarget, 1.0 - vis) + vec3(gameBlueNoise(vNoise));
  gl_FragColor = vec4(col, 0.0);
}
`;

export const UNLIT_SPECTROGRAM_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_VERTEX_CHUNK}
varying vec3 vWorldPos;
varying vec2 vUv;

void main() {
  vWorldPos = (unityMatrix(modelMatrix) * vec4(unityVector(position), 1.0)).xyz;
  gl_Position = clipPosition(vWorldPos);
  vUv = uv;
}
`;

export const UNLIT_SPECTROGRAM_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
uniform vec4 _Params[2];
#define m_color _Params[0]
#define m_a _Params[1]
uniform float _SpectrogramData[64];
varying vec3 vWorldPos;
varying vec2 vUv;

void main() {
  int band = min(int(max(vUv.x * 63.0, 0.0)), 63);
  float s = _SpectrogramData[band];
  float on = 1.0 - vUv.y >= 1.0 - (s + 0.05) * m_a.x ? 1.0 : 0.0;
  vec4 c = vec4(m_color.rgb, on * m_color.a);
  if (!gameInPrepass()) {
    float fog = 1.0 - gameFogVisibility(fogSqDist(vWorldPos), 1.0, m_a.z, m_a.y);
    c = mix(c, vec4(gameFogColor(gl_FragCoord.xy), 0.0), fog);
  }
  gl_FragColor = c;
}
`;

export const WATER_LIT_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_VERTEX_CHUNK}
${STAGE_GAMMA_TO_LINEAR}
attribute vec4 tangent;
#ifdef WL_LIGHTMAP
attribute vec2 uv1;
uniform vec4 _LightmapST;
varying vec2 vUvLm;
#endif
uniform vec3 _Color;
uniform float _ColorAlpha;
flat varying vec4 vColor;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying vec3 vTangent;
varying vec3 vBitangent;
varying vec3 vNoise;

void main() {
  mat4 world = unityMatrix(modelMatrix);
  vWorldPos = (world * vec4(unityVector(position), 1.0)).xyz;
  gl_Position = clipPosition(vWorldPos);
  vWorldNormal = worldNormal(world, unityVector(normal));
  // The raw uv0 (no ST); tangent.w has its sign flipped in the geometry
  vUv = uv;
  vTangent = normalize((world * vec4(unityVector(tangent.xyz), 0.0)).xyz);
  vBitangent = cross(vWorldNormal, vTangent) * -tangent.w;
  #ifdef WL_LIGHTMAP
  vUvLm = uv1 * _LightmapST.xy + _LightmapST.zw;
  #endif
  vNoise = gameNoiseCoord(gl_Position, world[3].xy);
  vColor = vec4(stageGammaToLinear(_Color), _ColorAlpha);
}
`;

export const WATER_LIT_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
uniform vec4 _Params[8];
#define m_a _Params[1]
#define m_normal _Params[2]
#define m_b _Params[3]
#define m_c _Params[4]
#define m_f _Params[5]
#define m_g _Params[6]
#define m_fog _Params[7]
uniform float _StageTime;
flat varying vec4 vColor;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying vec3 vTangent;
varying vec3 vBitangent;
varying vec3 vNoise;

#ifdef WL_NORMAL_MAP
uniform sampler2D _NormalTexture;

vec3 unpackNormal(vec2 at) {
  vec4 t = texture2D(_NormalTexture, at);
  vec2 nxy = vec2(t.x * t.w, t.y) * 2.0 - 1.0;
  return vec3(nxy, sqrt(1.0 - min(dot(nxy, nxy), 1.0)));
}
#endif

#ifdef WL_PROBE
uniform samplerCube _ReflectionProbe;
uniform samplerCube _ReflectionProbe2;
uniform vec3 _ReflectionProbePosition;
uniform vec3 _ReflectionProbeBoxMin;
uniform vec3 _ReflectionProbeBoxMax;
uniform vec4 _LightProbeLightBakeId[6];

vec3 probeLight(vec3 pc, vec4 bakeR, vec4 bakeG, vec4 bakeB) {
  vec3 low = min(pc, vec3(0.5));
  vec3 hi = max(pc - 0.5, vec3(0.0));
  vec3 sq = vec3(hi.x * bakeR.w, hi.y * bakeG.w, hi.z * bakeB.w);
  sq *= sq;
  return low.x * bakeR.rgb + vec3(sq.x) + low.y * bakeG.rgb + vec3(sq.y) + low.z * bakeB.rgb + vec3(sq.z);
}
#endif

#ifdef WL_LIGHTMAP
uniform sampler2D _LightMap1;
uniform sampler2D _LightMap2;
uniform vec4 _LightmapLightBakeId[6];
varying vec2 vUvLm;

vec3 bakedLightmap(vec2 at) {
  vec3 l1 = texture2D(_LightMap1, at).rgb;
  vec3 l2 = texture2D(_LightMap2, at).rgb;
  vec3 lm = l1.r * _LightmapLightBakeId[0].rgb + l1.g * _LightmapLightBakeId[1].rgb + l1.b * _LightmapLightBakeId[2].rgb;
  lm += l2.r * _LightmapLightBakeId[3].rgb + l2.g * _LightmapLightBakeId[4].rgb + l2.b * _LightmapLightBakeId[5].rgb;
  return lm * 4.59479332;
}
#endif

void main() {
  vec3 nOut = vWorldNormal;
  #ifdef WL_NORMAL_MAP
  {
    float tw = _StageTime * 0.05;
    vec3 n = unpackNormal((m_normal.zw * tw + vUv) * m_normal.xy);
    #ifdef WL_DETAIL_NORMAL_MAP
    vec3 nd = unpackNormal((m_c.xy * tw + vUv) * m_normal.xy * m_b.z);
    n = mix(n, nd, m_b.w);
    #endif
    vec2 sxy = n.xy * (m_b.y * (1.0 - vWorldNormal.y) + 1.0);
    vec3 p = sxy.x * vTangent + sxy.y * vBitangent + n.z * vWorldNormal;
    nOut = normalize(mix(vWorldNormal, p, m_b.x));
  }
  #endif
  vec3 toFrag = fromCamera(vWorldPos);
  vec3 view = toFrag * inversesqrt(dot(toFrag, toFrag));
  vec3 r = view - 2.0 * dot(view, nOut) * nOut;
  float metallic = m_a.x;
  float s = m_a.y;
  vec3 col = vec3(0.0);
  #ifdef WL_PROBE
  {
    #ifdef WL_PROBE_BOX
    vec3 pbMin = vec3(_ReflectionProbeBoxMin.xy, -_ReflectionProbeBoxMax.z);
    vec3 pbMax = vec3(_ReflectionProbeBoxMax.xy, -_ReflectionProbeBoxMin.z);
    vec3 pbOrigin = unityVector(_ReflectionProbePosition);
    #ifdef WL_PROBE_BOX_OFFSET
    pbMin -= m_f.xyz;
    pbMax += m_f.xyz;
    pbOrigin += m_g.xyz;
    #endif
    vec3 pbBound = mix(pbMin, pbMax, vec3(greaterThan(r, vec3(0.0))));
    vec3 pbT3 = (pbBound - vWorldPos) / r;
    vec3 sampleDir = r * min(pbT3.z, min(pbT3.y, pbT3.x)) + (vWorldPos - pbOrigin);
    #else
    vec3 sampleDir = r;
    #endif
    float pr = 1.0 - s;
    float pMip = pr * (1.7 - 0.7 * pr) * 6.0;
    vec3 pc1 = textureLod(_ReflectionProbe, sampleDir, pMip).rgb;
    vec3 pc2 = textureLod(_ReflectionProbe2, sampleDir, pMip).rgb;
    vec3 probe = probeLight(pc1, _LightProbeLightBakeId[0], _LightProbeLightBakeId[1], _LightProbeLightBakeId[2]);
    probe += probeLight(pc2, _LightProbeLightBakeId[3], _LightProbeLightBakeId[4], _LightProbeLightBakeId[5]);
    probe = clamp(probe * 2.0, vec3(0.0), vec3(1.0)) * m_a.z;
    probe *= mix(vec3(1.0), vColor.rgb, metallic);
    col = probe * (2.0 * s * (0.8 * metallic + 0.2));
  }
  #endif
  #ifdef WL_LIGHTMAP
  col += bakedLightmap(vUvLm) * vColor.rgb * (1.0 - metallic);
  #endif
  // ACES before the fog
  col = gameAces(col);
  #ifdef WL_FOG
  if (!gameInPrepass()) {
    float fStart = m_a.w * (1.0 - clamp(nOut.y, 0.0, 1.0)) + m_fog.y;
    float vis = gameFogVisibility(dot(toFrag, toFrag), 1.0, m_fog.x, fStart);
    #ifdef WL_HEIGHT_FOG
    vis *= gameHeightFog(vWorldPos.y, m_fog.z, m_fog.w);
    #endif
    col = mix(col, gameFogColor(gl_FragCoord.xy), 1.0 - vis);
  }
  #endif
  #ifdef WL_DITHER
  col += vec3(gameBlueNoise(vNoise));
  #endif
  float alpha = vColor.a;
  #ifdef WL_Z_FADE
  alpha *= clamp(m_c.w * (m_c.z - vWorldPos.z), 0.0, 1.0);
  #endif
  // A blend that does not read the destination is drawn without blending: the alpha it would store
  #if defined(BLEND_FOLD_A0)
  alpha = 0.0;
  #elif defined(BLEND_FOLD_A2)
  alpha = clamp(alpha, 0.0, 1.0);
  alpha *= alpha;
  #endif
  gl_FragColor = vec4(col, alpha);
}
`;

const CLOUDS_PARAMS = /* glsl */ `
uniform vec4 _Params[7];
#define m_color _Params[0]
#define m_a _Params[1]
#define m_b _Params[2]
#define m_c _Params[3]
#define m_d _Params[4]
#define m_diffuse_st _Params[5]
#define m_distort_st _Params[6]
uniform float _StageTime;
`;

export const CLOUDS_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_VERTEX_CHUNK}
${CLOUDS_PARAMS}
attribute vec4 color;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;

void main() {
  mat4 world = unityMatrix(modelMatrix);
  float t = _StageTime;
  float ang = dot(m_a.xyz * color.xyz, vec3(t / 20.0)) * 0.0174532942;
  float s = sin(ang);
  float c = cos(ang);
  vec3 w = (world * vec4(unityVector(position), 1.0)).xyz;
  vec3 r;
  r.x = c * w.x - s * w.z;
  r.z = s * w.x + c * w.z;
  r.y = sin(w.x * m_b.x + t * 2.0) * m_b.y + w.y;
  vWorldPos = r;
  gl_Position = clipPosition(r);
  // ALIGN_NORMALS_TO_WORLD_ORIGIN through the adjugate (the determinant cancels under the normalizes)
  vec3 c0 = cross(world[1].xyz, world[2].xyz);
  vec3 c1 = cross(world[2].xyz, world[0].xyz);
  vec3 c2 = cross(world[0].xyz, world[1].xyz);
  vec3 dir = vec3(-r.x, 0.0, -r.z);
  vec3 no = normalize(vec3(dot(c0, dir), dot(c1, dir), dot(c2, dir)));
  vWorldNormal = normalize(c0 * no.x + c1 * no.y + c2 * no.z);
  vUv = uv;
}
`;

export const CLOUDS_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${CLOUDS_PARAMS}
uniform sampler2D _DiffuseTexture;
uniform sampler2D _DistortTex;
uniform vec3 _DirectionalLightDirections[5];
uniform vec3 _DirectionalLightColors[5];
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;

void main() {
  vec2 dUv = (vUv + m_d.xy * (_StageTime / 20.0)) * m_distort_st.xy + m_distort_st.zw;
  vec4 dist = texture2D(_DistortTex, dUv);
  vec2 aUv = vUv * m_diffuse_st.xy + m_diffuse_st.zw;
  aUv = m_c.z * (dist.xw - aUv) + aUv;
  vec4 alb = texture2D(_DiffuseTexture, aUv);
  vec3 front = vec3(0.0);
  vec3 back = vec3(0.0);
  for (int k = 0; k < 5; k++) {
    float nl = dot(vWorldNormal, unityVector(_DirectionalLightDirections[k]));
    front += max(nl, 0.0) * _DirectionalLightColors[k];
    back += max(-nl, 0.0) * _DirectionalLightColors[k];
  }
  vec3 light = back * alb.g * m_a.w + front;
  float f = clamp((vWorldPos.y - m_b.z) / (m_b.w - m_b.z), 0.0, 1.0);
  f *= f;
  float side = vWorldPos.z > 0.0 ? 1.0 : 0.0;
  vec3 q = vec3(vWorldPos.x, vWorldPos.y - 1.0, side);
  float runway = clamp(side * inversesqrt(dot(q, q)) * m_c.y + m_c.x, 0.0, 1.0);
  vec3 rgb = gameAces(m_color.rgb * f * light * alb.b);
  gl_FragColor = vec4(rgb, m_color.a * alb.a * f * (1.0 - runway));
}
`;

const CLOUDS_OPAQUE_PARAMS = /* glsl */ `
uniform vec4 _Params[4];
#define m_main_st _Params[0]
#define m_noise_st _Params[1]
#define m_a _Params[2]
#define m_b _Params[3]
`;

export const CLOUDS_OPAQUE_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_VERTEX_CHUNK}
${CLOUDS_OPAQUE_PARAMS}
uniform float _StageTime;
#ifdef CO_WORLD_NOISE
uniform sampler2D _NoiseTex;
#endif
attribute vec4 color;
varying vec3 vFogPos;
varying vec3 vNormal;
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vNoise;

void main() {
  mat4 world = unityMatrix(modelMatrix);
  vec3 pos = unityVector(position);
  float t = _StageTime;
  // The mesh is a strip: x = arc length, y = height, z = ring radius
  float r = pos.z;
  float s = sin(r * 12.345);
  float speed = (s * 0.5 + 1.0) * m_a.z * sign(s);
  float theta = (speed * t + pos.x) / r;
  vec2 ring = vec2(sin(theta) * r, cos(theta) * r);
  vec3 w = (world * vec4(ring.x, pos.y, ring.y, 1.0)).xyz;
  float y = pos.y;
  #ifdef CO_WORLD_NOISE
  vec2 nuv = w.xz * m_noise_st.xy + m_noise_st.zw + m_a.xy * (t / 20.0);
  y += textureLod(_NoiseTex, nuv, 0.0).r * m_b.y + m_b.x;
  #endif
  gl_Position = clipPosition((world * vec4(ring.x, y, ring.y, 1.0)).xyz);
  vFogPos = w;
  vNormal = normalize(w);
  vUv = uv * m_main_st.xy + m_main_st.zw;
  vColor = color;
  vNoise = gameNoiseCoord(gl_Position, world[3].xy);
}
`;

export const CLOUDS_OPAQUE_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${CLOUDS_OPAQUE_PARAMS}
uniform sampler2D _MainTex;
uniform vec3 _DirectionalLightDirections[5];
uniform vec3 _DirectionalLightColors[5];
varying vec3 vFogPos;
varying vec3 vNormal;
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vNoise;

void main() {
  vec3 col = texture2D(_MainTex, vUv).rgb * vColor.rgb;
  #ifdef CO_DIFFUSE
  vec3 light = vec3(0.0);
  for (int k = 0; k < 5; k++) {
    light += max(dot(vNormal, unityVector(_DirectionalLightDirections[k])), 0.0) * _DirectionalLightColors[k];
  }
  col = clamp(col * light, vec3(0.0), vec3(1.0));
  #endif
  col = gameAces(col);
  #ifdef CO_FOG
  if (!gameInPrepass()) {
    float h = gameHeightFog(vFogPos.y, 1.0, m_a.w);
    float vis = gameFogVisibility(fogSqDist(vFogPos), 1.0, m_b.z, m_b.w);
    col = mix(col, gameFogColor(gl_FragCoord.xy), 1.0 - h * vis);
  }
  #endif
  #ifdef CO_DITHER
  col += vec3(gameBlueNoise(vNoise));
  #endif
  gl_FragColor = vec4(col, 0.0);
}
`;

const RAIN_PARAMS = /* glsl */ `
uniform vec4 _Params[5];
#define m_a _Params[1]
#define m_b _Params[2]
#define m_c _Params[3]
#define m_main_st _Params[4]
`;

export const RAIN_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_VERTEX_CHUNK}
${STAGE_GAMMA_TO_LINEAR}
${RAIN_PARAMS}
uniform vec3 _Color;
uniform float _ColorAlpha;
uniform float _StageTime;
attribute vec4 color;
flat varying vec4 vBaseColor;
varying vec2 vUv;
varying vec4 vColor;

void main() {
  mat4 world = unityMatrix(modelMatrix);
  float t = _StageTime;
  float phase = fract((t / 20.0) * -m_a.w + color.r);
  vec3 lp = unityVector(position) - unityVector(normal) * (phase * m_b.x);
  gl_Position = clipPosition((world * vec4(lp, 1.0)).xyz);
  vUv = uv * m_main_st.xy + m_main_st.zw + (m_c.yz * t) * m_main_st.xy;
  float y = lp.y + world[3].y;
  float bottom = clamp((y - m_b.w) / m_c.x, 0.0, 1.0);
  bottom = bottom * bottom * (3.0 - 2.0 * bottom);
  float top = clamp((y - m_b.y) / -m_b.z, 0.0, 1.0);
  vColor = vec4(color.rgb, color.a * bottom * top);
  vBaseColor = vec4(stageGammaToLinear(_Color), _ColorAlpha);
}
`;

export const RAIN_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${RAIN_PARAMS}
uniform sampler2D _MainTex;
flat varying vec4 vBaseColor;
varying vec2 vUv;
varying vec4 vColor;

void main() {
  // The fog buffer brightens the drops
  vec3 bl = gameInPrepass() ? vec3(0.0) : gameFogColor(gl_FragCoord.xy);
  float fogA = (max(bl.r, max(bl.g, bl.b)) * 3.0 - 0.1) * m_a.z;
  vec3 tex = texture2D(_MainTex, vUv).rgb;
  vec3 rgb = vBaseColor.rgb * m_a.x * tex;
  float a = vBaseColor.a * tex.r * (vColor.g * 0.4 + 0.7) * (vColor.a * vColor.a);
  a = a * m_a.y + fogA;
  gl_FragColor = vec4(rgb * a, a);
}
`;

const LIGHTNING_PARAMS = /* glsl */ `
uniform vec4 _Params[5];
#define m_a _Params[1]
#define m_b _Params[2]
#define m_c _Params[3]
`;

export const LIGHTNING_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_VERTEX_CHUNK}
${STAGE_GAMMA_TO_LINEAR}
${LIGHTNING_PARAMS}
uniform vec3 _Color;
uniform float _ColorAlpha;
uniform float _StageTime;
uniform float _TimeOffset;
uniform vec4 _TargetPoint;
uniform sampler2D _NoiseTex;
uniform sampler2D _TimingTex;
attribute vec2 uv1;
flat varying vec4 vBaseColor;
varying vec2 vUv;
varying float vAlpha;

void main() {
  mat4 world = unityMatrix(modelMatrix);
  vec3 target = (inverse(world) * vec4(unityVector(_TargetPoint.xyz), 1.0)).xyz;
  // uv1: x across the strip, y along the bolt
  float t = uv1.y;
  vec3 base = target * t;
  float y = position.y * m_b.z + base.y;
  float e = 1.0 - 2.0 * abs(t - 0.5);
  float k = clamp(e * e * m_b.w, 0.0, 1.0);
  float clock = m_c.w > 0.5 ? _TimeOffset : _StageTime * 0.05;
  float phase = world[3].x + world[3].z + clock;
  float timing = textureLod(_TimingTex, vec2(phase, 0.0), 0.0).x;
  vec2 sm = textureLod(_NoiseTex, vec2(uv1.x, t * m_a.x + phase * m_a.z + timing), 0.0).xy;
  vec2 bg = textureLod(_NoiseTex, vec2(uv1.x, t * m_a.w + phase * m_b.y + timing), 0.0).xy;
  vec2 disp = (sm - 0.5) * k * m_a.y + (bg - 0.5) * k * m_b.x;
  vec3 p = vec3(base.x + disp.x * m_c.x, y + disp.y, base.z);
  gl_Position = clipPosition((world * vec4(p, 1.0)).xyz);
  vUv = uv;
  vAlpha = clamp(e * m_b.w, 0.0, 1.0);
  vBaseColor = vec4(stageGammaToLinear(_Color), _ColorAlpha);
}
`;

export const LIGHTNING_FRAG = /* glsl */ `
${LIGHTNING_PARAMS}
uniform sampler2D _MainTex;
flat varying vec4 vBaseColor;
varying vec2 vUv;
varying float vAlpha;

void main() {
  vec4 c = texture2D(_MainTex, vUv.yx);
  c.a *= vAlpha;
  c *= vBaseColor;
  float a2 = c.a * c.a;
  float wb = clamp(a2 * m_c.z, 0.0, 1.0);
  gl_FragColor = vec4(mix(c.rgb * (a2 * m_c.y), vec3(1.0), wb), a2);
}
`;
