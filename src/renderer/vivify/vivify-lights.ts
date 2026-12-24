// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/lights/, changed for WebGL2/three.js
import {
  Box3,
  DataTexture,
  DataUtils,
  Frustum,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  RGBAFormat,
  Sphere,
  Vector3,
} from 'three';

import {
  sampleVivifySetting,
  type VivifyAmbientSettings,
  type VivifyFogSettings,
  type VivifyProviders,
} from '../../core/vivify-data';
import { gammaToLinear } from '../game-stage/stage-lights';
import type { VivifyLight, VivifyNode } from './pack';
import type { VivifyPointShadow } from './vivify-point-shadows';
import type { VivifyValues } from './vivify-uniforms';

/** A prefab instance with this frame's active nodes and world matrices (Unity's space). */
interface LitInstance {
  root: { visible: boolean };
  animation: {
    nodes: readonly VivifyNode[];
    active: Uint8Array;
    light: (node: number, own: VivifyLight) => VivifyLight;
  };
  worlds: readonly Matrix4[];
}

// GameCore's RenderSettings, gamma space
const EQUATOR = [0, 0.17670415, 0.32352942, 0];
const GROUND = [0, 0.33332825, 0.6102941, 0];

interface ActiveLight {
  kind: number;
  position: Vector3;
  forward: Vector3;
  color: readonly [number, number, number, number];
  range: number;
  mode: number;
  mask: number;
  importance: number;
  spot?: { box: Box3; planes: Vector3[] };
  light: VivifyLight;
  world: Matrix4;
  /** Its place among the lights of the draw that `apply` is for. */
  key: number;
  /** Of a point light, in this view. */
  shadow?: VivifyPointShadow;
}

const transformedBounds = new Box3();
const center = new Vector3();
const extent = new Vector3();
const direction = new Vector3();
const offset = new Vector3();
const localPosition = new Vector3();
const localInverse = new Matrix4();
const scale = new Vector3();
const identity = new Matrix4();

/** Far enough that a directional light's rays are parallel, with a square that a float can hold. */
const DIRECTIONAL_DISTANCE = 1e9;

const FALLOFF_SIZE = 1024;

/** Unity's _LightTexture0 of a point light, read at (distance / range)². */
export function createVivifyFalloff() {
  const data = new Uint16Array(FALLOFF_SIZE * 4);
  // the last texel stays 0: no light beyond the range
  for (let i = 0; i < FALLOFF_SIZE - 1; i++) {
    const s = i / FALLOFF_SIZE;
    const fade = Math.min(1, (1 - s) / 0.36);
    data.fill(DataUtils.toHalfFloat(fade / (1 + 25 * s)), i * 4, i * 4 + 4);
  }
  const texture = new DataTexture(data, FALLOFF_SIZE, 1, RGBAFormat, HalfFloatType);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function spotBounds(world: Matrix4, position: Vector3, forward: Vector3, range: number, degrees: number) {
  const tangent = Math.tan((Math.min(degrees, 179) * Math.PI) / 360);
  const radius = tangent * range;
  const right = new Vector3().setFromMatrixColumn(world, 0).normalize();
  const up = new Vector3().setFromMatrixColumn(world, 1).normalize();
  const far = position.clone().addScaledVector(forward, range);
  const point = new Vector3();
  const box = new Box3().expandByPoint(position);
  for (const x of [-radius, radius]) {
    for (const y of [-radius, radius])
      box.expandByPoint(point.copy(far).addScaledVector(right, x).addScaledVector(up, y));
  }
  const planes = [right, right.clone().negate(), up, up.clone().negate()].map((axis) =>
    axis.negate().addScaledVector(forward, tangent).normalize(),
  );
  planes.push(forward.clone().negate());
  return { box, planes };
}

function reaches(light: ActiveLight, local: Box3 | undefined, world: Matrix4) {
  if (light.kind === 1) return true;
  if (light.spot !== undefined) {
    const { box, planes } = light.spot;
    if (!box.intersectsBox(transformedBounds)) return false;
    offset.subVectors(center, light.position);
    return planes.every((normal, index) => {
      const radius = Math.abs(normal.x) * extent.x + Math.abs(normal.y) * extent.y + Math.abs(normal.z) * extent.z;
      return normal.dot(offset) + radius + (index === 4 ? light.range : 0) >= 0;
    });
  }
  if (transformedBounds.distanceToPoint(light.position) >= light.range) return false;
  if (local === undefined) return true;
  scale.setFromMatrixScale(world);
  const largest = Math.max(scale.x, scale.y, scale.z);
  if (scale.x <= 0 || largest - Math.min(scale.x, scale.y, scale.z) > largest * 1e-5) return true;
  localPosition.copy(light.position).applyMatrix4(localInverse.copy(world).invert());
  return local.distanceToPoint(localPosition) < light.range / scale.x;
}

/** SphericalHarmonicsL2.AddDirectionalLight in the layout consumed by ShadeSH9. */
function addSh(sh: Float32Array[], { x, y, z }: Vector3, color: ActiveLight['color'], intensity = 1) {
  for (let channel = 0; channel < 3; channel++) {
    const a = sh[channel];
    const b = sh[channel + 3];
    const c = sh[6];
    if (a === undefined || b === undefined || c === undefined) continue;
    const light = (color[channel] ?? 0) * intensity;
    const linear = (8 / 17) * light;
    const quadratic = (15 / 17) * light;
    const zz = (quadratic / 4) * (z * z - 1 / 3);
    a[0] = (a[0] ?? 0) + linear * x;
    a[1] = (a[1] ?? 0) + linear * y;
    a[2] = (a[2] ?? 0) + linear * z;
    a[3] = (a[3] ?? 0) + (4 / 17) * light - zz;
    b[0] = (b[0] ?? 0) + quadratic * x * y;
    b[1] = (b[1] ?? 0) + quadratic * y * z;
    b[2] = (b[2] ?? 0) + 3 * zz;
    b[3] = (b[3] ?? 0) + quadratic * x * z;
    c[channel] = (c[channel] ?? 0) + (quadratic / 4) * (x * x - y * y);
  }
}

/** Realtime lights for the current camera and Unity's ForwardBase selection for each mesh. */
export class VivifyLighting {
  private readonly frustum = new Frustum();
  private readonly clip = new Matrix4();
  private readonly sphere = new Sphere();
  private readonly active: ActiveLight[] = [];
  private readonly candidates: ActiveLight[] = [];
  private readonly vertex: ActiveLight[] = [];
  private readonly pixels: ActiveLight[] = [];
  private main: ActiveLight | undefined;
  private pixelCount = 0;

  update(values: VivifyValues, instances: readonly LitInstance[], pixelCount = 0) {
    this.frustum.setFromProjectionMatrix(this.clip.fromArray(values.gl.viewProjection));
    this.active.length = 0;
    this.main = undefined;
    this.pixelCount = pixelCount;
    for (const { root, animation, worlds } of instances) {
      if (!root.visible) continue;
      // indexed: entries() would allocate for every node
      for (let node = 0; node < animation.nodes.length; node++) {
        const lights = animation.nodes[node]?.lights;
        const world = worlds[node];
        if (world === undefined || animation.active[node] !== 1 || lights === undefined) continue;
        for (const own of lights) {
          const light = animation.light(node, own);
          const { kind, range, spot_angle: angle, render_mode: mode, intensity, culling_mask: mask } = light;
          if (!light.enabled || mask === 0 || intensity < 0.001 || kind < 0 || kind > 2) continue;
          const position = new Vector3().setFromMatrixPosition(world);
          if (kind !== 1) {
            if (range < (kind === 0 ? 0.001 : 1e-8) || (kind === 0 && angle < 0.001)) continue;
            if (!this.frustum.intersectsSphere(this.sphere.set(position, range))) continue;
          }
          const forward = new Vector3().setFromMatrixColumn(world, 2).normalize();
          const [r, g, b] = light.color;
          const importance = (0.3 * r + 0.59 * g + 0.11 * b) * intensity * (kind === 1 && light.shadows !== 0 ? 16 : 1);
          // lightsUseLinearIntensity is off: multiply in gamma space and then linearize.
          const entry: ActiveLight = {
            kind,
            position,
            forward,
            range,
            mode,
            mask,
            importance,
            color: [gammaToLinear(r * intensity), gammaToLinear(g * intensity), gammaToLinear(b * intensity), 1],
            spot: kind === 0 ? spotBounds(world, position, forward, range, angle) : undefined,
            light,
            world,
            key: 0,
          };
          this.active.push(entry);
          if (kind === 1 && mode !== 2 && (this.main === undefined || importance > this.main.importance))
            this.main = entry;
        }
      }
    }
    this.active.sort((a, b) => this.group(a) - this.group(b));
    this.pixels.length = 0;
    this.reset(values);
  }

  /** The brightest directional light, the only one whose shadows are drawn. */
  get mainLight(): { light: VivifyLight; world: Matrix4 } | undefined {
    return this.main;
  }

  /** The point lights that ask for shadows and can be per pixel, in the order that Unity has for something at `eye`. */
  shadowPoints(eye: Vector3) {
    const key = ({ importance, position, range, mode }: ActiveLight) =>
      importance / (1 + (eye.distanceToSquared(position) * 25) / range ** 2) + (mode === 1 ? 1000 : 0);
    return this.active
      .filter(
        ({ kind, light, mode }) =>
          kind === 2 && light.shadows !== 0 && (mode === 1 || (mode !== 2 && this.pixelCount > 0)),
      )
      .sort((a, b) => key(b) - key(a));
  }

  private group(light: ActiveLight) {
    return light === this.main ? 0 : light.kind === 1 ? 1 : light.kind === 0 ? 2 : 3;
  }

  setBase(values: VivifyValues, layer?: number) {
    const mask = layer === undefined ? -1 : 1 << Math.min(layer, 31);
    const { lightDirection, lightColor, worldToLight } = values;
    values.fogColor.set(values.sceneFogColor);
    values.shadowData.set(values.mainShadowData);
    const main = this.main;
    if (main !== undefined && (main.mask & mask) !== 0) {
      const { x, y, z } = main.forward;
      lightDirection.set([-x, -y, -z, 0]);
      lightColor.set(main.color);
    } else {
      lightDirection.fill(0);
      lightColor.fill(0);
    }
    identity.toArray(worldToLight);
  }

  reset(values: VivifyValues, layer?: number) {
    this.setBase(values, layer);
    const { vertexLights, vertexLightColors, sh, ambientSh } = values;
    vertexLights.forEach((value, i) => value.fill(i === 3 ? 1 : 0));
    vertexLightColors.fill(0);
    sh.forEach((value, i) => value.set(ambientSh[i] ?? []));
  }

  /** Applies and gives one ForwardAdd light of the last `apply`; none after the last one. `setBase` puts the main light back. */
  setPixel(values: VivifyValues, index: number) {
    const light = this.pixels[index];
    if (light === undefined) return undefined;
    values.fogColor.fill(0);
    // the pass is the POINT variant: a directional light is a point light far away that does not fall off
    if (light.kind === 1)
      values.setPointLight(direction.copy(light.forward).multiplyScalar(-DIRECTIONAL_DISTANCE), Infinity, light.color);
    else values.setPointLight(light.position, light.range, light.color);
    if (light.shadow !== undefined) {
      values.lightPositionRange.set(light.shadow.positionRange);
      values.lightProjectionParams.set(light.shadow.projectionParams);
      values.shadowData.set(light.shadow.data);
    }
    return light;
  }

  /** Applies a draw's base lighting and reports whether it selects VERTEXLIGHT_ON. */
  apply(values: VivifyValues, layer: number, world: Matrix4, local?: Box3, point?: Vector3) {
    if (this.active.length === 0) return false;
    const mask = 1 << Math.min(layer, 31);
    this.reset(values, layer);
    this.pixels.length = 0;
    if (this.active.length === 1 && this.main !== undefined) return false;
    if (local !== undefined) transformedBounds.copy(local).applyMatrix4(world);
    else {
      if (point === undefined) center.setFromMatrixPosition(world);
      else center.copy(point);
      transformedBounds.set(center, center);
    }
    transformedBounds.getCenter(center);
    transformedBounds.getSize(extent).multiplyScalar(0.5);
    this.candidates.length = 0;
    for (const light of this.active) {
      if ((light.mask & mask) === 0 || !reaches(light, local, world)) continue;
      const attenuation = light.kind === 1 ? 1 : 1 + (center.distanceToSquared(light.position) * 25) / light.range ** 2;
      light.key = light.importance / attenuation + (light.mode === 1 ? 1000 : light.mode === 2 ? -1000 : 0);
      this.candidates.push(light);
    }
    this.candidates.sort((a, b) => b.key - a.key);
    let pixels = 0;
    this.vertex.length = 0;
    for (const light of this.candidates) {
      if (light === this.main || (this.main === undefined && light.kind === 1 && light.mode !== 2)) continue;
      if (light.mode === 1 || (light.mode !== 2 && pixels < this.pixelCount)) {
        pixels++;
        // the pack has no SPOT variant
        if (light.kind !== 0) this.pixels.push(light);
      } else if (light.kind !== 1 && this.vertex.length < 4) {
        this.vertex.push(light);
      } else if (light.kind === 1) {
        addSh(values.sh, direction.copy(light.forward).negate(), light.color);
      } else {
        direction.subVectors(light.position, center);
        const distance = direction.lengthSq();
        const r2 = light.range ** 2;
        const e2 = extent.lengthSq();
        const attenuation = Math.min(1, r2 / e2) / (1 + (Math.max(distance, e2) * 25) / r2);
        addSh(values.sh, direction.normalize(), light.color, attenuation);
      }
    }
    const at = pixels + this.vertex.length;
    const previous = this.candidates[at - 2]?.key;
    const current = this.candidates[at - 1]?.key;
    const next = this.candidates[at]?.key;
    const fade =
      at >= 4 && previous !== undefined && current !== undefined && next !== undefined && previous - next < 1000
        ? Math.min(1, Math.max(0, (current - next) / (previous - next + 0.001)))
        : 1;
    const [x, y, z, attenuation] = values.vertexLights;
    if (x === undefined || y === undefined || z === undefined || attenuation === undefined) return false;
    for (let i = 0; i < this.vertex.length; i++) {
      const light = this.vertex[i];
      if (light === undefined) continue;
      x[i] = light.position.x;
      y[i] = light.position.y;
      z[i] = light.position.z;
      attenuation[i] = 25 / light.range ** 2;
      const factor = i === this.vertex.length - 1 ? fade : 1;
      for (let c = 0; c < 4; c++) values.vertexLightColors[i * 4 + c] = (light.color[c] ?? 0) * factor;
    }
    return this.vertex.length > 0;
  }
}

const linear = ([r = 0, g = 0, b = 0, a = 0]: readonly number[]) => [
  gammaToLinear(r),
  gammaToLinear(g),
  gammaToLinear(b),
  a,
];

/** Unity's Trilight probe (SH L2, cosine convolved) as ShadeSH9 reads it: L0, L1 y, L2 zz and x2-y2. */
function trilight(sky: number, equator: number, ground: number) {
  const k = sky + ground - 2 * equator;
  const c0 = (sky + ground + 4 * equator) / 6 - (5 * k) / 96;
  const c2 = (15 * k) / 96;
  return [c0 + 0.5 * c2, (sky - ground) / (3 * Math.sqrt(1.5)), -0.5 * c2, -0.5 * c2] as const;
}

/** unity_Ambient* and unity_SH* of `time`; all zero before the first ambient setting. */
export function setVivifyAmbient(
  values: VivifyValues,
  settings: VivifyAmbientSettings,
  time: number,
  providers?: VivifyProviders,
) {
  const { ambientSky, ambientEquator, ambientGround, ambientSh: sh } = values;
  for (const out of [ambientSky, ambientEquator, ambientGround, ...sh]) out.fill(0);
  const mode = sampleVivifySetting(settings.mode, time, providers)?.[0];
  const sky = sampleVivifySetting(settings.sky, time, providers);
  const equator = sampleVivifySetting(settings.equator, time, providers);
  const ground = sampleVivifySetting(settings.ground, time, providers);
  if (mode === undefined && sky === undefined && equator === undefined && ground === undefined) return;
  ambientSky.set(linear(sky ?? [0, 0, 0, 1]));
  ambientEquator.set(linear(equator ?? EQUATOR));
  ambientGround.set(linear(ground ?? GROUND));
  const flat = mode === undefined || mode === 3;
  // Skybox and Custom have a probe that is not known here
  if (!flat && mode !== 1) return;
  for (let c = 0; c < 3; c++) {
    const [red, linearY] = [sh[c], sh[3 + c]];
    if (red === undefined || linearY === undefined) continue;
    if (flat) {
      red[3] = ambientSky[c] ?? 0;
      continue;
    }
    const [w, y, zz, last] = trilight(ambientSky[c] ?? 0, ambientEquator[c] ?? 0, ambientGround[c] ?? 0);
    red.set([0, y, 0, w]);
    linearY.set([0, 0, zz, 0]);
    sh[6]?.set([last], c);
  }
}

/** unity_FogColor and unity_FogParams of `time`; the defaults are GameCore's RenderSettings. */
export function setVivifyFog(
  values: VivifyValues,
  settings: VivifyFogSettings,
  time: number,
  providers?: VivifyProviders,
) {
  const sample = (name: keyof VivifyFogSettings) => sampleVivifySetting(settings[name], time, providers);
  const density = sample('density')?.[0] ?? 0.05;
  const start = sample('start')?.[0] ?? 0;
  const end = sample('end')?.[0] ?? 300;
  const slope = end === start ? 0 : 1 / (end - start);
  values.sceneFogColor.set(linear(sample('color') ?? [0, 0, 0, 1]));
  values.fogColor.set(values.sceneFogColor);
  // for exp2, exp, and the two of linear fog
  values.fogParams.set([density / Math.sqrt(Math.LN2), density / Math.LN2, -slope, end * slope]);
}

const canBePixel = ({ render_mode: mode }: VivifyLight, automatic: boolean) => mode === 1 || (automatic && mode === 0);

/** Whether a light can need the ForwardAdd passes; `automatic` is for a pixelLightCount above 0. */
export const hasVivifyPixelLights = (nodes: readonly VivifyNode[], automatic: boolean) =>
  nodes.some(({ lights }) =>
    lights?.some((light) => (light.kind === 1 || light.kind === 2) && canBePixel(light, automatic)),
  );

/** Whether a directional light can have a shadow map. */
export const hasVivifyShadows = (nodes: readonly VivifyNode[]) =>
  nodes.some(({ lights }) => lights?.some(({ kind, shadows }) => kind === 1 && shadows !== 0));

/** What the lights of a map's prefabs ask for that is not drawn. */
export function unsupportedVivifyLights(nodes: readonly VivifyNode[], automatic: boolean) {
  const lights = nodes.flatMap((node) => node.lights ?? []);
  const count = (label: string, amount: number) => (amount > 0 ? [`${label} (${String(amount)})`] : []);
  return [
    ...count('area lights', lights.filter(({ kind }) => kind > 2).length),
    ...count(
      'per-pixel spot lights',
      lights.filter((light) => light.kind === 0 && canBePixel(light, automatic)).length,
    ),
    ...count('shadows of spot lights', lights.filter(({ kind, shadows }) => kind === 0 && shadows !== 0).length),
    ...count('light halos', lights.filter(({ draw_halo }) => draw_halo).length),
  ];
}
