import { expect, test } from 'vite-plus/test';

import type { InfoDifficulty } from '../../core/beatmap/info';
import { createDifficulty } from '../../core/beatmap/types';
import { buildMapRenderData } from '../../core/placement/map-render-data';
import type { Replay } from '../../core/replay/types';
import { replayMapRenderOptions } from './replay-map-render-options';

const difficulty: InfoDifficulty = {
  characteristic: 'Standard',
  difficulty: 'ExpertPlus',
  beatmapFilename: 'ExpertPlus.dat',
  lightshowFilename: '',
  bookmarkFilename: '',
  environmentNameIndex: 0,
  colorSchemeIndex: 0,
  noteJumpSpeed: 18,
  noteStartBeatOffset: -0.9,
  mappers: [],
  lighters: [],
  customLabel: '',
  usesChromaOrNoodle: false,
  environmentRemoval: [],
};

function replay(jumpDistance?: number, hasPlaySettings = true): Replay {
  return {
    metadata: {
      version: '3.1.0',
      levelId: 'custom_level_4489230EAB7DDFE941EEE49A327AF9EF2A5EC71C',
      difficulty: 9,
      characteristic: 'Standard',
      environment: 'KaleidoscopeEnvironment',
      modifiers: [],
      noteSpawnOffset: -0.9,
      leftHanded: true,
      initialHeight: 1.87,
      roomRotation: 0,
      roomCenter: { x: 0, y: 0, z: 0 },
      failTime: 0,
      hasPlaySettings,
      jumpDistance,
    },
    poses: [],
    heights: [],
    notes: [],
    scores: [],
    combos: [],
    multipliers: [],
    energies: [],
    pauses: [],
    walls: [],
  };
}

test.each([undefined, -10, 0, 4.5, 5, NaN, Infinity, -Infinity])(
  'uses the difficulty jump settings for unusable recorded JD %s',
  (jd) => {
    const source = replay(jd);
    const options = replayMapRenderOptions(difficulty, undefined, 120, source);
    expect(options.recordedJumpDistance).toBeUndefined();
    expect(source.metadata.jumpDistance).toBe(jd);
    const data = buildMapRenderData(createDifficulty('3.0.0'), options);
    const state = data.movementStateAt?.(0);
    expect(state?.noteJumpSpeed).toBe(18);
    expect(state?.jumpDistance).toBeCloseTo(19.8);
    expect(state?.halfJumpDuration).toBeCloseTo(0.55);
  },
);

test('preserves a usable recorded jump distance', () => {
  const options = replayMapRenderOptions(difficulty, undefined, 120, replay(24));
  const data = buildMapRenderData(createDifficulty('3.0.0'), options);
  expect(data.movementStateAt?.(0).jumpDistance).toBeCloseTo(24);
});

test('map previews and replays without play settings share the difficulty default', () => {
  for (const source of [null, replay(24, false)]) {
    const options = replayMapRenderOptions(difficulty, undefined, 120, source);
    expect(options.recordedJumpDistance).toBeUndefined();
    const data = buildMapRenderData(createDifficulty('3.0.0'), options);
    expect(data.movementStateAt?.(0).jumpDistance).toBeCloseTo(19.8);
  }
});

test.each([
  [17.9, 19.69],
  [18, 19.8],
  [18.1, 4.525],
])('uses the map half-jump boundary at NJS %s', (njs, expectedDistance) => {
  const options = replayMapRenderOptions({ ...difficulty, noteJumpSpeed: njs }, undefined, 120, replay(4.5));
  const data = buildMapRenderData(createDifficulty('3.0.0'), options);
  // Falling back does not impose a minimum JD on the map's own settings.
  expect(data.movementStateAt?.(0).jumpDistance).toBeCloseTo(expectedDistance);
});

test('fallback retains the difficulty NJS events', () => {
  const map = createDifficulty('3.0.0');
  map.njsEvents = [{ jsonTime: 4, songBpmTime: 4, usePrevious: 0, easing: -1, relativeNjs: -9 }];
  const options = replayMapRenderOptions(difficulty, undefined, 120, replay(4.5));
  const data = buildMapRenderData(map, options);
  expect(data.movementStateAt?.(0).noteJumpSpeed).toBe(18);
  expect(data.movementStateAt?.(5).noteJumpSpeed).toBe(9);
  expect(data.movementStateAt?.(5).halfJumpDuration).toBeCloseTo(1.1);
});
