// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/shaders/{post,prepass_line,sky}.wgsl,
// changed for WebGL2/three.js
import { GAME_ACES_CHUNK } from '../shaders/chunks';

/** Rounds like the game's R11G11B10 targets (toward zero), which our half-float targets hold exactly. */
export const GAME_R11G11B10_CHUNK = /* glsl */ `
vec3 gameR11G11B10(vec3 c) {
  vec3 v = clamp(c, vec3(0.0), vec3(65024.0));
  vec3 e = floor(log2(max(v, vec3(5.9604645e-8))));
  // log2 next to an exact power of two can land on the wrong side
  e -= 1.0 - step(exp2(e), v);
  e += step(exp2(e + 1.0), v);
  e = max(e, vec3(-14.0));
  vec3 ulp = exp2(e - vec3(6.0, 6.0, 5.0));
  return floor(v / ulp) * ulp;
}
`;

export const GAME_TENT_CHUNK = /* glsl */ `
vec4 gameTent(sampler2D source, vec2 uv, vec2 texelSize, float sampleScale) {
  vec4 d = texelSize.xyxy * vec4(1.0, 1.0, -1.0, 0.0) * sampleScale;
  vec4 s = textureLod(source, uv - d.xy, 0.0);
  s += textureLod(source, uv - d.wy, 0.0) * 2.0;
  s += textureLod(source, uv - d.zy, 0.0);
  s += textureLod(source, uv + d.zw, 0.0) * 2.0;
  s += textureLod(source, uv, 0.0) * 4.0;
  s += textureLod(source, uv + d.xw, 0.0) * 2.0;
  s += textureLod(source, uv + d.zy, 0.0);
  s += textureLod(source, uv + d.wy, 0.0) * 2.0;
  s += textureLod(source, uv + d.xy, 0.0);
  return s * 0.0625;
}
`;

export const GAME_FOG_DOWNSAMPLE_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform vec2 _SourceTexelSize;
varying vec2 vUv;
${GAME_R11G11B10_CHUNK}
void main() {
  vec2 t = _SourceTexelSize;
  vec3 c = textureLod(_SourceTex, vUv - t, 0.0).rgb;
  c += textureLod(_SourceTex, vUv + vec2(t.x, -t.y), 0.0).rgb;
  c += textureLod(_SourceTex, vUv + vec2(-t.x, t.y), 0.0).rgb;
  c += textureLod(_SourceTex, vUv + t, 0.0).rgb;
  gl_FragColor = vec4(gameR11G11B10(c * 0.25), 1.0);
}
`;

/** BOX_UPSAMPLE: the reflection's cheaper 4 tap upsample. */
export const GAME_FOG_UPSAMPLE_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform sampler2D _BloomTex;
uniform vec2 _SourceTexelSize;
uniform float _SampleScale;
uniform float _CombineSrc;
uniform float _CombineDst;
varying vec2 vUv;
${GAME_R11G11B10_CHUNK}
${GAME_TENT_CHUNK}
void main() {
  #ifdef BOX_UPSAMPLE
  vec2 b = _SourceTexelSize * 0.5 * _SampleScale;
  vec4 upsampled = 0.25 * (
    textureLod(_SourceTex, vUv - b, 0.0)
      + textureLod(_SourceTex, vUv + vec2(b.x, -b.y), 0.0)
      + textureLod(_SourceTex, vUv + vec2(-b.x, b.y), 0.0)
      + textureLod(_SourceTex, vUv + b, 0.0)
  );
  #else
  vec4 upsampled = gameTent(_SourceTex, vUv, _SourceTexelSize, _SampleScale);
  #endif
  vec4 c = upsampled * _CombineDst + textureLod(_BloomTex, vUv, 0.0) * _CombineSrc;
  gl_FragColor = vec4(gameR11G11B10(c.rgb), 1.0);
}
`;

export const GAME_FOG_FINAL_UPSAMPLE_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform sampler2D _BloomTex;
uniform sampler2D _GlobalIntensityTex;
uniform vec2 _SourceTexelSize;
uniform float _SampleScale;
uniform float _CombineSrc;
uniform float _CombineDst;
uniform float _AutoExposureLimit;
uniform float _LegacyAutoExposure;
varying vec2 vUv;
${GAME_ACES_CHUNK}
${GAME_R11G11B10_CHUNK}
${GAME_TENT_CHUNK}
void main() {
  vec4 c = gameTent(_SourceTex, vUv, _SourceTexelSize, _SampleScale) * _CombineDst
    + textureLod(_BloomTex, vUv, 0.0) * _CombineSrc;
  float luminance = dot(textureLod(_GlobalIntensityTex, vec2(0.5), 0.0).rgb, vec3(0.3, 0.59, 0.11));
  float cap = _LegacyAutoExposure > 0.5 ? luminance * _AutoExposureLimit : 0.004 * _AutoExposureLimit;
  float exposure = min(cap, 0.1 / sqrt(max(luminance, 1e-6)));
  gl_FragColor = vec4(gameR11G11B10(gameAces(c.rgb * exposure)), 1.0);
}
`;

export const GAME_SKY_GRADIENT_FRAG = /* glsl */ `
uniform sampler2D _GradientTex;
uniform vec4 _Color;
varying vec3 vWorldDir;
${GAME_ACES_CHUNK}
void main() {
  float t = clamp(normalize(vWorldDir).y * 0.5 + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(gameAces(textureLod(_GradientTex, vec2(t, 0.5), 0.0).rgb * _Color.rgb), 0.0);
}
`;

export const GAME_CAPTURE_VERT = /* glsl */ `
attribute vec3 viewPos;
attribute vec4 quadColor;
attribute vec3 uv3;
varying vec4 vTangent;
varying vec4 vColor;
varying vec3 vUv3;
void main() {
  gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0);
  // Perspective interpolation of the view position on a flat screen quad
  vTangent = vec4(viewPos / viewPos.z, 1.0 / viewPos.z);
  vec3 c = quadColor.rgb;
  vColor = vec4(c * (c * (c * 0.305306017 + 0.682171106) + 0.0125228781), quadColor.a);
  vUv3 = uv3;
}
`;

export const GAME_CAPTURE_FRAG = /* glsl */ `
uniform sampler2D _BloomfogAlphaMask;
uniform float _CaptureFalloff;
uniform float _CaptureOffset;
varying vec4 vTangent;
varying vec4 vColor;
varying vec3 vUv3;
void main() {
  vec3 viewPos = vTangent.xyz / vTangent.w;
  float t = max(dot(viewPos, viewPos) / max(vColor.a, 1.0) - _CaptureOffset, 0.0);
  float visibility = 1.0 / (1.0 + t * _CaptureFalloff);
  vec4 lineMask = texture2D(_BloomfogAlphaMask, vec2(vUv3.x / vUv3.z, vUv3.y));
  float r = vColor.a * vColor.a * visibility * lineMask.a;
  gl_FragColor = vec4(vColor.rgb * lineMask.rgb * r, r);
}
`;
