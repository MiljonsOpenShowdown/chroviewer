import { Object3D } from 'three';
import { expect, test } from 'vite-plus/test';

import type { BasicEvent } from '../../core/beatmap/types';
import type { EnvironmentRingGroup } from '../environment/environment-runtime';
import { GameRings } from './game-rings';
import { readGamePack } from './pack-format';
import { SongSpectrum } from './song-spectrum';

function packBuffer(sections: Record<string, Uint8Array>) {
  const entries = Object.entries(sections);
  const tableEnd = 16 + entries.length * 24;
  const size = entries.reduce((sum, [, data]) => sum + data.length, tableEnd);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  const text = new TextEncoder();
  bytes.set(text.encode('BSENV'));
  view.setUint32(8, 2, true);
  view.setUint32(12, entries.length, true);
  let offset = tableEnd;
  for (const [index, [name, data]] of entries.entries()) {
    bytes.set(text.encode(name), 16 + index * 24);
    view.setBigUint64(24 + index * 24, BigInt(offset), true);
    view.setBigUint64(32 + index * 24, BigInt(data.length), true);
    bytes.set(data, offset);
    offset += data.length;
  }
  return bytes.buffer;
}

test('reads the sections of a pack and refuses one that is cut off', () => {
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const buffer = packBuffer({
    NODE: json([{ name: 'root' }]),
    MESH: json([]),
    MATL: json([]),
    TEXR: json([]),
    XTRA: json({}),
    'VTX ': new Uint8Array([0, 0, 128, 63]),
    'IDX ': new Uint8Array([2, 0, 1, 0]),
    TEXD: new Uint8Array([7]),
  });
  const pack = readGamePack(buffer);
  expect(pack.nodes[0]?.name).toBe('root');
  expect(pack.vertices.getFloat32(0, true)).toBe(1);
  expect([...pack.indices]).toEqual([2, 1]);
  expect([...pack.texels]).toEqual([7]);
  expect(() => readGamePack(buffer.slice(0, -1))).toThrow('cut off');
});

test('puts a tone in its own band, the same after a seek', () => {
  const rate = 44_100;
  const samples = Float32Array.from({ length: rate * 2 }, (_, index) => Math.sin((2 * Math.PI * 8 * index) / 128));
  const spectrum = new SongSpectrum(samples, rate);
  const bands = new Float32Array(64);
  spectrum.read(1, bands);
  expect(bands[8]).toBeCloseTo(Math.log(1 + (0.35875 / 2) * 2.5) * 9, 2);
  expect(bands[30]).toBeLessThan(0.01);
  const first = [...bands];
  spectrum.read(1.9, bands);
  spectrum.read(1, bands);
  expect([...bands]).toEqual(first);
  // The song as a browser gives it on a 48 kHz device
  const resampled = Float32Array.from({ length: 48_000 * 2 }, (_, index) =>
    Math.sin((2 * Math.PI * 8 * rate * index) / (128 * 48_000)),
  );
  new SongSpectrum(resampled, 48_000).read(1, bands);
  for (const [band, value] of first.entries()) expect(bands[band]).toBeCloseTo(value, 2);
});

test('ring events within one tick count once for the next turn in the game look', () => {
  const event = (songBpmTime: number): BasicEvent => ({
    songBpmTime,
    jsonTime: songBpmTime,
    type: 8,
    value: 0,
    floatValue: 1,
    customData: undefined,
  });
  const group: EnvironmentRingGroup = {
    rings: [{ target: new Object3D(), positionOffset: [0, 0, 0], initialPosition: 0 }],
    rotationEventType: 8,
    rotationConfig: {
      name: 'rings',
      ringCount: 1,
      startupRotationAngle: 45,
      startupRotationStep: 0,
      startupPropagationSpeed: 1,
      startupFlexySpeed: 10,
      rotationStep: 90,
      counterSpin: false,
      rotation: 90,
      step: 0,
      stepType: 0,
      propagationSpeed: 1,
      flexySpeed: 10,
    },
    initialRotations: [0],
    seed: 0,
    randomId: 1,
  };
  const quarterTurns = (events: BasicEvent[]) => {
    const rings = new GameRings(group, [0], {
      forType: () => events,
      seconds: ({ songBpmTime }) => songBpmTime,
      speed: 1,
      chroma: false,
    });
    rings.advance(20);
    const settled = rings.rotation(0);
    rings.advance(2);
    rings.advance(20);
    expect(rings.rotation(0)).toBe(settled);
    return Math.round(Math.abs(settled - 45) / 90);
  };
  expect(quarterTurns([event(1), event(1)])).toBe(1);
  expect(quarterTurns([event(1), event(1), event(3)]) % 2).toBe(0);
});
