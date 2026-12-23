import { Color } from 'three';
import { describe, expect, test } from 'vite-plus/test';

import type { ReplayPose } from '../../core/replay/types';
import { buildSaberTrail, TRAIL_ROWS } from './saber-trail';

// The left hand swings around the z axis of the saber's hilt
function pose(time: number): ReplayPose {
  const half = Math.sin(time * 6) * 0.6;
  const hand = { position: { x: time, y: 1, z: 0.5 }, rotation: { x: Math.sin(half), y: 0, z: 0, w: Math.cos(half) } };
  return { time, fps: 90, head: hand, leftHand: hand, rightHand: hand };
}

const poses = Array.from({ length: 180 }, (_, index) => pose(index / 90));

function build(frames: readonly ReplayPose[], time: number) {
  const { position, rotation } = pose(time).leftHand;
  const positions = new Float32Array(TRAIL_ROWS * 9);
  const uvs = new Float32Array(TRAIL_ROWS * 6);
  const colors = new Float32Array(TRAIL_ROWS * 12);
  const built = buildSaberTrail(
    {
      poses: frames,
      hand: 'leftHand',
      time,
      songSpeed: 1,
      position: { x: position.x, y: position.y, z: -position.z },
      quaternion: { x: -rotation.x, y: -rotation.y, z: rotation.z, w: rotation.w },
      bottom: { x: 0, y: 0, z: 0 },
      top: { x: 0, y: 0, z: -1 },
      duration: 0.4,
      color: new Color(0.5, 0, 0),
      opacity: 1,
    },
    positions,
    uvs,
    colors,
  );
  return { built, positions, uvs, colors };
}

describe('buildSaberTrail', () => {
  test('starts at the blade and ages to the end of its duration', () => {
    const { built, positions, uvs, colors } = build(poses, 1);
    const half = Math.sin(6) * 0.6;
    expect(built).toBe(true);
    // Top of the first row: the tip, one metre from the hilt
    expect(positions[0]).toBeCloseTo(1, 4);
    expect(positions[1]).toBeCloseTo(1 - Math.sin(2 * half), 4);
    expect(positions[2]).toBeCloseTo(-0.5 - Math.cos(2 * half), 4);
    // Bottom of the first row: the hilt
    expect(positions[7]).toBeCloseTo(1, 4);
    expect(uvs[1]).toBeCloseTo(0, 4);
    expect(uvs.at(-1)).toBeGreaterThan(0.9);
    expect(uvs.at(-1)).toBeLessThan(1.05);
    // White at the blade, the saber's colour behind it
    expect(colors[1]).toBeGreaterThan(0.2);
    expect(colors.at(-3)).toBe(0);
  });

  test('depends on the song time only, and has nothing to draw without poses', () => {
    const known = poses.filter(({ time }) => time <= 1.01);
    expect(build(known, 1).positions).toEqual(build(poses, 1).positions);
    expect(build([], 1).built).toBe(false);
  });
});
