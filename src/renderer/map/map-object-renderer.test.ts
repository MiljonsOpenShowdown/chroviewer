import { Group, InstancedMesh, Matrix4, PerspectiveCamera, Texture, TextureLoader } from 'three';
import { afterEach, expect, test, vi } from 'vite-plus/test';

import { parseV4Difficulty } from '../../core/beatmap/parse-v4';
import { DEFAULT_COLORS } from '../../core/colors';
import { buildMapRenderData } from '../../core/placement/map-render-data';
import type { FogUniforms } from '../bloomfog/pipeline';
import type { ReplayView } from '../replay/replay-view';
import type { DrawVivifyObject } from '../vivify/vivify-objects';
import { MapObjectRenderer } from './map-object-renderer';

afterEach(() => vi.restoreAllMocks());

// 120 BPM and NJS 10: a half jump of 2 beats, 5 m per beat. The note is at beat 12
function noteMap(njsEvents: { b: number; i: number }[]) {
  vi.spyOn(TextureLoader.prototype, 'load').mockReturnValue(new Texture());
  const difficulty = parseV4Difficulty({
    version: '4.1.0',
    colorNotesData: [{ x: 1, y: 0, c: 0, d: 1, a: 0 }],
    colorNotes: [{ b: 12, i: 0 }],
    njsEventData: [
      { p: 0, e: -1, d: -5 },
      { p: 0, e: -1, d: 0 },
    ],
    njsEvents,
  });
  for (const item of [...difficulty.notes, ...difficulty.njsEvents]) item.songBpmTime = item.jsonTime;
  const data = buildMapRenderData(difficulty, { noteJumpSpeed: 10, noteStartBeatOffset: 0, songBpm: 120 });
  const root = new Group();
  const renderer = new MapObjectRenderer(root, {} as FogUniforms, { value: new Texture() }, new PerspectiveCamera());
  renderer.setMap(data, DEFAULT_COLORS);
  const view = { hasPoses: false, hasReplay: false, poseFrames: [], songSpeed: 1 } as unknown as ReplayView;
  /** Meters in front of the player, undefined while the note is not there. */
  const ahead = (beat: number, draw?: DrawVivifyObject) => {
    renderer.update(beat, view, undefined, draw);
    const mesh = root.children.find(
      (child): child is InstancedMesh => child instanceof InstancedMesh && child.count > 0,
    );
    if (mesh === undefined) return undefined;
    const matrix = new Matrix4();
    mesh.getMatrixAt(0, matrix);
    return -(matrix.elements[14] ?? 0);
  };
  return { data, ahead };
}

test('a note in flight follows the note jump speed of the song time', () => {
  const { ahead } = noteMap([
    { b: 8, i: 0 },
    { b: 10, i: 1 },
  ]);
  expect(ahead(7.9)).toBeUndefined();
  // Half the speed doubles the half jump, so the note is there at once
  expect(ahead(8)).toBeCloseTo(0.65 + 4 * 2.5, 5);
  expect(ahead(9)).toBeCloseTo(0.65 + 3 * 2.5, 5);
  expect(ahead(10)).toBeCloseTo(0.65 + 2 * 5, 5);
  expect(ahead(11.9)).toBeCloseTo(0.65 + 0.1 * 5, 5);
  expect(ahead(9)).toBeCloseTo(0.65 + 3 * 2.5, 5);
});

test('a map without note jump speed events keeps one jump for each note', () => {
  const { data, ahead } = noteMap([]);
  expect(data.notes[0]).toMatchObject({ enterBeat: 9, spawnBeat: 10, despawnBeat: 14, hjdBeats: 2, unitsPerBeat: 5 });
  expect(data.notes[0]).not.toHaveProperty('followsNjsUntil');
  expect(ahead(8.9)).toBeUndefined();
  expect(ahead(9.5)).toBeCloseTo(0.65 + 10 + 50, 5);
  expect(ahead(11)).toBeCloseTo(0.65 + 5, 5);
});

test('a later-loaded Vivify assignment receives the live note pose and can replace its renderers at the same beat', () => {
  const { ahead } = noteMap([]);
  const beat = 11;
  const vanillaDistance = ahead(beat);
  expect(vanillaDistance).toBeCloseTo(5.65, 5);
  const draw: DrawVivifyObject = vi.fn(({ matrix, slot, start }) => {
    expect(slot).toBe('note');
    expect(start).toBe(4.5);
    expect(matrix.elements[14]).toBeCloseTo(-5.65, 5);
    return true;
  });
  expect(ahead(beat, draw)).toBeUndefined();
  expect(draw).toHaveBeenCalledOnce();
  expect(ahead(beat)).toBe(vanillaDistance);
});
