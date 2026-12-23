// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/shaders/objects/{note,arrow,glow,arc,
// obstacle,saber,trail,beat_effect,headset}.wgsl, changed for WebGL2/three.js
import { GAME_COMMON_CHUNK, NOODLE_CUTOUT_OFFSET_VERT_CHUNK } from '../shaders/chunks';

// Their colour target is 8 bit, so every output is clamped here. The alpha channel is the bloom mask.
//
// All game materials are two sided for three.js and drop the back faces here: the mirror pass turns the winding, and
// so none of them depends on PlanarMirror's list of materials to flip.
const FRONT_FACE_CHUNK = /* glsl */ `
bool gameFrontFace() {
  return gl_FrontFacing == (determinant(mat3(viewMatrix)) > 0.0);
}
`;

// The inverse transpose, with the determinant's sign
const WORLD_NORMAL_CHUNK = /* glsl */ `
vec3 gameWorldNormal(mat3 m, vec3 n) {
  mat3 cofactors = mat3(cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1]));
  return (cofactors * n) * sign(dot(m[0], cofactors[0]));
}
`;

const CUTOUT_CHUNK = /* glsl */ `
uniform sampler3D _CutoutNoise;
varying vec3 vCutoutPos;
varying float vCutout;
`;

const INSTANCE_VERT_CHUNK = /* glsl */ `
attribute float instanceDissolve;
attribute float instanceCutoutSeed;
attribute float instanceColorAlpha;
varying vec3 vWorldPos;
varying vec3 vColor;
varying vec3 vCutoutPos;
varying float vCutout;
${NOODLE_CUTOUT_OFFSET_VERT_CHUNK}
`;

export const GAME_NOTE_VERT = /* glsl */ `
${INSTANCE_VERT_CHUNK}
${GAME_COMMON_CHUNK}
${WORLD_NORMAL_CHUNK}
uniform float _GameLaneYaw;
varying vec3 vReflection;
varying float vDistance;
#ifndef GAME_BOMB
varying float vRim;
#endif
#ifdef GAME_DEBRIS
attribute vec4 instancePlane;
varying vec3 vObjectPos;
varying vec4 vPlane;
#endif

void main() {
  mat4 model = modelMatrix * instanceMatrix;
  vec4 worldPos = model * vec4(position, 1.0);
  vec3 worldNormal = normalize(gameWorldNormal(mat3(model), normal));
  vec3 view = normalize(gameToCamera(worldPos.xyz));
  // The cube map is in Unity's space and turns with the lane
  vec3 reflected = reflect(-view, worldNormal) * vec3(1.0, 1.0, -1.0);
  float laneCos = cos(_GameLaneYaw);
  float laneSin = sin(_GameLaneYaw);
  vReflection = vec3(
    reflected.x * laneCos + reflected.z * laneSin,
    reflected.y,
    reflected.z * laneCos - reflected.x * laneSin
  );
  vDistance = length(worldPos.xyz - gameCameraPosition());
  #ifndef GAME_BOMB
  vRim = clamp(
    (1.0 + RIM_OFFSET - dot(view, worldNormal)) * RIM_SCALE
      + max(vDistance - RIM_DISTANCE_OFFSET, 0.0) * 0.03,
    0.0,
    1.0
  );
  #endif
  #ifdef GAME_DEBRIS
  vObjectPos = position;
  vPlane = instancePlane;
  #endif
  vWorldPos = worldPos.xyz;
  vColor = instanceColor;
  vCutout = 1.0 - instanceDissolve;
  vCutoutPos = mat3(model) * position + noodleCutoutOffset(instanceCutoutSeed);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const GAME_NOTE_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${FRONT_FACE_CHUNK}
${CUTOUT_CHUNK}
uniform samplerCube _ReflectionCube;
varying vec3 vWorldPos;
varying vec3 vColor;
varying vec3 vReflection;
varying float vDistance;
#ifndef GAME_BOMB
varying float vRim;
#endif
#ifdef GAME_DEBRIS
varying vec3 vObjectPos;
varying vec4 vPlane;
#endif

void main() {
  bool front = gameFrontFace();
  #ifndef GAME_DEBRIS
  if (!front) discard;
  #endif
  float e = textureLod(_CutoutNoise, vCutoutPos * 0.5, 0.0).r - 1.1 * vCutout;
  if (e + 0.1 < 0.0) discard;
  float edge = clamp(1.0 - roundEven(e + 0.55), 0.0, 1.0);
  #ifdef GAME_DEBRIS
  // The cut face recedes with the cutout; its last 5 cm glow like the dissolve edge
  float planeDistance = dot(vObjectPos, vPlane.xyz) + vPlane.w - vCutout * (0.25 + vPlane.w);
  if (planeDistance < 0.0) discard;
  float t = clamp((planeDistance - 0.055) / -0.005, 0.0, 1.0);
  edge = min(t * t * (3.0 - 2.0 * t) + edge, 1.0);
  #endif
  #ifdef GAME_BOMB
  float rim = 0.0;
  #else
  float rim = vRim;
  #endif
  float x = (1.0 - SMOOTHNESS) + rim + clamp(vDistance * 0.01 - 0.3, 0.0, 1.0);
  float mip = (1.7 - 0.7 * x) * x * 6.0;
  vec3 reflection = textureLod(_ReflectionCube, front ? vReflection : -vReflection, mip).rgb;
  vec3 lit = (1.0 - rim * 0.2) * (front ? 1.0 : 0.259259254) * vColor * reflection;
  vec3 color = gameAces(mix(lit, vColor, edge));
  #ifndef GAME_DEBRIS
  float fog = 1.0 - gameObjectFogVisibility(vWorldPos, 100.0, 0.5, FOG_HEIGHT_SCALE, 0.0);
  color = mix(color, gameFogColor(gl_FragCoord.xy), fog);
  #endif
  gl_FragColor = clamp(vec4(color, edge), 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

export const GAME_ARROW_VERT = /* glsl */ `
${INSTANCE_VERT_CHUNK}
void main() {
  mat4 model = modelMatrix * instanceMatrix;
  vec4 worldPos = model * vec4(position + vec3(0.0, 0.108, 0.2535), 1.0);
  vWorldPos = worldPos.xyz;
  vCutout = 1.0 - instanceDissolve;
  vCutoutPos = mat3(model) * position + noodleCutoutOffset(instanceCutoutSeed);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const GAME_ARROW_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${FRONT_FACE_CHUNK}
${CUTOUT_CHUNK}
varying vec3 vWorldPos;

void main() {
  if (!gameFrontFace()) discard;
  float e = textureLod(_CutoutNoise, vCutoutPos * 2.0, 0.0).r - 1.1 * vCutout + 0.1;
  if (e < 0.0) discard;
  float visibility = gameObjectFogVisibility(vWorldPos, 49.0, 1.0, 0.0, 0.0);
  float edge = max(1.0 - roundEven(abs(e) + 0.45), 0.0);
  vec3 color = mix(gameFogColor(gl_FragCoord.xy), vec3(1.0 + edge, 1.0, 1.0), visibility);
  gl_FragColor = clamp(vec4(color, 0.0), 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

export const GAME_GLOW_VERT = /* glsl */ `
attribute float instanceDissolve;
attribute float instanceColorAlpha;
${GAME_COMMON_CHUNK}
varying vec2 vUv;
varying vec4 vColor;
varying float vSqDist;
void main() {
  vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vUv = uv;
  vColor = vec4(instanceColor, instanceColorAlpha * instanceDissolve);
  vSqDist = gameFogSqDist(worldPos.xyz);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const GAME_GLOW_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
uniform sampler2D _GlowTex;
varying vec2 vUv;
varying vec4 vColor;
varying float vSqDist;
void main() {
  float a = vColor.a * texture2D(_GlowTex, vUv).a;
  float alpha = clamp(a, 0.0, 1.0) * a;
  float clarity = gameFogVisibility(vSqDist, 1.0, 1.0, 49.0);
  #ifdef GAME_CIRCLE_GLOW
  vec3 color = mix(vColor.rgb * alpha, gameFogColor(gl_FragCoord.xy) * alpha, 1.0 - clarity);
  color = color + clarity * alpha * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD;
  #else
  alpha *= clarity;
  vec3 color = vColor.rgb * alpha;
  #endif
  gl_FragColor = clamp(vec4(color, alpha), 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

// The jump itself (_ArcDrop, the beats) is the classic arc's, so both looks place an arc the same
export const GAME_ARC_VERT = /* glsl */ `
uniform float _PlaybackBeat;
uniform float _StartBeat;
uniform float _EndBeat;
uniform float _JumpBeats;
uniform float _TravelPerBeat;
uniform float _CurveLength;
uniform float _StartFadeDistance;
uniform float _EndFadeDistance;
uniform float _NoiseSeed;
uniform float _ClockSeconds;
uniform float _ArcDrop;
uniform float _NoodleDissolve;
uniform float _LaneClamp;
// Saber point in the arc's space, and how much it attracts
uniform vec4 _Attraction;
uniform float _SecondsPerBeat;
attribute vec3 arcData;
varying vec2 vUv;
varying float vAcross;
varying vec3 vWorldPos;
varying float vAlpha;
const float WIDTH = 0.15;

void main() {
  float pointBeat = mix(_StartBeat, _EndBeat, arcData.z);
  float jumpProgress = clamp((_PlaybackBeat - pointBeat + _JumpBeats) / _JumpBeats, 0.0, 1.0);
  float gravityPhase = 1.0 - jumpProgress;
  float zLength = max((_EndBeat - _StartBeat) * _TravelPerBeat, 1e-4);
  float ahead = arcData.z * zLength;
  float halfDistance = _JumpBeats * _TravelPerBeat;

  // The weight of the saber attraction
  float saberZ = -_Attraction.z;
  float zAhead = max(ahead - saberZ, 0.0);
  float w = 1.0 - zAhead / max(zLength - saberZ, 1.0);
  w *= 1.0 - min(halfDistance, zAhead) / halfDistance;
  w *= clamp(saberZ / _TravelPerBeat * _SecondsPerBeat / 0.25, 0.0, 1.0);
  w = w * w * _Attraction.w;

  // Soft lane limits: y into [WIDTH, 3], x into [-2.5, 2.5]. Not for Noodle arcs, which may go anywhere
  float yRaw = position.y + ARC_BASE_Y - _ArcDrop * gravityPhase * gravityPhase;
  float sy = clamp((yRaw - WIDTH) * 0.666666687 / (3.0 - WIDTH) + 0.166666672, 0.0, 1.0);
  sy = sy * sy * (3.0 - 2.0 * sy);
  float y = _LaneClamp > 0.5 ? sy * (3.0 - WIDTH) + WIDTH : yRaw;
  float sx = clamp((position.x + 2.5) * 0.13333334 + 0.166666672, 0.0, 1.0);
  sx = sx * sx * (3.0 - 2.0 * sx);
  float x = _LaneClamp > 0.5 ? sx * 5.0 - 2.5 : position.x;
  vec3 center = mix(vec3(x, y - ARC_BASE_Y, -ahead), _Attraction.xyz, w);

  float toCut = (pointBeat - _PlaybackBeat) * _TravelPerBeat;
  float width = WIDTH * clamp(toCut * 4.0 + 2.0, 0.0, 1.0);
  center += normal * ((arcData.x - 0.5) * 2.0 * width);

  // The dip around the point where the saber touches the arc
  vec3 toSaber = (center - _Attraction.xyz) / 0.5;
  float dip = clamp(dot(toSaber, toSaber), 0.0, 1.0);
  dip *= dip;

  float pointElapsed = max(_PlaybackBeat - (pointBeat - _JumpBeats), 0.0);
  float spawnFade = clamp(pointElapsed / (_JumpBeats * 0.5), 0.0, 1.0);
  float cutFade = clamp(toCut * 4.0, 0.0, 1.0);
  float startFade = clamp(arcData.y * _CurveLength / _StartFadeDistance, 0.0, 1.0);
  float endFade = clamp((1.0 - arcData.y) * _CurveLength / _EndFadeDistance, 0.0, 1.0);
  vAlpha = dip * startFade * startFade * endFade * endFade * spawnFade * cutFade * _NoodleDissolve;

  vAcross = 1.0 - arcData.x;
  vUv = vec2(arcData.y, vAcross) * (vec2(_CurveLength, 2.0 * width) * vec2(0.1, 3.0)) + _ClockSeconds * vec2(1.8, 0.17);
  vUv.x += _NoiseSeed;

  vec4 worldPos = modelMatrix * vec4(center, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const GAME_ARC_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
uniform sampler2D _ArcNoise;
uniform vec4 _ArcColor;
varying vec2 vUv;
varying float vAcross;
varying vec3 vWorldPos;
varying float vAlpha;
void main() {
  float edge = 1.0 - 2.0 * abs(vAcross - 0.5);
  edge *= edge;
  float visibility = gameObjectFogVisibility(vWorldPos, 100.0, 0.5, 0.0, 0.0);
  float alpha = edge * texture2D(_ArcNoise, vUv).r * vAlpha * _ArcColor.a * visibility;
  float boost = visibility * visibility * alpha;
  vec3 color = _ArcColor.rgb * alpha + boost * boost * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD;
  gl_FragColor = clamp(vec4(color, alpha), 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

// instanceUvScale holds the size of the box, which is also the scale of the instance's unit cube
export const GAME_WALL_VERT = /* glsl */ `
${INSTANCE_VERT_CHUNK}
${GAME_COMMON_CHUNK}
${WORLD_NORMAL_CHUNK}
attribute vec3 instanceUvScale;
varying float vColorAlpha;
#ifdef WALL_CORE_GRAB
attribute vec4 tangent;
varying vec2 vNoiseUv;
varying vec3 vToCamera;
varying vec3 vWorldNormal;
varying float vClipW;
#endif

void main() {
  mat4 model = modelMatrix * instanceMatrix;
  vCutout = 1.0 - instanceDissolve;
  #ifdef WALL_FRAME
  // A band of constant width around every edge
  vec3 halfSize = instanceUvScale * 0.5;
  vec3 corner = sign(position);
  vec3 local = (corner + (position - corner) * 0.05 / halfSize) * 0.5;
  #else
  vec3 local = position;
  #ifndef WALL_CORE_GRAB
  float shrink = 1.0 - vCutout * vCutout;
  local.xy *= shrink;
  #endif
  #endif
  vec4 worldPos = model * vec4(local, 1.0);
  vWorldPos = worldPos.xyz;
  vCutoutPos = mat3(model) * local + noodleCutoutOffset(instanceCutoutSeed);
  vColor = instanceColor;
  vColorAlpha = instanceColorAlpha;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
  #ifdef WALL_CORE_GRAB
  vec3 unityTangent = tangent.xyz * vec3(1.0, 1.0, -1.0);
  vec3 unityNormal = normal * vec3(1.0, 1.0, -1.0);
  vNoiseUv = vec2(dot(instanceUvScale, unityTangent), dot(instanceUvScale, cross(unityTangent, unityNormal)))
    * uv * 0.3;
  vWorldNormal = gameWorldNormal(mat3(model), normal);
  vToCamera = gameToCamera(worldPos.xyz);
  vClipW = gl_Position.w;
  #endif
}
`;

export const GAME_WALL_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${FRONT_FACE_CHUNK}
${CUTOUT_CHUNK}
varying vec3 vWorldPos;
varying vec3 vColor;
varying float vColorAlpha;
#ifdef WALL_CORE_GRAB
uniform sampler2D _WallSceneTexture;
uniform sampler2D _WallNoiseTexture;
uniform float _WallDisplacementStrength;
uniform float _WallTintToWhite;
varying vec2 vNoiseUv;
varying vec3 vToCamera;
varying vec3 vWorldNormal;
varying float vClipW;
#endif

vec3 linearToGamma(vec3 c) {
  return mix(
    1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
    c * 12.92,
    vec3(lessThanEqual(c, vec3(0.0031308)))
  );
}

void cutout() {
  if (textureLod(_CutoutNoise, vCutoutPos * 0.2, 0.0).r - vCutout * 1.1 + 0.1 < 0.0) discard;
}

void main() {
  #ifdef WALL_FRAME
  if (!gameFrontFace()) discard;
  cutout();
  float visibility = gameObjectFogVisibility(vWorldPos, 7.0, 1.0, 2.5, 0.0);
  vec4 color = mix(vec4(gameFogColor(gl_FragCoord.xy), 0.0), vec4(vColor, vColorAlpha * 2.0), visibility);
  #else
  float visibility = gameObjectFogVisibility(vWorldPos, 100.0, 1.0, 2.5, 0.0);
  vec3 gamma = linearToGamma(vColor);
  vec3 tint = gameSrgbToLinear(mix(gamma, vec3(1.0), 0.75));
  vec3 add = gameSrgbToLinear(gamma * 0.2);
  #ifdef WALL_CORE_GRAB
  cutout();
  float tintAlpha = mix(vColorAlpha, 1.0, _WallTintToWhite);
  vec2 shift = (texture2D(_WallNoiseTexture, vNoiseUv).rg - 0.5) * _WallDisplacementStrength * tintAlpha;
  shift *= clamp(sqrt(abs(dot(normalize(vToCamera), normalize(vWorldNormal)))), 0.0, 1.0);
  vec2 screenUv = gl_FragCoord.xy / vec2(textureSize(_WallSceneTexture, 0));
  vec4 color = textureLod(_WallSceneTexture, screenUv + shift / vClipW, 0.0) * vec4(tint, tintAlpha) + vec4(add, 0.0);
  color.a *= 0.75;
  color = mix(vec4(gameFogColor(gl_FragCoord.xy), 0.0), color, visibility);
  #else
  // A mirror's view has a negative determinant: the reflection shows no wall cores
  if (determinant(mat3(viewMatrix)) < 0.0 || !gameFrontFace()) discard;
  vec4 color = vec4(gameFogColor(gl_FragCoord.xy) * tint + add, visibility * 0.7);
  #endif
  #endif
  gl_FragColor = clamp(color, 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

export const GAME_SABER_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${WORLD_NORMAL_CHUNK}
varying vec3 vFromCamera;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vRim;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vUv = uv;
  vWorldNormal = normalize(gameWorldNormal(mat3(modelMatrix), normal));
  vFromCamera = gameFromCamera(worldPos.xyz);
  vec3 axis = normalize(gameWorldNormal(mat3(modelMatrix), vec3(0.0, 0.0, 1.0)));
  vec3 toCamera = gameToCamera(modelMatrix[3].xyz);
  vec3 across = normalize(toCamera - axis * dot(axis, toCamera));
  vRim = clamp((0.99 - dot(across, vWorldNormal)) * 40.0, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const GAME_SABER_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${FRONT_FACE_CHUNK}
uniform vec3 _Color;
#ifdef SABER_BLADE
uniform sampler2D _SaberNoise;
uniform float _ClockSeconds;
#endif
#ifdef SABER_HANDLE
uniform vec3 _HandleColor;
#endif
varying vec3 vFromCamera;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying float vRim;
void main() {
  if (!gameFrontFace()) discard;
  #ifdef SABER_EDGES
  vec4 color = vec4(_Color, 1.0);
  #endif
  #ifdef SABER_BLADE
  float noise = texture2D(_SaberNoise, vUv + vec2(0.0, 6.0) * _ClockSeconds / 20.0).r;
  vec4 base = vec4(clamp(noise + _Color, 0.0, 1.0), 0.0);
  vec4 color = mix(base, vec4(_Color, 1.0), noise + vRim);
  #endif
  #ifdef SABER_HANDLE
  float t = clamp(1.0 - abs(dot(vWorldNormal, normalize(vFromCamera))), 0.0, 1.0);
  t = t * t * (3.0 - 2.0 * t);
  vec4 color = vec4(gameAces(mix(_HandleColor, _Color, t)), 0.0);
  #endif
  gl_FragColor = clamp(color, 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

export const GAME_TRAIL_VERT = /* glsl */ `
attribute vec2 trailUv;
attribute vec4 trailColor;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = trailUv;
  vColor = trailColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const GAME_TRAIL_FRAG = /* glsl */ `
uniform sampler2D _TrailTexture;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  gl_FragColor = clamp(vec4(vColor.rgb * texture2D(_TrailTexture, vUv).rgb * vColor.a, vColor.a), 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

export const GAME_SPAWN_FLASH_VERT = /* glsl */ `
attribute float instanceColorAlpha;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = uv;
  vColor = clamp(vec4(instanceColor, instanceColorAlpha), 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

export const GAME_SPAWN_FLASH_FRAG = /* glsl */ `
uniform sampler2D _StripeTex;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  float alpha = vColor.a * texture2D(_StripeTex, vUv).a * 0.2;
  gl_FragColor = clamp(vec4(vColor.rgb * alpha + alpha * alpha, alpha), 0.0, 1.0);
  #include <colorspace_fragment>
}
`;

export const GAME_HEADSET_VERT = /* glsl */ `
${WORLD_NORMAL_CHUNK}
varying vec3 vWorldNormal;
void main() {
  vWorldNormal = gameWorldNormal(mat3(modelMatrix), normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const GAME_HEADSET_FRAG = /* glsl */ `
${FRONT_FACE_CHUNK}
uniform vec3 _Color;
varying vec3 vWorldNormal;
void main() {
  vec3 worldNormal = normalize(vWorldNormal);
  if (!gameFrontFace()) worldNormal = -worldNormal;
  float light = 0.45 + 0.55 * max(dot(worldNormal, normalize(vec3(0.3, 0.8, 0.5))), 0.0);
  // Alpha 0: the headset never glows
  gl_FragColor = vec4(clamp(_Color * light, 0.0, 1.0), 0.0);
  #include <colorspace_fragment>
}
`;
