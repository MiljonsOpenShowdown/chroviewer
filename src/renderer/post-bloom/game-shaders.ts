// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/shaders/post.wgsl, changed for
// WebGL2/three.js
import { GAME_R11G11B10_CHUNK, GAME_TENT_CHUNK } from '../bloomfog/game-shaders';

const GAME_DOWNSAMPLE_13_CHUNK = /* glsl */ `
vec4 gameDownsample13(sampler2D source, vec2 uv, vec2 t) {
  vec4 a = textureLod(source, uv + t * vec2(-1.0, -1.0), 0.0);
  vec4 b = textureLod(source, uv + t * vec2(0.0, -1.0), 0.0);
  vec4 c = textureLod(source, uv + t * vec2(1.0, -1.0), 0.0);
  vec4 d = textureLod(source, uv + t * vec2(-0.5, -0.5), 0.0);
  vec4 e = textureLod(source, uv + t * vec2(0.5, -0.5), 0.0);
  vec4 f = textureLod(source, uv + t * vec2(-1.0, 0.0), 0.0);
  vec4 g = textureLod(source, uv, 0.0);
  vec4 h = textureLod(source, uv + t * vec2(1.0, 0.0), 0.0);
  vec4 i = textureLod(source, uv + t * vec2(-0.5, 0.5), 0.0);
  vec4 j = textureLod(source, uv + t * vec2(0.5, 0.5), 0.0);
  vec4 k = textureLod(source, uv + t * vec2(-1.0, 1.0), 0.0);
  vec4 l = textureLod(source, uv + t * vec2(0.0, 1.0), 0.0);
  vec4 m = textureLod(source, uv + t * vec2(1.0, 1.0), 0.0);
  vec4 color = (d + e + i + j) * 0.125;
  color += (a + b + g + f) * 0.03125;
  color += (b + c + h + g) * 0.03125;
  color += (f + g + l + k) * 0.03125;
  color += (g + h + m + l) * 0.03125;
  return color;
}
`;

export const GAME_BLOOM_PREFILTER_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform vec2 _SourceTexelSize;
varying vec2 vUv;
${GAME_R11G11B10_CHUNK}
${GAME_DOWNSAMPLE_13_CHUNK}
void main() {
  vec4 color = gameDownsample13(_SourceTex, vUv, _SourceTexelSize);
  gl_FragColor = vec4(gameR11G11B10(color.rgb * clamp(4.0 * color.a, 0.0, 1.0)), 1.0);
}
`;

export const GAME_BLOOM_DOWNSAMPLE_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform vec2 _SourceTexelSize;
varying vec2 vUv;
${GAME_R11G11B10_CHUNK}
${GAME_DOWNSAMPLE_13_CHUNK}
void main() {
  gl_FragColor = vec4(gameR11G11B10(gameDownsample13(_SourceTex, vUv, _SourceTexelSize).rgb), 1.0);
}
`;

/** Every level counts the same. */
export const GAME_BLOOM_UPSAMPLE_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform sampler2D _BloomTex;
uniform vec2 _SourceTexelSize;
uniform float _SampleScale;
varying vec2 vUv;
${GAME_R11G11B10_CHUNK}
${GAME_TENT_CHUNK}
void main() {
  vec3 color = gameTent(_SourceTex, vUv, _SourceTexelSize, _SampleScale).rgb + textureLod(_BloomTex, vUv, 0.0).rgb;
  gl_FragColor = vec4(gameR11G11B10(color), 1.0);
}
`;

/** No tone mapping here. On the canvas the output is opaque for the same reason as in POST_BLOOM_COMPOSITE_FRAG. */
export const GAME_COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform sampler2D _BloomTex;
uniform sampler2D _GameBlueNoiseTex;
uniform vec4 _GameNoise;
uniform vec2 _SourceTexelSize;
uniform float _MinAlpha;
varying vec2 vUv;
void main() {
  vec2 t = _SourceTexelSize;
  vec4 scene = textureLod(_SourceTex, vUv, 0.0);
  float alpha = scene.a
    + textureLod(_SourceTex, vUv + t * vec2(-0.5, 0.5), 0.0).a
    + textureLod(_SourceTex, vUv + t * vec2(0.5, 0.5), 0.0).a
    + textureLod(_SourceTex, vUv + t * vec2(0.0, -0.5), 0.0).a;
  alpha *= 0.25;
  vec3 bloom = textureLod(_BloomTex, vUv, 0.0).rgb;
  vec2 noiseUv = (vUv + vec2(0.1, 0.2)) * _GameNoise.xy + vec2(_GameNoise.z);
  ivec2 noiseSize = textureSize(_GameBlueNoiseTex, 0);
  ivec2 noiseTexel = ivec2(floor(noiseUv * vec2(noiseSize)));
  float noise = texelFetch(_GameBlueNoiseTex, ((noiseTexel % noiseSize) + noiseSize) % noiseSize, 0).r;
  vec3 color = clamp(scene.rgb + vec3(alpha * alpha), vec3(0.0), vec3(1.0)) + bloom * 0.3 + vec3((noise - 0.5) / 255.0);
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
  gl_FragColor.a = max(scene.a, _MinAlpha);
}
`;
