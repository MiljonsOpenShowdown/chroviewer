import * as z from 'zod/mini';

import { MAX_PLAYBACK_RATE, MIN_PLAYBACK_RATE } from '../../core/clock/transport';
import { hsvPresetIds } from '../../core/replay/hsv-presets';
import type { SharedViewerSettings } from '../../core/share-link';
import { viewerSettingsPatchSchema } from '../../core/viewer-settings';
import { gameMirrorSize, type RendererLook } from '../../renderer/look';
import type { MirrorQuality } from '../../renderer/quality';
import {
  BROADCAST_RENDER_PERFORMANCE,
  DEFAULT_RENDER_PERFORMANCE,
  mirrorResolutionForQuality,
  type RenderPerformanceOptions,
} from '../../renderer/render-performance';

export type ViewerShareSource =
  | { type: 'map'; mapKey: string; difficultyIndex?: number }
  | { type: 'replay'; replayUrl: string }
  | { type: 'score'; scoreId: string }
  | { type: 'score-bl'; scoreId: string }
  | {
      type: 'live';
      playerId: string;
      liveSource?: 'scoresaber' | 'ta' | 'cocu';
      tournamentId?: string;
      roomId?: string;
      matchId?: string;
    };

const searchIdentifierSchema = z.union([z.string(), z.pipe(z.int(), z.transform(String))]);
const mapKeySchema = z.pipe(
  searchIdentifierSchema.check(z.regex(/^[0-9a-f]+$/i)),
  z.transform((value) => value.toLowerCase()),
);
const scoreIdSchema = searchIdentifierSchema.check(z.regex(/^\d+$/));
export const loopbackHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);
const remoteSourceUrlSchema = z.pipe(
  z.string().check(z.maxLength(4096)),
  z.url({ protocol: /^https?$/ }).check(
    z.refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === 'https:' || loopbackHostnames.has(url.hostname);
    }),
  ),
);
// Base URL of a TA-style live server ('<base>/live/u/<playerId>'): wss, or ws on loopback.
const liveSocketUrlSchema = z.pipe(
  z.string().check(z.maxLength(4096)),
  z.url({ protocol: /^wss?$/ }).check(
    z.refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === 'wss:' || loopbackHostnames.has(url.hostname);
    }),
  ),
);
const mapSourceSchema = z.union([mapKeySchema, remoteSourceUrlSchema]);
const mapZipSchema = z.pipe(z.string().check(z.maxLength(4096)), z.url({ protocol: /^https?$/ }));
const originSchema = z.string().check(
  z.maxLength(256),
  z.refine((value) => URL.canParse(value) && new URL(value).origin === value),
);
const mapDifficultySchema = z.enum(['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus']);
const characteristicSchema = z.string().check(z.regex(/^[A-Za-z0-9]{1,24}$/));
const nonnegativeNumberSchema = z.number().check(z.nonnegative());
const unitNumberSchema = z.number().check(z.minimum(0), z.maximum(1));
const renderScaleSchema = z.number().check(z.minimum(0.5), z.maximum(1.5));
const maxFpsSchema = z.int().check(z.minimum(1), z.maximum(240));
const msaaSamplesSchema = z.int().check(z.minimum(0), z.maximum(8));
const mirrorResolutionSchema = z.int().check(z.minimum(0), z.maximum(4096));
const postBloomWidthSchema = z.int().check(z.minimum(64), z.maximum(2048));
const bloomFogSizeSchema = z.int().check(z.minimum(64), z.maximum(1024));
const outputWidthSchema = z.int().check(z.minimum(64), z.maximum(7680));
const outputHeightSchema = z.int().check(z.minimum(64), z.maximum(4320));
const fovSchema = z.number().check(z.minimum(60), z.maximum(120));
const audioOffsetSchema = z.int().check(z.minimum(-1000), z.maximum(1000));
const difficultyIndexSchema = z.int().check(z.nonnegative());
const playbackRateSchema = z.pipe(
  z.number().check(z.positive()),
  z.transform((rate) => Math.min(Math.max(rate, MIN_PLAYBACK_RATE), MAX_PLAYBACK_RATE)),
);
const zoomSchema = z.pipe(
  z.number().check(z.positive()),
  z.transform((zoom) => Math.min(Math.max(zoom, 1), 6)),
);
const liveIdSchema = searchIdentifierSchema.check(z.minLength(1), z.maxLength(128));
const livePlayerIdSchema = liveIdSchema.check(z.regex(/^\d+$/));

export const lookSchema = z.pipe(
  z.pipe(
    z.string(),
    z.transform((value) => value.toLowerCase()),
  ),
  z.enum(['classic', 'game']),
);

export const viewerSearchSchema = z.pipe(
  z.object({
    party: z.catch(z.optional(livePlayerIdSchema), undefined),
    map: z.catch(z.optional(mapSourceSchema), undefined),
    // A repeated replayUrl (Battle Royale links) parses as an array; this viewer plays the first
    replayUrl: z.catch(
      z.optional(
        z.pipe(
          z.pipe(
            z.union([z.string(), z.array(z.string())]),
            z.transform((value) => (Array.isArray(value) ? value[0] : value)),
          ),
          remoteSourceUrlSchema,
        ),
      ),
      undefined,
    ),
    scoreId: z.catch(z.optional(scoreIdSchema), undefined),
    scoreIdBL: z.catch(z.optional(scoreIdSchema), undefined),
    difficulty: z.catch(z.optional(difficultyIndexSchema), undefined),
    beat: z.catch(z.optional(nonnegativeNumberSchema), undefined),
    previewSource: z.catch(z.optional(z.enum(['map', 'scoresaber', 'beatleader'])), undefined),
    previewDifficulty: z.catch(z.optional(difficultyIndexSchema), undefined),
    previewCharacteristic: z.catch(z.optional(z.string().check(z.minLength(1), z.maxLength(64))), undefined),
    previewStartSeconds: z.catch(z.optional(nonnegativeNumberSchema), undefined),
    time: z.catch(z.optional(nonnegativeNumberSchema), undefined),
    speed: z.catch(z.optional(playbackRateSchema), undefined),
    loop: z.catch(z.optional(z.number().check(z.positive())), undefined),
    mark: z.catch(z.optional(z.boolean()), undefined),
    slice: z.catch(z.optional(z.boolean()), undefined),
    embed: z.catch(z.optional(z.boolean()), undefined),
    zoom: z.catch(z.optional(zoomSchema), undefined),
    autoplay: z.catch(z.optional(z.boolean()), undefined),
    hideUI: z.catch(z.optional(z.boolean()), undefined),
    isolatedSettings: z.catch(z.optional(z.boolean()), undefined),
    multiview: z.catch(z.optional(z.boolean()), undefined),
    showcase: z.catch(z.optional(z.boolean()), undefined),
    showcaseConfig: z.catch(z.optional(z.string().check(z.maxLength(250_000))), undefined),
    poolShowcase: z.catch(z.optional(z.boolean()), undefined),
    poolShowcaseConfig: z.catch(z.optional(z.string().check(z.maxLength(250_000))), undefined),
    disableGameUI: z.catch(z.optional(z.boolean()), undefined),
    hitScoresOnly: z.catch(z.optional(z.boolean()), undefined),
    lightBrightness: z.catch(z.optional(unitNumberSchema), undefined),
    hsv: z.catch(z.optional(z.enum(hsvPresetIds)), undefined),
    environment: z.catch(z.optional(z.string().check(z.minLength(1), z.maxLength(128))), undefined),
    // TA replay file of the live play so far, so a viewer opened midway starts at the live edge
    catchupUrl: z.catch(z.optional(remoteSourceUrlSchema), undefined),
    // Live server used instead of TA's for a TA/CoCu player (e.g. MOS for its AI players)
    liveUrl: z.catch(z.optional(liveSocketUrlSchema), undefined),
    hidePlatform: z.catch(z.optional(z.boolean()), undefined),
    lightshow: z.catch(z.optional(z.literal('full-lightshow')), undefined),
    lights: z.catch(z.optional(z.enum(['full', 'full-lightshow', 'static', 'none'])), undefined),
    masterVolume: z.catch(z.optional(unitNumberSchema), undefined),
    songVolume: z.catch(z.optional(unitNumberSchema), undefined),
    hitsoundVolume: z.catch(z.optional(unitNumberSchema), undefined),
    hitsounds: z.catch(z.optional(z.boolean()), undefined),
    qualityPreset: z.catch(z.optional(z.literal('broadcast')), undefined),
    maxFps: z.catch(z.optional(maxFpsSchema), undefined),
    renderScale: z.catch(z.optional(renderScaleSchema), undefined),
    look: z.catch(z.optional(lookSchema), undefined),
    graphicsQuality: z.catch(z.optional(z.enum(['none', 'low', 'medium', 'high'])), undefined),
    mirrorQuality: z.catch(z.optional(z.enum(['none', 'low', 'medium', 'high'])), undefined),
    mirrorResolution: z.catch(z.optional(mirrorResolutionSchema), undefined),
    mirrorMsaaSamples: z.catch(z.optional(msaaSamplesSchema), undefined),
    msaaSamples: z.catch(z.optional(msaaSamplesSchema), undefined),
    postBloomWidth: z.catch(z.optional(postBloomWidthSchema), undefined),
    bloomFogSize: z.catch(z.optional(bloomFogSizeSchema), undefined),
    screenDisplacement: z.catch(z.optional(z.boolean()), undefined),
    shockwaves: z.catch(z.optional(z.boolean()), undefined),
    cutEffects: z.catch(z.optional(z.boolean()), undefined),
    noteSpawnLight: z.catch(z.optional(z.boolean()), undefined),
    noteDebris: z.catch(z.optional(z.boolean()), undefined),
    worldSmoke: z.catch(z.optional(z.boolean()), undefined),
    worldParticles: z.catch(z.optional(z.boolean()), undefined),
    cinema: z.catch(z.optional(z.boolean()), undefined),
    outputWidth: z.catch(z.optional(outputWidthSchema), undefined),
    outputHeight: z.catch(z.optional(outputHeightSchema), undefined),
    camera: z.catch(z.optional(z.enum(['static', 'follow', 'first-person'])), undefined),
    laneCamera: z.catch(z.optional(z.boolean()), undefined),
    fov: z.catch(z.optional(fovSchema), undefined),
    audioOffsetMs: z.catch(z.optional(audioOffsetSchema), undefined),
    settings: z.catch(z.optional(viewerSettingsPatchSchema), undefined),
    playerId: z.catch(z.optional(livePlayerIdSchema), undefined),
    liveSource: z.catch(z.optional(z.enum(['scoresaber', 'ta', 'cocu'])), undefined),
    // Built-in AI player: with map=, it plays this difficulty in the map preview
    aiDiff: z.catch(z.optional(z.enum(['Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus'])), undefined),
    aiChar: z.catch(z.optional(z.string().check(z.regex(/^[A-Za-z0-9]{1,24}$/))), undefined),
    // /overlay only: the embedding page plays, pauses and seeks the AI instead of it starting itself
    parentControl: z.catch(z.optional(z.boolean()), undefined),
    // Map info card starts collapsed; the user can still expand it
    infoCollapsed: z.catch(z.optional(z.boolean()), undefined),
    // No chat toggle button, and the chat never opens
    hideChat: z.catch(z.optional(z.boolean()), undefined),
    // Mobile layout at any window size (e.g. a 1280x720 OBS or iframe embed)
    mobileUi: z.catch(z.optional(z.boolean()), undefined),
    tournamentId: z.catch(z.optional(liveIdSchema), undefined),
    roomId: z.catch(z.optional(liveIdSchema), undefined),
    matchId: z.catch(z.optional(liveIdSchema), undefined),
    watcherPlayerId: z.catch(z.optional(livePlayerIdSchema), undefined),
    authToken: z.catch(z.optional(z.string().check(z.minLength(1), z.maxLength(4096))), undefined),
    // TA live viewers only sync with viewers sharing this group (e.g. one embedding page)
    syncGroup: z.catch(z.optional(liveIdSchema), undefined),
    // Map zip from the Mapping tool's local API; the origin must be in VITE_LOCAL_MAP_ORIGINS
    mapZip: z.catch(z.optional(mapZipSchema), undefined),
    mapDifficulty: z.catch(z.optional(mapDifficultySchema), undefined),
    mapCharacteristic: z.catch(z.optional(characteristicSchema), undefined),
    // With embed=true and mapZip: the page allowed to control the viewer (see embed-map-protocol.ts)
    parentOrigin: z.catch(z.optional(originSchema), undefined),
  }),
  z.transform((search) => {
    const noMap = { map: undefined, difficulty: undefined, mapZip: undefined };
    const noPreview = {
      previewSource: undefined,
      previewDifficulty: undefined,
      previewCharacteristic: undefined,
      previewStartSeconds: undefined,
    };
    const noReplay = { replayUrl: undefined, scoreId: undefined, scoreIdBL: undefined };
    const noPlayback = {
      beat: undefined,
      time: undefined,
      speed: undefined,
      loop: undefined,
      mark: undefined,
      slice: undefined,
      zoom: undefined,
    };
    if (search.party !== undefined) {
      return {
        ...search,
        ...noMap,
        ...noReplay,
        ...noPlayback,
        ...noPreview,
        embed: undefined,
        autoplay: undefined,
        playerId: undefined,
        tournamentId: undefined,
        roomId: undefined,
        matchId: undefined,
        watcherPlayerId: undefined,
        authToken: undefined,
      };
    }
    if (search.playerId !== undefined) return { ...search, ...noMap, ...noReplay, ...noPlayback, ...noPreview };
    if (search.mapZip !== undefined) {
      return { ...search, map: undefined, difficulty: undefined, ...noReplay, ...noPreview };
    }
    if (search.replayUrl !== undefined) return { ...search, ...noMap, scoreId: undefined, scoreIdBL: undefined };
    if (search.scoreId !== undefined) return { ...search, ...noMap, scoreIdBL: undefined };
    if (search.scoreIdBL !== undefined) return { ...search, ...noMap, scoreId: undefined };
    if (search.previewSource !== undefined && search.map === undefined) return { ...search, ...noPreview };
    return search;
  }),
);

export type ViewerSearch = z.infer<typeof viewerSearchSchema>;

export function hasExternallyConfiguredSettings(search: ViewerSearch) {
  return (
    search.settings !== undefined ||
    search.environment !== undefined ||
    search.qualityPreset !== undefined ||
    search.maxFps !== undefined ||
    search.renderScale !== undefined ||
    search.graphicsQuality !== undefined ||
    search.mirrorQuality !== undefined ||
    search.mirrorResolution !== undefined ||
    search.mirrorMsaaSamples !== undefined ||
    search.msaaSamples !== undefined ||
    search.postBloomWidth !== undefined ||
    search.bloomFogSize !== undefined ||
    search.screenDisplacement !== undefined ||
    search.shockwaves !== undefined ||
    search.cutEffects !== undefined ||
    search.noteSpawnLight !== undefined ||
    search.noteDebris !== undefined ||
    search.worldSmoke !== undefined ||
    search.worldParticles !== undefined ||
    search.cinema !== undefined ||
    search.outputWidth !== undefined ||
    search.outputHeight !== undefined ||
    search.masterVolume !== undefined ||
    search.songVolume !== undefined ||
    search.hitsoundVolume !== undefined ||
    search.hitsounds !== undefined ||
    search.camera !== undefined ||
    search.laneCamera !== undefined ||
    search.fov !== undefined ||
    search.audioOffsetMs !== undefined ||
    search.lights !== undefined ||
    search.lightshow !== undefined
  );
}

export function hasConfiguredShowcase(search: Pick<ViewerSearch, 'showcase' | 'showcaseConfig'>) {
  return search.showcase === true && search.showcaseConfig !== undefined;
}

export function hasConfiguredPoolShowcase(search: Pick<ViewerSearch, 'poolShowcase' | 'poolShowcaseConfig'>) {
  return search.poolShowcase === true && search.poolShowcaseConfig !== undefined;
}

function mirrorResolutionForLook(quality: MirrorQuality, look: RendererLook = 'classic') {
  return look === 'game' && quality !== 'none' ? gameMirrorSize(quality) : mirrorResolutionForQuality(quality);
}

export function renderPerformanceForSearch(search: ViewerSearch): RenderPerformanceOptions {
  const preset = search.qualityPreset === 'broadcast' ? BROADCAST_RENDER_PERFORMANCE : DEFAULT_RENDER_PERFORMANCE;
  const mirrorQuality = search.mirrorQuality ?? search.graphicsQuality;
  const outputSize =
    search.outputWidth === undefined || search.outputHeight === undefined
      ? {}
      : { outputWidth: search.outputWidth, outputHeight: search.outputHeight };
  return {
    ...preset,
    ...(mirrorQuality === undefined ? {} : { mirrorResolution: mirrorResolutionForLook(mirrorQuality, search.look) }),
    ...(search.maxFps === undefined ? {} : { maxFps: search.maxFps }),
    ...(search.msaaSamples === undefined ? {} : { msaaSamples: search.msaaSamples }),
    ...(search.mirrorResolution === undefined ? {} : { mirrorResolution: search.mirrorResolution }),
    ...(search.mirrorMsaaSamples === undefined ? {} : { mirrorMsaaSamples: search.mirrorMsaaSamples }),
    ...(search.postBloomWidth === undefined ? {} : { postBloomWidth: search.postBloomWidth }),
    ...(search.bloomFogSize === undefined ? {} : { bloomFogSize: search.bloomFogSize }),
    ...outputSize,
  };
}

function finiteNumber(value: unknown, minimum: number, maximum: number) {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number >= minimum && number <= maximum ? number : undefined;
}

function finiteInteger(value: unknown, minimum: number, maximum: number) {
  const number = finiteNumber(value, minimum, maximum);
  return number !== undefined && Number.isInteger(number) ? number : undefined;
}

export function updateRenderPerformance(
  current: RenderPerformanceOptions,
  values: Record<string, unknown>,
  look: RendererLook = 'classic',
): RenderPerformanceOptions {
  let next =
    values.qualityPreset === 'broadcast'
      ? { ...BROADCAST_RENDER_PERFORMANCE }
      : values.qualityPreset === '' || values.qualityPreset === null
        ? { ...DEFAULT_RENDER_PERFORMANCE }
        : { ...current };
  const maxFps = finiteInteger(values.maxFps, 1, 240);
  const msaaSamples = finiteInteger(values.msaaSamples, 0, 8);
  const mirrorResolution = finiteInteger(values.mirrorResolution, 0, 4096);
  const mirrorMsaaSamples = finiteInteger(values.mirrorMsaaSamples, 0, 8);
  const postBloomWidth = finiteInteger(values.postBloomWidth, 64, 2048);
  const bloomFogSize = finiteInteger(values.bloomFogSize, 64, 1024);
  const mirrorQuality = values.mirrorQuality ?? values.graphicsQuality;
  if (maxFps !== undefined) next.maxFps = maxFps;
  if (msaaSamples !== undefined) next.msaaSamples = msaaSamples;
  if (mirrorQuality === 'none' || mirrorQuality === 'low' || mirrorQuality === 'medium' || mirrorQuality === 'high') {
    next.mirrorResolution = mirrorResolutionForLook(mirrorQuality, look);
  }
  if (mirrorResolution !== undefined) next.mirrorResolution = mirrorResolution;
  if (mirrorMsaaSamples !== undefined) next.mirrorMsaaSamples = mirrorMsaaSamples;
  if (postBloomWidth !== undefined) next.postBloomWidth = postBloomWidth;
  if (bloomFogSize !== undefined) next.bloomFogSize = bloomFogSize;

  if ('outputWidth' in values || 'outputHeight' in values) {
    const outputWidth = finiteInteger(values.outputWidth, 64, 7680);
    const outputHeight = finiteInteger(values.outputHeight, 64, 4320);
    next =
      outputWidth === undefined || outputHeight === undefined
        ? { ...next, outputWidth: undefined, outputHeight: undefined }
        : { ...next, outputWidth, outputHeight };
  }
  return next;
}

export function replaceRenderPerformance(
  values: Record<string, unknown>,
  look: RendererLook = 'classic',
): RenderPerformanceOptions {
  return updateRenderPerformance(DEFAULT_RENDER_PERFORMANCE, { qualityPreset: '', ...values }, look);
}

export function isLiveSocketUrl(value: string) {
  return liveSocketUrlSchema.safeParse(value).success;
}

export function isRemoteSourceUrl(value: string) {
  return z.validate(remoteSourceUrlSchema, value);
}

export function viewerSearchForShare(
  source: ViewerShareSource,
  beat: number | undefined,
  settings?: SharedViewerSettings,
  lightshow?: 'full-lightshow',
): ViewerSearch {
  if (source.type === 'live') {
    return {
      playerId: source.playerId,
      liveSource: source.liveSource,
      tournamentId: source.tournamentId,
      roomId: source.roomId,
      matchId: source.matchId,
      settings,
      lightshow,
    };
  }
  const sharedBeat = beat !== undefined && beat > 0 ? Number(beat.toFixed(6)) : undefined;
  if (source.type === 'map') {
    return {
      map: source.mapKey,
      difficulty: source.difficultyIndex,
      beat: sharedBeat,
      settings,
      lightshow,
    };
  }
  if (source.type === 'replay') return { replayUrl: source.replayUrl, beat: sharedBeat, settings, lightshow };
  if (source.type === 'score') return { scoreId: source.scoreId, beat: sharedBeat, settings, lightshow };
  return { scoreIdBL: source.scoreId, beat: sharedBeat, settings, lightshow };
}
