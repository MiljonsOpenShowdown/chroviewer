// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/vivify/parse.rs and crates/bsr-engine/src/vivify/load/mod.rs, changed for WebGL2/three.js
import { easing } from './animation/easing';
import { eventProviderBeat } from './animation/event-timing';
import { sampleVector4, vector4Points, type PointSampleContext, type Vector4Point } from './animation/point-definition';
import { createBpmConverter, customEventDuration, secondsToSongBpmTime, songBpmTimeToSeconds } from './beatmap/bpm';
import type { MapInfo } from './beatmap/info';
import type { BeatmapCustomDataValue, BpmEvent } from './beatmap/types';
import { EMPTY_NOODLE_BEATMAP, type NoodleBeatmapData } from './noodle-data';
import { parseVivifyAssign, type VivifyAssign } from './vivify-assign';
import { parseVivifyCameraProperties, type VivifyCameraEvent, type VivifyCameraWrite } from './vivify-camera';

type Json = Record<string, unknown>;
type Vector3Value = [number, number, number];

/** An InstantiatePrefab event. Positions and Euler angles (degrees) are in Unity's space. */
export interface VivifyPrefabEvent {
  time: number;
  /** DestroyObject's time. */
  destroyed?: number;
  asset: string;
  id?: string;
  tracks: string[];
  position?: Vector3Value;
  localPosition?: Vector3Value;
  rotation?: Vector3Value;
  localRotation?: Vector3Value;
  scale?: Vector3Value;
}

/** A SetAnimatorProperty event; time and duration in song seconds. */
export interface VivifyAnimatorEvent {
  time: number;
  duration: number;
  easing?: string;
  id: string;
  properties: { name: string; type: 'Bool' | 'Float' | 'Integer' | 'Trigger'; points: Vector4Point[] }[];
}

export type VivifyBlitOrder = 'BeforeMainEffect' | 'AfterMainEffect';

/** A Blit copies or draws a source texture into one or more targets. */
export interface VivifyBlitEvent {
  time: number;
  duration: number;
  asset: string | null;
  /** The pass of the material, -1 for all. */
  pass: number;
  priority: number;
  order: VivifyBlitOrder;
  source: string;
  destinations: string[];
}

/** A per-camera render texture declared by CreateScreenTexture. */
export interface VivifyScreenTexture {
  id: string;
  time: number;
  destroyed?: number;
  width?: number;
  height?: number;
  xRatio: number;
  yRatio: number;
  colorFormat?: string;
  filterMode?: string;
}

/** What the events write into one property of a material, in time order. */
export interface VivifyPropertyWrites {
  type: 'Color' | 'Float' | 'Vector' | 'Keyword';
  values: VivifySetting[];
  textures: { time: number; name: string }[];
}

/** One animated value of an event; time and duration in song seconds. */
interface VivifySetting {
  time: number;
  duration: number;
  easing?: string;
  points: Vector4Point[];
}

/** By Unity's RenderSettings value, each in time order. */
export type VivifyAmbientSettings = Partial<Record<'mode' | 'sky' | 'equator' | 'ground', VivifySetting[]>>;

/** RenderSettings.fogColor, fogDensity, fogStartDistance and fogEndDistance, each in time order. */
export type VivifyFogSettings = Partial<Record<'color' | 'density' | 'start' | 'end', VivifySetting[]>>;

/** By the name of the QualitySettings value, each in time order. */
export type VivifyShadowSettings = Record<
  | 'shadows'
  | 'shadowResolution'
  | 'shadowCascades'
  | 'shadowDistance'
  | 'shadowNearPlaneOffset'
  | 'shadowCascade2Split',
  VivifySetting[]
>;

/** bsr_vivify::pack::Request */
interface VivifyRequest {
  prefabs: string[];
  materials: string[];
  windows_crc: number | null;
  android_crc: number | null;
  shaders: null;
  game_version: null;
  keywords: [string, string][];
  textures: string[];
  pixel_lights: boolean;
}

type BundleFile = () => Promise<ArrayBuffer>;

/** A file of the map's archive or folder. */
interface VivifyFile {
  name: string;
  arrayBuffer?: BundleFile;
}

export interface VivifyMap {
  prefabs: VivifyPrefabEvent[];
  /** AssignObjectPrefab, in time order. */
  assigns: VivifyAssign[];
  /** In drawing order. */
  blits: VivifyBlitEvent[];
  /** By material, then by property. */
  materialWrites: Map<string, Map<string, VivifyPropertyWrites>>;
  /** SetGlobalProperty, by property. */
  globalWrites: Map<string, VivifyPropertyWrites>;
  animatorEvents: VivifyAnimatorEvent[];
  /** The difficulty's tracks, for prefabs on them. */
  noodle: NoodleBeatmapData;
  songBpm: number;
  ambient: VivifyAmbientSettings;
  fog: VivifyFogSettings;
  pixelLightCount: VivifySetting[];
  /** Realtime reflection probes are on above 0. */
  realtimeReflectionProbes: VivifySetting[];
  shadows: VivifyShadowSettings;
  quality?: Partial<Record<'softParticles' | 'anisotropicFiltering', VivifySetting[]>>;
  /** Rendering settings that are not applied. */
  unsupportedSettings: string[];
  /** Events that are not applied. */
  unsupportedEvents: string[];
  namedTextures: VivifyScreenTexture[];
  cameras: VivifyCameraEvent[];
  cameraWrites: ReadonlyMap<string, VivifyCameraWrite[]>;
  /** Textures declared by CreateCamera. */
  screenTextures: string[];
  request: VivifyRequest;
  windows2019Crc?: number;
  /** The map's own bundle files. */
  bundles: { windows2019?: BundleFile; windows?: BundleFile; android?: BundleFile };
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const object = (value: unknown): Json => (isObject(value) ? value : {});
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const strings = (value: unknown) =>
  typeof value === 'string' ? [value] : array(value).filter((entry) => typeof entry === 'string');

function vector3(value: unknown): Vector3Value | undefined {
  const [x, y, z] = array(value);
  return typeof x === 'number' && typeof y === 'number' && typeof z === 'number' ? [x, y, z] : undefined;
}

const propertyTypes = new Set(['Texture', 'Color', 'Float', 'Vector', 'Keyword']);

const ambientSettings: Partial<Record<string, keyof VivifyAmbientSettings>> = {
  ambientMode: 'mode',
  ambientSkyColor: 'sky',
  // the same Unity value under its other name
  ambientLight: 'sky',
  ambientEquatorColor: 'equator',
  ambientGroundColor: 'ground',
};

const fogSettings: Partial<Record<string, keyof VivifyFogSettings>> = {
  fogColor: 'color',
  fogDensity: 'density',
  fogStartDistance: 'start',
  fogEndDistance: 'end',
};

/** What base providers in settings are read from. The context takes beats, the settings have song seconds. */
export interface VivifyProviders {
  context: PointSampleContext;
  songBpm: number;
}

/** A running animation, else what was written last; undefined before any event. */
export function sampleVivifySetting(events: VivifySetting[] | undefined, time: number, providers?: VivifyProviders) {
  let running: VivifySetting | undefined;
  let last: VivifySetting | undefined;
  let written = -Infinity;
  for (const event of events ?? []) {
    if (event.time > time) break;
    const end = event.points.length > 1 ? event.time + event.duration : event.time;
    if (end > time) running = event;
    else if (end >= written) {
      last = event;
      written = end;
    }
  }
  const event = running ?? last;
  if (event === undefined) return undefined;
  const progress = event.duration > 0 ? Math.min((time - event.time) / event.duration, 1) : 1;
  // as for Noodle and Chroma: at the start of an event without a duration, held from the end of one with it
  const providerTime = eventProviderBeat(time, event.time, event.duration, 0);
  return sampleVector4(
    event.points,
    easing(progress, event.easing),
    providers?.context,
    providers && secondsToSongBpmTime(providerTime, providers.songBpm),
  );
}

/** The properties of a material event, or null where the mod drops the whole event. */
function properties(value: unknown) {
  if (!Array.isArray(value)) return null;
  const list = value.map(object);
  const valid = list.every(
    ({ id, type, value }) => typeof id === 'string' && propertyTypes.has(type as string) && value !== undefined,
  );
  return valid ? (list as { id: string; type: string; value: unknown }[]) : null;
}

/** The points of a number, vector or colour; none where the mod drops the whole event. */
function propertyPoints(type: string, value: unknown, definitions: Record<string, BeatmapCustomDataValue[]>) {
  if (type === 'Float' && typeof value === 'number') return vector4Points([value]);
  if (type !== 'Float' && Array.isArray(value) && !value.some((v) => Array.isArray(v) || typeof v === 'string')) {
    const [x = 0, y = 0, z = 0, w = type === 'Color' ? 1 : 0] = value.map(Number);
    return vector4Points([x, y, z, w]);
  }
  const points = vector4Points(value as BeatmapCustomDataValue, definitions);
  // a point definition of one point also holds the property until its event ends
  return points.length === 1 ? [...points, ...points] : points;
}

const blitOrders = new Set([
  'BeforeSkybox',
  'AfterSkybox',
  'BeforeOpaque',
  'AfterOpaque',
  'BeforeAlpha',
  'AfterAlpha',
  'BeforeMainEffect',
  'AfterMainEffect',
]);

/** The Vivify events of a difficulty file whose requirements name Vivify. */
function parseVivifyEvents(
  difficultyText: string,
  seconds: (beat: number) => number,
  durationSeconds: (beat: number, duration: number) => number,
) {
  const root = object(JSON.parse(difficultyText));
  const events = [
    ...array(object(root.customData).customEvents).map((event) => {
      const { b, t, d } = object(event);
      return { beat: b, type: t, data: d };
    }),
    ...array(object(root._customData)._customEvents).map((event) => {
      const { _time, _type, _data } = object(event);
      return { beat: _time, type: _type, data: _data };
    }),
  ]
    .map(({ beat, type, data }) => ({ beat: Number(beat) || 0, type, data: object(data) }))
    // stable: events at the same beat keep their file order
    .sort((left, right) => left.beat - right.beat);

  const prefabs: VivifyPrefabEvent[] = [];
  const assigns: VivifyAssign[] = [];
  const live = new Set<string>();
  const assets = new Set<string>();
  const materials = new Set<string>();
  const textures = new Set<string>();
  const keywords = new Map<string, [string, string]>();
  const pixelLightCount: VivifySetting[] = [];
  const realtimeReflectionProbes: VivifySetting[] = [];
  const shadows: VivifyShadowSettings = {
    shadows: [],
    shadowResolution: [],
    shadowCascades: [],
    shadowDistance: [],
    shadowNearPlaneOffset: [],
    shadowCascade2Split: [],
  };
  const quality = { softParticles: [], anisotropicFiltering: [] } as Record<
    'softParticles' | 'anisotropicFiltering',
    VivifySetting[]
  >;
  const qualitySettings: Partial<Record<string, VivifySetting[]>> = {
    pixelLightCount,
    realtimeReflectionProbes,
    ...shadows,
    ...quality,
  };
  const ambient: VivifyAmbientSettings = {};
  const fog: VivifyFogSettings = {};
  const unsupportedSettings = new Set<string>();
  const blits: VivifyBlitEvent[] = [];
  const materialWrites: VivifyMap['materialWrites'] = new Map();
  const unsupportedEvents = new Map<string, number>();
  const screenTextures = new Set<string>();
  const namedTextures: VivifyScreenTexture[] = [];
  const liveTextures = new Map<string, VivifyScreenTexture>();
  const cameras: VivifyCameraEvent[] = [];
  const liveCameras = new Map<string, VivifyCameraEvent>();
  const cameraWrites = new Map<string, VivifyCameraWrite[]>();
  const notApplied = (name: string) => unsupportedEvents.set(name, (unsupportedEvents.get(name) ?? 0) + 1);
  const cameraProperties = (data: unknown) => {
    const properties = parseVivifyCameraProperties(data);
    for (const mode of properties.depthTextureMode ?? []) {
      if (mode === 'DepthNormals' || mode === 'MotionVectors') notApplied(`camera ${mode} textures`);
    }
    if (properties.clearFlags === 'Depth' || properties.clearFlags === 'Nothing') {
      notApplied(`camera clear flags ${properties.clearFlags}`);
    }
    return properties;
  };
  const definitions = (object(root.customData).pointDefinitions ??
    Object.fromEntries(
      array(object(root._customData)._pointDefinitions)
        .map(object)
        .map(({ _name, _points }) => [_name, _points]),
    )) as Record<string, BeatmapCustomDataValue[]>;

  const renderingSettings = (beat: number, data: Json) => {
    const time = seconds(beat);
    const duration = seconds(beat + (Number(data.duration) || 0)) - time;
    for (const [category, settings] of Object.entries(data)) {
      if (category === 'duration' || category === 'easing') continue;
      for (const [key, value] of Object.entries(object(settings))) {
        const name = category === 'renderSettings' ? ambientSettings[key] : undefined;
        const fogName = category === 'renderSettings' ? fogSettings[key] : undefined;
        const quality = category === 'qualitySettings' ? qualitySettings[key] : undefined;
        const points = vector4Points(
          (typeof value === 'number' || typeof value === 'boolean' ? [Number(value)] : value) as BeatmapCustomDataValue,
          definitions,
        );
        // a category inside the other one: the game knows no such names
        if (category === 'qualitySettings' && (key === 'qualitySettings' || key === 'renderSettings')) continue;
        // the game has it off
        if (category === 'renderSettings' && key === 'fog' && (value === 0 || value === false)) continue;
        // no effect: Unity reads it for ambient light from a skybox only (see the mode below), and lens flares need a
        // FlareLayer, which no camera of the game has
        if (category === 'renderSettings' && /^(ambientIntensity|flareStrength|flareFadeSpeed)$/.test(key)) continue;
        // The current probe pass has no inter-reflections. Zero / one bounce asks for exactly that.
        if (
          category === 'renderSettings' &&
          key === 'reflectionBounces' &&
          typeof value === 'number' &&
          value >= 0 &&
          value <= 1
        )
          continue;
        // the viewer has its own smoothing
        if (category === 'qualitySettings' && key === 'antiAliasing') continue;
        // Stable Fit, the only one here
        if (category === 'qualitySettings' && key === 'shadowProjection' && value === 1) continue;
        if ((name === undefined && fogName === undefined && quality === undefined) || points.length === 0) {
          unsupportedSettings.add(`${category}.${key}`);
          continue;
        }
        // Flat (3) and Trilight (1) are known; Skybox and Custom need a probe
        if (name === 'mode' && points.some(({ value: [mode], expression }) => !expression && mode !== 1 && mode !== 3))
          unsupportedSettings.add('ambient light from a skybox or probe');
        const setting = { time, duration, easing: text(data.easing), points };
        if (quality !== undefined) quality.push(setting);
        else if (name !== undefined) (ambient[name] ??= []).push(setting);
        else if (fogName !== undefined) (fog[fogName] ??= []).push(setting);
      }
    }
  };

  const globalWrites: VivifyMap['globalWrites'] = new Map();
  const animatorEvents: VivifyAnimatorEvent[] = [];

  const materialProperties = (material: string, list: NonNullable<ReturnType<typeof properties>>) => {
    materials.add(material);
    for (const { id, type, value } of list) {
      if (type === 'Keyword') keywords.set(`${material}\n${id}`, [material, id]);
      if (type === 'Texture' && typeof value === 'string' && value !== '') textures.add(value.toLowerCase());
    }
  };

  /** A material of null is a global write. False where the mod drops the event. */
  const writeProperties = (material: string | null, beat: number, data: Json) => {
    const list = properties(data.properties);
    if (list === null) return false;
    const entries = list.map(({ id, type, value }) => ({
      id,
      type,
      value,
      points:
        type === 'Texture'
          ? undefined
          : type === 'Keyword'
            ? propertyPoints('Float', typeof value === 'boolean' ? Number(value) : value, definitions)
            : propertyPoints(type, value, definitions),
    }));
    if (entries.some(({ points }) => points?.length === 0)) return false;
    if (material !== null) materialProperties(material, list);
    const time = seconds(beat);
    const duration = durationSeconds(beat, Number(data.duration) || 0);
    const written =
      material === null ? globalWrites : (materialWrites.get(material) ?? new Map<string, VivifyPropertyWrites>());
    if (material !== null) materialWrites.set(material, written);
    for (const { id, type, value, points } of entries) {
      const writes = written.get(id) ?? { type: 'Float', values: [], textures: [] };
      written.set(id, writes);
      if (points === undefined) {
        const name = text(value)?.toLowerCase() ?? '';
        if (name !== '') textures.add(name);
        writes.textures.push({ time, name });
        continue;
      }
      if (writes.type !== 'Color') writes.type = type as VivifyPropertyWrites['type'];
      writes.values.push({ time, duration, easing: text(data.easing), points });
    }
    return true;
  };

  const animatorEvent = (beat: number, data: Json) => {
    const id = text(data.id);
    if (id === undefined) return;
    const list = array(data.properties)
      .map(object)
      .flatMap(({ id: name, type, value }): VivifyAnimatorEvent['properties'] => {
        if (typeof name !== 'string') return [];
        if (type !== 'Bool' && type !== 'Float' && type !== 'Integer' && type !== 'Trigger') return [];
        const given = value ?? (type === 'Trigger' ? true : undefined);
        if (given === undefined) return [];
        const points = propertyPoints('Float', typeof given === 'boolean' ? Number(given) : given, definitions);
        return points.length === 0 ? [] : [{ name, type, points }];
      });
    const duration = durationSeconds(beat, Number(data.duration) || 0);
    animatorEvents.push({ time: seconds(beat), duration, easing: text(data.easing), id, properties: list });
  };

  const blit = (asset: string | undefined, beat: number, data: Json) => {
    const { destination = '_Main' } = data;
    const order = text(data.order) ?? 'AfterMainEffect';
    if (!blitOrders.has(order) || (typeof destination !== 'string' && !Array.isArray(destination))) return;
    if (order !== 'BeforeMainEffect' && order !== 'AfterMainEffect') {
      notApplied(`Blit order ${order}`);
      return;
    }
    if (asset !== undefined) {
      if (data.properties !== undefined && !writeProperties(asset, beat, data)) return;
      materials.add(asset);
    }
    const source = text(data.source) ?? '_Main';
    const destinations = strings(destination).filter((name) => asset !== undefined || name !== source);
    if (destinations.length === 0) return;
    blits.push({
      time: seconds(beat),
      duration: durationSeconds(beat, Number(data.duration) || 0),
      asset: asset ?? null,
      pass: typeof data.pass === 'number' ? Math.trunc(data.pass) : -1,
      priority: typeof data.priority === 'number' ? Math.trunc(data.priority) : 0,
      order,
      source,
      destinations,
    });
  };

  for (const { beat, type, data } of events) {
    const asset = text(data.asset)?.toLowerCase();
    if (type === 'InstantiatePrefab') {
      const id = text(data.id);
      if (asset === undefined || (id !== undefined && live.has(id))) continue;
      if (id !== undefined) live.add(id);
      assets.add(asset);
      prefabs.push({
        time: seconds(beat),
        asset,
        id,
        tracks: strings(data.track),
        position: vector3(data.position),
        localPosition: vector3(data.localPosition),
        rotation: vector3(data.rotation),
        localRotation: vector3(data.localRotation),
        scale: vector3(data.scale),
      });
    } else if (type === 'DestroyObject' || type === 'DestroyPrefab') {
      for (const id of strings(data.id)) {
        live.delete(id);
        const prefab = prefabs.findLast((entry) => entry.id === id && entry.destroyed === undefined);
        if (prefab !== undefined) prefab.destroyed = seconds(beat);
        const target = liveTextures.get(id);
        if (target !== undefined) {
          target.destroyed = seconds(beat);
          liveTextures.delete(id);
        }
        const camera = liveCameras.get(id);
        if (camera !== undefined) {
          camera.destroyed = seconds(beat);
          liveCameras.delete(id);
        }
      }
    } else if (type === 'SetMaterialProperty') {
      if (asset !== undefined) writeProperties(asset, beat, data);
    } else if (type === 'SetGlobalProperty') {
      writeProperties(null, beat, data);
    } else if (type === 'SetAnimatorProperty') {
      animatorEvent(beat, data);
    } else if (type === 'Blit') {
      blit(asset, beat, data);
    } else if (type === 'CreateScreenTexture') {
      const id = text(data.id);
      if (id === undefined || id === '_Main' || liveTextures.has(id)) continue;
      const positive = (value: unknown) => (typeof value === 'number' && value > 0 ? value : undefined);
      const target = {
        id,
        time: seconds(beat),
        width: positive(data.width),
        height: positive(data.height),
        xRatio: positive(data.xRatio) ?? 1,
        yRatio: positive(data.yRatio) ?? 1,
        colorFormat: text(data.colorFormat),
        filterMode: text(data.filterMode),
      };
      namedTextures.push(target);
      liveTextures.set(id, target);
    } else if (type === 'CreateCamera') {
      const id = text(data.id);
      if (id === undefined || id === '_Main' || liveCameras.has(id)) continue;
      const texture = text(data.texture);
      const depthTexture = text(data.depthTexture);
      if (texture !== undefined) screenTextures.add(texture);
      if (depthTexture !== undefined) screenTextures.add(depthTexture);
      const camera = { id, time: seconds(beat), texture, depthTexture, properties: cameraProperties(data.properties) };
      cameras.push(camera);
      liveCameras.set(id, camera);
    } else if (type === 'SetCameraProperty') {
      const id = text(data.id) ?? '_Main';
      const writes = cameraWrites.get(id) ?? [];
      writes.push({ time: seconds(beat), properties: cameraProperties(data.properties) });
      cameraWrites.set(id, writes);
    } else if (type === 'AssignObjectPrefab') {
      for (const assign of parseVivifyAssign(data, seconds(beat))) {
        assigns.push(assign);
        if (assign.asset !== null) (assign.trail === undefined ? assets : materials).add(assign.asset);
      }
    } else if (type === 'SetRenderingSettings') {
      renderingSettings(beat, data);
      const skybox = text(object(data.renderSettings).skybox);
      if (skybox) materials.add(skybox.toLowerCase());
    }
  }

  // only a skybox reads the sun
  const hasSkybox = events.some(
    ({ type, data }) => type === 'SetRenderingSettings' && text(object(data.renderSettings).skybox),
  );
  if (!hasSkybox) unsupportedSettings.delete('renderSettings.sun');
  // The game's default reflection is black without a skybox. Its resolution changes no samples.
  if (!hasSkybox) unsupportedSettings.delete('renderSettings.defaultReflectionResolution');

  const supportedTargets = new Set(['_Main', ...namedTextures.map(({ id }) => id)]);
  const cameraSources = new Set(cameras.map(({ id }) => id));
  for (const { source, destinations, asset, time } of blits) {
    const missingSource = !supportedTargets.has(source) && !screenTextures.has(source) && !cameraSources.has(source);
    const missingDestinations = destinations.filter((name) => !supportedTargets.has(name));
    if (missingSource || missingDestinations.length > 0) {
      notApplied('Blits with unavailable screen textures');
      const describe = (name: string) => JSON.stringify(name.slice(0, 60));
      const context = `at ${String(time)} s (${asset === null ? 'copy' : describe(asset)})`;
      if (missingSource) notApplied(`Blit source ${describe(source)} unavailable ${context}`);
      for (const name of missingDestinations) notApplied(`Blit destination ${describe(name)} unavailable ${context}`);
    }
  }

  return {
    prefabs,
    assigns,
    prefabNames: [...assets].sort(),
    materials: [...materials].sort(),
    textures: [...textures].sort(),
    keywords: [...keywords].sort(([left], [right]) => (left < right ? -1 : 1)).map(([, pair]) => pair),
    pixelLightCount,
    realtimeReflectionProbes,
    shadows,
    quality,
    ambient,
    fog,
    unsupportedSettings: [...unsupportedSettings].sort(),
    // stable: the same priority keeps the order of the events
    blits: blits.sort((left, right) => right.priority - left.priority),
    materialWrites,
    globalWrites,
    animatorEvents,
    namedTextures,
    cameras,
    cameraWrites,
    screenTextures: [...screenTextures],
    unsupportedEvents: [...unsupportedEvents].map(([name, count]) => `${name} (${String(count)})`),
  };
}

export function createVivifyMap(
  difficultyText: string,
  bpmEvents: BpmEvent[],
  info: Pick<MapInfo, 'beatsPerMinute' | 'assetBundle'>,
  files: VivifyFile[],
  noodle: NoodleBeatmapData = EMPTY_NOODLE_BEATMAP,
): VivifyMap {
  const songBpmTime = createBpmConverter(bpmEvents, info.beatsPerMinute);
  const events = parseVivifyEvents(
    difficultyText,
    (beat) => songBpmTimeToSeconds(songBpmTime(beat), info.beatsPerMinute),
    (beat, duration) =>
      songBpmTimeToSeconds(customEventDuration(bpmEvents, beat, duration, info.beatsPerMinute), info.beatsPerMinute),
  );
  const own = (name: string) => files.find((file) => file.name.toLowerCase() === name)?.arrayBuffer;
  return {
    prefabs: events.prefabs,
    assigns: events.assigns,
    blits: events.blits,
    materialWrites: events.materialWrites,
    globalWrites: events.globalWrites,
    animatorEvents: events.animatorEvents,
    noodle,
    songBpm: info.beatsPerMinute,
    ambient: events.ambient,
    fog: events.fog,
    pixelLightCount: events.pixelLightCount,
    realtimeReflectionProbes: events.realtimeReflectionProbes,
    shadows: events.shadows,
    quality: events.quality,
    unsupportedSettings: events.unsupportedSettings,
    unsupportedEvents: events.unsupportedEvents,
    namedTextures: events.namedTextures,
    cameras: events.cameras,
    cameraWrites: events.cameraWrites,
    screenTextures: events.screenTextures,
    request: {
      prefabs: events.prefabNames,
      materials: events.materials,
      windows_crc: info.assetBundle?.windows ?? null,
      android_crc: info.assetBundle?.android ?? null,
      shaders: null,
      game_version: null,
      keywords: events.keywords,
      textures: events.textures,
      // an Important light needs the ForwardAdd passes at every pixelLightCount, and only the bundle knows the lights
      pixel_lights: true,
    },
    windows2019Crc: info.assetBundle?.windows2019,
    bundles: {
      windows2019: own('bundlewindows2019.vivify'),
      windows: own('bundlewindows2021.vivify'),
      android: own('bundleandroid2021.vivify'),
    },
  };
}
