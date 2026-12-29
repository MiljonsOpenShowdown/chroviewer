import { Matrix4, PerspectiveCamera, Texture, Vector4, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { expect, test } from 'vite-plus/test';

import { createVivifyMap } from '../../core/vivify-data';
import { activeVivifyBlits, VivifyBlits } from './vivify-blits';
import { VivifyCameras } from './vivify-cameras';
import { VivifyValues } from './vivify-uniforms';

test('a Blit shows from its start up to its end, one without a duration for a frame', () => {
  const blit = (time: number, duration: number) => ({ blit: { time, duration } });
  const [first, second, flash] = [blit(1, 2), blit(3, 1), blit(1, 0)];
  const at = (time: number) => activeVivifyBlits([flash, second, first], time);
  expect(at(0.9)).toEqual([]);
  expect(at(1)).toEqual([flash, first]);
  expect(at(2.9)).toEqual([first]);
  expect(at(3)).toEqual([second]);
  expect(at(4)).toEqual([]);
});

test('the quad of a Blit fills the target, and the camera keeps its own values', () => {
  const values = new VivifyValues();
  const camera = new PerspectiveCamera(60, 1.5, 0.1, 100);
  values.setFrame(camera, 0, 300, 200);
  const projection = values.matrix('unity_CameraProjection', true)?.slice();
  values.setBlit();
  const corner = (d3d: boolean) =>
    new Vector4(1, 0, 0.1, 1)
      .applyMatrix4(new Matrix4().fromArray(values.matrix('unity_MatrixMVP', d3d) ?? []))
      .toArray()
      .map((v) => v + 0);
  expect(corner(false)).toEqual([1, -1, 0, 1]);
  // y flipped, as every D3D projection here
  expect(corner(true)).toEqual([1, 1, 0.5, 1]);
  expect(values.matrix('unity_CameraProjection', true)).toEqual(projection);
});

test('a later Blit reads the exact frame saved by a material-free snapshot', () => {
  const map = createVivifyMap(
    JSON.stringify({
      customData: {
        customEvents: [
          { b: 0, t: 'CreateScreenTexture', d: { id: '_Shot', xRatio: 2, height: 40 } },
          { b: 1, t: 'Blit', d: { destination: '_Shot' } },
          { b: 2, t: 'Blit', d: { source: '_Shot', duration: 2 } },
          { b: 4, t: 'DestroyObject', d: { id: '_Shot' } },
        ],
      },
    }),
    [],
    { beatsPerMinute: 60 },
    [],
  );
  const blits = new VivifyBlits(map);
  const captured = new Texture();
  const live = new Texture();
  let target: WebGLRenderTarget | undefined;
  const renderer = {
    setRenderTarget: (value: WebGLRenderTarget) => {
      target = value;
    },
    setClearColor() {},
    clear() {},
  } as unknown as WebGLRenderer;
  const copies = new Map<Texture, Texture>();
  const copy = (_: WebGLRenderer, texture: Texture) => {
    if (target !== undefined) copies.set(target.texture, texture);
  };
  expect(blits.captureTimes(2, 300, 200, 1024)).toEqual([1]);
  blits.update(1, 300, 200, 1024, true);
  expect(blits.run('AfterMainEffect', renderer, captured, 300, 200, copy)).toBe(captured);
  expect(target?.width).toBe(150);
  expect(target?.height).toBe(40);
  const stored = blits.texture('_Shot');
  expect(stored).toBeDefined();
  expect(blits.captureTimes(2, 300, 200, 1024)).toEqual([]);
  expect(blits.captureTimes(2, 400, 200, 1024)).toEqual([1]);
  blits.update(2, 300, 200, 1024);
  const output = blits.run('AfterMainEffect', renderer, live, 300, 200, copy);
  expect(copies.get(output)).toBe(stored);
  expect(stored === undefined ? undefined : copies.get(stored)).toBe(captured);
  blits.update(4, 300, 200, 1024);
  expect(blits.texture('_Shot')).toBeUndefined();
  expect(blits.captureTimes(2, 300, 200, 1024)).toEqual([1]);
  blits.dispose();
});

test('a Blit routes a secondary camera by id and stops reading it after destruction', () => {
  const map = createVivifyMap(
    JSON.stringify({
      customData: {
        customEvents: [
          { b: 0, t: 'CreateCamera', d: { id: 'map-camera', texture: '_Map' } },
          { b: 0, t: 'CreateCamera', d: { id: 'room-camera', texture: '_Room' } },
          { b: 0, t: 'CreateScreenTexture', d: { id: '_Snapshot' } },
          { b: 0, t: 'Blit', d: { source: 'room-camera', duration: 4 } },
          { b: 2, t: 'Blit', d: { source: 'room-camera', destination: '_Snapshot' } },
          { b: 3, t: 'DestroyObject', d: { id: 'room-camera' } },
        ],
      },
    }),
    [],
    { beatsPerMinute: 60 },
    [],
  );
  const cameras = new VivifyCameras(map);
  const blits = new VivifyBlits(map);
  const live = new Texture();
  const copied: Texture[] = [];
  const renderer = { setRenderTarget() {}, setClearColor() {}, clear() {} } as unknown as WebGLRenderer;
  const copy = (_: WebGLRenderer, source: Texture) => copied.push(source);
  const render = (time: number, width: number) => {
    for (const frame of cameras.update(time, width, 100)) cameras.publish(frame);
    blits.setExternalTextures(cameras.textures, cameras.sources);
    blits.update(time, width, 100, 1024);
    return blits.run('AfterMainEffect', renderer, live, width, 100, copy);
  };

  expect(render(1, 200)).not.toBe(live);
  expect(copied).toEqual([cameras.textures.get('_Room')]);
  expect(copied[0]).not.toBe(cameras.textures.get('_Map'));
  expect(blits.texture('room-camera')).toBeUndefined();
  copied.length = 0;
  expect(render(3, 300)).toBe(live);
  expect(copied).toEqual([]);
  expect(cameras.sources.has('room-camera')).toBe(false);
  expect(blits.captureTimes(3, 300, 100, 1024)).toEqual([2]);
  expect(render(1, 300)).not.toBe(live);
  expect(copied).toEqual([cameras.textures.get('_Room')]);

  blits.dispose();
  cameras.dispose();
});
