import { Color, ShaderMaterial, Vector4 } from 'three';
import { afterEach, expect, test, vi } from 'vite-plus/test';

import type { BasicEvent } from '../../core/beatmap/types';
import { VideoScreen } from './video-screen';

afterEach(() => vi.unstubAllGlobals());

const pickClip: BasicEvent = {
  songBpmTime: 1,
  jsonTime: 1,
  type: 40,
  value: 0,
  floatValue: 1,
  customData: undefined,
};

test('the video screen shows the cover until a map picks a clip, and stays empty with a broken cover', async () => {
  const close = vi.fn();
  const createImageBitmap = vi.fn(() => Promise.resolve({ width: 4, height: 4, close }));
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const params = Array.from({ length: 32 }, () => new Vector4());
  const material = new ShaderMaterial({
    uniforms: {
      _Params: { value: params },
      _Color: { value: new Color(0, 0, 0) },
      _ColorAlpha: { value: 0 },
    },
  });
  const flags = () => [
    params[6]?.y,
    params[6]?.w,
    material.uniforms._MainTex !== undefined,
    'CP_MAIN_TEXTURE' in material.defines,
  ];
  const empty = [0, 0, false, false];
  const screen = new VideoScreen(
    material,
    { params: { _AlphaMultiplier: 2 } },
    { node: 'Video', eventType: 40, lightId: 1 },
  );
  const cover = () => ({ data: new ArrayBuffer(1), type: 'image/png' });

  const first = cover();
  screen.setMap(first, []);
  await vi.waitFor(() => expect(flags()).toEqual([2, 1, true, true]));
  screen.setMap(first, []);
  expect(createImageBitmap).toHaveBeenCalledTimes(1);

  screen.setMap(first, [pickClip]);
  expect(flags()).toEqual(empty);
  expect(close).toHaveBeenCalledTimes(1);

  // The map changes before its cover is decoded
  screen.setMap(cover(), []);
  screen.dispose();
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  expect(flags()).toEqual(empty);

  createImageBitmap.mockRejectedValueOnce(new Error('broken'));
  screen.setMap(cover(), []);
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalledTimes(1));
  expect(flags()).toEqual(empty);
});
