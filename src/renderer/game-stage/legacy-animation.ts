// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/{legacy_anim,animations}.rs,
// changed for WebGL2/three.js
import { Euler, Quaternion, type Object3D } from 'three';

import type { EnvironmentData } from '../environment/types';
import type { PackAnimationClip } from './pack-format';

export interface LegacyAnimationData {
  clip: PackAnimationClip;
  wrapMode: number;
  randomStart: boolean;
  /** Where a random start is taken from. */
  gameObject: number;
}

interface AnimatedNode {
  target: Object3D;
  curves: PackAnimationClip['curves'];
}

export interface LegacyAnimation {
  data: LegacyAnimationData;
  duplicate: boolean;
  nodes: AnimatedNode[];
}

/** How long the scene has played when the song starts, as measured in the game. */
const SCENE_LEAD = 0.476;
/** A duplicate that Chroma makes starts this much later. */
const DUPLICATE_LAG = 0.3;
const WRAP_LOOP = 2;
const WRAP_PING_PONG = 4;
const DEG_TO_RAD = Math.PI / 180;

const euler = new Euler();
const rotation = new Quaternion();

export function collectLegacyAnimations(data: EnvironmentData, nodes: readonly Object3D[]): LegacyAnimation[] {
  return data.objects.flatMap((object, index) =>
    (object.components?.GameMotion ?? []).flatMap(({ animation }) => {
      if (animation === undefined) return [];
      const targets = new Map<Object3D, AnimatedNode>();
      for (const curve of animation.clip.curves) {
        let current = index;
        for (const part of (curve.path ?? '').split('/')) {
          if (part === '' || current < 0) continue;
          const parent = current;
          current = data.objects.findIndex((candidate) => candidate.parent === parent && candidate.name === part);
        }
        const target = nodes[current];
        if (target === undefined) continue;
        const entry = targets.get(target);
        if (entry === undefined) targets.set(target, { target, curves: [curve] });
        else entry.curves.push(curve);
      }
      return targets.size === 0
        ? []
        : [{ data: animation, duplicate: object.chromaGenerated === true, nodes: [...targets.values()] }];
    }),
  );
}

export function applyLegacyAnimation({ data, duplicate, nodes }: LegacyAnimation, seconds: number, speed: number) {
  const { clip, randomStart } = data;
  let time = seconds / speed + SCENE_LEAD;
  if (randomStart) time += startPhase(data.gameObject) * clip.length - (duplicate ? DUPLICATE_LAG : 0);
  time = wrapTime(time, clip.length, data.wrapMode || clip.wrapMode || 0);
  for (const { target, curves } of nodes) {
    for (const { prop, keys } of curves) {
      const components = prop === 'rotation' ? 4 : 3;
      const x = evaluate(keys, components, 0, time);
      const y = evaluate(keys, components, 1, time);
      const z = evaluate(keys, components, 2, time);
      if (prop === 'rotation') target.quaternion.set(-x, -y, z, evaluate(keys, components, 3, time)).normalize();
      else if (prop === 'euler') {
        rotation.setFromEuler(euler.set(x * DEG_TO_RAD, y * DEG_TO_RAD, z * DEG_TO_RAD, 'YXZ'));
        target.quaternion.set(-rotation.x, -rotation.y, rotation.z, rotation.w);
      } else if (prop === 'position') target.position.set(x, y, -z);
      else target.scale.set(x, y, z);
    }
    target.updateMatrix();
  }
}

/** A key is its time, its values and their slopes in and out. A slope of null holds the value. */
function evaluate(keys: readonly (number | null)[], components: number, component: number, time: number) {
  const stride = 1 + 3 * components;
  const at = (index: number) => keys[index] ?? 0;
  const last = (Math.floor(keys.length / stride) - 1) * stride;
  if (last <= 0 || time <= at(0)) return at(1 + component);
  if (time >= at(last)) return at(last + 1 + component);
  let low = 0;
  let high = last / stride;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (at(middle * stride) <= time) low = middle;
    else high = middle;
  }
  const from = low * stride;
  const to = high * stride;
  const start = at(from + 1 + component);
  const slopeOut = keys[from + 1 + 2 * components + component] ?? null;
  const slopeIn = keys[to + 1 + components + component] ?? null;
  const duration = at(to) - at(from);
  if (slopeOut === null || slopeIn === null || duration <= 0) return start;
  const amount = (time - at(from)) / duration;
  const squared = amount * amount;
  const cubed = squared * amount;
  return (
    (2 * cubed - 3 * squared + 1) * start +
    (cubed - 2 * squared + amount) * slopeOut * duration +
    (-2 * cubed + 3 * squared) * at(to + 1 + component) +
    (cubed - squared) * slopeIn * duration
  );
}

const modulo = (value: number, length: number) => ((value % length) + length) % length;

function wrapTime(time: number, length: number, wrapMode: number) {
  if (wrapMode === WRAP_LOOP) return modulo(time, length);
  if (wrapMode !== WRAP_PING_PONG) return Math.min(Math.max(time, 0), length);
  const phase = modulo(time, 2 * length);
  return phase > length ? 2 * length - phase : phase;
}

/** The part of the clip that a random start skips. */
function startPhase(gameObject: number) {
  let hash = gameObject ^ 0x9e3779b9;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4_294_967_296;
}
