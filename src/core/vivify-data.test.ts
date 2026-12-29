import { expect, test } from 'vite-plus/test';

import { sampleVivifyCamera, vivifyCullingAccepts } from './vivify-camera';
import { createVivifyMap, sampleVivifySetting } from './vivify-data';

const event = (b: number, t: string, d: object) => ({ b, t, d });
const vivifyMap = (customEvents: object[], customData: object = {}) =>
  createVivifyMap(JSON.stringify({ customData: { ...customData, customEvents } }), [], { beatsPerMinute: 60 }, []);

test('samples camera properties by song time, with explicit defaults and camera lifetimes', () => {
  const map = vivifyMap([
    event(1, 'CreateCamera', {
      id: 'notes',
      texture: '_Notes',
      depthTexture: '_NotesDepth',
      properties: {
        clearFlags: 'SolidColor',
        backgroundColor: [0.2, 0.3, 0.4],
        culling: { track: 'colored', whitelist: true },
      },
    }),
    event(2, 'SetCameraProperty', { id: 'notes', properties: { backgroundColor: null, mainEffect: false } }),
    event(2, 'SetCameraProperty', {
      properties: { culling: { track: ['colored', 'colored2'] }, depthTextureMode: ['Depth'] },
    }),
    event(3, 'SetCameraProperty', { properties: { culling: null } }),
    event(4, 'DestroyObject', { id: 'notes' }),
    event(5, 'CreateCamera', { id: 'notes', texture: '_OtherNotes' }),
  ]);
  const first = map.cameras[0];
  expect(first).toMatchObject({ time: 1, destroyed: 4, texture: '_Notes', depthTexture: '_NotesDepth' });
  expect(map.cameras[1]).toMatchObject({ time: 5, texture: '_OtherNotes' });
  expect(map.screenTextures).toEqual(['_Notes', '_NotesDepth', '_OtherNotes']);
  expect(sampleVivifyCamera(map.cameraWrites.get('notes'), 1, first?.properties)).toMatchObject({
    backgroundColor: [0.2, 0.3, 0.4, 1],
  });
  expect(sampleVivifyCamera(map.cameraWrites.get('notes'), 2, first?.properties)).toMatchObject({
    backgroundColor: null,
    mainEffect: false,
    culling: { tracks: ['colored'], whitelist: true },
  });
  const masked = sampleVivifyCamera(map.cameraWrites.get('_Main'), 2);
  expect(vivifyCullingAccepts(masked.culling, ['colored2'])).toBe(false);
  expect(vivifyCullingAccepts(masked.culling, ['untracked'])).toBe(true);
  expect(sampleVivifyCamera(map.cameraWrites.get('_Main'), 3).culling).toBeNull();
});

test('reads Blits, copy events, and named textures in drawing order', () => {
  const map = vivifyMap([
    event(1, 'Blit', { asset: 'A.mat', duration: 4 }),
    event(1, 'Blit', { asset: 'b.mat', duration: 4, pass: 2, priority: 3, order: 'BeforeMainEffect' }),
    event(2, 'Blit', { asset: 'c.mat', destination: ['_Main', '_Other'] }),
    event(2, 'Blit', { asset: 'd.mat', source: '_Other' }),
    event(2, 'Blit', { asset: 'dropped.mat', order: 'Never' }),
    event(2, 'Blit', { asset: 'dropped.mat', properties: [{ id: '_X', type: 'Float', value: 'noSuchPoints' }] }),
    event(2, 'Blit', { destination: '_Main' }),
    event(2, 'Blit', { destination: '_Other' }),
    event(2, 'Blit', { source: '_Missing' }),
    event(2, 'Blit', { order: 'BeforeOpaque' }),
    event(2, 'CreateScreenTexture', { id: '_Other', xRatio: 2, height: 50, colorFormat: 'R8', filterMode: 'Point' }),
    event(3, 'CreateScreenTexture', { id: '_Other' }),
    event(4, 'DestroyObject', { id: '_Other' }),
    event(5, 'CreateScreenTexture', { id: '_Other' }),
  ]);
  expect(map.blits).toMatchObject([
    {
      time: 1,
      duration: 4,
      asset: 'b.mat',
      pass: 2,
      priority: 3,
      order: 'BeforeMainEffect',
      source: '_Main',
      destinations: ['_Main'],
    },
    {
      time: 1,
      duration: 4,
      asset: 'a.mat',
      pass: -1,
      priority: 0,
      order: 'AfterMainEffect',
      source: '_Main',
      destinations: ['_Main'],
    },
    { time: 2, asset: 'c.mat', source: '_Main', destinations: ['_Main', '_Other'] },
    { time: 2, asset: 'd.mat', source: '_Other', destinations: ['_Main'] },
    { time: 2, asset: null, source: '_Main', destinations: ['_Other'] },
    { time: 2, asset: null, source: '_Missing', destinations: ['_Main'] },
  ]);
  expect(map.request.materials).toEqual(['a.mat', 'b.mat', 'c.mat', 'd.mat']);
  expect(map.unsupportedEvents).toEqual([
    'Blit order BeforeOpaque (1)',
    'Blits with unavailable screen textures (1)',
    'Blit source "_Missing" unavailable at 2 s (copy) (1)',
  ]);
  expect(map.namedTextures).toMatchObject([
    { id: '_Other', time: 2, destroyed: 4, height: 50, xRatio: 2, yRatio: 1, colorFormat: 'R8', filterMode: 'Point' },
    { id: '_Other', time: 5, xRatio: 1, yRatio: 1 },
  ]);
});

test('identifies unavailable Blit destinations and keeps camera output sources valid', () => {
  const map = vivifyMap([
    event(0, 'CreateCamera', { id: 'notes', texture: '_Notes' }),
    event(1, 'Blit', { asset: 'tv.mat', source: '_Notes', destination: ['_Main', '_TV'] }),
  ]);
  expect(map.unsupportedEvents).toEqual([
    'Blits with unavailable screen textures (1)',
    'Blit destination "_TV" unavailable at 1 s ("tv.mat") (1)',
  ]);
});

test('a Blit can read a camera by its id, separately from its global texture name', () => {
  const map = vivifyMap([
    event(0, 'CreateCamera', { id: 'room-camera', texture: '_Room' }),
    event(0, 'Blit', { asset: 'view-router.mat', source: 'room-camera', duration: 365 }),
    event(365, 'DestroyObject', { id: 'room-camera' }),
  ]);
  expect(map.blits[0]).toMatchObject({ source: 'room-camera', destinations: ['_Main'] });
  expect(map.screenTextures).toEqual(['_Room']);
  expect(map.unsupportedEvents).toEqual([]);
});

test('reads what the events write into materials', () => {
  const map = vivifyMap(
    [
      event(0, 'SetMaterialProperty', {
        asset: 'M.mat',
        properties: [
          { id: '_Color', type: 'Color', value: [1, 0, 0] },
          { id: '_Tex', type: 'Texture', value: 'T.png' },
        ],
      }),
      event(2, 'Blit', {
        asset: 'm.mat',
        duration: 2,
        easing: 'easeInQuad',
        properties: [
          { id: '_X', type: 'Float', value: 'rise' },
          { id: '_Color', type: 'Color', value: ['baseNote0Color'] },
        ],
      }),
    ],
    {
      pointDefinitions: {
        rise: [
          [0, 0],
          [8, 1],
        ],
      },
    },
  );
  const writes = map.materialWrites.get('m.mat');
  const x = (time: number) => sampleVivifySetting(writes?.get('_X')?.values, time)?.[0];
  expect([1, 2, 3, 4, 9].map(x)).toEqual([undefined, 0, 2, 8, 8]);
  expect(writes?.get('_Color')?.type).toBe('Color');
  expect(sampleVivifySetting(writes?.get('_Color')?.values, 1)).toEqual([1, 0, 0, 1]);
  const providers = { context: { baseProvider: () => [0, 1, 0, 1] }, songBpm: 60 };
  expect(sampleVivifySetting(writes?.get('_Color')?.values, 5, providers)).toEqual([0, 1, 0, 1]);
  expect(writes?.get('_Tex')?.textures).toEqual([{ time: 0, name: 't.png' }]);
  expect(map.unsupportedEvents).toEqual([]);
});

test('reads the prefabs on the BPM clock and names the request', () => {
  const difficulty = JSON.stringify({
    customData: {
      customEvents: [
        event(4, 'DestroyObject', { id: ['city'] }),
        event(0, 'InstantiatePrefab', { asset: 'Assets/A.prefab', id: 'city', position: [0, 1, 2] }),
        event(1, 'InstantiatePrefab', { asset: 'assets/a.prefab', id: 'city' }),
        event(4, 'InstantiatePrefab', { asset: 'assets/b.prefab', id: 'city', track: 'x' }),
        event(2, 'SetMaterialProperty', {
          asset: 'Assets/M.mat',
          properties: [
            { id: 'ON', type: 'Keyword', value: true },
            { id: '_Tex', type: 'Texture', value: 'Assets/T.png' },
          ],
        }),
        event(2, 'Blit', { asset: 'assets/post.mat' }),
        event(2, 'AssignObjectPrefab', {
          saber: { type: 'Both', asset: 'assets/saber.prefab', trailAsset: 'assets/trail.mat' },
        }),
      ],
    },
  });
  const map = createVivifyMap(
    difficulty,
    [
      { jsonTime: 0, songBpmTime: 0, bpm: 120 },
      { jsonTime: 2, songBpmTime: 2, bpm: 60 },
    ],
    { beatsPerMinute: 120, assetBundle: { windows: 5 } },
    [],
  );
  expect(map.prefabs).toMatchObject([
    { asset: 'assets/a.prefab', time: 0, destroyed: 3, position: [0, 1, 2], tracks: [] },
    { asset: 'assets/b.prefab', time: 3, tracks: ['x'] },
  ]);
  expect(map.request).toMatchObject({
    prefabs: ['assets/a.prefab', 'assets/b.prefab', 'assets/saber.prefab'],
    materials: ['assets/m.mat', 'assets/post.mat', 'assets/trail.mat'],
    keywords: [['assets/m.mat', 'ON']],
    textures: ['assets/t.png'],
    windows_crc: 5,
    android_crc: null,
    pixel_lights: true,
  });
});
