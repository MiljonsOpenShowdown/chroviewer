import { expect, test } from 'vite-plus/test';
import * as z from 'zod/mini';

import { DEFAULT_VIEWER_SETTINGS, viewerSettingsPatchSchema } from '../../core/viewer-settings';
import { parseUrlSearch } from '../../router';
import { OVERLAY_SETTINGS } from '../overlay/overlay-defaults';
import { dynamicSettingsPatch, initialViewerSettings } from './viewer-embed-settings';
import {
  hasConfiguredShowcase,
  hasExternallyConfiguredSettings,
  renderPerformanceForSearch,
  updateRenderPerformance,
  viewerSearchSchema,
} from './viewer-search';

test('standalone showcase map previews do not claim configured showcase loading', () => {
  expect(hasConfiguredShowcase({ showcase: true, showcaseConfig: undefined })).toBe(false);
});

test('configured showcases retain ownership of map loading', () => {
  expect(hasConfiguredShowcase({ showcase: true, showcaseConfig: '{"maps":[]}' })).toBe(true);
  expect(hasConfiguredShowcase({ showcase: false, showcaseConfig: '{"maps":[]}' })).toBe(false);
});

test('recognizes query-driven viewer settings as external configuration', () => {
  expect(hasExternallyConfiguredSettings(z.parse(viewerSearchSchema, {}))).toBe(false);
  expect(hasExternallyConfiguredSettings(z.parse(viewerSearchSchema, { renderScale: 0.75 }))).toBe(true);
  expect(hasExternallyConfiguredSettings(z.parse(viewerSearchSchema, { settings: { replayCameraFov: 90 } }))).toBe(
    true,
  );
});

test('world smoke is on and world particles are off until a page asks for something else', () => {
  const settings = (url: string) => {
    const { worldSmoke, worldParticles } = initialViewerSettings(
      z.parse(viewerSearchSchema, parseUrlSearch(url)),
      DEFAULT_VIEWER_SETTINGS,
    );
    return { worldSmoke, worldParticles };
  };
  expect(settings('')).toEqual({ worldSmoke: true, worldParticles: false });
  expect(settings('?qualityPreset=broadcast')).toEqual({ worldSmoke: true, worldParticles: false });
  expect(settings('?worldsmoke=false&worldParticles=true')).toEqual({ worldSmoke: false, worldParticles: true });
  expect(OVERLAY_SETTINGS).toMatchObject({ worldSmoke: true, worldParticles: false });
  expect(viewerSettingsPatchSchema.parse(dynamicSettingsPatch({ worldSmoke: false }))).toEqual({ worldSmoke: false });
});

test('the note spawn light is on everywhere but on /overlay, and the URL wins', () => {
  const setting = (values: Record<string, unknown>) =>
    initialViewerSettings(z.parse(viewerSearchSchema, values), DEFAULT_VIEWER_SETTINGS).noteSpawnLight;
  const url = (value: string) => parseUrlSearch(value);
  expect(setting({})).toBe(true);
  expect(setting(url('?qualityPreset=broadcast'))).toBe(true);
  expect(setting(url('?notespawnlight=false'))).toBe(false);
  expect(setting(OVERLAY_SETTINGS)).toBe(false);
  expect(setting({ ...OVERLAY_SETTINGS, ...url('?qualityPreset=broadcast') })).toBe(false);
  expect(setting({ ...OVERLAY_SETTINGS, ...url('?noteSpawnLight=true') })).toBe(true);
  expect(dynamicSettingsPatch({ qualityPreset: 'broadcast' })).not.toHaveProperty('noteSpawnLight');
  expect(dynamicSettingsPatch({ qualityPreset: '' })).not.toHaveProperty('noteSpawnLight');
});

test('the lane camera is on everywhere, and the URL turns it off', () => {
  const setting = (values: Record<string, unknown>) =>
    initialViewerSettings(z.parse(viewerSearchSchema, values), DEFAULT_VIEWER_SETTINGS).laneCamera;
  expect(setting({})).toBe(true);
  expect(setting({ ...OVERLAY_SETTINGS, ...parseUrlSearch('?qualityPreset=broadcast') })).toBe(true);
  expect(setting({ ...OVERLAY_SETTINGS, ...parseUrlSearch('?lanecamera=false') })).toBe(false);
});

test('look=game selects the game look and its mirror size', () => {
  expect(z.parse(viewerSearchSchema, { look: 'other' }).look).toBeUndefined();
  const search = z.parse(viewerSearchSchema, { look: 'Game', mirrorQuality: 'high' });
  expect(renderPerformanceForSearch(search).mirrorResolution).toBe(1024);
  expect(renderPerformanceForSearch({ ...search, look: undefined }).mirrorResolution).toBe(2048);
  // A live change of the quality
  const live = { graphicsQuality: 'medium' };
  expect(updateRenderPerformance(renderPerformanceForSearch(search), live, 'game').mirrorResolution).toBe(512);
  expect(updateRenderPerformance(renderPerformanceForSearch(search), live).mirrorResolution).toBe(1024);
});
