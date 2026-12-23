import {
  AddEquation,
  BoxGeometry,
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Euler,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NoColorSpace,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  SrcAlphaFactor,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  ZeroFactor,
  type Material,
  type Texture,
} from 'three';

import { materialFogUniforms } from '../materials/shared';
import { SCENE_DISTANCE_CHUNK } from '../post-bloom/scene-depth';
import { FOG_CHUNK } from '../shaders/chunks';
import { alphaCurve, random } from './environment-particle-systems';
import type { EnvironmentMaterialContext } from './materials/material-context';
import type { EnvironmentWorldParticleData } from './types';

// _SoftFactor of BigSmokeParticle, the only one of these materials with soft particles on: a fade over 5 m
const SOFT_FACTOR = 0.2;

const SMOKE_TEXTURES = new Set(['textures/particle-smoke-particle.png', 'textures/particle-cloud-noise-masked.png']);

type WorldParticles = Record<string, EnvironmentWorldParticleData[]>;

let worldParticles: Promise<WorldParticles> | undefined;

/** The file is shared by all environments. It is optional, a failed load is retried by the next caller. */
export async function loadWorldParticles(environmentId: string) {
  worldParticles ??= fetch(`${import.meta.env.BASE_URL}environments/world-particles.json`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`world particles failed to load (${response.status})`);
      return (await response.json()) as WorldParticles;
    })
    .catch(() => {
      worldParticles = undefined;
      return {};
    });
  return (await worldParticles)[environmentId] ?? [];
}

/** Shared by every view: the first user of a texture loads it, the last one frees it. */
const textures = new Map<string, { refs: number; texture: Promise<Texture | undefined> }>();

async function loadTexture({ texture: asset, alphaChannelRed }: EnvironmentWorldParticleData) {
  const texture = await new TextureLoader()
    .loadAsync(`${import.meta.env.BASE_URL}environments/${asset}`)
    .catch(() => undefined);
  if (texture !== undefined) texture.colorSpace = alphaChannelRed ? NoColorSpace : SRGBColorSpace;
  return texture;
}

function acquireTexture(system: EnvironmentWorldParticleData) {
  let entry = textures.get(system.texture);
  if (entry === undefined) {
    entry = { refs: 0, texture: loadTexture(system) };
    textures.set(system.texture, entry);
  }
  entry.refs++;
  return entry.texture;
}

function releaseTexture(asset: string) {
  const entry = textures.get(asset);
  if (entry === undefined || --entry.refs > 0) return;
  textures.delete(asset);
  void entry.texture.then((texture) => texture?.dispose());
}

/** Loads the textures of the systems that will be shown while the stage itself loads. The result lets go of them. */
export function holdWorldParticleTextures(environmentId: string, shown: (smoke: boolean) => boolean) {
  const held: string[] = [];
  let released = false;
  void loadWorldParticles(environmentId).then((systems) => {
    if (released) return;
    for (const system of systems) {
      if (!shown(SMOKE_TEXTURES.has(system.texture))) continue;
      void acquireTexture(system);
      held.push(system.texture);
    }
  });
  return () => {
    released = true;
    for (const asset of held.splice(0)) releaseTexture(asset);
  };
}

/** A system stays hidden until its texture is there. After a failed load the next switch tries again. */
function visibilitySwitch(system: EnvironmentWorldParticleData, mesh: Mesh<BufferGeometry, ShaderMaterial>) {
  const map = mesh.material.uniforms._MainTex;
  let wanted = false;
  let held = false;
  const release = () => {
    if (held) releaseTexture(system.texture);
    held = false;
  };
  mesh.material.addEventListener('dispose', release);
  return async (visible: boolean) => {
    wanted = visible;
    mesh.visible = visible && map?.value !== null;
    if (!visible || held || map === undefined) return;
    held = true;
    const texture = await acquireTexture(system);
    // Disposed in the meantime
    if (!held) return;
    if (texture === undefined) return release();
    map.value = texture;
    mesh.visible = wanted;
  };
}

/**
 * Every particle is a closed form of song time, so seeking and pausing need no state.
 * The node is for Chroma removal, `setVisible` for the settings.
 */
export function buildWorldParticleSystems(
  systems: readonly EnvironmentWorldParticleData[],
  context: EnvironmentMaterialContext,
  root: Group,
  geometries: Map<string, BufferGeometry>,
  materials: Set<Material>,
) {
  return systems.flatMap((system, index) => {
    if (system.count === 0) return [];
    const geometry = particleGeometry(system, index);
    const softFactor = { value: 0 };
    const material = new ShaderMaterial({
      defines: {
        ...(system.render === 'cube' && { PARTICLE_CUBE: 1 }),
        ...(system.followCamera && { FOLLOW_CAMERA: 1 }),
        ...(system.offsetKeys && { OFFSET_KEYS: system.offsetKeys.length }),
      },
      vertexShader: PARTICLE_VERT,
      fragmentShader: particleFragmentShader(system),
      uniforms: {
        ...materialFogUniforms(context.fog, {
          enabled: system.fogEnabled,
          heightEnabled: system.heightFogEnabled,
          startOffset: system.fogStartOffset,
          scale: system.fogScale,
        }),
        _MainTex: { value: null },
        _SongTime: context.songTime ?? { value: 0 },
        _Cycle: { value: system.cycle },
        _Acceleration: { value: new Vector3(...system.acceleration) },
        _MaxSize: { value: system.maxParticleSize },
        _Tiles: { value: system.tiles },
        _Fps: { value: system.fps },
        // Box with about the volume of the emitter hemisphere (4 m radius, half height).
        _Box: { value: new Vector3(1.6, 0.8, 0.8).multiplyScalar(system.shape.radius) },
        ...(system.render === 'cube' && {
          _SceneDepth: context.sceneDepth?.texture ?? { value: null },
          _SoftFactor: softFactor,
        }),
        _Offsets: { value: system.offsetKeys?.map(([, x, y, z]) => new Vector3(x, y, z)) },
      },
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: system.alphaBlend ? OneMinusSrcAlphaFactor : OneFactor,
      blendEquationAlpha: AddEquation,
      // The alpha channel drives bloom, most particle materials do not write it.
      blendSrcAlpha: system.bloomAlpha ? SrcAlphaFactor : ZeroFactor,
      blendDstAlpha: system.alphaBlend ? OneMinusSrcAlphaFactor : OneFactor,
    });

    const node = new Group();
    node.name = system.name;
    node.position.set(...system.position);
    node.quaternion.set(...system.rotation);
    node.scale.set(...system.scale);
    const mesh = new Mesh(geometry, material);
    mesh.name = `${system.name}:particles`;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = system.sortingOrder;
    if (system.render === 'cube') {
      mesh.onBeforeRender = (renderer) => {
        softFactor.value = context.sceneDepth?.capture(renderer) === true ? SOFT_FACTOR : 0;
      };
    }
    node.add(mesh);
    root.add(node);
    geometries.set(`world-particles:${index}:${system.name}`, geometry);
    materials.add(material);
    const smoke = SMOKE_TEXTURES.has(system.texture);
    return [{ chromaId: system.chromaId, node, mesh, smoke, setVisible: visibilitySwitch(system, mesh) }];
  });
}

function particleGeometry(system: EnvironmentWorldParticleData, seed: number) {
  const { count, shape } = system;
  const origins = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  const lives = new Float32Array(count * 4);
  const spins = new Float32Array(count * 2);
  const colors = new Float32Array(count * 4);
  const axes = new Float32Array(count * 3);
  const shapeRotation = new Quaternion().setFromEuler(
    new Euler(
      (shape.rotation[0] * Math.PI) / 180,
      (shape.rotation[1] * Math.PI) / 180,
      (shape.rotation[2] * Math.PI) / 180,
      'YXZ',
    ),
  );
  const shapeScale = new Vector3(...shape.scale);
  const shapePosition = new Vector3(...shape.position);
  const origin = new Vector3();
  const velocity = new Vector3();

  for (let index = 0; index < count; index += 1) {
    const value = (salt: number) => random(index, salt + seed * 16);
    const between = ([min, max]: [number, number], salt: number) => min + (max - min) * value(salt);
    const angle = (value(0) * shape.arc * Math.PI) / 180;
    if (system.followCamera) {
      origin
        .set(value(0), value(1), value(2))
        .multiply(new Vector3(1.6, 0.8, 0.8))
        .multiplyScalar(shape.radius);
    } else {
      if (shape.type === 'box') {
        origin.set(value(0) - 0.5, value(1) - 0.5, value(2) - 0.5);
      } else {
        const inner = 1 - shape.radiusThickness;
        if (shape.type === 'circle') {
          const radius = shape.radius * Math.sqrt(inner * inner + (1 - inner * inner) * value(2));
          origin.set(Math.cos(angle) * radius, Math.sin(angle) * radius, 0);
        } else {
          // Unity hemispheres open towards +z, which is -z here.
          const z = shape.type === 'hemisphere' ? -value(1) : value(1) * 2 - 1;
          const ring = Math.sqrt(1 - z * z);
          origin
            .set(Math.cos(angle) * ring, Math.sin(angle) * ring, z)
            .multiplyScalar(shape.radius * Math.cbrt(inner ** 3 + (1 - inner ** 3) * value(2)));
        }
      }
      origin.multiply(shapeScale).applyQuaternion(shapeRotation).add(shapePosition);
    }
    if (system.randomDirection) {
      const y = value(3) * 2 - 1;
      const heading = value(4) * Math.PI * 2;
      velocity.set(Math.cos(heading) * Math.sqrt(1 - y * y), y, Math.sin(heading) * Math.sqrt(1 - y * y));
    } else {
      velocity.set(0, 0, -1).applyQuaternion(shapeRotation);
    }
    velocity.multiplyScalar(between(system.speed, 5));

    origin.toArray(origins, index * 3);
    velocity.toArray(velocities, index * 3);
    lives.set(
      [
        (index * system.cycle) / count,
        between(system.lifetime, 6),
        between(system.size, 7),
        between(system.startRotation, 8),
      ],
      index * 4,
    );
    spins.set([between(system.angularVelocity, 9), between(system.frame ?? [0, 0], 10)], index * 2);
    const mix = value(11);
    const [from, to] = system.color;
    colors.set(
      from.map((channel, i) => channel + ((to[i] ?? channel) - channel) * mix),
      index * 4,
    );
    const tumble = value(12) * Math.PI * 2;
    axes.set([Math.cos(tumble), 0, Math.sin(tumble)], index * 3);
  }

  const base = system.render === 'cube' ? new BoxGeometry(1, 1, 1) : new PlaneGeometry(1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(base.getIndex());
  geometry.setAttribute('position', base.getAttribute('position'));
  geometry.setAttribute('uv', base.getAttribute('uv'));
  geometry.setAttribute('particleOrigin', new InstancedBufferAttribute(origins, 3));
  geometry.setAttribute('particleVelocity', new InstancedBufferAttribute(velocities, 3));
  geometry.setAttribute('particleLife', new InstancedBufferAttribute(lives, 4));
  geometry.setAttribute('particleSpin', new InstancedBufferAttribute(spins, 2));
  geometry.setAttribute('particleColor', new InstancedBufferAttribute(colors, 4));
  geometry.setAttribute('particleAxis', new InstancedBufferAttribute(axes, 3));
  geometry.instanceCount = count;
  return geometry;
}

const PARTICLE_VERT = /* glsl */ `
attribute vec3 particleOrigin;
attribute vec3 particleVelocity;
attribute vec4 particleLife; // start, lifetime, size, rotation
attribute vec2 particleSpin; // angular velocity, first frame
attribute vec4 particleColor;
attribute vec3 particleAxis;
uniform float _SongTime;
uniform float _Cycle;
uniform vec3 _Acceleration;
uniform float _MaxSize;
uniform vec2 _Tiles;
uniform float _Fps;
uniform vec3 _Box;
#ifdef OFFSET_KEYS
uniform vec3 _Offsets[OFFSET_KEYS];
#endif
varying vec2 vUv;
varying vec4 vColor;
varying float vLife;
varying vec3 vWorldPos;
varying vec4 vScreenPos;
void main() {
  float age = _Cycle > 0.0 ? mod(_SongTime - particleLife.x, _Cycle) : 0.0;
  if (age >= particleLife.y) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vLife = age / particleLife.y;
  vec3 local = particleOrigin + particleVelocity * age + 0.5 * _Acceleration * age * age;
#ifdef OFFSET_KEYS
  float key = vLife * float(OFFSET_KEYS - 1);
  int before = int(key);
  local += mix(_Offsets[before], _Offsets[min(before + 1, OFFSET_KEYS - 1)], fract(key));
#endif
  float angle = particleLife.w + particleSpin.x * age;
  float size = particleLife.z;
#ifdef PARTICLE_CUBE
  vec3 corner = position * size;
  corner = corner * cos(angle) + cross(particleAxis, corner) * sin(angle)
    + particleAxis * dot(particleAxis, corner) * (1.0 - cos(angle));
  vec3 worldPosition = (modelMatrix * vec4(local + corner, 1.0)).xyz;
#else
#ifdef FOLLOW_CAMERA
  // World fixed points wrapped into a box in front of the camera, so a moving head sees parallax.
  vec3 forward = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  vec3 boxCenter = cameraPosition + forward * _Box.y * 0.5;
  vec3 center = boxCenter + mod(local - boxCenter + _Box * 0.5, _Box) - _Box * 0.5;
#else
  vec3 center = (modelMatrix * vec4(local, 1.0)).xyz;
#endif
  if (_MaxSize > 0.0) {
    float depth = max(-(viewMatrix * vec4(center, 1.0)).z, 0.0);
    size = min(size, _MaxSize * 2.0 * depth / projectionMatrix[1][1]);
  }
  // Unity turns billboards clockwise.
  vec2 corner = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * position.xy * size;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPosition = center + right * corner.x + up * corner.y;
#endif
  float frame = mod(floor(particleSpin.y + age * _Fps), _Tiles.x * _Tiles.y);
  vUv = (vec2(mod(frame, _Tiles.x), _Tiles.y - 1.0 - floor(frame / _Tiles.x)) + uv) / _Tiles;
  vColor = particleColor;
  vWorldPos = worldPosition;
  gl_Position = projectionMatrix * viewMatrix * vec4(worldPosition, 1.0);
  vScreenPos = vec4((gl_Position.xy + gl_Position.ww) * 0.5, gl_Position.zw);
}
`;

// The mirror has no scene depth, there a fade towards the face edges hides the corners and seams of the cube.
const CUBE_FADE = /* glsl */ `
  if (_SoftFactor > 0.0) {
    alpha *= clamp((sceneDistance(ivec2(gl_FragCoord.xy)) - vScreenPos.w) * _SoftFactor, 0.0, 1.0);
  } else {
    vec2 edge = smoothstep(0.0, 0.15, min(vUv, 1.0 - vUv));
    alpha *= edge.x * edge.y;
  }
`;

function particleFragmentShader(system: EnvironmentWorldParticleData) {
  return /* glsl */ `
uniform sampler2D _MainTex;
uniform float _FogStartOffset;
uniform float _FogScale;
varying vec2 vUv;
varying vec4 vColor;
varying float vLife;
varying vec3 vWorldPos;
varying vec4 vScreenPos;
${FOG_CHUNK}
${system.render === 'cube' ? `uniform float _SoftFactor;\n${SCENE_DISTANCE_CHUNK}` : ''}
float particleAlpha(float t) {
  ${alphaCurve(system.alphaKeys)}
}
void main() {
  float alpha = texture2D(_MainTex, vUv).${system.alphaChannelRed ? 'r' : 'a'} * vColor.a
    * float(${system.alphaMultiplier}) * particleAlpha(vLife);
  ${system.squareAlpha ? 'alpha *= clamp(alpha, 0.0, 1.0);' : ''}
  ${system.render === 'cube' ? CUBE_FADE : ''}
  vec3 color = vColor.rgb * float(${system.brightness}) * alpha;
  ${system.fogColor ? 'color *= chroFogColor(vScreenPos).rgb;' : ''}
  ${system.whiteBoost ? 'color = clamp(color + alpha * alpha - 0.1, 0.0, 1.0);' : ''}
  vec4 outputColor = applyTransparentLightFog(vec4(color, alpha), vWorldPos, _FogStartOffset, _FogScale);
  if (max(outputColor.a, max(outputColor.r, max(outputColor.g, outputColor.b))) <= 0.0001) discard;
  gl_FragColor = outputColor;
}
`;
}
