import { describe, expect, test } from 'vite-plus/test';
import * as z from 'zod/mini';

import {
  isAllowedLocalMapUrl,
  isAllowedParentOrigin,
  parseEmbedParentMessage,
  reloadPendingView,
} from './embed-map-protocol';
import { viewerSearchSchema } from './viewer-search';

const parentOrigin = 'http://localhost:3500';
const zipUrl = 'http://localhost:3501/api/viewer-packages/abc.zip';

describe('mapZip search parameters', () => {
  test('parses the Mapping tool embed URL and drops other map sources', () => {
    const search = z.parse(viewerSearchSchema, {
      embed: true,
      map: 'abc1',
      replayUrl: 'https://example.com/replay.bsor',
      mapZip: zipUrl,
      mapDifficulty: 'ExpertPlus',
      mapCharacteristic: 'Standard',
      songVolume: 0,
      parentOrigin,
    });
    expect(search).toMatchObject({
      embed: true,
      mapZip: zipUrl,
      mapDifficulty: 'ExpertPlus',
      mapCharacteristic: 'Standard',
      songVolume: 0,
      parentOrigin,
      map: undefined,
      replayUrl: undefined,
    });
  });

  test('drops malformed values', () => {
    const search = z.parse(viewerSearchSchema, {
      mapZip: 'file:///C:/map.zip',
      mapDifficulty: 'Expert+',
      mapCharacteristic: 'Standard/../x',
      parentOrigin: 'http://localhost:3500/path',
    });
    expect(search.mapZip).toBeUndefined();
    expect(search.mapDifficulty).toBeUndefined();
    expect(search.mapCharacteristic).toBeUndefined();
    expect(search.parentOrigin).toBeUndefined();
  });

  test('allows map zips only from the configured origins', () => {
    expect(isAllowedLocalMapUrl(zipUrl)).toBe(true);
    expect(isAllowedLocalMapUrl('http://127.0.0.1:3501/api/viewer-packages/abc.zip')).toBe(true);
    expect(isAllowedLocalMapUrl('http://localhost:3502/map.zip')).toBe(false);
    expect(isAllowedLocalMapUrl('https://evil.example/map.zip')).toBe(false);
    expect(isAllowedLocalMapUrl('not a url')).toBe(false);
    expect(isAllowedLocalMapUrl('https://maps.example/a.zip', ['https://maps.example'])).toBe(true);
  });

  test('allows only the configured parent origins', () => {
    expect(isAllowedParentOrigin(parentOrigin)).toBe(true);
    expect(isAllowedParentOrigin('http://127.0.0.1:3500')).toBe(false);
    expect(isAllowedParentOrigin('https://evil.example')).toBe(false);
  });
});

describe('embed parent messages', () => {
  test('accepts the control messages from the parent origin', () => {
    for (const data of [
      { type: 'chroviewer:play', time: 1.5 },
      { type: 'chroviewer:pause', time: 0 },
      { type: 'chroviewer:seek', time: 12 },
      { type: 'chroviewer:rate', rate: 0.25 },
      { type: 'chroviewer:reload', mapZip: zipUrl },
    ])
      expect(parseEmbedParentMessage({ origin: parentOrigin, data }, parentOrigin)).toEqual(data);
  });

  test('ignores messages from another origin', () => {
    expect(
      parseEmbedParentMessage(
        { origin: 'https://evil.example', data: { type: 'chroviewer:play', time: 1 } },
        parentOrigin,
      ),
    ).toBeNull();
  });

  test('ignores bad payloads', () => {
    for (const data of [
      null,
      'chroviewer:play',
      { type: 'chroviewer:play' },
      { type: 'chroviewer:play', time: -1 },
      { type: 'chroviewer:seek', time: Number.NaN },
      { type: 'chroviewer:seek', time: '3' },
      { type: 'chroviewer:rate', rate: 3 },
      { type: 'chroviewer:rate', rate: 0.1 },
      { type: 'chroviewer:reload' },
      { type: 'chroviewer:capture-loop', id: 1, width: 1, height: 1, fps: 1 },
    ])
      expect(parseEmbedParentMessage({ origin: parentOrigin, data }, parentOrigin)).toBeNull();
  });
});

describe('reload', () => {
  test('keeps time, play state, rate and the selected difficulty', () => {
    expect(
      reloadPendingView({
        time: 42.25,
        playing: true,
        rate: 0.5,
        difficulty: 'ExpertPlus',
        characteristic: 'Standard',
      }),
    ).toEqual({ time: 42.25, autoplay: true, speed: 0.5, difficultyRank: 9, characteristic: 'Standard' });
    expect(reloadPendingView({ time: 3, playing: false, rate: 1 })).toEqual({
      time: 3,
      autoplay: false,
      speed: 1,
      difficultyRank: undefined,
      characteristic: undefined,
    });
  });
});
