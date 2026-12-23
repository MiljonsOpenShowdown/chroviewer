import { afterEach, expect, test, vi } from 'vite-plus/test';

import { acquireSongSamples } from './song-samples';

afterEach(() => {
  vi.unstubAllGlobals();
});

test('muted tiles of one song share a decode, which goes with the last of them', async () => {
  const decodeAudioData = vi.fn(() =>
    Promise.resolve({ sampleRate: 44_100, getChannelData: () => new Float32Array([0.5]) }),
  );
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = decodeAudioData;
    },
  );
  const song = () => new Uint8Array([1, 2, 3]).buffer;
  const first = acquireSongSamples(song());
  const second = acquireSongSamples(song());
  await vi.waitFor(() => {
    expect(first.audio()?.samples[0]).toBe(0.5);
  });
  expect(second.audio()).toBe(first.audio());
  first.release();
  expect(second.audio()).not.toBeNull();
  second.release();
  expect(second.audio()).toBeNull();
  acquireSongSamples(song()).release();
  expect(decodeAudioData).toHaveBeenCalledTimes(2);
});
