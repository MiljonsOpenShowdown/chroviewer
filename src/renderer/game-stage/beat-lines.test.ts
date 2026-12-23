import { expect, test } from 'vite-plus/test';

import type { MapRenderData, NoteInstance } from '../../core/placement/map-render-data';
import { BeatLines } from './beat-lines';

test('lights a line in the direction of the notes, at the place the note object had before', () => {
  const note = (beat: number, angle: number, x: number, replayEndTime?: number) =>
    ({
      beat,
      enterBeat: beat - 1.5,
      startX: x,
      startY: 0.25,
      x,
      lookAtPlayer: true,
      worldRotation: angle === 0 ? undefined : [0, angle, 0],
      replayEndTime,
    }) as NoteInstance;
  const create = (notes: NoteInstance[]) =>
    new BeatLines(
      {
        notes,
        bombs: [],
        chainLinks: [],
        songBpm: 60,
        movementStateAt: () => ({ halfJumpDuration: 1 }),
      } as unknown as MapRenderData,
      {
        alphaMultiplier: 1,
        maxAlpha: 0.75,
        arriveCurve: { keys: [{ time: 0, value: 0.5, inSlope: 0, outSlope: 0 }] },
        jumpCurve: { keys: [{ time: 0, value: 0.25, inSlope: 0, outSlope: 0 }] },
      },
      { frames: new Float32Array(), speed: 1 },
    );
  const at = (lines: BeatLines, seconds: number) => {
    lines.update(seconds);
    return Array.from({ length: lines.count }, (_, line) => [lines.rotations[line], lines.x[line], lines.alphas[line]]);
  };

  const lines = create([note(4, 45, 0.3), note(4, 45, -0.3), note(8, -30, 0.9)]);
  expect(at(lines, 2.4)).toEqual([]);
  expect(at(lines, 2.75)).toEqual([[45, 0, 0.75]]);
  expect(at(lines, 3.5)).toEqual([[45, 0, 0.5]]);
  expect(at(lines, 4)).toEqual([]);
  expect(at(lines, 7.5)).toEqual([[330, -0.3, 0.25]]);
  expect(at(lines, 3.5)).toEqual([[45, 0, 0.5]]);
  expect(lines.capacity).toBe(1);

  // A cut after the next note has come is too late to give that note its place
  expect(at(create([note(4, 0, 0.3, 4.1), note(5.55, 0, 0.9, 5.55)]), 5)).toEqual([[0, 0, 0.25]]);
});
