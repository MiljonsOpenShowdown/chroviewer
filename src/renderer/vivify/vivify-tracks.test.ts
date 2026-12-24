import { Matrix4, Quaternion, Vector3 } from 'three';
import { expect, test } from 'vite-plus/test';

import { HeckBaseProviderRuntime } from '../../core/animation/base-provider';
import { parseDifficulty } from '../../core/beatmap/parse';
import { vivifyTrackRoot } from './vivify-tracks';

const event = (b: number, t: string, d: object) => ({ b, t, d });

function sample(events: ReturnType<typeof event>[], spawn = 0, tracks = ['child']) {
  const { noodle } = parseDifficulty(JSON.stringify({ version: '3.3.0', customData: { customEvents: events } }), 60);
  const rest = { position: new Vector3(3, 0, 0), rotation: new Quaternion(), scale: new Vector3(1, 1, 1) };
  return (beat: number) => {
    const root = vivifyTrackRoot(noodle, tracks, beat, spawn, rest);
    return (root.parent === undefined ? root.position : root.position.clone().applyMatrix4(root.parent)).x;
  };
}

test('a world-space animation holds the last local pose while the parent keeps moving', () => {
  const at = sample([
    event(0, 'AssignTrackParent', { parentTrack: 'parent', childrenTracks: ['child'] }),
    event(0, 'AnimateTrack', {
      track: 'parent',
      duration: 10,
      localPosition: [
        [0, 0, 0, 0],
        [10, 0, 0, 1],
      ],
    }),
    event(0, 'AnimateTrack', {
      track: 'child',
      duration: 8,
      position: [
        [2, 0, 0, 0],
        [6, 0, 0, 0.5],
        [6, 0, 0, 1],
      ],
    }),
  ]);
  expect(at(7)).toBeCloseTo(9);
  expect(at(3)).toBeCloseTo(5);
  expect(at(10)).toBeCloseTo(12);
  expect(at(7)).toBeCloseTo(9);
});

test('a world-position-stays adoption uses the parent pose at hand-over', () => {
  const events = [
    event(0, 'AnimateTrack', {
      track: 'parent',
      duration: 10,
      localPosition: [
        [0, 0, 0, 0],
        [10, 0, 0, 1],
      ],
    }),
    event(4, 'AssignTrackParent', { parentTrack: 'parent', childrenTracks: ['child'], worldPositionStays: true }),
  ];
  const present = sample(events);
  const spawnedLater = sample(events, 5);
  expect(present(3)).toBe(3);
  expect(present(6)).toBeCloseTo(9);
  expect(spawnedLater(5)).toBeCloseTo(3);
  expect(spawnedLater(6)).toBeCloseTo(4);
});

test('an elastic animation stops at its first arrival, and a color change on the track reapplies the world pose', () => {
  const at = sample([
    event(0, 'AssignTrackParent', { parentTrack: 'parent', childrenTracks: ['child'] }),
    event(0, 'AnimateTrack', {
      track: 'parent',
      duration: 10,
      localPosition: [
        [0, 0, 0, 0],
        [10, 0, 0, 1],
      ],
    }),
    event(0, 'AnimateTrack', {
      track: 'child',
      duration: 10,
      easing: 'easeOutElastic',
      position: [
        [0, 0, 0, 0],
        [10, 0, 0, 1],
      ],
    }),
    event(5, 'AnimateTrack', { track: 'child', color: [1, 0, 0, 1] }),
  ]);
  expect(at(3)).toBeCloseTo(10 + 3 - 10 / 13);
  expect(at(5)).toBeCloseTo(10);
  expect(at(7)).toBeCloseTo(12);
});

test('a bounce can enter a held value from the descending side', () => {
  const at = sample([
    event(0, 'AssignTrackParent', { parentTrack: 'parent', childrenTracks: ['child'] }),
    event(0, 'AnimateTrack', {
      track: 'parent',
      duration: 10,
      localPosition: [
        [0, 0, 0, 0],
        [10, 0, 0, 1],
      ],
    }),
    event(0, 'AnimateTrack', {
      track: 'child',
      duration: 10,
      easing: 'easeInBounce',
      position: [
        [2, 0, 0, 0.2],
        [4, 0, 0, 1],
      ],
    }),
  ]);
  const crossing = 1 - 6 / 11 + Math.sqrt(0.1 / (363 / 40));
  expect(at(6)).toBeCloseTo(2 + 6 - crossing * 10);
});

test('base providers in prefab and parent tracks are read at the sampled beat', () => {
  const head = [['baseHeadPosition.xy', 500, 0]];
  const { noodle } = parseDifficulty(
    JSON.stringify({
      version: '3.3.0',
      customData: {
        customEvents: [
          event(0, 'AssignTrackParent', { parentTrack: 'planet', childrenTracks: ['sun'] }),
          event(0, 'AnimateTrack', { track: 'planet', duration: 10, position: head }),
        ],
      },
    }),
    60,
  );
  const providers = new HeckBaseProviderRuntime(
    (_, beat) => [beat, 1.7, 0],
    () => 0,
  );
  const rest = { position: new Vector3(3, 0, 0), rotation: new Quaternion(), scale: new Vector3(1, 1, 1) };
  for (const beat of [8, 4]) {
    const planet = vivifyTrackRoot(noodle, ['planet'], beat, 0, rest, providers);
    expect(planet.position.toArray()).toEqual([beat, 1.7, 500]);
    const sun = vivifyTrackRoot(noodle, ['sun'], beat, 0, rest, providers);
    expect(
      sun.position
        .clone()
        .applyMatrix4(sun.parent ?? new Matrix4())
        .toArray(),
    ).toEqual([beat + 3, 1.7, 500]);
  }
});
