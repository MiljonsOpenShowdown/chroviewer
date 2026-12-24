// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-shell-play/src/cinema/{config,sources,scene,screen}.rs, changed for WebGL2/three.js
import { z } from 'zod';

/** Answers an H.264 MP4 without audio for a YouTube ID. */
const VIDEO_PROXY = 'https://ytproxy.beatleader.pro/';

type Vector = [number, number, number];

/** An entry of the config's `environment` list, in Unity's space. */
interface CinemaEnvironmentEdit {
  name: string;
  parentName?: string;
  active?: boolean;
  position?: Vector;
  rotation?: Vector;
  scale?: Vector;
}

/** Positions and Euler angles (degrees) are in Unity's space; undefined: the environment's own placement. */
export interface CinemaScreenConfig {
  position?: Vector;
  rotation?: Vector;
  height?: number;
  /** Degrees; undefined: an arc around the origin. */
  curvature?: number;
  subsurfaces: number;
  curveY: boolean;
  vignette: { oval: boolean; radius: number; softness: number };
  colorCorrection: {
    brightness: number;
    contrast: number;
    saturation: number;
    hue: number;
    exposure: number;
    gamma: number;
  };
  /** A black back that hides the environment behind the screen. */
  opaque: boolean;
  bloom: number;
  additional: { position: Vector; rotation: Vector; scale: Vector }[];
}

interface CinemaTiming {
  /** Milliseconds. */
  offset: number;
  playbackSpeed: number;
  loop: boolean;
  /** Seconds, for a video that does not tell its own. */
  duration: number;
  endVideoAt?: number;
}

export interface CinemaMap extends CinemaTiming {
  url: string;
  mapEnvironmentId: string;
  /** The environment that Cinema loads in its place. */
  environmentId: string;
  defaultEdits: boolean;
  edits: CinemaEnvironmentEdit[];
  screen: CinemaScreenConfig;
}

const number = z.number().optional().catch(undefined);
const text = z.string().optional().catch(undefined);
const flag = z.boolean().optional().catch(undefined);
const clamped = (min: number, max: number, fallback: number) =>
  z
    .number()
    .catch(fallback)
    .transform((value) => Math.min(Math.max(value, min), max));
const vectorOf = (axis: z.ZodType<number>) =>
  z
    .object({ x: axis, y: axis, z: axis })
    .transform(({ x, y, z: depth }): Vector => [x, y, depth])
    .optional()
    .catch(undefined);
const vector = vectorOf(z.number());
const looseVector = vectorOf(z.number().catch(0));
const vignetteSchema = z.object({ type: text, radius: clamped(0, 1, 1), softness: clamped(0, 1, 0.005) });
const colorCorrectionSchema = z.object({
  brightness: clamped(0, 2, 1),
  contrast: clamped(0, 5, 1),
  saturation: clamped(0, 5, 1),
  hue: clamped(-360, 360, 0),
  exposure: clamped(0, 5, 1),
  gamma: clamped(0, 5, 1),
});
const editSchema = z.object({
  name: z.string(),
  parentName: text,
  cloneFrom: text,
  active: flag,
  position: vector,
  rotation: vector,
  scale: vector,
});
const additionalScreenSchema = z.object({ position: looseVector, rotation: looseVector, scale: looseVector });

const configSchema = z.object({
  videoID: text,
  videoUrl: text,
  offset: z.number().catch(0),
  playbackSpeed: z.number().catch(1),
  loop: flag,
  duration: z.number().catch(0),
  endVideoAt: number,
  environmentName: text,
  disableDefaultModifications: flag,
  environment: z.array(editSchema.nullable().catch(null)).catch([]),
  screenPosition: looseVector,
  screenRotation: looseVector,
  screenHeight: number,
  screenCurvature: number,
  screenSubsurfaces: clamped(1, 512, 32).transform(Math.round),
  curveYAxis: flag,
  vignette: vignetteSchema.catch(vignetteSchema.parse({})),
  colorCorrection: colorCorrectionSchema.catch(colorCorrectionSchema.parse({})),
  transparency: flag,
  bloom: clamped(0, 2, 1),
  additionalScreens: z.array(additionalScreenSchema.catch({})).catch([]),
});

/** The environments that Cinema has a layout for; other maps get Big Mirror. */
const KEPT_ENVIRONMENTS = new Set(
  [
    'BigMirror',
    'Origins',
    'BTS',
    'KDA',
    'Rocket',
    'Dragons',
    'Dragons2',
    'LinkinPark',
    'Kaleidoscope',
    'GlassDesert',
    'Monstercat',
    'CrabRave',
    'Skrillex',
    'Weave',
    'Pyro',
    'EDM',
    'Lizzo',
  ].map((name) => `${name}Environment`),
);

function videoSource({ videoID, videoUrl = '' }: { videoID?: string; videoUrl?: string }) {
  const id =
    /^[\w-]{11}$/.exec(videoID?.trim() ?? '')?.[0] ??
    /^https?:\/\/(?:[\w-]+\.)*(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|(?:embed|shorts|live|v)\/)|youtu\.be\/)([\w-]{11})(?![\w-])/i.exec(
      videoUrl,
    )?.[1];
  if (id !== undefined) return `${VIDEO_PROXY}${encodeURIComponent(id)}?quality=720`;
  return /^https:\/\/[^?#]+\.(?:mp4|webm|m4v|mov|ogv)(?:[?#].*)?$/i.test(videoUrl) ? videoUrl : undefined;
}

/** From the text of cinema-video.json; undefined for a broken file or one without a video that can be played. */
export function createCinemaMap(json: string, mapEnvironmentId: string): CinemaMap | undefined {
  let value: unknown;
  try {
    // trim also takes a byte order mark away
    value = JSON.parse(json.trim());
  } catch (error) {
    console.warn('The Cinema file of the map is broken:', error);
    return undefined;
  }
  const config = configSchema.safeParse(value).data;
  const url = config && videoSource(config);
  if (config === undefined || url === undefined) return undefined;
  const { screenPosition, screenHeight, environment, environmentName = '', vignette } = config;
  const keepsEnvironment =
    environment.length > 0 ||
    screenPosition !== undefined ||
    screenHeight !== undefined ||
    KEPT_ENVIRONMENTS.has(mapEnvironmentId);
  const defaultEnvironment = keepsEnvironment ? mapEnvironmentId : 'BigMirrorEnvironment';
  return {
    url,
    offset: config.offset,
    playbackSpeed: config.playbackSpeed,
    loop: config.loop === true,
    duration: config.duration,
    endVideoAt: config.endVideoAt,
    mapEnvironmentId,
    environmentId: environmentName === '' ? defaultEnvironment : environmentName,
    defaultEdits: config.disableDefaultModifications !== true,
    edits: environment.flatMap((edit) => (edit === null || edit.cloneFrom !== undefined ? [] : [edit])),
    screen: {
      position: screenPosition,
      rotation: config.screenRotation,
      height: screenHeight,
      curvature: config.screenCurvature,
      subsurfaces: config.screenSubsurfaces,
      curveY: config.curveYAxis === true,
      vignette: {
        oval: ['oval', 'elliptical', 'ellipse'].includes(vignette.type?.toLowerCase() ?? ''),
        radius: vignette.radius,
        softness: vignette.softness,
      },
      colorCorrection: config.colorCorrection,
      opaque: config.transparency === false,
      bloom: config.bloom,
      additional: config.additionalScreens.map(({ position, rotation, scale }) => ({
        position: position ?? [0, 0, 0],
        rotation: rotation ?? [0, 0, 0],
        scale: scale ?? [1, 1, 1],
      })),
    },
  };
}

/**
 * Where the video is at a song time, and where it ends, in seconds. The time is below 0 before the video starts.
 * `videoDuration` is what the video itself tells, NaN before it is known.
 */
export function cinemaVideoTime(timing: CinemaTiming, songTime: number, videoDuration: number) {
  const duration = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : timing.duration;
  let time = songTime * timing.playbackSpeed + timing.offset / 1000;
  if (timing.loop && duration > 0) time = ((time % duration) + duration) % duration;
  const length = timing.loop || duration <= 0 ? Infinity : duration;
  return { time, end: Math.min(timing.endVideoAt ?? Infinity, length) };
}
