import { expect, test } from 'vite-plus/test';

import { parseV2Difficulty } from '../beatmap/parse-v2';
import { parseV3Difficulty } from '../beatmap/parse-v3';
import { parseV4Difficulty } from '../beatmap/parse-v4';
import { createDifficulty, type Obstacle } from '../beatmap/types';
import type { ReplayNoteEvent } from '../replay/types';
import { applyReplayNoteEvents, buildMapRenderData, buildMultiReplayMapRenderData } from './map-render-data';

function obstacle(overrides: Partial<Obstacle> = {}): Obstacle {
  return {
    jsonTime: 1,
    songBpmTime: 1,
    posX: 0,
    posY: 0,
    type: 0,
    duration: 1,
    durationSongBpmTime: 1,
    width: 1,
    height: 5,
    customFake: false,
    ...overrides,
  };
}

test('classifies only player-affecting obstacles as gameplay walls', () => {
  const difficulty = createDifficulty('3.0.0');
  difficulty.obstacles = [
    obstacle(),
    obstacle({ customFake: true }),
    obstacle({ customData: { uninteractable: true } }),
  ];

  const data = buildMapRenderData(difficulty, {
    noteJumpSpeed: 10,
    noteStartBeatOffset: 0,
    songBpm: 120,
  });

  expect(data.walls.map((wall) => wall.interactable)).toEqual([true, false, false]);
});

function replayEvent(time: number, noteTime: number, overrides: Partial<ReplayNoteEvent> = {}): ReplayNoteEvent {
  return {
    noteId: { time: noteTime, lineLayer: 0, lineIndex: 1, colorType: 0, cutDirection: 1 },
    eventType: 1,
    cutPoint: { x: 0, y: 0, z: 0 },
    cutNormal: { x: 0, y: 0, z: 0 },
    saberDirection: { x: 0, y: 0, z: 0 },
    saberType: 0,
    directionOk: true,
    saberSpeed: 4,
    cutAngle: 0,
    cutDistanceToCenter: 0,
    cutDirectionDeviation: 0,
    beforeCutRating: 1,
    afterCutRating: 1,
    time,
    unityTimescale: 1,
    timeSyncTimescale: 1,
    ...overrides,
  };
}

function noteDifficulty() {
  const difficulty = createDifficulty('3.0.0');
  // 120 BPM: beats 4 and 6 are 2 s and 3 s into the song.
  difficulty.notes = [4, 6].map((beat) => ({
    jsonTime: beat,
    songBpmTime: beat,
    posX: 1,
    posY: 0,
    type: 0,
    cutDirection: 1,
    angleOffset: 0,
    customFake: false,
  }));
  return difficulty;
}

const noteOptions = { noteJumpSpeed: 10, noteStartBeatOffset: 0, songBpm: 120 };

test('single replay output matches buildMultiReplayMapRenderData with one player', () => {
  const difficulty = noteDifficulty();
  const replayNotes = [replayEvent(2.1, 2), replayEvent(3.2, 3, { eventType: 3 })];
  const single = buildMapRenderData(difficulty, { ...noteOptions, replayNotes });
  const multi = buildMultiReplayMapRenderData(difficulty, noteOptions, [replayNotes]);

  // Each build owns its own movementStateAt closure, so compare it by behavior.
  const { movementStateAt: multiState, ...multiRest } = multi.data;
  const { movementStateAt: singleState, ...singleRest } = single;
  expect(multiRest).toEqual(singleRest);
  expect(multiState?.(4)).toEqual(singleState?.(4));
  expect(single.notes.map((note) => note.replayEndTime)).toEqual([2.1, 3.2]);
  expect(single.notes.map((note) => note.replayEventType)).toEqual([1, 3]);
  expect(replayNotes).toHaveLength(2);
});

test('a note ends at the earliest cut across players', () => {
  const difficulty = noteDifficulty();
  const playerA = [replayEvent(2.2, 2)];
  const playerB = [replayEvent(2.05, 2, { eventType: 2 })];
  const { data, playerResults } = buildMultiReplayMapRenderData(difficulty, noteOptions, [playerA, playerB]);

  expect(data.notes[0]?.replayEndTime).toBe(2.05);
  expect(data.notes[0]?.replayEventType).toBe(2);
  expect(data.notes[1]?.replayEndTime).toBeUndefined();
  expect(playerResults.map((results) => results.map((result) => [result.kind, result.index, result.outcome]))).toEqual([
    [['note', 0, 'hit']],
    [['note', 0, 'badCut']],
  ]);
  expect(playerResults[0]?.[0]?.score).toBe(115);
  expect(playerResults[1]?.[0]?.score).toBe(0);
});

test('a cut by one player wins over a miss by another, whatever the times', () => {
  const difficulty = noteDifficulty();
  const miss = [replayEvent(2.0, 2, { eventType: 3 }), replayEvent(3.0, 3, { eventType: 3 })];
  const hit = [replayEvent(2.1, 2)];
  const { data, playerResults } = buildMultiReplayMapRenderData(difficulty, noteOptions, [miss, hit]);

  expect(data.notes.map((note) => note.replayEndTime)).toEqual([2.1, 3.0]);
  expect(data.notes.map((note) => note.replayEventType)).toEqual([1, 3]);
  expect(playerResults[0]?.map((result) => result.outcome)).toEqual(['miss', 'miss']);
  expect(playerResults[1]?.map((result) => result.outcome)).toEqual(['hit']);
});

const anglesOf = (difficulty: ReturnType<typeof createDifficulty>, options = {}) =>
  buildMapRenderData(difficulty, { ...noteOptions, ...options }).notes.map((note) => note.worldRotation);

test('a v2, v3 or v4 map turns its objects with the lane', () => {
  const v2 = parseV2Difficulty({
    _version: '2.0.0',
    _events: [
      { _time: 5, _type: 14, _value: 5 },
      { _time: 5, _type: 14, _value: 1375 },
    ],
    _notes: [4, 6].map((time) => ({ _time: time, _lineIndex: 1, _lineLayer: 0, _type: 0, _cutDirection: 1 })),
  });
  expect(anglesOf(v2, { rotationMode: true })).toEqual([undefined, [0, 45, 0]]);
  expect(anglesOf(v2)).toEqual([undefined, [0, 30, 0]]);
  expect(anglesOf(v2, { rotationMode: true, leftHanded: true })).toEqual([undefined, [0, -45, 0]]);

  const v3 = parseV3Difficulty({
    version: '3.0.0',
    rotationEvents: [{ b: 5, e: 0, r: -15 }],
    colorNotes: [4, 6].map((b) => ({ b, x: 1, y: 0, c: 0, d: 1, a: 0 })),
  });
  expect(anglesOf(v3, { rotationMode: true })).toEqual([undefined, [0, -15, 0]]);

  // The own angle of an object counts before the events, also when it is 0
  const v4 = parseV4Difficulty({
    version: '4.0.0',
    colorNotesData: [{ x: 1, y: 0, c: 0, d: 1, a: 0 }],
    colorNotes: [{ b: 4, r: 30 }, { b: 6, r: 0 }, { b: 7 }],
    spawnRotationsData: [{ t: 0, r: 90 }],
    spawnRotations: [{ b: 5 }],
  });
  expect(anglesOf(v4, { rotationMode: true })).toEqual([[0, 30, 0], undefined, [0, 90, 0]]);
});

test('a note event gets the angle of its note, but a recorded rotation stays', () => {
  const difficulty = noteDifficulty();
  difficulty.rotationEvents = [{ jsonTime: 1, songBpmTime: 1, executionTime: 0, rotation: 90 }];
  const turned = { x: 0, y: expect.closeTo(Math.SQRT1_2), z: 0, w: expect.closeTo(Math.SQRT1_2) };
  const recorded = { x: 0, y: 0, z: 0, w: 1 };
  const [plain, kept, live] = [
    replayEvent(2, 2),
    replayEvent(3, 3, { worldRotation: recorded }),
    replayEvent(2, 2),
  ] as const;
  buildMapRenderData(difficulty, { ...noteOptions, replayNotes: [plain, kept] });
  expect(plain.worldRotation).toEqual(turned);
  expect(kept.worldRotation).toBe(recorded);

  applyReplayNoteEvents(buildMapRenderData(difficulty, noteOptions), [live]);
  expect(live.worldRotation).toEqual(turned);

  const normal = replayEvent(2, 2);
  buildMapRenderData(noteDifficulty(), { ...noteOptions, replayNotes: [normal] });
  expect(normal.worldRotation).toBeUndefined();
});
