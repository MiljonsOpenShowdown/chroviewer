// Closed-form flight of the two halves of a cut note. Replay data is in Unity's left-handed space; everything
// computed here is in the scene's space (z negated).
import { Matrix4, Quaternion, Vector3 } from 'three';

import { cutDirectionEuler, gridPosition } from '../../core/placement/grid';
import type { ReplayNoteEvent, ReplayQuaternion, ReplayVector3 } from '../../core/replay/types';

// NoteDebrisSpawner / NoteDebris values of standard gameplay (1.42.0)
const ROTATION = 4;
const CUT_DIR_MULTIPLIER = 0.12;
const FROM_CENTER_SPEED = 4;
const MOVE_SPEED_MULTIPLIER = 0.5;
const MAX_CUT_POINT_DISTANCE = 0.25;
const MIN_LIFE = 0.2;
export const MAX_LIFE = 2;
const LIFE_OFFSET = 0.05;
const GRAVITY = -9.81;
export const HEAD_MIN_Y = -0.04;

const LINK_SCORING_TYPES = new Set([5, 8]);
const HEAD_SCORING_TYPES = new Set([4, 7, 9, 10]);
// arrival depth used when a converted replay has no cut depth
const DEFAULT_CUT_DEPTH = 0.9;

export interface DebrisEntry {
  note: ReplayNoteEvent;
  time: number;
  life: number;
}

export interface DebrisHalf {
  /** keeps the side where dot(normal, local) + w >= 0 */
  normal: Vector3;
  w: number;
  centroid: Vector3;
  pivot: Vector3;
  velocity: Vector3;
  spinAxis: Vector3;
  spinSpeed: number;
  cutoutSeed: number;
}

export interface DebrisCut {
  rotation: Quaternion;
  halves: [DebrisHalf, DebrisHalf];
}

const createHalf = (): DebrisHalf => ({
  normal: new Vector3(),
  w: 0,
  centroid: new Vector3(),
  pivot: new Vector3(),
  velocity: new Vector3(),
  spinAxis: new Vector3(),
  spinSpeed: 0,
  cutoutSeed: 0,
});

export const createDebrisCut = (): DebrisCut => ({
  rotation: new Quaternion(),
  halves: [createHalf(), createHalf()],
});

export function isChainLink(note: ReplayNoteEvent) {
  return note.noteId.gameplayType === 3 || LINK_SCORING_TYPES.has(note.noteId.scoringType ?? 1);
}

export function isChainHead(note: ReplayNoteEvent) {
  return note.noteId.gameplayType === 2 || HEAD_SCORING_TYPES.has(note.noteId.scoringType ?? 1);
}

/** Good and bad cuts of colour notes, sorted by cut time. */
export function debrisEntries(notes: readonly ReplayNoteEvent[]) {
  const colorTimes: number[][] = [[], []];
  for (const note of notes) colorTimes[note.noteId.colorType]?.push(note.noteId.time);
  for (const times of colorTimes) times.sort((a, b) => a - b);

  const entries: DebrisEntry[] = [];
  for (const note of notes) {
    const times = colorTimes[note.noteId.colorType];
    if (times === undefined || (note.eventType !== 1 && note.eventType !== 2)) continue;
    let low = 0;
    let high = times.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((times[middle] ?? 0) <= note.noteId.time + 1e-4) low = middle + 1;
      else high = middle;
    }
    const untilNext = (times[low] ?? Number.POSITIVE_INFINITY) - note.noteId.time;
    entries.push({ note, time: note.time, life: Math.min(MAX_LIFE, Math.max(MIN_LIFE, untilNext + LIFE_OFFSET)) });
  }
  return entries.sort((a, b) => a.time - b.time);
}

function sceneVector(target: Vector3, source: ReplayVector3) {
  return target.set(source.x, source.y, -source.z);
}

function sceneQuaternion(target: Quaternion, source: ReplayQuaternion | undefined) {
  if (source === undefined || !(Math.hypot(source.x, source.y, source.z, source.w) > 0.5)) return target.identity();
  return target.set(-source.x, -source.y, source.z, source.w).normalize();
}

const zAxis = new Vector3(0, 0, 1);
const position = new Vector3();
const cutOffset = new Vector3();
const normal = new Vector3();
const saber = new Vector3();
const move = new Vector3();
const base = new Vector3();
const spin = new Vector3();
const vertex = new Vector3();
const scatter = new Vector3();
const inverse = new Quaternion();
const worldRotation = new Quaternion();
const one = new Vector3(1, 1, 1);

let randomState = 0;
function random() {
  // mulberry32
  randomState = (randomState + 0x6d2b79f5) | 0;
  let t = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function randomDirection(target: Vector3) {
  const z = random() * 2 - 1;
  const angle = random() * Math.PI * 2;
  const radius = Math.sqrt(1 - z * z);
  return target.set(Math.cos(angle) * radius, Math.sin(angle) * radius, z);
}

/**
 * Fills `out` with the start state of both halves.
 * `vertices` are the note mesh positions, used for each half's centre of rotation.
 */
export function computeDebrisCut(
  out: DebrisCut,
  { note, life }: DebrisEntry,
  jumpSpeed: number,
  vertices: ArrayLike<number>,
) {
  const id = note.noteId;
  randomState =
    (Math.round(id.time * 1000) * 31 + Math.round(note.time * 1000)) ^
    Math.imul(id.lineIndex * 16 + id.lineLayer * 4 + id.colorType + 1, 0x9e3779b1);

  const rotation = out.rotation;
  if (note.noteRotation === undefined) {
    const degrees = cutDirectionEuler(id.cutDirection) + (id.cutDirectionAngleOffset ?? 0);
    rotation.setFromAxisAngle(zAxis, (degrees * Math.PI) / 180);
  } else {
    sceneQuaternion(rotation, note.noteRotation);
  }
  inverse.copy(rotation).invert();

  if (note.notePosition === undefined) {
    const gridX = gridPosition(id.lineIndex, id.lineLayer).x;
    sceneVector(position, note.cutPoint);
    position.x = Math.min(position.x + MAX_CUT_POINT_DISTANCE, Math.max(position.x - MAX_CUT_POINT_DISTANCE, gridX));
    if (position.z === 0) position.z = -DEFAULT_CUT_DEPTH;
  } else {
    sceneVector(position, note.notePosition);
  }

  // Old ScoreSaber replays carry a zero or constant (0, 0, 1) normal: cut along the arrow instead.
  sceneVector(normal, note.cutNormal).normalize();
  if (Math.hypot(normal.x, normal.y) > 0.1) {
    sceneVector(cutOffset, note.cutPoint).sub(position).applyQuaternion(inverse).clampLength(0, MAX_CUT_POINT_DISTANCE);
    normal.applyQuaternion(inverse);
  } else {
    cutOffset.set(0, 0, 0);
    normal.set(-1, 0, 0);
  }
  const planeW = -normal.dot(cutOffset);

  sceneVector(saber, note.saberDirection).normalize();
  if (!(Math.hypot(saber.x, saber.y) > 0.1)) saber.set(0, -1, 0).applyQuaternion(rotation);
  const saberSpeed = note.saberSpeed > 0 ? note.saberSpeed : 5;

  sceneQuaternion(worldRotation, note.worldRotation);
  move.set(0, 0, 1).applyQuaternion(worldRotation);
  saber.addScaledVector(move, -saber.dot(move));
  base
    .copy(saber)
    .multiplyScalar(saberSpeed * CUT_DIR_MULTIPLIER)
    .addScaledVector(move, jumpSpeed * MOVE_SPEED_MULTIPLIER);
  if (note.cutPoint.y < 1.3) base.y = Math.min(base.y, 0);
  else if (note.cutPoint.y > 1.3) base.y = Math.max(base.y, 0);

  // the plane normal in world space, for the separation and the spin
  cutOffset.copy(normal).applyQuaternion(rotation);
  spin.crossVectors(cutOffset, saber).multiplyScalar(ROTATION / Math.max(1, (life - LIFE_OFFSET) * 2));

  const minY = isChainHead(note) ? HEAD_MIN_Y : Number.NEGATIVE_INFINITY;
  for (let side = 0; side < 2; side++) {
    const half = out.halves[side as 0 | 1];
    const sign = side === 0 ? -1 : 1;
    half.normal.copy(normal).multiplyScalar(sign);
    half.w = planeW * sign;

    half.centroid.set(0, 0, 0);
    for (let i = 0; i < vertices.length; i += 3) {
      vertex.set(vertices[i] ?? 0, Math.max(vertices[i + 1] ?? 0, minY), vertices[i + 2] ?? 0);
      const distance = half.normal.dot(vertex) + half.w;
      if (distance < 0) vertex.addScaledVector(half.normal, -distance);
      half.centroid.add(vertex);
    }
    half.centroid.divideScalar(vertices.length / 3);

    half.pivot.copy(half.centroid).applyQuaternion(rotation).add(position);
    randomDirection(scatter).multiplyScalar(0.1).addScaledVector(cutOffset, sign);
    half.velocity.copy(base).addScaledVector(scatter, FROM_CENTER_SPEED);
    half.spinSpeed = spin.length();
    half.spinAxis.copy(spin).multiplyScalar(half.spinSpeed > 0 ? sign / half.spinSpeed : 0);
    half.cutoutSeed = random() * 1000;
  }
}

const turn = new Quaternion();
const center = new Vector3();
const shift = new Vector3();

/** Model matrix of one half `elapsed` real seconds after the cut. */
export function debrisMatrix(out: Matrix4, cut: DebrisCut, half: DebrisHalf, elapsed: number) {
  turn.setFromAxisAngle(half.spinAxis, half.spinSpeed * elapsed).multiply(cut.rotation);
  center.copy(half.pivot).addScaledVector(half.velocity, elapsed);
  center.y += 0.5 * GRAVITY * elapsed * elapsed;
  center.sub(shift.copy(half.centroid).applyQuaternion(turn));
  return out.compose(center, turn, one);
}
