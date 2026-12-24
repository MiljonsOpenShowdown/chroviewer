import { expect, test } from 'vite-plus/test';

import type { Replay } from '../../core/replay/types';
import type { FogUniforms } from '../bloomfog/pipeline';
import type { ReplayDirectionalLights } from './replay-headset';
import { ReplayView } from './replay-view';

const pose = (time: number, x: number) => {
  const transform = { position: { x, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
  return { time, head: transform, leftHand: transform, rightHand: transform };
};

test('the player pose of a past time comes from the frames under the player tracks, like the shown one', () => {
  const view = new ReplayView(null, {} as FogUniforms, {} as ReplayDirectionalLights, () => {});
  view.setReplay({ metadata: {}, poses: [pose(0, 0), pose(2, 2)] } as unknown as Replay);
  const root = { absolute: true, localPosition: [0, 50, 0] as const };
  const tracks = { root, head: {}, leftHand: {}, rightHand: {} };
  view.update(1, tracks);
  const shown = view.baseProvider('baseHeadPosition', 1);
  view.update(2, tracks);
  const past = view.baseProvider('baseHeadPosition', 1, tracks);
  expect(shown?.[0]).toBeCloseTo(1);
  expect(shown?.[1]).toBeCloseTo(51.6);
  expect(past).toEqual(shown);
  expect(view.baseProvider('baseHeadLocalPosition', 1, tracks)?.[1]).toBeCloseTo(1.6);
});

test('without a replay the resting head and hands are under the player tracks too', () => {
  const view = new ReplayView(null, {} as FogUniforms, {} as ReplayDirectionalLights, () => {});
  const tracks = { root: { absolute: true, localPosition: [0, 50, 0] as const }, head: {}, leftHand: {} };
  expect(view.baseProvider('baseHeadPosition', 1, tracks)?.[1]).toBeCloseTo(51.7);
  expect(view.baseProvider('baseLeftHandPosition', 1, tracks)?.[1]).toBeCloseTo(50);
  expect(view.baseProvider('baseHeadLocalPosition', 1, tracks)?.[1]).toBeCloseTo(1.7);
});
