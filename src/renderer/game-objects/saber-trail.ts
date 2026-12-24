// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/objects/saber_trail/mod.rs, changed for
// three.js
import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Mesh, type Color, type ShaderMaterial } from 'three';

import type { ReplayPose } from '../../core/replay/types';

const SAMPLING_FREQUENCY = 120;
export const TRAIL_ROWS = 45;
const WHITE_SECTION_DURATION = 0.03;
const MIN_MOTION_BLUR_SPEED = 2.5;
const MOTION_BLUR_STRENGTH = 0.8;
const MIN_DURATION = 1 / 60;
const MAX_DURATION = 2;
const MAX_ELEMENTS = Math.ceil(SAMPLING_FREQUENCY * MAX_DURATION) + 3;

interface Point {
  x: number;
  y: number;
  z: number;
}

export interface TrailRequest {
  poses: readonly ReplayPose[];
  hand: 'leftHand' | 'rightHand';
  /** Song seconds. */
  time: number;
  songSpeed: number;
  /** The hand at `time`, in scene space. */
  position: Point;
  quaternion: Point & { w: number };
  /** The trail's ends in the hand's own space. */
  bottom: Point;
  top: Point;
  /** Real seconds. */
  duration: number;
  samplingFrequency?: number;
  whiteSection?: number;
  /** Linear. */
  color: Color;
  opacity: number;
}

// Midpoint xyz, bottom to top xyz, distance from the newest element, from the one before, time
const STRIDE = 9;
const elements = new Float64Array(MAX_ELEMENTS * STRIDE);
const element = (index: number, field: number) => elements[index * STRIDE + field] ?? 0;
// Bottom xyz, top xyz
const blade = new Float64Array(6);
const newerBlade = new Float64Array(6);
const olderBlade = new Float64Array(6);
// Position xyz, normal xyz, time
const row = new Float64Array(7);
const nextRow = new Float64Array(7);

function writePoint(target: Float64Array, at: number, position: Point, rotation: Point & { w: number }, point: Point) {
  const { x, y, z, w } = rotation;
  const tx = 2 * (y * point.z - z * point.y);
  const ty = 2 * (z * point.x - x * point.z);
  const tz = 2 * (x * point.y - y * point.x);
  target[at] = position.x + point.x + w * tx + (y * tz - z * ty);
  target[at + 1] = position.y + point.y + w * ty + (z * tx - x * tz);
  target[at + 2] = position.z + point.z + w * tz + (x * ty - y * tx);
}

const scenePosition = { x: 0, y: 0, z: 0 };
const sceneRotation = { x: 0, y: 0, z: 0, w: 1 };

function writePoseBlade(target: Float64Array, pose: ReplayPose, { hand, bottom, top }: TrailRequest) {
  const { position, rotation } = pose[hand];
  scenePosition.x = position.x;
  scenePosition.y = position.y;
  scenePosition.z = -position.z;
  sceneRotation.x = -rotation.x;
  sceneRotation.y = -rotation.y;
  sceneRotation.z = rotation.z;
  sceneRotation.w = rotation.w;
  writePoint(target, 0, scenePosition, sceneRotation, bottom);
  writePoint(target, 3, scenePosition, sceneRotation, top);
}

function writeElement(index: number, from: Float64Array, to: Float64Array, amount: number, time: number) {
  const at = index * STRIDE;
  for (let axis = 0; axis < 3; axis++) {
    const fromBottom = from[axis] ?? 0;
    const fromTop = from[axis + 3] ?? 0;
    const bottom = fromBottom + ((to[axis] ?? 0) - fromBottom) * amount;
    const top = fromTop + ((to[axis + 3] ?? 0) - fromTop) * amount;
    elements[at + axis] = (bottom + top) / 2;
    elements[at + 3 + axis] = top - bottom;
  }
  elements[at + 8] = time;
}

/** Where the blade was: now, then on a fixed 120 Hz grid back in time, so the trail does not depend on the frames. */
function sampleBlade(request: TrailRequest, capacity: number, samplingFrequency: number) {
  const { poses, time, songSpeed } = request;
  writePoint(blade, 0, request.position, request.quaternion, request.bottom);
  writePoint(blade, 3, request.position, request.quaternion, request.top);
  let low = 0;
  let end = poses.length;
  while (low < end) {
    const middle = (low + end) >>> 1;
    if ((poses[middle]?.time ?? Number.POSITIVE_INFINITY) < time) low = middle + 1;
    else end = middle;
  }
  const first = poses[0];
  if (first === undefined) return false;

  writeElement(0, blade, blade, 0, time / songSpeed);
  const step = songSpeed / samplingFrequency;
  let newer = end;
  let loaded = -1;
  let newerTime = time;
  let olderTime = time;
  let count = 1;
  for (let tick = Math.floor(time / step); count < capacity; tick--) {
    const sampleTime = tick * step;
    if (sampleTime < first.time) break;
    while (newer > 0 && (poses[newer - 1]?.time ?? 0) >= sampleTime) newer--;
    if (newer !== loaded) {
      loaded = newer;
      const newerPose = newer === end ? undefined : poses[newer];
      if (newerPose === undefined) newerBlade.set(blade);
      else writePoseBlade(newerBlade, newerPose, request);
      newerTime = newerPose?.time ?? time;
      const olderPose = poses[newer - 1];
      if (olderPose === undefined) olderBlade.set(newerBlade);
      else writePoseBlade(olderBlade, olderPose, request);
      olderTime = olderPose?.time ?? newerTime;
    }
    const amount = newerTime > olderTime ? (newerTime - sampleTime) / (newerTime - olderTime) : 0;
    writeElement(count, newerBlade, olderBlade, amount, sampleTime / songSpeed);
    count++;
  }
  if (count < capacity) {
    writePoseBlade(olderBlade, first, request);
    for (; count < capacity; count++) writeElement(count, olderBlade, olderBlade, 0, first.time / songSpeed);
  }

  let distance = 0;
  elements[6] = elements[7] = 0;
  for (let index = 1; index < capacity; index++) {
    const local = Math.hypot(
      element(index, 0) - element(index - 1, 0),
      element(index, 1) - element(index - 1, 1),
      element(index, 2) - element(index - 1, 2),
    );
    distance += local;
    elements[index * STRIDE + 6] = distance;
    elements[index * STRIDE + 7] = local;
  }
  return true;
}

function spline(field: number, before: number, from: number, to: number, after: number, amount: number) {
  const t0 = element(before, field);
  const p0 = element(from, field);
  const p1 = element(to, field);
  const t1 = element(after, field);
  const a = -0.5 * t0 + 1.5 * p0 - 1.5 * p1 + 0.5 * t1;
  const b = t0 - 2.5 * p0 + 2 * p1 - 0.5 * t1;
  const c = -0.5 * t0 + 0.5 * p1;
  return ((a * amount + b) * amount + c) * amount + p0;
}

/** Writes the trail at `fraction` of its length; `segment` is where the row before it was found. */
function interpolate(target: Float64Array, fraction: number, segment: number, capacity: number) {
  const last = capacity - 1;
  const total = element(last, 6);
  const distance = Math.min(fraction * total, total);
  let amount = 0;
  let found = 0;
  if (distance >= 1.1920929e-7) {
    let index = segment + 1;
    while (index < last && element(index, 6) < distance) index++;
    found = index - 1;
    const local = element(index, 7);
    amount = local > 0 ? (distance - element(index, 6) + local) / local : 0;
  }
  const before = Math.max(found - 1, 0);
  const to = Math.min(found + 1, last);
  const after = Math.min(found + 2, last);
  for (let field = 0; field < 6; field++) target[field] = spline(field, before, found, to, after, amount);
  const length = Math.hypot(target[3] ?? 0, target[4] ?? 0, target[5] ?? 0);
  for (let field = 3; field < 6; field++) target[field] = length > 1e-5 ? (target[field] ?? 0) / length : 0;
  const time = element(found, 8);
  target[6] = time + (element(to, 8) - time) * Math.min(Math.max(amount, 0), 1);
  return found;
}

/**
 * The game's saber trail, three vertices (top, middle, bottom) per row. It is built from the replay's poses alone, so
 * a seek or a pause shows the same trail as normal play.
 */
export function buildSaberTrail(
  request: TrailRequest,
  positions: Float32Array,
  uvs: Float32Array,
  colors: Float32Array,
) {
  const { samplingFrequency = SAMPLING_FREQUENCY, whiteSection = WHITE_SECTION_DURATION } = request;
  const rows = positions.length / 9;
  if (rows < 2 || !(samplingFrequency > 0) || !(request.duration > 0)) return false;
  const duration = Math.min(
    Math.max(request.duration, request.samplingFrequency === undefined ? MIN_DURATION : 0),
    MAX_DURATION,
  );
  const whiteDuration = Math.min(duration, whiteSection);
  const capacity = Math.min(Math.ceil(samplingFrequency * duration - 1e-6) + 3, MAX_ELEMENTS);
  if (!sampleBlade(request, capacity, samplingFrequency)) return false;
  const halfWidth = Math.hypot(element(0, 3), element(0, 4), element(0, 5)) / 2;
  const now = request.time / request.songSpeed;
  const { r, g, b } = request.color;
  let segment = interpolate(row, 0, 0, capacity);
  for (let index = 0; index < rows; index++) {
    segment = interpolate(nextRow, (index + 1) / rows, segment, capacity);
    const age = now - (row[6] ?? 0);
    let white = 0;
    if (age < whiteDuration) {
      const moved = Math.hypot(
        (nextRow[0] ?? 0) - (row[0] ?? 0),
        (nextRow[1] ?? 0) - (row[1] ?? 0),
        (nextRow[2] ?? 0) - (row[2] ?? 0),
      );
      const speed = Math.max((moved * rows) / duration, MIN_MOTION_BLUR_SPEED);
      const blur = (MIN_MOTION_BLUR_SPEED / speed) * MOTION_BLUR_STRENGTH + 1 - MOTION_BLUR_STRENGTH;
      white = (1 - age / whiteDuration) * blur;
    }
    for (let side = 0; side < 3; side++) {
      const vertex = index * 3 + side;
      const offset = (1 - side) * halfWidth;
      for (let axis = 0; axis < 3; axis++) {
        positions[vertex * 3 + axis] = (row[axis] ?? 0) + (row[axis + 3] ?? 0) * offset;
      }
      uvs[vertex * 2] = side / 2;
      uvs[vertex * 2 + 1] = age / duration;
      colors[vertex * 4] = r + (1 - r) * white;
      colors[vertex * 4 + 1] = g + (1 - g) * white;
      colors[vertex * 4 + 2] = b + (1 - b) * white;
      colors[vertex * 4 + 3] =
        request.whiteSection === undefined ? request.opacity : request.opacity + (1 - request.opacity) * white;
    }
    row.set(nextRow);
  }
  return true;
}

export class GameSaberTrail {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;

  private readonly attributes = [3, 2, 4].map((size) =>
    new BufferAttribute(new Float32Array(TRAIL_ROWS * 3 * size), size).setUsage(DynamicDrawUsage),
  );

  constructor(material: ShaderMaterial) {
    const geometry = new BufferGeometry();
    for (const [index, name] of ['position', 'trailUv', 'trailColor'].entries()) {
      const attribute = this.attributes[index];
      if (attribute !== undefined) geometry.setAttribute(name, attribute);
    }
    geometry.setIndex(saberTrailIndices(TRAIL_ROWS));
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** Returns whether there is a trail to draw. */
  update(request: TrailRequest) {
    const [positions, uvs, colors] = this.attributes;
    if (positions === undefined || uvs === undefined || colors === undefined) return false;
    const built = buildSaberTrail(
      request,
      positions.array as Float32Array,
      uvs.array as Float32Array,
      colors.array as Float32Array,
    );
    for (const attribute of this.attributes) attribute.needsUpdate = built;
    return built;
  }
}

export function saberTrailIndices(rows: number) {
  const indices: number[] = [];
  for (let index = 0; index < rows - 1; index++) {
    const from = index * 3;
    const to = from + 3;
    indices.push(to, to + 1, from, to + 1, from + 1, from);
    indices.push(to + 1, to + 2, from + 1, to + 2, from + 2, from + 1);
  }
  return indices;
}
