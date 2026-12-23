// The GAME_LOOK parts are ported from BeatLeader-Replayer (GPL-3.0-or-later),
// crates/bsr-engine/src/shaders/objects/{cut_sparkles,shockwave}.wgsl, changed for WebGL2/three.js
import { SCENE_DISTANCE_CHUNK } from '../post-bloom/scene-depth';

// Particle motion and shading of the game's note cut effects, as a function of song time.

export const CUT_SPARKLE_VERT = /* glsl */ `
attribute vec4 cutOrigin; // xyz, birth time
attribute vec4 cutDirection; // xyz, start speed
attribute vec4 cutColor; // rgb, lifetime
uniform float _Time;
uniform float _StartAlpha;
uniform float _SpeedLimit;
uniform float _LimitRate;
uniform float _Drag;
uniform float _NoiseStrength;
uniform float _Size;
uniform float _LengthScale;
uniform vec2 _FadeIn;
uniform float _SpeedAlpha;
varying vec4 vColor;
varying vec2 vUv;
varying float vDepth;

// Distance flown and speed after t seconds. Unity's per-frame speed limit is solved as the exponential decay
// v' = -limitRate * (v - limit) - drag * v while v > limit, then as plain drag.
vec2 cutTravel(float startSpeed, float t) {
  if (startSpeed <= _SpeedLimit) return vec2(startSpeed * t, startSpeed);
  float rate = _LimitRate + _Drag;
  float restSpeed = _LimitRate * _SpeedLimit / rate;
  float excess = startSpeed - restSpeed;
  float limited = _Drag > 0.0 ? min(t, log(excess / (_SpeedLimit - restSpeed)) / rate) : t;
  float decay = exp(-rate * limited);
  vec2 travel = vec2(restSpeed * limited + excess * (1.0 - decay) / rate, restSpeed + excess * decay);
  if (t > limited) {
    float slowed = exp(-_Drag * (t - limited));
    travel = vec2(travel.x + _SpeedLimit * (1.0 - slowed) / _Drag, _SpeedLimit * slowed);
  }
  return travel;
}

vec3 cutNoise(vec3 p) {
  p *= 6.2831853;
  return 0.5 * vec3(
    sin(p.y + 1.3) + cos(p.z + 4.1),
    sin(p.z + 2.7) + cos(p.x + 0.6),
    sin(p.x + 5.2) + cos(p.y + 3.4)
  );
}

void main() {
  float age = _Time - cutOrigin.w;
  float lifetime = cutColor.w;
  if (age < 0.0 || age >= lifetime) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 travel = cutTravel(cutDirection.w, age);
  vec3 worldPos = cutOrigin.xyz + cutDirection.xyz * travel.x;
  vec3 drift = cutNoise(worldPos) * _NoiseStrength;
  vec3 velocity = cutDirection.xyz * travel.y + drift;
  worldPos += drift * age;

  // Stretched billboard: the particle is the head, the quad trails behind it
  vec3 head = (viewMatrix * vec4(worldPos, 1.0)).xyz;
  vec3 viewVelocity = mat3(viewMatrix) * velocity;
  float speed = length(viewVelocity);
  vec3 heading = viewVelocity / max(speed, 1e-5);
  vec3 side = cross(heading, head);
  side /= max(length(side), 1e-5);
  #ifdef GAME_LOOK
  head += heading * 0.5 * _Size;
  #endif
  vec3 viewPos = head
    - heading * uv.x * (_Size * _LengthScale + speed * 0.05)
    + side * (uv.y - 0.5) * _Size;
  gl_Position = projectionMatrix * vec4(viewPos, 1.0);

  float t = age / lifetime;
  float alpha = clamp((t - _FadeIn.x) / (_FadeIn.y - _FadeIn.x), 0.0, 1.0)
    * clamp((1.0 - t) / (1.0 - _FadeIn.y), 0.0, 1.0);
  if (_SpeedAlpha > 0.0) alpha *= clamp(speed * _SpeedAlpha, 0.0, 1.0);
  vColor = vec4(cutColor.rgb, alpha * _StartAlpha);
  vUv = uv;
  vDepth = -viewPos.z;
}
`;

export const CUT_SPARKLE_FRAG = /* glsl */ `
varying vec4 vColor;
varying vec2 vUv;
varying float vDepth;

#ifdef GAME_LOOK
uniform sampler2D _SparkleTex;
#endif

// A streak: brightest just behind the head, fading to the tail and to both sides
float sparkleShape(vec2 uv) {
  float along = cos(uv.x * 1.5707963);
  return 0.87 * smoothstep(0.0, 0.04, uv.x) * along * along * pow(max(sin(uv.y * 3.1415927), 0.0), 1.5);
}

void main() {
  #ifdef GAME_LOOK
  float shape = texture2D(_SparkleTex, vUv).r;
  #else
  float shape = sparkleShape(vUv);
  #endif
  float alpha = clamp((vDepth - 0.5) * 0.5, 0.0, 1.0) * vColor.a * 3.0 * shape;
  alpha *= min(alpha, 1.0);
  #ifdef GAME_LOOK
  float whiteBoost = alpha * alpha;
  #else
  float whiteBoost = alpha * alpha * 1.5 - 0.1;
  #endif
  gl_FragColor = clamp(vec4(vColor.rgb * alpha + whiteBoost, alpha), 0.0, 1.0);
}
`;

export const SHOCKWAVE_VERT = /* glsl */ `
uniform vec4 _CenterSize;
uniform float _Rotation;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec4 vScreenPos;
void main() {
  float sine = sin(_Rotation);
  float cosine = cos(_Rotation);
  vec2 offset = mat2(cosine, sine, -sine, cosine) * position.xz * _CenterSize.w;
  vWorldPos = _CenterSize.xyz + vec3(offset.x, 0.0, offset.y);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  vScreenPos = vec4((gl_Position.xy + gl_Position.ww) * 0.5, gl_Position.zw);
}
`;

// The blend mixes the displaced copy over the scene. Pixels the wave does not move are left alone, because the copy has
// no antialiasing.
export const SHOCKWAVE_FRAG = /* glsl */ `
uniform sampler2D _SceneTexture;
uniform float _Alpha;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec4 vScreenPos;

// A soft ring that shifts the scene sideways away from its center, and down, most at its far side
vec2 waveDisplacement(vec2 offset) {
  float radius = max(length(offset), 1e-5);
  float ring = cos(min(abs(radius - 0.3125) / 0.19, 1.0) * 1.5707963);
  vec2 outward = offset / radius;
  return ring * ring * vec2(0.5 * outward.x, -0.25 * (1.0 + outward.y));
}

${SCENE_DISTANCE_CHUNK}
// Nearest of the four texels a filtered colour lookup mixes, so the edge of a near object does not bleed in
float nearestSceneDistance(vec2 pixel) {
  ivec2 texel = ivec2(floor(pixel - 0.5));
  return min(
    min(sceneDistance(texel), sceneDistance(texel + ivec2(1, 0))),
    min(sceneDistance(texel + ivec2(0, 1)), sceneDistance(texel + ivec2(1, 1)))
  );
}

void main() {
  vec2 offset = vUv - 0.5;
  if (dot(offset, offset) > 0.25) discard;
  float viewAngle = min(sqrt(abs(normalize(cameraPosition - vWorldPos).y)) * 1.5, 1.0);
  vec2 screenUv = vScreenPos.xy / vScreenPos.w;
  vec2 displacement = waveDisplacement(offset) * 0.35 * _Alpha * viewAngle / vScreenPos.w;
  // Like the game: no shift towards objects in front of the wave, the full shift from 1 m behind it
  vec2 size = vec2(textureSize(_SceneDepth, 0));
  displacement *= clamp(nearestSceneDistance((screenUv + displacement) * size) - vScreenPos.w, 0.0, 1.0);
  if (length(displacement * size) < 0.5) discard;
  gl_FragColor = texture2D(_SceneTexture, screenUv + displacement);
}
`;

export const GAME_SHOCKWAVE_FRAG = /* glsl */ `
uniform sampler2D _SceneTexture;
uniform sampler2D _DistortionTex;
uniform float _Alpha;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec4 vScreenPos;

${SCENE_DISTANCE_CHUNK}
void main() {
  // Culled from below
  if (cameraPosition.y < vWorldPos.y) discard;
  float viewAngle = clamp(sqrt(abs(normalize(cameraPosition - vWorldPos).y)) * 1.5, 0.0, 1.0);
  vec2 size = vec2(textureSize(_SceneDepth, 0));
  vec2 displacement = (texture2D(_DistortionTex, vUv).xy - 0.5) * 0.35 * _Alpha * viewAngle;
  displacement.y *= size.x / size.y;
  displacement /= vScreenPos.w;
  vec2 screenUv = vScreenPos.xy / vScreenPos.w;
  // Only what is behind the wave bends. The numbers are the wave's own depth as the game's 32 bit projection rounds it
  float behind = sceneDistance(ivec2(floor((screenUv + displacement) * size)))
    - max(0.9537 * vScreenPos.w - 0.0098, 0.0);
  vec2 texel = floor((screenUv + displacement * clamp(behind, 0.0, 1.0)) * size);
  if (texel == floor(screenUv * size)) discard;
  gl_FragColor = texture2D(_SceneTexture, (texel + 0.5) / size);
}
`;
