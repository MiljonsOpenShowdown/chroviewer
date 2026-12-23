// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/shaders/custom_particles.wgsl, changed for WebGL2/three.js
import { SCENE_DISTANCE_CHUNK } from '../post-bloom/scene-depth';
import { GAME_COMMON_CHUNK } from '../shaders/chunks';
import { UNITY_SPACE_CHUNK } from './effect-shaders';
import { STAGE_GAMMA_TO_LINEAR } from './material-entry';

/** Entries of the _ColorsArray uniform; the largest array of the game's environments has 120. */
export const COLORS_ARRAY_SIZE = 128;

// The vectors are packed in custom-particles-material.ts, in the same order
const PARAMS_CHUNK = /* glsl */ `
uniform vec4 _Params[32];
#define m_color _Params[0]
#define m_main_st _Params[1]
#define m_mask_st _Params[2]
#define m_mask2_st _Params[3]
#define m_pan _Params[4]
#define m_pan2 _Params[5]
#define m_a _Params[6]
#define m_b _Params[7]
#define m_c _Params[8]
#define m_d _Params[9]
#define m_e _Params[10]
#define m_f _Params[11]
#define m_mask _Params[12]
#define m_mask2 _Params[13]
#define m_grad _Params[14]
#define m_view_align _Params[15]
#define m_spec _Params[16]
#define m_disp_st _Params[17]
#define m_disp _Params[18]
#define m_disp_axes _Params[19]
#define m_flipbook _Params[20]
#define m_flipbook2 _Params[21]
#define m_dist_st _Params[22]
#define m_dist _Params[23]
#define m_dist_axes _Params[24]
#define m_sec_st _Params[25]
#define m_sec_color _Params[26]
#define m_sec_pan _Params[27]
#define m_custom _Params[28]
#define m_dissolve _Params[29]
#define m_dissolve2 _Params[30]
#define m_pixelate _Params[31]

#ifdef CP_PARTICLE
// render mode (0 billboard, 1 stretched, 2 horizontal, 3 vertical, 4 mesh), alignment (0 view, 1 world, 2 local,
// 3 facing, 4 velocity), min and max particle size; -pivot.xy, length scale, velocity scale; sheet tiles xy, 0, 0
uniform vec4 _ParticleParams[3];
#define m_psys_a _ParticleParams[0]
#define m_psys_b _ParticleParams[1]
#define m_psys_c _ParticleParams[2]
#endif
`;

const VARYINGS_CHUNK = /* glsl */ `
// The material or light color, linear
flat varying vec4 vBaseColor;
varying vec4 vVertexColor;
// uv, height for the fog, squared camera distance per vertex as in the game
varying vec4 vUvFog;
varying vec4 vMaskUv;
varying vec4 vNoiseEye;
#ifdef CP_VIEW_ALIGN
varying vec3 vViewVec;
varying vec3 vViewNormal;
#endif
#ifdef CP_GRADIENT
varying float vGradV;
#endif
#ifdef CP_COLOR_ARRAY
varying vec4 vArrayColor;
#endif
#ifdef CP_FLIPBOOK
varying vec4 vFlipW;
#endif
#if defined(CP_DISTORTION) || defined(CP_SECONDARY_COLOR)
// DISTORTION_SIMPLE's uv (xy), SECONDARY_COLOR's (zw)
varying vec4 vUvDs;
#endif
#ifdef CP_SECONDARY_COLOR
flat varying vec4 vSecondaryColor;
#endif
#ifdef CP_DISSOLVE
varying float vDissolve;
#endif
`;

export const CUSTOM_PARTICLES_VERT = /* glsl */ `
${GAME_COMMON_CHUNK}
${UNITY_SPACE_CHUNK}
${STAGE_GAMMA_TO_LINEAR}
${PARAMS_CHUNK}
${VARYINGS_CHUNK}
uniform vec3 _Color;
uniform float _ColorAlpha;
uniform float _SpriteColor;
uniform float _StageTime;
uniform float _TimeOffset;
uniform vec4 _MainTex_ST;
#ifdef CP_SECONDARY_COLOR
uniform vec3 _SecondaryColor;
uniform float _SecondaryColorAlpha;
#endif
#ifdef CP_FLIPBOOK
uniform float _StartTime;
#endif
#ifdef CP_MESH_PACKING
uniform float _MeshPackingId;
#endif
#ifdef CP_COLOR_ARRAY
uniform vec4 _ColorsArray[${COLORS_ARRAY_SIZE}];
uniform float _ColorsArrayLength;
uniform float _ColorsArrayOffset;
#endif
#if defined(CP_SPECTROGRAM) || defined(CP_SPECTROGRAM_FULL)
uniform float _SpectrumBands[64];
#endif
#ifdef CP_SPECTROGRAM_FULL
uniform float _UV3Scale;
uniform float _UV3Offset;
#endif
#ifdef CP_DISPLACEMENT
uniform sampler2D _DisplacementTex;
attribute vec4 tangent;
#endif

#ifdef CP_PARTICLE
// Unity space, per instance. A: center; B: size xy, rotation, sheet frame (below 0 without); C: velocity or the right
// axis, D: the up axis. For a mesh the xyz of B, C and D are the columns of its rotation and size
attribute vec4 particleA;
attribute vec4 particleB;
attribute vec4 particleC;
attribute vec4 particleD;
attribute vec4 particleColor;
#else
attribute vec4 color;
attribute vec2 uv1;
attribute vec2 uv2;
#endif

#ifdef CP_DISSOLVE
float dissolveDistance(vec3 pos) {
  return dot(m_dissolve.xyz * inversesqrt(dot(m_dissolve.xyz, m_dissolve.xyz)), pos) - m_dissolve.w;
}
#endif

void textureCoordinates(vec2 at, vec2 atMask, vec2 atMask2, vec4 mainSt, float tc) {
  vUvFog.xy = at * mainSt.xy + mainSt.zw + m_pan.xy * tc * mainSt.xy;
  vMaskUv.xy = atMask * m_mask_st.xy + m_mask_st.zw + m_pan.zw * tc * m_mask_st.xy;
  vMaskUv.zw = atMask2 * m_mask2_st.xy + m_mask2_st.zw + m_pan2.xy * tc * m_mask2_st.xy;
  #if defined(CP_DISTORTION) || defined(CP_SECONDARY_COLOR)
  vUvDs = vec4(
    at * m_dist_st.xy + m_dist_st.zw + (m_dist.xy * tc) * m_dist_st.xy * 0.1,
    at * m_sec_st.xy + m_sec_st.zw + m_sec_pan.xy * tc * m_sec_st.xy
  );
  #endif
  #ifdef CP_GRADIENT
  vGradV = fract(m_grad.y + m_grad.z * (tc * 0.05));
  #endif
}

#ifdef CP_PARTICLE
// The game builds particle geometry in world space (unity_ObjectToWorld is the identity)
void particleVertex(mat4 view, float tc) {
  vec3 center = particleA.xyz;
  float mode = m_psys_a.x;
  float align = m_psys_a.y;
  vec3 camRight = vec3(view[0].x, view[1].x, view[2].x);
  vec3 camUp = vec3(view[0].y, view[1].y, view[2].y);
  vec3 camFwd = vec3(view[0].z, view[1].z, view[2].z);
  vec3 cam = unityVector(gameCameraPosition());
  // Frame 0 is the top left tile, row by row; Unity uv start at the bottom
  vec4 tile = vec4(0.0, 0.0, 1.0, 1.0);
  float fr = particleB.w;
  if (fr >= 0.0) {
    float tx = max(m_psys_c.x, 1.0);
    float ty = max(m_psys_c.y, 1.0);
    float row = floor(fr / tx);
    float col = fr - row * tx;
    tile = vec4(col / tx, 1.0 - (row + 1.0) / ty, 1.0 / tx, 1.0 / ty);
  }
  vec2 uvp = tile.xy + uv * tile.zw;
  vec3 wp;
  if (mode > 3.5) {
    vec3 lp = mat3(particleB.xyz, particleC.xyz, particleD.xyz) * unityVector(position);
    if (align < 0.5 || (align > 2.5 && align < 3.5)) {
      wp = center + camRight * lp.x + camUp * lp.y + camFwd * lp.z;
    } else {
      wp = center + lp;
    }
  } else {
    float sx = particleB.x;
    float sy = particleB.y;
    float cr = cos(particleB.z);
    float sr = sin(particleB.z);
    float cu = uv.x;
    float cv = uv.y;
    if (mode < 0.5 && align < 0.5) {
      // View billboard: the size is clamped to _Min / _MaxParticleSize x the world width of the view at its depth
      float depth = isOrthographic ? 1.0 : max(dot(center - cam, camFwd), 1e-3);
      float pxw = 2.0 * depth / projectionMatrix[0][0];
      float sp = max(sy, m_psys_a.z * pxw);
      if (m_psys_a.w > 0.0) sp = min(sp, m_psys_a.w * pxw);
      float ratio = sy != 0.0 && sx != 0.0 ? sx / sy : 1.0;
      float lx = (cu - 0.5 + m_psys_b.x) * ratio;
      float ly = cv - 0.5 + m_psys_b.y;
      vec2 off = vec2(lx * cr + ly * sr, -lx * sr + ly * cr) * sp;
      wp = center + camRight * off.x + camUp * off.y;
    } else {
      vec3 right = vec3(1.0, 0.0, 0.0);
      vec3 up = vec3(0.0, 1.0, 0.0);
      float w = sx;
      float h = sy;
      float ox = 0.0;
      if (mode > 1.5 && mode < 2.5) {
        up = vec3(0.0, 0.0, 1.0);
      } else if (mode > 2.5) {
        // Vertical: turned to the camera about world Y
        vec3 t = toCamera(center);
        float l = max(length(t.xz), 1e-6);
        right = vec3(-t.z / l, 0.0, t.x / l);
      } else if (mode > 0.5) {
        // Stretched: along the velocity, facing the camera around it, the head at the particle
        vec3 vv = particleC.xyz;
        float speed = length(vv);
        vec3 dir = speed > 1e-6 ? vv / max(speed, 1e-12) : camUp;
        right = normalize(cross(normalize(toCamera(center)), dir));
        up = dir;
        h = sy * m_psys_b.z + speed * m_psys_b.w;
        ox = -0.5 * h + 0.5 * sy;
      } else if (align > 0.5 && align < 1.5) {
        right = particleC.xyz;
        up = particleD.xyz;
      } else {
        // Facing (local and velocity billboards are approximated by it)
        vec3 f = normalize(toCamera(center));
        right = normalize(cross(f, camUp));
        up = cross(right, f);
      }
      if (mode < 0.5 && m_psys_a.w > 0.0) {
        float depth = isOrthographic ? 1.0 : max(dot(center - cam, camFwd), 1e-3);
        float maxW = m_psys_a.w * 2.0 * depth / projectionMatrix[0][0];
        if (h > maxW) {
          w *= maxW / h;
          h = maxW;
        }
      }
      float lx = (cu - 0.5 + m_psys_b.x) * w;
      float ly = (cv - 0.5 + m_psys_b.y) * h + ox;
      if (!(mode > 0.5 && mode < 1.5)) {
        float rx = lx * cr + ly * sr;
        float ry = -lx * sr + ly * cr;
        lx = rx;
        ly = ry;
      }
      wp = center + right * lx + up * ly;
    }
  }
  gl_Position = projectionMatrix * viewMatrix * vec4(unityVector(wp), 1.0);
  textureCoordinates(uvp, uvp, uvp, _MainTex_ST, tc);
  vVertexColor = particleColor;
  vUvFog.zw = vec2(wp.y, fogSqDist(wp));
  #ifdef CP_VIEW_ALIGN
  // A particle always faces the viewer
  vViewVec = fromCamera(wp);
  vViewNormal = vViewVec;
  #endif
  vNoiseEye = vec4(gameNoiseCoord(gl_Position, vec2(0.0)), gl_Position.w);
  #ifdef CP_DISSOLVE
  vDissolve = dissolveDistance(wp);
  #endif
  // Mesh only features read zero on a particle
  #ifdef CP_FLIPBOOK
  vFlipW = vec4(0.0);
  #endif
  #ifdef CP_COLOR_ARRAY
  vArrayColor = vec4(0.0);
  #endif
}
#endif

void main() {
  // A SpriteRenderer color is an 8 bit vertex color that is multiplied on the authored color
  vBaseColor = _SpriteColor > 0.5
    ? m_color * vec4(stageGammaToLinear(clamp(_Color, 0.0, 1.0)), clamp(_ColorAlpha, 0.0, 1.0))
    : vec4(stageGammaToLinear(_Color), _ColorAlpha);
  #ifdef CP_SECONDARY_COLOR
  vSecondaryColor = vec4(stageGammaToLinear(_SecondaryColor), _SecondaryColorAlpha);
  #endif
  mat4 view = unityMatrix(viewMatrix);
  // _Custom_Time 2 freezes; the standard and the song time are the same clock here
  float tc = (m_pan2.w > 1.5 ? 0.0 : _StageTime) + _TimeOffset;
  #ifdef CP_PARTICLE
  particleVertex(view, tc);
  #else
  mat4 world = unityMatrix(modelMatrix);
  #ifdef CP_MASK_UV2
  vec2 uvM = uv1;
  #else
  vec2 uvM = uv;
  #endif
  #ifdef CP_MASK2_UV2
  vec2 uvM2 = uv1;
  #else
  vec2 uvM2 = uv;
  #endif
  textureCoordinates(uv, uvM, uvM2, _MainTex_ST, tc);
  #ifdef CP_FLIPBOOK
  {
    float cols = m_flipbook.x;
    float rows = m_flipbook.y;
    float nonloop = m_flipbook.z;
    float total = trunc(cols * rows);
    float loopN = trunc(total - nonloop);
    float ft = m_flipbook.w * (tc - _StartTime);
    // HLSL fmod: the remainder takes the sign of the dividend
    float x = ft - nonloop;
    float sd = loopN * x >= -(loopN * x) ? loopN : -loopN;
    float flip = ft < total ? ft : sd * fract(x / sd) + nonloop;
    float q = floor(flip) / cols;
    float col = (q >= -q ? fract(abs(q)) : -fract(abs(q))) * cols;
    float row = rows - 1.0 - floor(flip / cols);
    vUvFog.xy = (vec2(col, row) + uv) / vec2(cols, rows);
    float f = fract(flip);
    #ifdef CP_FLIPBOOK_BLEND
    vFlipW = vec4(
      max(1.0 - 3.0 * f, 0.0),
      max(1.0 - abs(3.0 * f - 1.0), 0.0),
      max(1.0 - abs(3.0 * f - 2.0), 0.0),
      max(3.0 * f - 2.0, 0.0)
    );
    #else
    vFlipW = f < 0.25 ? vec4(1.0, 0.0, 0.0, 0.0)
      : f < 0.5 ? vec4(0.0, 1.0, 0.0, 0.0)
      : f < 0.75 ? vec4(0.0, 0.0, 1.0, 0.0)
      : vec4(0.0, 0.0, 0.0, 1.0);
    #endif
  }
  #endif
  vVertexColor = color;
  #ifdef CP_COLOR_ARRAY
  int caN = int(_ColorsArrayLength);
  // Without a ColorArrayLightWithIds every slot is zero
  vArrayColor = caN > 0
    ? _ColorsArray[clamp(int(floor(uv1.x * 10.0 + uv1.y + _ColorsArrayOffset + 0.5)), 0, caN - 1)]
    : vec4(0.0);
  #endif
  #ifdef CP_SPECTROGRAM
  {
    int band = int(clamp(floor(uv2.x * 63.0), 0.0, 63.0));
    float s = _SpectrumBands[band];
    float st = clamp((uv2.y - m_spec.y * s) / max(s - m_spec.y * s, 1e-6), 0.0, 1.0);
    float bright = max(m_spec.x, s * (st * st * (3.0 - 2.0 * st)) * 1.5) * (s >= uv2.y ? 1.0 : 0.0);
    vVertexColor *= bright;
  }
  #endif
  vec3 objectPos = unityVector(position);
  vec3 objectNormal = unityVector(normal);
  vec3 p = objectPos;
  #ifdef CP_MESH_PACKING
  // The vertices of the other packed meshes collapse
  if (abs(uv1.y - (_MeshPackingId >= 0.0 ? _MeshPackingId : m_pixelate.z)) > 0.1) p = vec3(0.0);
  #endif
  #ifdef CP_DISPLACEMENT
  {
    vec2 uvD = uv * m_disp_st.xy + m_disp_st.zw + (tc * m_disp.xy) * m_disp_st.xy * m_disp.z;
    vec3 dt = textureLod(_DisplacementTex, uvD, 0.0).xyz * 2.0 - 1.0;
    vec3 tn = unityVector(tangent.xyz);
    vec3 dir = normalize(dt.x * tn + dt.y * cross(tn, objectNormal) + dt.z * objectNormal);
    float len = m_disp.w;
    #ifdef CP_SPECTROGRAM_FULL
    len *= _SpectrumBands[min(int(max((uv2.x * _UV3Scale + _UV3Offset) * 63.0, 0.0)), 63)];
    #endif
    p += dir * (m_disp_axes.xyz * len);
  }
  #endif
  #ifdef CP_CURVE_Z
  {
    float ang = p.y / p.x;
    p = vec3(p.x * cos(ang), p.x * sin(ang), p.z);
  }
  #endif
  // The fog inputs come from the plain object transform, also for the billboards
  vec3 wpObj = (world * vec4(p, 1.0)).xyz;
  vec3 wp = wpObj;
  #if CP_BILLBOARD == 1
  // _BILLBOARD_FULL: offset in view space, without the scale of the object
  vec3 mv = (view * vec4(world[3].xyz, 1.0)).xyz;
  mv.xy += p.xy * m_c.w;
  gl_Position = projectionMatrix * vec4(unityVector(mv), 1.0);
  #elif CP_BILLBOARD == 3
  // _BILLBOARD_CAMERA_FACING, in view space
  vec3 ov = (view * vec4(world[3].xyz, 1.0)).xyz;
  vec3 od = isOrthographic ? vec3(0.0, 0.0, 1.0) : ov;
  vec3 right = vec3(od.z, 0.0, -od.x) * inversesqrt(max(od.z * od.z + od.x * od.x, 1e-12));
  vec3 up = normalize(cross(right, od));
  gl_Position = projectionMatrix * vec4(unityVector(ov + (right * p.x + up * p.y) * m_c.w), 1.0);
  #else
  #if CP_BILLBOARD == 2
  {
    // _BILLBOARD_Y_AXIS: turned about the Y axis of the object toward the camera in object space
    vec3 a = world[0].xyz;
    vec3 b = world[1].xyz;
    vec3 c = world[2].xyz;
    vec3 rel = toCamera(world[3].xyz);
    float det = dot(a, cross(b, c));
    vec2 cam = vec2(dot(cross(b, c), rel), dot(cross(a, b), rel)) / det;
    float dl = length(cam);
    vec2 n = dl > 1e-6 ? cam / dl : vec2(0.0, 1.0);
    wp = (world * vec4(-n.y * p.x - n.x * p.z, p.y, n.x * p.x - n.y * p.z, 1.0)).xyz;
  }
  #endif
  gl_Position = projectionMatrix * viewMatrix * vec4(unityVector(wp), 1.0);
  #endif
  vUvFog.zw = vec2(wp.y, fogSqDist(wpObj));
  #ifdef CP_VIEW_ALIGN
  vViewVec = fromCamera(wp);
  #if CP_BILLBOARD > 0
  vViewNormal = vViewVec;
  #else
  vViewNormal = (world * vec4(objectNormal, 0.0)).xyz;
  #endif
  #endif
  vNoiseEye = vec4(gameNoiseCoord(gl_Position, world[3].xy), gl_Position.w);
  #ifdef CP_DISSOLVE
  // 0 object, 1 world, 2 world centered
  float space = m_dissolve2.z;
  vDissolve = dissolveDistance(space > 1.5 ? wpObj - world[3].xyz : space > 0.5 ? wpObj : objectPos);
  #endif
  #endif
}
`;

export const CUSTOM_PARTICLES_FRAG = /* glsl */ `
${GAME_COMMON_CHUNK}
${PARAMS_CHUNK}
${VARYINGS_CHUNK}
#ifdef CP_MAIN_TEXTURE
uniform sampler2D _MainTex;
#endif
#ifdef CP_MASK_BLEND
uniform sampler2D _MaskTex;
uniform float _MaskStrength;
#endif
#ifdef CP_MASK2_BLEND
uniform sampler2D _Mask2Tex;
#endif
#ifdef CP_GRADIENT
uniform sampler2D _ColorGradient;
#endif
#ifdef CP_DISTORTION
uniform sampler2D _DistortionTex;
#endif
#ifdef CP_SECONDARY_COLOR
uniform sampler2D _SecondaryColorTex;
#endif
#ifdef CP_CUSTOM_WRAP
uniform vec4 _CustomPadding;
#endif
#ifdef CP_SOFT
uniform float _SoftFactor;
${SCENE_DISTANCE_CHUNK}
#endif

// Multiply, Add, Masked Add. aBase: the factors that multiply the texture alpha
float applyMask(float a, float aBase, vec4 t, float redIsAlpha, int blend, float strength) {
  float mv = redIsAlpha > 0.5 ? t.r : t.a;
  if (blend == 0) return a * mix(1.0, mv, strength);
  if (blend == 1) return a + mv * strength * aBase;
  return a + mv * strength * a;
}

void main() {
  vec3 rgb = vBaseColor.rgb;
  float a = vBaseColor.a;
  #ifdef CP_SECONDARY_COLOR
  {
    float s = clamp(texture2D(_SecondaryColorTex, vUvDs.zw).r, 0.0, 1.0);
    rgb = mix(rgb, vSecondaryColor.rgb, s);
    a = max(a, vSecondaryColor.a);
  }
  #endif
  #ifdef CP_COLOR_ARRAY
  // The COLOR_ARRAY variant has no _Color rgb term
  rgb = vArrayColor.rgb;
  a *= vArrayColor.a;
  #endif
  #ifdef CP_SPECTROGRAM
  rgb *= vVertexColor.rgb;
  a *= vVertexColor.a;
  #endif
  #ifdef CP_VERTEX_CHANNELS
  {
    // 0 rgba, 1 alpha, 2 rgb
    #if CP_VERTEX_CHANNELS < 2
    float va = m_c.y > 0.5 ? vVertexColor.r : vVertexColor.a;
    if (m_c.x > 0.5) va *= va;
    a *= va;
    #endif
    #if CP_VERTEX_CHANNELS != 1
    rgb *= vVertexColor.rgb;
    #endif
  }
  #endif
  #ifdef CP_SOFT
  if (_SoftFactor > 0.0) {
    a *= clamp((sceneDistance(ivec2(gl_FragCoord.xy)) - vNoiseEye.w) * _SoftFactor, 0.0, 1.0);
  }
  #endif
  float aBase = a;
  vec2 uvT = vUvFog.xy;
  #ifdef CP_DISTORTION
  // The game adds offset * 2 - 1; the -1 changes nothing under the repeat wrap
  uvT += 2.0 * (texture2D(_DistortionTex, vUvDs.xy).xy * (m_dist.z * 0.1) * m_dist_axes.xy);
  #endif
  #ifdef CP_CUSTOM_WRAP
  {
    // The copies repeat with an empty gap past 1 (the clamped edge); + 10 ww keeps fract positive
    vec2 ww = vec2(1.0) + _CustomPadding.xy;
    uvT = ww * fract((uvT + 10.0 * ww) / ww);
  }
  #endif
  #ifdef CP_PIXELATE
  uvT = floor(uvT * m_pixelate.xy) / m_pixelate.xy;
  #endif
  #ifdef CP_MAIN_TEXTURE
  vec4 t = texture2D(_MainTex, uvT, m_custom.z);
  #ifdef CP_FLIPBOOK
  // The channels of the tile are the sub frames
  a *= dot(t, vFlipW);
  #else
  // TEXTURE_COLOR wins over the red alpha channel
  if (m_b.x > 0.5) rgb *= t.rgb;
  a *= m_b.x < 0.5 && m_b.y > 0.5 && m_b.y < 1.5 ? t.r : t.a;
  #endif
  #endif
  #ifdef CP_ALPHA_CLIP
  // Tests the raw texture alpha x _Color.a, before the multiplier, mask and fog stages
  bool clipped = m_f.w >= 0.0 && a < m_f.w;
  #endif
  #ifdef CP_MASK_BLEND
  a = applyMask(a, aBase, texture2D(_MaskTex, vMaskUv.xy), m_mask.y, CP_MASK_BLEND, _MaskStrength);
  #endif
  #ifdef CP_MASK2_BLEND
  a = applyMask(a, aBase, texture2D(_Mask2Tex, vMaskUv.zw), m_mask2.y, CP_MASK2_BLEND, m_mask2.w);
  #endif
  #ifdef CP_GRADIENT
  {
    // U = the brightness so far, V = the palette row
    vec4 g = texture2D(_ColorGradient, vec2(clamp(a, 0.0, 1.0), vGradV));
    rgb *= g.rgb;
    if (m_grad.w > 0.5) a *= g.a;
  }
  #endif
  #ifdef CP_DISSOLVE
  a *= clamp(vDissolve * (m_dissolve2.y > 0.5 ? -1.0 : 1.0) * m_dissolve2.x + 0.5, 0.0, 1.0);
  #endif
  a *= m_a.y;
  #ifdef CP_VIEW_ALIGN
  {
    float dv = abs(dot(normalize(vViewNormal), normalize(vViewVec)));
    if (m_view_align.w > 0.5) dv *= dv;
    a *= min(dv * m_view_align.y + m_view_align.z + (m_view_align.y < 0.0 ? 1.0 : 0.0), 1.0);
  }
  #endif
  // The fog applies inside the bloom pre-pass too
  #if CP_FOG_TYPE > 0
  float distTerm = max(0.0, max(0.0, (vUvFog.w - m_d.z) * m_d.y - _CustomFogOffset) * _CustomFogAttenuation);
  float clarity = 1.0 / (1.0 + distTerm);
  if (m_d.w > 0.5) clarity *= gameHeightFog(vUvFog.z, m_e.x, m_e.y);
  #endif
  // SQUARE_ALPHA; no other clamp
  float aOut = m_a.z > 0.5 ? clamp(a, 0.0, 1.0) * a : a;
  // ALPHA and COLOR fog; LERP does not fade the coverage
  #if CP_FOG_TYPE == 1 || CP_FOG_TYPE == 2
  aOut *= clarity;
  #endif
  vec3 cBase = rgb * m_a.x;
  #ifdef CP_DITHER
  vec3 dither = vec3(gameBlueNoise(vNoiseEye.xyz));
  #else
  vec3 dither = vec3(0.0);
  #endif
  #if CP_FOG_TYPE < 2
  cBase += dither;
  #endif
  vec3 c = cBase * aOut;
  #ifdef CP_WHITE_BOOST
  float wbX = max((aOut * m_e.w - m_f.x) / max(1.0 - m_f.x, 1e-4), 0.0);
  #if CP_FOG_TYPE == 3
  // Linear with LERP fog, added after the lerp
  float wbLerp = clarity * wbX * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD;
  #else
  c = clamp(c + vec3(wbX * wbX * GAME_BASE_COLOR_BOOST - GAME_BASE_COLOR_BOOST_THRESHOLD), vec3(0.0), vec3(1.0));
  #endif
  #endif
  #if CP_FOG_TYPE > 1
  // COLOR: x the fog buffer. LERP: toward the haze, then x alpha. The pre-pass sees a black fog buffer
  vec3 haze = gameInPrepass() ? vec3(0.0) : gameFogColor(gl_FragCoord.xy);
  #if CP_FOG_TYPE == 2
  c *= haze;
  #else
  c = mix(c, haze * aOut, 1.0 - clarity);
  #endif
  c += dither * aOut;
  #endif
  #if defined(CP_WHITE_BOOST) && CP_FOG_TYPE == 3
  c = clamp(c + vec3(wbLerp), vec3(0.0), vec3(1.0));
  #endif
  #ifdef CP_ALPHA_CLIP
  if (clipped) discard;
  #endif
  // _BloomMultiplier scales the alpha of the bloom mask only
  gl_FragColor = vec4(c, aOut * m_f.y);
}
`;
