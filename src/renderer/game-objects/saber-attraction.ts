// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/objects/arcs/attraction.rs, changed for
// three.js
import { Quaternion, Vector3 } from 'three';

import type { ReplayPose } from '../../core/replay/types';

const FIXED_DELTA = 0.02;
const SMOOTH = 4;
const HISTORY = 48;
const INTERACTION_POINT = 0.7;

const point = new Vector3();
const previous = new Vector3();
const rotation = new Quaternion();

function setInteractionPoint(target: Vector3, pose: ReplayPose, hand: 'leftHand' | 'rightHand') {
  const transform = pose[hand];
  rotation.set(-transform.rotation.x, -transform.rotation.y, transform.rotation.z, transform.rotation.w);
  target.set(0, 0, -INTERACTION_POINT).applyQuaternion(rotation);
  target.x += transform.position.x;
  target.y += transform.position.y;
  target.z -= transform.position.z;
}

/**
 * The point that pulls the arcs: 0.7 m along the blade, smoothed at the game's fixed 50 Hz. Replayed from the poses
 * every time, so it only depends on the song time. In the space of the poses, z negated.
 */
export function saberAttractionPoint(
  target: Vector3,
  poses: readonly ReplayPose[],
  hand: 'leftHand' | 'rightHand',
  time: number,
  songSpeed: number,
) {
  const step = FIXED_DELTA * songSpeed;
  const last = Math.max(Math.floor(time / step + 1e-9), 0);
  const first = Math.max(last - HISTORY, 0);
  let low = 0;
  let high = poses.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((poses[middle]?.time ?? Number.POSITIVE_INFINITY) <= first * step) low = middle + 1;
    else high = middle;
  }
  let index = Math.max(low - 1, 0);
  const start = poses[index];
  if (start === undefined) return false;
  setInteractionPoint(target, start, hand);
  previous.copy(target);
  for (let tick = first + 1; tick <= last; tick++) {
    while ((poses[index + 1]?.time ?? Number.POSITIVE_INFINITY) <= tick * step) index++;
    const pose = poses[index];
    if (pose === undefined) break;
    setInteractionPoint(point, pose, hand);
    previous.copy(target);
    target.lerp(point, 1 / SMOOTH);
  }
  const amount = Math.min(Math.max(time / step - last, 0), 1);
  target.lerpVectors(previous, point.copy(target), amount);
  return true;
}
