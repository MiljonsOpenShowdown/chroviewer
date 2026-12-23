// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/{motion_presets,motion}.rs and
// crates/bsr-engine/src/env/rig.rs, changed for WebGL2/three.js
import { Matrix4, Vector3, Vector4 } from 'three';

import type { EnvironmentSceneBuild } from '../environment/environment-scene-builder';
import type { GameGroups, GroupTimeline } from './game-groups';

interface MotionDriverData {
  groupId: number;
  elementId: number;
  count: number;
  min: number;
  max: number;
}

export interface MotionTextureData {
  width: number;
  height: number;
  /** Bytes, the bottom row first. */
  red: number[];
  bilinear: boolean;
  clampU: boolean;
  clampV: boolean;
}

/** TextureProcessor3D: a volume of motions that a grid of objects reads, one cell per object. */
export interface MotionPresetsData {
  rows: number;
  columns: number;
  depth: number;
  /** Per preset the values of its four channels, see CHANNEL_SIZE. */
  presets: number[][];
  activePreset: number;
  textures: (MotionTextureData | null)[];
  preset?: MotionDriverData;
  parameters: (MotionDriverData & { channel: number; parameter: number })[];
  elements: { object: number; anchor?: number; cell: number }[];
}

export interface MotionPresets {
  data: MotionPresetsData;
  /** The texels of the objects by cell. */
  texels: Map<number, Vector4>;
}

/** Kernel, texture, speed, spatial scale, phase, parameter 1, parameter 2, output offset. */
const CHANNEL_SIZE = 8;
const CHANNELS = 4;
const KERNEL_COUNT = 12;

const frac = (value: number) => value - Math.floor(value);
const smooth = (value: number) => value * value * (3 - 2 * value);
/** HLSL saturate: not a number gives 0. */
const saturate = (value: number) => (value > 0 ? Math.min(value, 1) : 0);
const mix = (from: number, to: number, amount: number) => from + amount * (to - from);

/** Mathf.RoundToInt: a half goes to the even number. */
function roundToInt(value: number) {
  const rounded = Math.round(value);
  return rounded - value === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
}

function wrap(index: number, size: number, clamp: boolean) {
  return clamp ? Math.min(Math.max(index, 0), size - 1) : ((index % size) + size) % size;
}

function texel({ width, height, red, clampU, clampV }: MotionTextureData, x: number, y: number) {
  return (red[wrap(y, height, clampV) * width + wrap(x, width, clampU)] ?? 0) / 255;
}

function sample(textures: readonly (MotionTextureData | null)[], index: number, u: number, v: number) {
  const texture = textures[Math.abs(index) % textures.length];
  if (texture == null) return 0;
  const x = u * texture.width;
  const y = v * texture.height;
  if (!texture.bilinear) return texel(texture, Math.floor(x), Math.floor(y));
  const x0 = Math.floor(x - 0.5);
  const y0 = Math.floor(y - 0.5);
  const amount = x - 0.5 - x0;
  return mix(
    mix(texel(texture, x0, y0), texel(texture, x0 + 1, y0), amount),
    mix(texel(texture, x0, y0 + 1), texel(texture, x0 + 1, y0 + 1), amount),
    y - 0.5 - y0,
  );
}

function latticeHash(x: number, y: number, z: number) {
  const a = frac(x * 0.103100002);
  const b = frac(y * 0.103100002);
  const c = frac(z * 0.103100002);
  const d = a * 17.1299992 + b * 17.3099995 + c * 17.9699993;
  return frac(a * d * (b * d) * (c * d));
}

function valueNoise(x: number, y: number, z: number) {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const cz = Math.floor(z);
  const wx = smooth(x - cx);
  const wy = smooth(y - cy);
  const near = mix(
    mix(latticeHash(cx, cy, cz), latticeHash(cx + 1, cy, cz), wx),
    mix(latticeHash(cx, cy + 1, cz), latticeHash(cx + 1, cy + 1, cz), wx),
    wy,
  );
  const far = mix(
    mix(latticeHash(cx, cy, cz + 1), latticeHash(cx + 1, cy, cz + 1), wx),
    mix(latticeHash(cx, cy + 1, cz + 1), latticeHash(cx + 1, cy + 1, cz + 1), wx),
    wy,
  );
  return mix(near, far, smooth(z - cz));
}

function rippleRing(radius: number, phase: number, width: number, rise: number) {
  const front = phase * 0.699999988;
  const start = front - 0.699999988 * rise;
  const inner = smooth(saturate((radius - start) * (1 / (front - start))));
  return inner * (1 - smooth(saturate((radius - front) * (1 / (0.699999988 * width)))));
}

/** The volume at one time, from the values of one preset. */
class MotionVolume {
  private readonly values = new Float64Array(CHANNEL_SIZE);

  constructor(private readonly data: MotionPresetsData) {}

  write(preset: Float64Array, start: number, seconds: number, texels: ReadonlyMap<number, Vector4>) {
    const { rows, columns, textures } = this.data;
    if (textures.length === 0) return;
    for (const [cell, target] of texels) {
      const x = cell % rows;
      const y = Math.floor(cell / rows) % columns;
      const z = Math.floor(cell / (rows * columns));
      for (let channel = 0; channel < CHANNELS; channel++) {
        for (let index = 0; index < CHANNEL_SIZE; index++) {
          this.values[index] = preset[start + channel * CHANNEL_SIZE + index] ?? 0;
        }
        target.setComponent(channel, this.kernel(x, y, z, seconds));
      }
    }
  }

  private kernel(x: number, y: number, z: number, t: number) {
    const { rows, columns, depth, textures } = this.data;
    const { values } = this;
    const kernel = values[0] ?? 0;
    const texture = values[1] ?? 0;
    const speed = values[2] ?? 0;
    const scale = values[3] ?? 0;
    const phase = values[4] ?? 0;
    const p1 = values[5] ?? 0;
    const p2 = values[6] ?? 0;
    const offset = values[7] ?? 0;
    const u = (x + 0.5) / rows;
    const v = (y + 0.5) / columns;
    const w = (z + 0.5) / depth;
    // The direction of the kernels that have one
    const turn = 3.14159012 * p1;
    const tilt = 1.57079506 * p2;
    const dx = Math.sin(turn) * Math.cos(tilt);
    const dy = Math.sin(tilt);
    const dz = Math.cos(turn) * Math.cos(tilt);
    const pull = Math.abs(0.100000001 * speed);
    switch (Math.min(Math.max(kernel, 0), KERNEL_COUNT - 1)) {
      case 0:
        return saturate(offset * 0.5 + 0.5);
      case 1: {
        const zoom = 2 ** (-0.332192808 * scale);
        const su = (u + p1 - 0.5) * zoom + 0.5;
        const sv = (v + p2 - 0.5) * zoom + 0.5;
        const s = su >= 0 && sv >= 0 && su <= 1 && sv <= 1 ? sample(textures, texture, su, sv) : 0;
        return saturate(pull * (s * -2 + 1) + s + offset);
      }
      // PlanarWave
      case 2:
        return saturate(
          Math.cos(scale * (phase + u * dx + v * dy + w * dz) * 12.5663605 + t * speed) * 0.5 + offset + 0.5,
        );
      // CylindricalWave
      case 3: {
        const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const along = ((u - 0.5) * dx + (v - 0.5) * dy + (w - 0.5) * dz) / length;
        const rx = u - 0.5 - (along * dx) / length;
        const ry = v - 0.5 - (along * dy) / length;
        const rz = w - 0.5 - (along * dz) / length;
        const distance = Math.sqrt(rx * rx + ry * ry + rz * rz);
        return saturate(Math.cos(scale * (phase + distance) * 12.5663605 + t * speed) * 0.5 + offset + 0.5);
      }
      // SphericalWave
      case 4: {
        const px = u - (p1 * 0.5 + 0.5);
        const py = v - (p2 * 0.5 + 0.5);
        const distance = Math.sqrt(px * px + py * py + (w - 0.5) * (w - 0.5));
        return saturate(Math.cos(scale * (phase + distance) * 12.5600004 + t * speed) * 0.5 + offset + 0.5);
      }
      // PerlinNoise3D
      case 5: {
        const moving = valueNoise(
          u * 1.5 + Math.sin(0.699999988 * t),
          v * 1.5 + Math.cos(0.699999988 * t),
          w * 1.5 + Math.sin(0.349999994 * t),
        );
        return saturate(valueNoise(u * scale, v * scale, w * scale) * moving * 0.5 + offset + 0.5);
      }
      // Ramp3D
      case 6: {
        const distance = (u * 2 - 1) * dx + (v * 2 - 1) * dy + (w * 2 - 1) * dz - phase * 1.73204994;
        const s = (distance / (9.99999975e-6 + scale)) * 0.5 + 0.5;
        return saturate(s * (-pull * 0.5 + 1) + 0.5 * pull + offset);
      }
      // SplitPlane
      case 7: {
        const distance =
          (u * 2 - 1) * dx + (v * 2 - 1) * dy + (w * 2 - 1) * dz - phase * 1.73204994 + scale * 0.100000001;
        const s = smooth(saturate(distance * (1 / (0.200000003 * scale))));
        return saturate(s * (-pull * 0.5 + 1) + 0.5 * pull + offset);
      }
      // WaveRipple
      case 8: {
        const px = u - 0.49000001;
        const py = v - 0.49000001;
        const pz = w - 0.49000001;
        const radius = Math.sqrt(px * px + py * py + pz * pz);
        const wave = Math.cos(scale * radius * 12.5600004 + t * speed) * 0.5;
        return saturate(rippleRing(radius, phase, p1, p2) * wave + offset + 0.5);
      }
      // RectRipple
      case 9: {
        const radius = Math.abs((1 - u >= v && u < v ? u : v) - 0.49000001);
        const wave = Math.cos(scale * radius * 12.5600004 + t * speed) * 0.5;
        return saturate(rippleRing(radius, phase, p1, p2) * wave + offset + 0.5);
      }
      // TextureMaskMult
      case 10: {
        const a = pull * (sample(textures, texture, u, v) - 1) + 1;
        const b = Math.abs(0.100000001 * scale) * (sample(textures, texture, u, w) - 1) + 1;
        const c = Math.abs(p1) * (sample(textures, texture, v, w) - 1) + 1;
        return saturate(saturate(a * b * c) + offset);
      }
      // TextureMaskAdd
      default: {
        const sum =
          pull * sample(textures, texture, u, v) +
          Math.abs(0.100000001 * scale) * sample(textures, texture, u, w) +
          Math.abs(p1) * sample(textures, texture, v, w);
        return saturate(saturate(sum) + offset);
      }
    }
  }
}

/** The events write into the presets, so what a preset holds depends on all events before. */
export class MotionPresetsRuntime {
  private readonly data: MotionPresetsData;
  private readonly volume: MotionVolume;
  private readonly texels: ReadonlyMap<number, Vector4>;
  private readonly preset: { timeline: GroupTimeline; min: number; max: number } | undefined;
  private readonly parameters: { timeline: GroupTimeline; min: number; max: number; slot: number; parameter: number }[];
  private readonly instants: number[];
  private readonly state: Float64Array;
  private readonly shown: Float64Array;
  private readonly count: number;
  private active = 0;
  /** How many of the instants the state holds, -1 for no state. */
  private done = -1;

  constructor({ data, texels }: MotionPresets, groups: GameGroups) {
    this.data = data;
    this.volume = new MotionVolume(data);
    this.texels = texels;
    this.count = data.presets.length;
    this.state = new Float64Array(this.count * CHANNELS * CHANNEL_SIZE);
    this.shown = new Float64Array(this.state.length);
    const timeline = ({ groupId, count, elementId }: MotionDriverData) => groups.value(groupId, count, elementId);
    this.preset = data.preset && { timeline: timeline(data.preset), min: data.preset.min, max: data.preset.max };
    this.parameters = data.parameters.map((driver) => ({
      timeline: timeline(driver),
      min: driver.min,
      max: driver.max,
      slot: driver.channel * CHANNEL_SIZE,
      parameter: driver.parameter,
    }));
    this.instants = [
      ...new Set([this.preset, ...this.parameters].flatMap((driver) => driver?.timeline.instants() ?? [])),
    ].sort((a, b) => a - b);
  }

  update(seconds: number) {
    if (this.count === 0) return;
    let upto = 0;
    let high = this.instants.length;
    while (upto < high) {
      const middle = (upto + high) >>> 1;
      if ((this.instants[middle] ?? Infinity) <= seconds) upto = middle + 1;
      else high = middle;
    }
    if (this.done < 0 || this.done > upto) this.start();
    for (; this.done < upto; this.done++) {
      const now = this.instants[this.done] ?? 0;
      const before = this.done === 0 ? -Infinity : (this.instants[this.done - 1] ?? 0);
      for (const driver of this.parameters) {
        if (driver.timeline.glidesAfter(before)) this.write(this.state, driver, now);
      }
      this.active = this.activeAt(now);
      for (const driver of this.parameters) {
        if (driver.timeline.writesAt(now)) this.write(this.state, driver, now);
      }
    }
    // What a glide writes between two events is not kept
    this.shown.set(this.state);
    const kept = this.active;
    this.active = this.activeAt(seconds);
    for (const driver of this.parameters) {
      if (driver.timeline.writesAt(seconds)) this.write(this.shown, driver, seconds);
    }
    this.volume.write(this.shown, this.active * CHANNELS * CHANNEL_SIZE, seconds, this.texels);
    this.active = kept;
  }

  private start() {
    this.data.presets.forEach((preset, index) => this.state.set(preset, index * CHANNELS * CHANNEL_SIZE));
    this.active =
      this.preset === undefined
        ? Math.min(this.data.activePreset, this.count - 1)
        : this.presetIndex(mix(this.preset.min, this.preset.max, 0.5));
    for (const driver of this.parameters) this.set(this.state, driver, mix(driver.min, driver.max, 0.5));
    this.done = 0;
  }

  private presetIndex(value: number) {
    return Math.min(roundToInt(Math.abs(value)), this.count - 1);
  }

  private activeAt(seconds: number) {
    const { preset } = this;
    if (preset === undefined) return this.active;
    return this.presetIndex(preset.min + (preset.max - preset.min) * 0.5 * (preset.timeline.at(seconds) + 1));
  }

  private write(target: Float64Array, driver: MotionPresetsRuntime['parameters'][number], seconds: number) {
    this.set(target, driver, driver.min + (driver.max - driver.min) * 0.5 * (driver.timeline.at(seconds) + 1));
  }

  /** FloatTextureProcessor3DParameterEffectTarget */
  private set(target: Float64Array, { slot, parameter }: { slot: number; parameter: number }, value: number) {
    if (parameter < 0 || parameter >= CHANNEL_SIZE) return;
    let written = value;
    if (parameter === 0) written = Math.min(roundToInt(Math.abs(value)), KERNEL_COUNT - 1);
    else if (parameter === 1) written = Math.trunc(Math.abs(value));
    target[this.active * CHANNELS * CHANNEL_SIZE + slot + parameter] = written;
  }
}

/** Gives every object of the grid its cell and the pivot of its grid. The scene has to be at rest. */
export function collectMotionPresets(
  data: MotionPresetsData | undefined,
  scene: EnvironmentSceneBuild,
): MotionPresets | undefined {
  if (data === undefined) return undefined;
  const texels = new Map<number, Vector4>();
  const inverse = new Matrix4();
  for (const { object, anchor, cell } of data.elements) {
    const node = scene.nodes[object];
    if (node === undefined) continue;
    let texel = texels.get(cell);
    if (texel === undefined) {
      texel = new Vector4();
      texels.set(cell, texel);
    }
    const pivot = new Vector3();
    const origin = anchor === undefined ? undefined : scene.nodes[anchor];
    if (origin !== undefined) {
      pivot.setFromMatrixPosition(origin.matrixWorld).applyMatrix4(inverse.copy(node.matrixWorld).invert());
    }
    for (const { uniforms } of scene.objectShaderMaterials[object] ?? []) {
      if (uniforms._LookupTexel !== undefined) uniforms._LookupTexel.value = texel;
      if (uniforms._LookupGridObjectSpacePivot !== undefined) uniforms._LookupGridObjectSpacePivot.value = pivot;
    }
  }
  return { data, texels };
}
