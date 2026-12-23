import { expect, test } from 'vite-plus/test';

import { CameraMotion, ChevronTimeline, LaneMotion } from './spawn-rotation';

const objects = [
  { seconds: 10, duration: 0, rotation: 0 },
  { seconds: 20, duration: 0, rotation: 45 },
];

test('turns the lane and the HUD as a function of the song time alone', () => {
  const lines = objects.map(({ seconds, rotation }) => ({ seconds, spawnSeconds: seconds - 1, rotation }));
  const create = () => new LaneMotion(objects, lines, { ahead: 0.05, smooth: 2, hudSmooth: [4], speed: 1 });
  const played = create();
  const angles = [];
  for (let frame = 0; frame <= 30 * 90; frame++) {
    played.advance(frame / 90);
    angles.push([played.angle, played.hudAngle(0)]);
  }
  expect(angles[18 * 90]).toEqual([0, 0]);
  expect(angles[30 * 90]?.[0]).toBeCloseTo(45, 3);

  const sought = create();
  for (const frame of [2000, 1760, 1850]) {
    sought.advance(frame / 90);
    expect([sought.angle, sought.hudAngle(0)]).toEqual(angles[frame]);
  }
  // The HUD goes halfway to a line on the floor before the lane itself turns
  sought.advance(19.9);
  expect(sought.angle).toBe(0);
  expect(sought.hudAngle(0)).toBeGreaterThan(20);
});

test('turns the camera before the note comes, the same after a seek', () => {
  const camera = new CameraMotion(objects, 1);
  const played = Array.from({ length: 23 * 10 }, (_, step) => camera.angleAt(step / 10));
  expect(played[184]).toBe(0);
  expect(played[190]).toBeGreaterThan(1);
  expect(played[195]).toBeCloseTo(22.5);
  expect(played[200]).toBeCloseTo(45 * 0.909, 1);
  expect(played[205]).toBeCloseTo(45);
  expect(camera.angleAt(19)).toBe(played[190]);
  // The times are game seconds
  expect(new CameraMotion(objects, 2).angleAt(19)).toBeCloseTo(22.5);
  const left = { seconds: 20, rotation: -15 };
  expect(new CameraMotion([...objects, left], 1).angleAt(21)).toBeCloseTo(15);
});

test('lights the chevrons of the directions that objects come from', () => {
  const linear = {
    keys: [
      { time: 0, value: 0, inSlope: 1, outSlope: 1 },
      { time: 1, value: 1, inSlope: 1, outSlope: 1 },
    ],
  };
  const chevrons = new ChevronTimeline(
    objects,
    {
      fadeInTime: 1,
      fadeOutTime: 0.3,
      jumpStartOffsetTime: 0,
      cutOffsetTime: -0.15,
      fadeInCurve: linear,
      fadeOutCurve: linear,
    },
    { frames: Float32Array.from({ length: 3000 }, (_, frame) => frame / 100), speed: 1 },
    () => 1,
  );
  expect(chevrons.directions).toEqual([0, 45]);
  const amounts = new Float32Array(2);
  const at = (seconds: number) => {
    chevrons.sample(seconds, amounts);
    return [...amounts];
  };
  expect(at(8)).toEqual([0, 0]);
  expect(at(8.6)).toEqual([1, 0]);
  expect(at(18.6).every((amount) => amount > 0)).toBe(true);
  expect(at(19.5)).toEqual([0, 1]);
});
