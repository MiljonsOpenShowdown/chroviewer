// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/vivify/mod.rs prefab_root, changed for WebGL2/three.js
import { Matrix4, Quaternion, Vector3 } from 'three';

import type { PointSampleContext } from '../../core/animation/point-definition';
import { secondsToSongBpmTime } from '../../core/beatmap/bpm';
import type { NoodleBeatmapData } from '../../core/noodle-data';
import {
  decomposeTransform,
  lastNoodleTrackUpdate,
  sampleNoodlePrefabParent,
  sampleNoodleTrack,
} from '../../core/noodle-runtime';
import type { VivifyMap, VivifyPrefabEvent } from '../../core/vivify-data';
import type { VivifyRootPlacement } from './prefab-animation';

/** A local transform in Unity's space. */
interface VivifyRootPose {
  position: Vector3;
  rotation: Quaternion;
  scale: Vector3;
}

/** NoteLinesDistance: the unit of v2 positions. */
const LANE = 0.6;

/** The tracks' values now, combined as TransformController does: positions add, rotations and scales multiply. */
function trackValues(
  noodle: NoodleBeatmapData,
  tracks: readonly string[],
  beat: number,
  context: PointSampleContext | undefined,
) {
  const unit = noodle.version === 2 ? LANE : 1;
  let position: Vector3 | undefined;
  let localPosition: Vector3 | undefined;
  let rotation: Quaternion | undefined;
  let localRotation: Quaternion | undefined;
  let scale: Vector3 | undefined;
  for (const track of tracks) {
    const value = sampleNoodleTrack(noodle, track, beat, context);
    if (value.position !== undefined)
      position = (position ?? new Vector3()).add(new Vector3(...value.position).multiplyScalar(unit));
    if (value.localPosition !== undefined)
      localPosition = (localPosition ?? new Vector3()).add(new Vector3(...value.localPosition).multiplyScalar(unit));
    if (value.rotation !== undefined)
      rotation = (rotation ?? new Quaternion()).multiply(new Quaternion(...value.rotation));
    if (value.localRotation !== undefined)
      localRotation = (localRotation ?? new Quaternion()).multiply(new Quaternion(...value.localRotation));
    if (value.scale !== undefined) scale = (scale ?? new Vector3(1, 1, 1)).multiply(new Vector3(...value.scale));
  }
  return { position, localPosition, rotation, localRotation, scale };
}

/**
 * The root of a prefab on tracks at a beat: its local transform, and the world matrix of the track parent if one is
 * assigned. `rest` is what InstantiatePrefab set; `spawn` its beat.
 */
export function vivifyTrackRoot(
  noodle: NoodleBeatmapData,
  tracks: readonly string[],
  beat: number,
  spawn: number,
  rest: VivifyRootPose,
  context?: PointSampleContext,
) {
  const parent = sampleNoodlePrefabParent(noodle, tracks, beat, spawn, context);
  const currentParent = parent?.matrixAt(beat);
  const updateBeat =
    parent === undefined ? beat : Math.max(parent.attachment, lastNoodleTrackUpdate(noodle, tracks, beat));
  const values = trackValues(noodle, tracks, updateBeat, context);
  const parentWhenWritten =
    parent === undefined || updateBeat === beat
      ? currentParent
      : updateBeat === parent.attachment
        ? parent.matrixAtAttachment()
        : parent.matrixAt(updateBeat);
  let start = rest;
  if (parent?.worldPositionStays === true) {
    const under = parent
      .matrixAtAttachment()
      .invert()
      .multiply(new Matrix4().compose(rest.position, rest.rotation, rest.scale));
    start = { position: new Vector3(), rotation: new Quaternion(), scale: new Vector3() };
    decomposeTransform(under, start.position, start.rotation, start.scale);
  }
  let position = values.localPosition;
  let rotation = values.localRotation;
  // world values go into the parent's space
  if (position === undefined && values.position !== undefined) {
    position = values.position;
    if (parentWhenWritten !== undefined) position.applyMatrix4(parentWhenWritten.clone().invert());
  }
  if (rotation === undefined && values.rotation !== undefined) {
    rotation = values.rotation;
    if (parentWhenWritten !== undefined) {
      const turn = new Quaternion();
      decomposeTransform(parentWhenWritten, new Vector3(), turn, new Vector3());
      rotation.premultiply(turn.invert());
    }
  }
  return {
    position: position ?? start.position,
    rotation: rotation ?? start.rotation,
    scale: values.scale ?? start.scale,
    parent: currentParent,
  };
}

/** Makes the same track sampler for current frames and historical particle emission times. */
export function vivifyPrefabTrackPlacement(
  { noodle, songBpm }: Pick<VivifyMap, 'noodle' | 'songBpm'>,
  { tracks, time }: VivifyPrefabEvent,
  context?: PointSampleContext,
): VivifyRootPlacement | undefined {
  if (tracks.length === 0) return undefined;
  const spawn = secondsToSongBpmTime(time, songBpm);
  return (pose, seconds) => {
    const beat = secondsToSongBpmTime(seconds, songBpm);
    const rest = {
      position: new Vector3().fromArray(pose.position),
      rotation: new Quaternion().fromArray(pose.rotation),
      scale: new Vector3().fromArray(pose.scale),
    };
    const placed = vivifyTrackRoot(noodle, tracks, beat, spawn, rest, context);
    placed.position.toArray(pose.position);
    placed.rotation.toArray(pose.rotation);
    placed.scale.toArray(pose.scale);
    return placed.parent;
  };
}
