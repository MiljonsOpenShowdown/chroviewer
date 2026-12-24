import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vite-plus/test';

import type { VivifyNode, VivifyPack } from './pack';
import { placeVivifyCamera, VivifyPrefabCameras, type VivifyCameraInstance } from './vivify-prefab-cameras';
import { NO_PICTURE, type VivifyRenderTexture } from './vivify-textures';

const camera = (target: number | null, depth = 0, clear = 2) => ({
  enabled: true,
  target,
  clear,
  background: [0, 0, 0, 0],
  culling_mask: -1,
  depth,
  rect: [0, 0, 1, 1],
  rendering_path: -1,
});

const instance = (start: number, end: number, ...cameras: object[]): VivifyCameraInstance => ({
  animation: {
    nodes: cameras.map((entry) => ({ parent: null, animator: null, camera: entry }) as unknown as VivifyNode),
    active: new Uint8Array(cameras.length).fill(1),
    camera: (_, own) => own,
  },
  worlds: cameras.map(() => new Matrix4()),
  span: [start, end],
  sample: (time) => time >= start && time < end,
});

const texture = (index: number) => ({ index, content: NO_PICTURE, used: 0 }) as unknown as VivifyRenderTexture;

const pack = { controllers: [], clips: [] } as unknown as VivifyPack;

describe('VivifyPrefabCameras', () => {
  it('draws the last frame of a stopped camera once, and a live one each frame', () => {
    const [stopped, live, future] = [texture(0), texture(1), texture(2)];
    const cameras = new VivifyPrefabCameras(
      pack,
      [instance(1, 3, camera(0)), instance(0, Infinity, camera(1)), instance(50, 60, camera(2))],
      (_, mask) => new Set(mask === undefined ? [stopped, live, future] : []),
    );
    const draw = (time: number) => {
      const plan = cameras.plan(time);
      for (const picture of plan) cameras.drawn(picture);
      return plan.map((picture) => [picture.texture.index, picture.time]);
    };
    const last: unknown = expect.closeTo(3 - 1 / 120, 9);
    expect(draw(10)).toEqual([
      [0, last],
      [1, 10],
    ]);
    expect(draw(10)).toEqual([[1, 10]]);
    // back to when the first one still ran, then to before it started
    expect(draw(2)).toEqual([
      [0, 2],
      [1, 2],
    ]);
    expect(draw(0.5)).toEqual([
      [0, NO_PICTURE],
      [1, 0.5],
    ]);
  });

  it('draws what a camera sees first, at its own time, and then again for the main camera', () => {
    const [outer, inner] = [texture(0), texture(1)];
    const cameras = new VivifyPrefabCameras(
      pack,
      [instance(0, 5, camera(0)), instance(0, Infinity, camera(1))],
      (_, mask) => new Set(mask === undefined ? [outer, inner] : [inner]),
    );
    const last: unknown = expect.closeTo(5 - 1 / 120, 9);
    expect(cameras.plan(8).map((picture) => [picture.texture.index, picture.time])).toEqual([
      [1, last],
      [0, last],
      [1, 8],
    ]);
  });

  it('shows cameras without a texture over the main one, from the last that clears', () => {
    const cameras = new VivifyPrefabCameras(
      pack,
      [instance(0, 9, camera(null, 2, 3), camera(null, 1), camera(null, 0), camera(null, -2))],
      () => new Set(),
    );
    expect(cameras.headset(1).map(({ camera: { depth } }) => depth)).toEqual([1, 2]);
  });
});

it("places a camera as Unity does: along the node's z, y up, without its scale", () => {
  // 90 degrees about y: Unity's forward (0, 0, 1) becomes (1, 0, 0), its right (1, 0, 0) becomes (0, 0, -1)
  const world = new Matrix4().compose(
    new Vector3(1, 2, 3),
    new Quaternion(0, Math.SQRT1_2, 0, Math.SQRT1_2),
    new Vector3(4, 4, 4),
  );
  const view = new PerspectiveCamera();
  const settings = { orthographic: false, ortho_size: 5, fov: 90, near: 1, far: 100 };
  const project = (x: number, y: number, z: number) =>
    new Vector3(x, y, -z).applyMatrix4(view.matrixWorldInverse).applyMatrix4(view.projectionMatrix);
  placeVivifyCamera(view, world, settings, 2);
  // 10 ahead, 10 up and 20 to the right is the corner at 90 degrees and aspect 2
  const corner = project(11, 12, -17);
  expect(corner.x).toBeCloseTo(1);
  expect(corner.y).toBeCloseTo(1);
  placeVivifyCamera(view, world, { ...settings, orthographic: true }, 2);
  const flat = project(11, 7, -7);
  expect(flat.x).toBeCloseTo(1);
  expect(flat.y).toBeCloseTo(1);
});
