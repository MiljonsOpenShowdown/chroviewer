import { Result } from 'better-result';
import * as z from 'zod/mini';

import type { InfoColorScheme } from './beatmap/info';
import { DEFAULT_COLORS, type Rgb } from './colors';
import { MAX_HSV_PROFILE_BYTES } from './replay/hit-score-visualizer-profile';
import { replayColorScheme } from './replay/play-settings';
import type { ReplayMetadata } from './replay/types';

export interface ViewerSettings {
  graphicsQuality: 'none' | 'low' | 'medium' | 'high';
  screenDisplacementEffects: boolean;
  shockwaves: boolean;
  cutEffects: boolean;
  noteSpawnLight: boolean;
  noteDebris: boolean;
  worldSmoke: boolean;
  worldParticles: boolean;
  /** The video of maps with a Cinema file. */
  cinema: boolean;
  previewHitNotes: boolean;
  previewHitLine: boolean;
  showHitboxes: boolean;
  previewNotesLookAtPlayer: boolean;
  renderScale: number;
  staticLights: boolean;
  preferReplayColors: boolean;
  preferReplayEnvironmentColors: boolean;
  customEnvironmentColors: boolean;
  useMapEnvironment: boolean;
  compositorSyncType: 'slow' | 'wait-for-all';
  compositorWaitSeconds: number;
  preferReplayEnvironment: boolean;
  overrideEnvironment: boolean;
  environmentOverrideId: string;
  customColors: boolean;
  leftColor: string;
  rightColor: string;
  obstacleColor: string;
  environmentLeftColor: string;
  environmentRightColor: string;
  environmentWhiteColor: string;
  environmentLeftBoostColor: string;
  environmentRightBoostColor: string;
  environmentWhiteBoostColor: string;
  overrideHsvProfile: boolean;
  preferReplayHsvProfile: boolean;
  hsvProfile: string;
  showSabers: boolean;
  saberModel: ReplaySaberModelId;
  saberScale: number;
  saberWidth: number;
  mosSaberBrightness: number;
  saberBladeLength: number;
  saberBladeThickness: number;
  saberCoreThickness: number;
  saberCoreInset: number;
  showSaberTrails: boolean;
  replayTrailStyle: 'flag' | 'rectangle';
  replayTrailLength: number;
  replayTrailThinness: number;
  replayTrailSamples: number;
  replayTrailFade: number;
  replayTrailOpacity: number;
  replayTrailMotionThreshold: number;
  replayTrailSmoothing: boolean;
  saberGripLength: number;
  saberGripThickness: number;
  saberGuardSize: number;
  saberGuardThickness: number;
  saberCollarSize: number;
  saberCollarThickness: number;
  saberCollarSpacing: number;
  saberRingCount: number;
  saberRingSize: number;
  saberRingThickness: number;
  saberRingSpacing: number;
  saberPommelLength: number;
  saberPommelThickness: number;
  saberXOffset: number;
  saberYOffset: number;
  saberZOffset: number;
  saberXRotation: number;
  saberYRotation: number;
  saberZRotation: number;
  hitsounds: boolean;
  hitsoundPreset: HitsoundPreset;
  customGoodHitsound: string | null;
  customBadHitsound: string | null;
  masterMuted: boolean;
  songMuted: boolean;
  masterVolume: number;
  songVolume: number;
  hitsoundVolume: number;
  audioOffsetMs: number;
  showBookmarks: boolean;
  reverseTimelineScroll: boolean;
  showHeadset: boolean;
  orthoCameraEnabled: boolean;
  orthoCameraView: 'back' | 'left' | 'right';
  replayCamera: 'static' | 'follow' | 'first-person';
  laneCamera: boolean;
  replayCameraSmoothing: boolean;
  replayCameraSmoothingSpeed: number;
  replayCameraFov: number;
  previewCameraDistance: number;
  fixedCameraDistance: number;
  replayCameraXOffset: number;
  replayCameraYOffset: number;
  replayCameraDepthOffset: number;
  replayCameraXRotation: number;
  replayCameraYRotation: number;
  replayCameraZRotation: number;
  replayCameraForceUpright: boolean;
  autoHide: boolean;
  liveChatCollapsed: boolean;
  keepMapInfoVisible: boolean;
}

export const replaySaberModelIds = [
  'default',
  'ko-circles',
  'ko-monkey-3',
  'mos-cc',
  'mos-proficient',
  'mos-tourney',
  'mos-winner',
] as const;

export type ReplaySaberModelId = (typeof replaySaberModelIds)[number];

// Left out of the settings menu; MOS selects them through its overlay settings
export const menuHiddenSaberModelIds: ReadonlySet<ReplaySaberModelId> = new Set([
  // 'mos-cc',
  'mos-proficient',
  'mos-tourney',
  'mos-winner',
]);

export type HitsoundPreset = z.infer<typeof hitsoundPresetSchema>;

export const MIN_AUDIO_OFFSET_MS = -1000;
export const MAX_AUDIO_OFFSET_MS = 1000;

export type ReplayCameraSettings = Pick<
  ViewerSettings,
  | 'showHeadset'
  | 'orthoCameraEnabled'
  | 'orthoCameraView'
  | 'replayCamera'
  | 'laneCamera'
  | 'replayCameraSmoothing'
  | 'replayCameraSmoothingSpeed'
  | 'replayCameraFov'
  | 'previewCameraDistance'
  | 'fixedCameraDistance'
  | 'replayCameraXOffset'
  | 'replayCameraYOffset'
  | 'replayCameraDepthOffset'
  | 'replayCameraXRotation'
  | 'replayCameraYRotation'
  | 'replayCameraZRotation'
  | 'replayCameraForceUpright'
>;

export type ReplayTrailSettings = Pick<
  ViewerSettings,
  | 'showSaberTrails'
  | 'replayTrailStyle'
  | 'replayTrailLength'
  | 'replayTrailThinness'
  | 'replayTrailSamples'
  | 'replayTrailFade'
  | 'replayTrailOpacity'
  | 'replayTrailMotionThreshold'
  | 'replayTrailSmoothing'
>;

export type ReplaySaberSettings = Pick<
  ViewerSettings,
  | 'showSabers'
  | 'saberModel'
  | 'saberScale'
  | 'saberWidth'
  | 'mosSaberBrightness'
  | 'saberBladeLength'
  | 'saberBladeThickness'
  | 'saberCoreThickness'
  | 'saberCoreInset'
  | 'showSaberTrails'
  | 'replayTrailStyle'
  | 'replayTrailLength'
  | 'replayTrailThinness'
  | 'replayTrailSamples'
  | 'replayTrailFade'
  | 'replayTrailOpacity'
  | 'replayTrailMotionThreshold'
  | 'replayTrailSmoothing'
  | 'saberGripLength'
  | 'saberGripThickness'
  | 'saberGuardSize'
  | 'saberGuardThickness'
  | 'saberCollarSize'
  | 'saberCollarThickness'
  | 'saberCollarSpacing'
  | 'saberRingCount'
  | 'saberRingSize'
  | 'saberRingThickness'
  | 'saberRingSpacing'
  | 'saberPommelLength'
  | 'saberPommelThickness'
  | 'saberXOffset'
  | 'saberYOffset'
  | 'saberZOffset'
  | 'saberXRotation'
  | 'saberYRotation'
  | 'saberZRotation'
>;

export const DEFAULT_REPLAY_CAMERA_SETTINGS: ReplayCameraSettings = {
  showHeadset: true,
  orthoCameraEnabled: false,
  orthoCameraView: 'back',
  replayCamera: 'first-person',
  laneCamera: true,
  replayCameraSmoothing: true,
  replayCameraSmoothingSpeed: 4,
  replayCameraFov: 70,
  previewCameraDistance: 2,
  fixedCameraDistance: 4,
  replayCameraXOffset: 0,
  replayCameraYOffset: 0,
  replayCameraDepthOffset: -0.55,
  replayCameraXRotation: 0,
  replayCameraYRotation: 0,
  replayCameraZRotation: 0,
  replayCameraForceUpright: false,
};

export const DEFAULT_REPLAY_TRAIL_SETTINGS: ReplayTrailSettings = {
  showSaberTrails: true,
  replayTrailStyle: 'flag',
  replayTrailLength: 0.331,
  replayTrailThinness: 0,
  replayTrailSamples: 18,
  replayTrailFade: 1.6,
  replayTrailOpacity: 1,
  replayTrailMotionThreshold: 0.002,
  replayTrailSmoothing: true,
};

export const DEFAULT_REPLAY_SABER_SETTINGS: ReplaySaberSettings = {
  showSabers: true,
  saberModel: 'default',
  saberScale: 1,
  saberWidth: 1,
  mosSaberBrightness: 1,
  saberBladeLength: 1,
  saberBladeThickness: 0.0075,
  saberCoreThickness: 0.003,
  saberCoreInset: 0.004,
  ...DEFAULT_REPLAY_TRAIL_SETTINGS,
  saberGripLength: 0.1424,
  saberGripThickness: 0.009,
  saberGuardSize: 0.033,
  saberGuardThickness: 0.002,
  saberCollarSize: 0.0106,
  saberCollarThickness: 0.002,
  saberCollarSpacing: 0.1408,
  saberRingCount: 5,
  saberRingSize: 0.0096,
  saberRingThickness: 0.005,
  saberRingSpacing: 0.0224,
  saberPommelLength: 0.0144,
  saberPommelThickness: 0.0098,
  saberXOffset: 0,
  saberYOffset: 0,
  saberZOffset: 0,
  saberXRotation: 0,
  saberYRotation: 0,
  saberZRotation: 0,
};

export const DEFAULT_VIEWER_SETTINGS: ViewerSettings = {
  graphicsQuality: 'high',
  screenDisplacementEffects: false,
  shockwaves: false,
  cutEffects: false,
  noteSpawnLight: true,
  noteDebris: false,
  worldSmoke: true,
  worldParticles: false,
  cinema: true,
  previewHitNotes: true,
  previewHitLine: false,
  showHitboxes: false,
  previewNotesLookAtPlayer: false,
  renderScale: 1,
  staticLights: false,
  preferReplayColors: true,
  preferReplayEnvironmentColors: true,
  customEnvironmentColors: false,
  useMapEnvironment: false,
  compositorSyncType: 'slow',
  compositorWaitSeconds: 30,
  preferReplayEnvironment: true,
  overrideEnvironment: false,
  environmentOverrideId: 'BigMirrorEnvironment',
  customColors: false,
  leftColor: '#c81414',
  rightColor: '#288ed2',
  obstacleColor: '#ff3030',
  environmentLeftColor: '#d91616',
  environmentRightColor: '#30acff',
  environmentWhiteColor: '#b9b9b9',
  environmentLeftBoostColor: '#d91616',
  environmentRightBoostColor: '#30acff',
  environmentWhiteBoostColor: '#b9b9b9',
  overrideHsvProfile: false,
  preferReplayHsvProfile: true,
  hsvProfile: '',
  ...DEFAULT_REPLAY_SABER_SETTINGS,
  hitsounds: true,
  hitsoundPreset: 'default',
  customGoodHitsound: null,
  customBadHitsound: null,
  masterMuted: false,
  songMuted: false,
  masterVolume: 1,
  songVolume: 1,
  hitsoundVolume: 1,
  audioOffsetMs: 0,
  showBookmarks: false,
  reverseTimelineScroll: false,
  ...DEFAULT_REPLAY_CAMERA_SETTINGS,
  autoHide: true,
  liveChatCollapsed: false,
  keepMapInfoVisible: false,
};

const storageKey = 'chroviewer.settings.v11';
const v10StorageKey = 'chroviewer.settings.v10';
const previousStorageKey = 'chroviewer.settings.v9';
const v8StorageKey = 'chroviewer.settings.v8';
const v7StorageKey = 'chroviewer.settings.v7';
const v6StorageKey = 'chroviewer.settings.v6';
const incorrectColorStorageKey = 'chroviewer.settings.v5';
const olderStorageKey = 'chroviewer.settings.v4';
const legacyStorageKey = 'chroviewer.settings.v3';
const oldestStorageKey = 'chroviewer.settings.v2';
const originalStorageKey = 'chroviewer.settings.v1';
const hexPattern = /^#[0-9a-f]{6}$/i;
const mobileUserAgent = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i;

interface MobileDeviceInfo {
  userAgent: string;
  maxTouchPoints: number;
}

function numberSetting(fallback: number, minimum: number, maximum: number) {
  return z.pipe(
    z.catch(z.number(), fallback),
    z.transform((value) => Math.min(Math.max(value, minimum), maximum)),
  );
}

function integerSetting(fallback: number, minimum: number, maximum: number) {
  return z.pipe(
    numberSetting(fallback, minimum, maximum),
    z.transform((value) => Math.round(value)),
  );
}

function hexColorSchema(fallback: string) {
  return z.catch(
    z.pipe(
      z.string().check(z.regex(hexPattern)),
      z.transform((value) => value.toLowerCase()),
    ),
    fallback,
  );
}

const hitsoundPresetSchema = z.enum([
  'default',
  'ChromapperTick',
  'OsuHitsound',
  'ThumpyHitsound',
  'GalxHitsound',
  'RabbitViewerTick',
  'custom',
]);

const viewerSettingsObjectSchema = z.object({
  graphicsQuality: z.catch(z.enum(['none', 'low', 'medium', 'high']), DEFAULT_VIEWER_SETTINGS.graphicsQuality),
  screenDisplacementEffects: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.screenDisplacementEffects),
  shockwaves: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.shockwaves),
  cutEffects: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.cutEffects),
  noteSpawnLight: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.noteSpawnLight),
  noteDebris: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.noteDebris),
  worldSmoke: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.worldSmoke),
  worldParticles: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.worldParticles),
  cinema: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.cinema),
  previewHitNotes: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.previewHitNotes),
  previewHitLine: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.previewHitLine),
  showHitboxes: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.showHitboxes),
  previewNotesLookAtPlayer: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.previewNotesLookAtPlayer),
  renderScale: numberSetting(DEFAULT_VIEWER_SETTINGS.renderScale, 0.5, 1.5),
  staticLights: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.staticLights),
  preferReplayColors: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.preferReplayColors),
  preferReplayEnvironmentColors: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.preferReplayEnvironmentColors),
  customEnvironmentColors: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.customEnvironmentColors),
  useMapEnvironment: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.useMapEnvironment),
  compositorSyncType: z.catch(z.enum(['slow', 'wait-for-all']), DEFAULT_VIEWER_SETTINGS.compositorSyncType),
  compositorWaitSeconds: integerSetting(DEFAULT_VIEWER_SETTINGS.compositorWaitSeconds, 1, 60),
  preferReplayEnvironment: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.preferReplayEnvironment),
  overrideEnvironment: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.overrideEnvironment),
  environmentOverrideId: z.catch(z.string(), DEFAULT_VIEWER_SETTINGS.environmentOverrideId),
  customColors: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.customColors),
  leftColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.leftColor),
  rightColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.rightColor),
  obstacleColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.obstacleColor),
  environmentLeftColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.environmentLeftColor),
  environmentRightColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.environmentRightColor),
  environmentWhiteColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.environmentWhiteColor),
  environmentLeftBoostColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.environmentLeftBoostColor),
  environmentRightBoostColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.environmentRightBoostColor),
  environmentWhiteBoostColor: hexColorSchema(DEFAULT_VIEWER_SETTINGS.environmentWhiteBoostColor),
  overrideHsvProfile: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.overrideHsvProfile),
  preferReplayHsvProfile: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.preferReplayHsvProfile),
  hsvProfile: z.catch(z.string().check(z.maxLength(MAX_HSV_PROFILE_BYTES)), DEFAULT_VIEWER_SETTINGS.hsvProfile),
  showSabers: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.showSabers),
  saberModel: z.catch(z.enum(replaySaberModelIds), DEFAULT_VIEWER_SETTINGS.saberModel),
  saberScale: numberSetting(DEFAULT_VIEWER_SETTINGS.saberScale, 0.25, 3),
  saberWidth: numberSetting(DEFAULT_VIEWER_SETTINGS.saberWidth, 0.25, 3),
  mosSaberBrightness: numberSetting(DEFAULT_VIEWER_SETTINGS.mosSaberBrightness, 0, 2),
  saberBladeLength: numberSetting(DEFAULT_VIEWER_SETTINGS.saberBladeLength, 0.1, 2),
  saberBladeThickness: numberSetting(DEFAULT_VIEWER_SETTINGS.saberBladeThickness, 0.001, 0.03),
  saberCoreThickness: numberSetting(DEFAULT_VIEWER_SETTINGS.saberCoreThickness, 0.0005, 0.02),
  saberCoreInset: numberSetting(DEFAULT_VIEWER_SETTINGS.saberCoreInset, 0, 0.2),
  showSaberTrails: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.showSaberTrails),
  replayTrailStyle: z.catch(z.enum(['flag', 'rectangle']), DEFAULT_VIEWER_SETTINGS.replayTrailStyle),
  replayTrailLength: numberSetting(DEFAULT_VIEWER_SETTINGS.replayTrailLength, 0.02, 1.5),
  replayTrailThinness: numberSetting(DEFAULT_VIEWER_SETTINGS.replayTrailThinness, 0, 0.95),
  replayTrailSamples: integerSetting(DEFAULT_VIEWER_SETTINGS.replayTrailSamples, 2, 128),
  replayTrailFade: numberSetting(DEFAULT_VIEWER_SETTINGS.replayTrailFade, 0.1, 5),
  replayTrailOpacity: numberSetting(DEFAULT_VIEWER_SETTINGS.replayTrailOpacity, 0, 2),
  replayTrailMotionThreshold: numberSetting(DEFAULT_VIEWER_SETTINGS.replayTrailMotionThreshold, 0.0001, 0.02),
  replayTrailSmoothing: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.replayTrailSmoothing),
  saberGripLength: numberSetting(DEFAULT_VIEWER_SETTINGS.saberGripLength, 0.02, 0.3),
  saberGripThickness: numberSetting(DEFAULT_VIEWER_SETTINGS.saberGripThickness, 0.002, 0.03),
  saberGuardSize: numberSetting(DEFAULT_VIEWER_SETTINGS.saberGuardSize, 0.005, 0.08),
  saberGuardThickness: numberSetting(DEFAULT_VIEWER_SETTINGS.saberGuardThickness, 0.0005, 0.01),
  saberCollarSize: numberSetting(DEFAULT_VIEWER_SETTINGS.saberCollarSize, 0.002, 0.04),
  saberCollarThickness: numberSetting(DEFAULT_VIEWER_SETTINGS.saberCollarThickness, 0.0005, 0.01),
  saberCollarSpacing: numberSetting(DEFAULT_VIEWER_SETTINGS.saberCollarSpacing, 0, 0.2),
  saberRingCount: integerSetting(DEFAULT_VIEWER_SETTINGS.saberRingCount, 0, 5),
  saberRingSize: numberSetting(DEFAULT_VIEWER_SETTINGS.saberRingSize, 0.002, 0.03),
  saberRingThickness: numberSetting(DEFAULT_VIEWER_SETTINGS.saberRingThickness, 0.001, 0.02),
  saberRingSpacing: numberSetting(DEFAULT_VIEWER_SETTINGS.saberRingSpacing, 0, 0.04),
  saberPommelLength: numberSetting(DEFAULT_VIEWER_SETTINGS.saberPommelLength, 0.002, 0.05),
  saberPommelThickness: numberSetting(DEFAULT_VIEWER_SETTINGS.saberPommelThickness, 0.002, 0.03),
  saberXOffset: numberSetting(DEFAULT_VIEWER_SETTINGS.saberXOffset, -0.25, 0.25),
  saberYOffset: numberSetting(DEFAULT_VIEWER_SETTINGS.saberYOffset, -0.25, 0.25),
  saberZOffset: numberSetting(DEFAULT_VIEWER_SETTINGS.saberZOffset, -0.25, 0.25),
  saberXRotation: numberSetting(DEFAULT_VIEWER_SETTINGS.saberXRotation, -45, 45),
  saberYRotation: numberSetting(DEFAULT_VIEWER_SETTINGS.saberYRotation, -45, 45),
  saberZRotation: numberSetting(DEFAULT_VIEWER_SETTINGS.saberZRotation, -45, 45),
  hitsounds: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.hitsounds),
  hitsoundPreset: z.catch(hitsoundPresetSchema, DEFAULT_VIEWER_SETTINGS.hitsoundPreset),
  customGoodHitsound: z.catch(z.nullable(z.string()), DEFAULT_VIEWER_SETTINGS.customGoodHitsound),
  customBadHitsound: z.catch(z.nullable(z.string()), DEFAULT_VIEWER_SETTINGS.customBadHitsound),
  masterMuted: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.masterMuted),
  songMuted: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.songMuted),
  masterVolume: numberSetting(DEFAULT_VIEWER_SETTINGS.masterVolume, 0, 1),
  songVolume: numberSetting(DEFAULT_VIEWER_SETTINGS.songVolume, 0, 1),
  hitsoundVolume: numberSetting(DEFAULT_VIEWER_SETTINGS.hitsoundVolume, 0, 1),
  audioOffsetMs: integerSetting(DEFAULT_VIEWER_SETTINGS.audioOffsetMs, MIN_AUDIO_OFFSET_MS, MAX_AUDIO_OFFSET_MS),
  showBookmarks: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.showBookmarks),
  reverseTimelineScroll: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.reverseTimelineScroll),
  showHeadset: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.showHeadset),
  orthoCameraEnabled: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.orthoCameraEnabled),
  orthoCameraView: z.catch(z.enum(['back', 'left', 'right']), DEFAULT_VIEWER_SETTINGS.orthoCameraView),
  replayCamera: z.catch(z.enum(['static', 'follow', 'first-person']), DEFAULT_VIEWER_SETTINGS.replayCamera),
  laneCamera: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.laneCamera),
  replayCameraSmoothing: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.replayCameraSmoothing),
  replayCameraSmoothingSpeed: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraSmoothingSpeed, 1, 20),
  replayCameraFov: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraFov, 60, 120),
  previewCameraDistance: numberSetting(DEFAULT_VIEWER_SETTINGS.previewCameraDistance, 0, 10),
  fixedCameraDistance: numberSetting(DEFAULT_VIEWER_SETTINGS.fixedCameraDistance, 2, 10),
  replayCameraXOffset: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraXOffset, -10, 10),
  replayCameraYOffset: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraYOffset, -10, 10),
  replayCameraDepthOffset: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraDepthOffset, -10, 10),
  replayCameraXRotation: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraXRotation, -180, 180),
  replayCameraYRotation: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraYRotation, -180, 180),
  replayCameraZRotation: numberSetting(DEFAULT_VIEWER_SETTINGS.replayCameraZRotation, -180, 180),
  replayCameraForceUpright: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.replayCameraForceUpright),
  autoHide: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.autoHide),
  liveChatCollapsed: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.liveChatCollapsed),
  keepMapInfoVisible: z.catch(z.boolean(), DEFAULT_VIEWER_SETTINGS.keepMapInfoVisible),
});

const viewerSettingsSchema = z.catch(viewerSettingsObjectSchema, DEFAULT_VIEWER_SETTINGS);
const viewerSettingsPatchObjectSchema = z.partial(viewerSettingsObjectSchema);
const legacyReplayTrailProperty = 'replayTrailShape';
const legacyReplayTrailFields = {
  [legacyReplayTrailProperty]: z.optional(z.enum(['flag', 'rectangle'])),
};
const legacyReplayTrailSchema = z.pipe(
  z.object(legacyReplayTrailFields),
  z.transform((value) => Object.values(value)[0]),
);
const viewerSettingsPatchInputSchema = z.extend(viewerSettingsPatchObjectSchema, legacyReplayTrailFields);
export const viewerSettingsPatchSchema = z.pipe(
  viewerSettingsPatchInputSchema,
  z.transform((value) => {
    const settings = z.parse(viewerSettingsPatchObjectSchema, value);
    const legacyStyle = z.parse(legacyReplayTrailSchema, value);
    if (settings.replayTrailStyle === undefined && legacyStyle !== undefined) {
      settings.replayTrailStyle = legacyStyle;
    }
    // Older custom palettes configured notes and lights together.
    if (settings.customColors === true && settings.customEnvironmentColors === undefined)
      settings.customEnvironmentColors = true;
    if (settings.preferReplayEnvironmentColors === undefined && settings.preferReplayColors !== undefined)
      settings.preferReplayEnvironmentColors = settings.preferReplayColors;
    return settings;
  }),
);

type ViewerSettingsInput = Parameters<typeof viewerSettingsSchema.parse>[0];

export function sanitizeViewerSettings(value: ViewerSettingsInput): ViewerSettings {
  return z.parse(viewerSettingsSchema, value);
}

function sanitizeLegacyViewerSettings(value: ViewerSettingsInput) {
  const settings = sanitizeViewerSettings(value);
  const legacyStyle = z.parse(legacyReplayTrailSchema, value);
  if (legacyStyle !== undefined) settings.replayTrailStyle = legacyStyle;
  return settings;
}

const browserMobileDevice = z.safeParse(
  z.object({ userAgent: z.string(), maxTouchPoints: z.number() }),
  globalThis.navigator,
);

export function isMobileDevice(
  device: MobileDeviceInfo | undefined = browserMobileDevice.success ? browserMobileDevice.data : undefined,
) {
  if (device === undefined) return false;
  return (
    mobileUserAgent.test(device.userAgent) || (device.maxTouchPoints > 1 && device.userAgent.includes('Macintosh'))
  );
}

function parseStoredViewerSettings(text: string, legacy = false) {
  return Result.try(() =>
    (() => {
      const value = JSON.parse(text);
      const settings = legacy ? sanitizeLegacyViewerSettings(value) : sanitizeViewerSettings(value);
      if (value.customEnvironmentColors === undefined) settings.customEnvironmentColors = settings.customColors;
      if (value.preferReplayEnvironmentColors === undefined)
        settings.preferReplayEnvironmentColors = settings.preferReplayColors;
      return settings;
    })(),
  );
}

export function loadViewerSettings(
  storage: Pick<Storage, 'getItem'> = localStorage,
  mobile = isMobileDevice(),
): ViewerSettings {
  const defaults = defaultViewerSettings(mobile);
  const text = storage.getItem(storageKey);
  if (text !== null) {
    const parsed = parseStoredViewerSettings(text);
    return parsed.isOk() ? parsed.value : defaults;
  }

  const v10Text = storage.getItem(v10StorageKey);
  if (v10Text !== null) {
    const parsed = parseStoredViewerSettings(v10Text);
    return parsed.isOk() ? migratePreviewCameraDistance(parsed.value) : defaults;
  }

  const previousText = storage.getItem(previousStorageKey);
  if (previousText !== null) {
    const parsed = parseStoredViewerSettings(previousText, true);
    if (parsed.isErr()) return defaults;
    return migratePreviewCameraDistance(parsed.value);
  }

  const v8Text = storage.getItem(v8StorageKey);
  if (v8Text !== null) {
    const parsed = parseStoredViewerSettings(v8Text, true);
    if (parsed.isErr()) return defaults;
    return migratePreviewCameraDistance(parsed.value);
  }

  const v7Text = storage.getItem(v7StorageKey);
  if (v7Text !== null) {
    const parsed = parseStoredViewerSettings(v7Text, true);
    if (parsed.isErr()) return defaults;
    return migratePreviewCameraDistance(parsed.value);
  }

  const v6Text = storage.getItem(v6StorageKey);
  if (v6Text !== null) {
    const parsed = parseStoredViewerSettings(v6Text, true);
    if (parsed.isErr()) return defaults;
    return migratePreviewCameraDistance(resetSaberModel(parsed.value));
  }

  const incorrectColorText = storage.getItem(incorrectColorStorageKey);
  if (incorrectColorText !== null) {
    const parsed = parseStoredViewerSettings(incorrectColorText, true);
    if (parsed.isErr()) return defaults;
    return migrateFromV9(migrateIncorrectDefaultColors(parsed.value));
  }

  const olderText = storage.getItem(olderStorageKey);
  if (olderText !== null) {
    const parsed = parseStoredViewerSettings(olderText, true);
    if (parsed.isErr()) return defaults;
    return migrateFromV9(migrateLegacyColorOverrides(parsed.value));
  }

  const legacyText = storage.getItem(legacyStorageKey);
  if (legacyText !== null) {
    const parsed = parseStoredViewerSettings(legacyText, true);
    if (parsed.isErr()) return defaults;
    return migrateFromV9(migrateLegacyColorOverrides(parsed.value));
  }

  const oldestText = storage.getItem(oldestStorageKey);
  if (oldestText !== null) {
    const parsed = parseStoredViewerSettings(oldestText, true);
    if (parsed.isErr()) return defaults;
    const settings = migrateFromV9(migrateLegacyColorOverrides(parsed.value));
    return settings.graphicsQuality === 'medium'
      ? { ...settings, graphicsQuality: defaults.graphicsQuality }
      : settings;
  }

  const originalText = storage.getItem(originalStorageKey);
  if (originalText === null) return defaults;
  const parsed = parseStoredViewerSettings(originalText, true);
  if (parsed.isErr()) return defaults;
  const settings = migrateFromV9(migrateLegacyColorOverrides(parsed.value));
  return settings.graphicsQuality === 'high' ? { ...settings, graphicsQuality: defaults.graphicsQuality } : settings;
}

export function defaultViewerSettings(mobile = isMobileDevice()): ViewerSettings {
  return mobile ? { ...DEFAULT_VIEWER_SETTINGS, graphicsQuality: 'medium' } : { ...DEFAULT_VIEWER_SETTINGS };
}

function migrateFromV9(settings: ViewerSettings): ViewerSettings {
  return migratePreviewCameraDistance({ ...settings, ...DEFAULT_REPLAY_SABER_SETTINGS });
}

function migratePreviewCameraDistance(settings: ViewerSettings): ViewerSettings {
  return settings.previewCameraDistance === 4
    ? { ...settings, previewCameraDistance: DEFAULT_VIEWER_SETTINGS.previewCameraDistance }
    : settings;
}

function resetSaberModel(settings: ViewerSettings): ViewerSettings {
  return {
    ...settings,
    saberBladeThickness: DEFAULT_REPLAY_SABER_SETTINGS.saberBladeThickness,
    saberCoreThickness: DEFAULT_REPLAY_SABER_SETTINGS.saberCoreThickness,
    saberGripLength: DEFAULT_REPLAY_SABER_SETTINGS.saberGripLength,
    saberGripThickness: DEFAULT_REPLAY_SABER_SETTINGS.saberGripThickness,
    saberGuardSize: DEFAULT_REPLAY_SABER_SETTINGS.saberGuardSize,
    saberGuardThickness: DEFAULT_REPLAY_SABER_SETTINGS.saberGuardThickness,
    saberCollarSize: DEFAULT_REPLAY_SABER_SETTINGS.saberCollarSize,
    saberCollarThickness: DEFAULT_REPLAY_SABER_SETTINGS.saberCollarThickness,
    saberCollarSpacing: DEFAULT_REPLAY_SABER_SETTINGS.saberCollarSpacing,
    saberRingSize: DEFAULT_REPLAY_SABER_SETTINGS.saberRingSize,
    saberRingThickness: DEFAULT_REPLAY_SABER_SETTINGS.saberRingThickness,
    saberRingSpacing: DEFAULT_REPLAY_SABER_SETTINGS.saberRingSpacing,
    saberPommelLength: DEFAULT_REPLAY_SABER_SETTINGS.saberPommelLength,
    saberPommelThickness: DEFAULT_REPLAY_SABER_SETTINGS.saberPommelThickness,
  };
}

function migrateIncorrectDefaultColors(settings: ViewerSettings): ViewerSettings {
  if (
    settings.leftColor !== '#bb0000' ||
    settings.rightColor !== '#005ebc' ||
    settings.obstacleColor !== '#ff0000' ||
    settings.environmentLeftColor !== '#ff0000' ||
    settings.environmentRightColor !== '#0048ff' ||
    settings.environmentWhiteColor !== '#b9b9b9' ||
    settings.environmentLeftBoostColor !== '#ff0000' ||
    settings.environmentRightBoostColor !== '#0048ff' ||
    settings.environmentWhiteBoostColor !== '#b9b9b9'
  )
    return settings;
  return {
    ...settings,
    leftColor: DEFAULT_VIEWER_SETTINGS.leftColor,
    rightColor: DEFAULT_VIEWER_SETTINGS.rightColor,
    obstacleColor: DEFAULT_VIEWER_SETTINGS.obstacleColor,
    environmentLeftColor: DEFAULT_VIEWER_SETTINGS.environmentLeftColor,
    environmentRightColor: DEFAULT_VIEWER_SETTINGS.environmentRightColor,
    environmentWhiteColor: DEFAULT_VIEWER_SETTINGS.environmentWhiteColor,
    environmentLeftBoostColor: DEFAULT_VIEWER_SETTINGS.environmentLeftBoostColor,
    environmentRightBoostColor: DEFAULT_VIEWER_SETTINGS.environmentRightBoostColor,
    environmentWhiteBoostColor: DEFAULT_VIEWER_SETTINGS.environmentWhiteBoostColor,
  };
}

function migrateLegacyColorOverrides(settings: ViewerSettings): ViewerSettings {
  return {
    ...settings,
    obstacleColor: settings.leftColor,
    environmentLeftColor: settings.leftColor,
    environmentRightColor: settings.rightColor,
    environmentLeftBoostColor: settings.leftColor,
    environmentRightBoostColor: settings.rightColor,
  };
}

export function saveViewerSettings(settings: ViewerSettings, storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(storageKey, JSON.stringify(settings));
}

export function hexToRgb(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16) / 255,
    Number.parseInt(hex.slice(3, 5), 16) / 255,
    Number.parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

export function environmentForSettings(
  settings: Pick<
    ViewerSettings,
    'preferReplayEnvironment' | 'overrideEnvironment' | 'environmentOverrideId' | 'useMapEnvironment'
  >,
  mapEnvironmentId: string,
  replayEnvironmentId: string | undefined,
  usesChromaOrNoodle: boolean,
) {
  if (settings.overrideEnvironment) return settings.environmentOverrideId;
  if (settings.useMapEnvironment) return mapEnvironmentId;
  if (!usesChromaOrNoodle && settings.preferReplayEnvironment && replayEnvironmentId !== undefined)
    return replayEnvironmentId;
  return mapEnvironmentId;
}

export function colorOverride(
  settings: ViewerSettings,
  mapScheme?: InfoColorScheme,
  replayMetadata?: ReplayMetadata,
): InfoColorScheme | undefined {
  const customNotes: InfoColorScheme | undefined = settings.customColors
    ? {
        ...DEFAULT_COLORS,
        ...mapScheme,
        name: 'ChroViewer saber colors',
        overrideNotes: true,
        overrideLights: mapScheme?.overrideLights ?? false,
        supportsEnvironmentColorBoost: mapScheme?.supportsEnvironmentColorBoost ?? true,
        leftNote: hexToRgb(settings.leftColor),
        rightNote: hexToRgb(settings.rightColor),
        obstacle: hexToRgb(settings.obstacleColor),
        customColors: undefined,
      }
    : mapScheme;
  const notes = settings.preferReplayColors ? replayColorScheme(replayMetadata, customNotes) : customNotes;
  const lights: InfoColorScheme | undefined = settings.customEnvironmentColors
    ? {
        ...DEFAULT_COLORS,
        name: 'ChroViewer environment colors',
        overrideNotes: false,
        overrideLights: true,
        supportsEnvironmentColorBoost: true,
        environmentLeft: hexToRgb(settings.environmentLeftColor),
        environmentRight: hexToRgb(settings.environmentRightColor),
        environmentWhite: hexToRgb(settings.environmentWhiteColor),
        environmentLeftBoost: hexToRgb(settings.environmentLeftBoostColor),
        environmentRightBoost: hexToRgb(settings.environmentRightBoostColor),
        environmentWhiteBoost: hexToRgb(settings.environmentWhiteBoostColor),
      }
    : settings.preferReplayEnvironmentColors
      ? replayColorScheme(replayMetadata, mapScheme)
      : mapScheme;
  if (notes === lights) return notes;
  const noteCustom = notes?.customColors;
  const lightCustom = lights?.customColors;
  return {
    ...DEFAULT_COLORS,
    ...notes,
    name: 'ChroViewer colors',
    overrideNotes: notes?.overrideNotes ?? false,
    overrideLights: lights?.overrideLights ?? false,
    supportsEnvironmentColorBoost: lights?.supportsEnvironmentColorBoost ?? true,
    environmentLeft: lights?.environmentLeft ?? DEFAULT_COLORS.environmentLeft,
    environmentRight: lights?.environmentRight ?? DEFAULT_COLORS.environmentRight,
    environmentWhite: lights?.environmentWhite,
    environmentLeftBoost: lights?.environmentLeftBoost ?? DEFAULT_COLORS.environmentLeftBoost,
    environmentRightBoost: lights?.environmentRightBoost ?? DEFAULT_COLORS.environmentRightBoost,
    environmentWhiteBoost: lights?.environmentWhiteBoost,
    customColors:
      noteCustom === undefined && lightCustom === undefined
        ? undefined
        : {
            leftNote: noteCustom?.leftNote,
            rightNote: noteCustom?.rightNote,
            obstacle: noteCustom?.obstacle,
            environmentLeft: lightCustom?.environmentLeft ?? lightCustom?.leftNote,
            environmentRight: lightCustom?.environmentRight ?? lightCustom?.rightNote,
            environmentWhite: lightCustom?.environmentWhite,
            environmentLeftBoost:
              lightCustom?.environmentLeftBoost ?? lightCustom?.environmentLeft ?? lightCustom?.leftNote,
            environmentRightBoost:
              lightCustom?.environmentRightBoost ?? lightCustom?.environmentRight ?? lightCustom?.rightNote,
            environmentWhiteBoost: lightCustom?.environmentWhiteBoost,
          },
  };
}
