// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/{frame,instances,uniforms}/, changed for WebGL2/three.js
import {
  Box3,
  CullFaceBack,
  CullFaceFront,
  DoubleSide,
  Frustum,
  Matrix4,
  Mesh,
  Object3D,
  type PerspectiveCamera,
  Quaternion,
  type Scene,
  Vector3,
  type Texture,
  type WebGLRenderer,
} from 'three';

import type { PointSampleContext } from '../../core/animation/point-definition';
import type { SongAudio } from '../../core/clock/song-clock';
import type { ColorScheme } from '../../core/colors';
import { VivifyAssignments } from '../../core/vivify-assign';
import { vivifyCullingAccepts, type VivifyCulling } from '../../core/vivify-camera';
import {
  sampleVivifySetting,
  type VivifyMap,
  type VivifyProviders,
  type VivifyShadowSettings,
} from '../../core/vivify-data';
import type { FogUniforms } from '../bloomfog/pipeline';
import { DEPTH_TEXTURE_LAYER } from '../mirror/planar-mirror';
import type { VivifyPack } from './pack';
import { PrefabAnimation } from './prefab-animation';
import { loadVivify, VivifyDownloadError } from './vivify-assets';
import { readsMissingScreen, unsupportedVivifyScreenTextures, vivifyBlitMaterials, VivifyBlits } from './vivify-blits';
import { VivifyCameras } from './vivify-cameras';
import { unsupportedVivifyComponents, VivifyLods, vivifyPrefabDraws } from './vivify-components';
import { VivifyDepth } from './vivify-depth';
import { acquireVivifyGpu, SHADOWS_ONLY, vivifyLoadSteps, type VivifyDraw, type VivifyGpu } from './vivify-gpu';
import { vivifyGrabName, VivifyGrabs } from './vivify-grabs';
import {
  hasVivifyPixelLights,
  setVivifyAmbient,
  setVivifyFog,
  unsupportedVivifyLights,
  VivifyLighting,
} from './vivify-lights';
import {
  vivifyObjectParent,
  VivifyObjectProperties,
  VivifyTrailGeometry,
  type DrawVivifyGameplay,
  type DrawVivifyObject,
  type VivifyObjectPose,
} from './vivify-objects';
import { hasVivifyParticles, unsupportedVivifyParticles, VivifyParticles } from './vivify-particles';
import type { VivifyParticleSlot } from './vivify-particles-gpu';
import { VivifyPointShadows, type VivifyPointShadow } from './vivify-point-shadows';
import {
  hasVivifyCameras,
  placeVivifyCamera,
  unsupportedVivifyCameras,
  VivifyPrefabCameras,
  type VivifyCameraInstance,
  type VivifyPrefabCamera,
} from './vivify-prefab-cameras';
import { hasVivifyProbes, unsupportedVivifyProbes, VivifyProbes, type VivifyProbe } from './vivify-probes';
import { vivifyProjectorMatrices } from './vivify-projectors';
import { vivifyAnimatorInputs, VivifyPropertyValues } from './vivify-property-values';
import { vivifyRenderOrder } from './vivify-render-state';
import {
  castsInto,
  fitVivifyShadows,
  GAME_SHADOWS,
  MAX_CASCADES,
  VivifyShadows,
  type VivifyShadowFrame,
} from './vivify-shadows';
import type { VivifySkin } from './vivify-skin';
import { vivifyRenderTexture, type VivifyRenderTexture } from './vivify-textures';
import { vivifyPrefabTrackPlacement } from './vivify-tracks';
import {
  vivifyBlockMemory,
  vivifyBlockProperties,
  writeVivifyBlock,
  writeVivifyProperty,
  type VivifyBlockPlan,
  type VivifyInverse,
} from './vivify-uniforms';
import { hasVivifyVideos, unsupportedVivifyVideos, VivifyVideos } from './vivify-videos';

interface ShaderDraw {
  draw: Pick<VivifyDraw, 'shader'>;
  /** By binding point: the place in the buffer, and what the animators or events write there. */
  offsets: Uint32Array;
  animated: ReturnType<typeof vivifyBlockProperties>;
}

/** A draw of one instance. */
interface Part extends ShaderDraw {
  draw: VivifyDraw;
  mesh: Mesh;
  swap: PrefabAnimation['materialSlots'][number] | undefined;
  particle: VivifyParticleSlot | undefined;
  skin: VivifySkin | undefined;
  /** The reflection probe of its materials in this view. */
  probe?: VivifyProbe;
  /** The shadow map of its point light. */
  shadowCube?: Texture | null;
  lightBounds?: Box3;
  /** VivifyDraw.cullBounds, if nothing of it shows where they are out of view. */
  cullBounds?: Box3;
  /** Of a ForwardAdd draw: one part for each light, this one first. */
  lights?: Part[];
  /** Of a ShadowCaster draw: one part for each cascade, and then each face of a cube map, that it was in. */
  shadows?: (Part | undefined)[];
  /** Of a ShadowCaster draw: its entry in the casters. */
  caster?: Caster;
  projectorVolume?: Matrix4;
}

/** What throws a shadow, with its place in Unity's space. */
interface Caster {
  part: Part;
  world: Matrix4;
  inverse: VivifyInverse | undefined;
  bounds: Box3 | undefined;
  layer: number;
}

/** What the world matrices of an instance were calculated from, by node. */
interface PlacedNodes {
  position: Float32Array;
  rotation: Float32Array;
  scale: Float32Array;
  /** The matrix that the nodes without a parent are in. */
  parent: number[];
  /** 0 where the matrix is older than these values. */
  valid: Uint8Array;
  /** 1 where the last placement changed the matrix. */
  moved: Uint8Array;
  /** Of the nodes that something was drawn at. */
  inverses: (VivifyInverse | undefined)[];
}

interface Instance {
  animation: PrefabAnimation;
  tracks?: readonly string[];
  /** The song time that the animation, the matrices and the bones hold, and whether it shows then. */
  sampled?: number;
  shown?: boolean;
  root: Object3D;
  worlds: Matrix4[];
  placed: PlacedNodes;
  parts: Part[];
  /** Its index in the particle module, -1 for none. */
  particles: number;
  skins: VivifySkin[];
  /** Another object when a matrix of an instance with skins changed. */
  pose: object;
  lods: VivifyLods;
  /** The parent of an assigned gameplay object. */
  parent: Matrix4 | undefined;
}

interface AssignedInstance {
  instance: Instance;
  properties: VivifyObjectProperties;
  parent: Matrix4;
  start: number;
}

interface ObjectPool {
  entries: AssignedInstance[];
  used: number;
}

interface AssignedTrail {
  geometry: VivifyTrailGeometry;
  properties: VivifyObjectProperties;
  parts: Part[];
}

/** A texture slot that events write. */
interface SwitchedTexture {
  material: number;
  texture: VivifyDraw['shader']['textures'][number];
}

/** A prefab's camera, for which a frame is attached. */
export interface VivifyCameraView {
  mask: number;
  /** What it draws into, which it cannot see; undefined for the headset. */
  texture?: VivifyRenderTexture;
  /** The height of the whole target; the camera can fill a part of it. */
  height: number;
  /** It is a face of a reflection probe. */
  probe?: boolean;
  vertexLit?: boolean;
}

const FRAME_BLOCK_SIZE = 16;
const MAX_TRAIL_ROWS = 4096;
const MAX_HALF_FLOAT = 65504;
/** ShadowCastingMode of a renderer whose back faces cast too. */
const TWO_SIDED = 2;
/** The game's layer of the sabers. */
const SABER_LAYER = 12;

const position = new Vector3();
const previousWorld = new Matrix4();
const rotation = new Quaternion();
const scale = new Vector3();
const eye = new Vector3();
const identity = new Matrix4();
/** Differs from every parent. */
const noParent = new Matrix4().multiplyScalar(NaN);
const cameraWorld = new Matrix4();
const projection = new Matrix4();
const probeBounds = new Box3();
const viewFrustum = new Frustum();
const shadowBounds = new Box3();
const shadowClip = new Matrix4();
const shadowFrustum = new Frustum();

const pastParent = new Matrix4();

const reportedMaps = new WeakSet<VivifyMap>();
const reportedAssets = new WeakSet<VivifyMap>();
const reportedGpu = new WeakSet<VivifyGpu>();

function reportUnsupported(missing: string[]) {
  if (missing.length > 0) console.info(`Vivify: this map also has what is not drawn yet: ${missing.join('; ')}`);
}

/** What the animations and property events of a map ask for that is not played. */
function unsupportedMovement(map: VivifyMap, pack: VivifyPack) {
  const count = (label: string, amount: number) => (amount > 0 ? [`${label} (${String(amount)})`] : []);
  const targets = pack.clips.flatMap((clip) => clip.curves.map(({ target }) => target));
  const ids = new Set(map.prefabs.map(({ id }) => id));
  const onBlits = map.blits.flatMap(({ asset }) =>
    asset === null ? [] : [...(map.materialWrites.get(asset)?.values() ?? [])],
  );
  return [
    ...count('other animation curves', targets.filter((t) => typeof t !== 'string' && 'Other' in t).length),
    ...count(
      'root motion curves of humanoid clips',
      Object.values(pack.prefabs).some((nodes) => nodes.some(({ animator }) => animator?.apply_root_motion === true))
        ? targets.filter((t) => typeof t !== 'string' && 'Human' in t && t.Human < 7).length
        : 0,
    ),
    ...count('animator events without a prefab', map.animatorEvents.filter(({ id }) => !ids.has(id)).length),
    ...count('global keywords', [...map.globalWrites.values()].filter(({ type }) => type === 'Keyword').length),
    ...count('keywords of post-processing materials', onBlits.filter(({ type }) => type === 'Keyword').length),
  ];
}

/** Unity's automatic lights are pixel lights when the pixel light count is above 0. */
const automaticPixelLights = (map: VivifyMap) =>
  map.pixelLightCount.some(({ points }) =>
    points.some(({ value, expression }) => value[0] > 0 || expression !== undefined),
  );

const isSeen = (mask: number | undefined, layer: number) => mask === undefined || ((mask >>> layer) & 1) === 1;

const showsPicture = ({ own, written }: SwitchedTexture['texture']) =>
  [own, ...written.values()].some((texture) => vivifyRenderTexture(texture) !== undefined);

function hidePart({ mesh, lights }: Part) {
  mesh.visible = false;
  if (lights !== undefined) for (const { mesh } of lights) mesh.visible = false;
}

/** What a map asks for that is not drawn yet. */
function unsupported(map: VivifyMap, pack: VivifyPack, assets: readonly string[]) {
  const nodes = assets.flatMap((asset) => pack.prefabs[asset] ?? []);
  const renderers = nodes.flatMap((node) => node.renderers);
  const count = (label: string, amount: number) => (amount > 0 ? [`${label} (${String(amount)})`] : []);
  const materials = new Set(renderers.flatMap((renderer) => renderer.materials));
  const { prefabs, materials: used } = map.request;
  const blits = new Set(map.blits.flatMap(({ asset }) => (asset === null ? [] : [asset])));
  const trails = new Set(
    map.assigns.flatMap(({ asset, trail }) => (asset !== null && trail !== undefined ? [asset] : [])),
  );
  for (const asset of [...blits, ...trails]) materials.add(pack.materialNames[asset] ?? null);
  const missingScreen = readsMissingScreen(pack);
  return [
    ...count('custom notes, sabers and debris', prefabs.filter((asset) => !assets.includes(asset)).length),
    ...count(
      'other requested materials',
      used.filter(
        (asset) =>
          !blits.has(asset) &&
          !trails.has(asset) &&
          !map.materialWrites.has(asset) &&
          !materials.has(pack.materialNames[asset] ?? -1),
      ).length,
    ),
    ...unsupportedMovement(map, pack),
    ...count(
      'materials that read the normals of the camera',
      pack.materials.filter(({ passes }, i) => materials.has(i) && passes.some(missingScreen)).length,
    ),
    ...unsupportedVivifyParticles(nodes, pack.clips),
    ...unsupportedVivifyLights(nodes, automaticPixelLights(map)),
    ...unsupportedVivifyProbes(nodes),
    ...unsupportedVivifyCameras(nodes),
    ...unsupportedVivifyComponents(nodes),
    ...unsupportedVivifyVideos(pack, assets, new Set(map.prefabs.map(({ asset }) => asset))),
    ...count('meshes of the game', renderers.filter(({ mesh }) => mesh !== null && 'Game' in mesh).length),
    ...count(
      'GrabPass on Blit materials',
      [...blits].filter((asset) => (pack.materials[pack.materialNames[asset] ?? -1]?.grabs?.length ?? 0) > 0).length,
    ),
  ];
}

/** The prefabs of a Vivify map in one view. Everything shown is a function of the song time. */
export class VivifyScene {
  readonly cameras: VivifyCameras | null;
  grabs: VivifyGrabs | undefined;
  private grabNames: ReadonlySet<string> | undefined;
  private frameTime = 0;
  private readonly root = new Object3D();
  private readonly lighting = new VivifyLighting();
  private readonly assets: string[];
  private readonly assignedAssets: Set<string>;
  private readonly trailMaterials: string[];
  private readonly hasCopies: boolean;
  private assignments: VivifyAssignments | null = null;
  private readonly objectPools = new Map<string, ObjectPool>();
  /** The assigned prefabs with particle systems, and their instances in the particle module. */
  private readonly particleAssets = new Set<string>();
  private readonly emitting: Instance[] = [];
  private readonly activeObjects: AssignedInstance[] = [];
  /** The prefabs and then the gameplay objects of this frame. */
  private readonly frameInstances: Instance[] = [];
  private readonly projectorParts: Part[] = [];
  private readonly trailPools = new Map<string, { entries: AssignedTrail[]; used: number }>();
  private readonly activeTrails: AssignedTrail[] = [];
  private objectTime = 0;
  private objectCulling: VivifyCulling | null | undefined;
  private loaded: { pack: VivifyPack; release: () => void } | null = null;
  private gpu: { renderer: WebGLRenderer; resources: VivifyGpu; release: () => void } | null = null;
  private instances: Instance[] = [];
  private blits: VivifyBlits | null = null;
  private particles: VivifyParticles | null = null;
  private videos: VivifyVideos | null = null;
  private properties: VivifyPropertyValues | null = null;
  private textures: SwitchedTexture[] = [];
  /** The cameras of the prefabs; null without one. */
  prefabCameras: VivifyPrefabCameras | null = null;
  /** The reflection probes of the prefabs; null without one. */
  probes: VivifyProbes | null = null;
  /** The parts that can show a RenderTexture. */
  private pictureParts: { instance: Instance; part: Part }[] = [];
  /** Of the main camera and of the prefab cameras, made when something first reads it. */
  private readonly depths = new Map<'main' | 'prefab', VivifyDepth>();
  /** Whether something in this frame reads the camera's depth. */
  private depthRead = false;
  private shadows: VivifyShadows | null = null;
  /** The shadows of the main light in this frame; undefined without. */
  private shadow: VivifyShadowFrame | undefined;
  private pointMaps: VivifyPointShadows | null = null;
  /** The shadows of the point lights in this frame. */
  private pointShadows: VivifyPointShadow[] = [];
  /** The layers that each of these shadows is of. */
  private shadowMasks: number[] = [];
  /** What throws them. */
  private readonly casters: Caster[] = [];
  /** Of the parts out of view in this frame: the first one drawn of each shader with a GrabPass. */
  private readonly firstGrabs = new Map<VivifyDraw['shader'], Part>();
  /** The probe that the uniform values are of in this frame; null before the first one. */
  private valuesProbe: VivifyProbe | undefined | null = null;
  private ready = false;
  private disposed = false;
  /** What is not drawn, for the report. */
  private readonly messages = new Set<string>();

  private buffer: WebGLBuffer | null = null;
  private memory = vivifyBlockMemory(new ArrayBuffer(1 << 16));
  private used = 0;
  private alignment = 256;
  /** By plan: the offset of a shared block in this frame, 0 for not written yet. */
  private sharedOffsets = new Uint32Array();

  private readonly settingProviders: VivifyProviders | undefined;

  constructor(
    private readonly map: VivifyMap,
    private readonly providers?: PointSampleContext,
    private readonly fog?: FogUniforms,
    private onReport?: (messages: string[]) => void,
  ) {
    this.settingProviders = providers && { context: providers, songBpm: map.songBpm };
    this.cameras = map.cameras.length > 0 || map.cameraWrites.has('_Main') ? new VivifyCameras(map) : null;
    this.assignedAssets = new Set(
      map.assigns.flatMap(({ asset, trail }) => (asset !== null && trail === undefined ? [asset] : [])),
    );
    this.trailMaterials = [
      ...new Set(map.assigns.flatMap(({ asset, trail }) => (asset !== null && trail !== undefined ? [asset] : []))),
    ].sort();
    this.assets = [...new Set([...map.prefabs.map(({ asset }) => asset), ...this.assignedAssets])].sort();
    this.hasCopies = map.blits.some(({ asset }) => asset === null);
    const missing = [...map.unsupportedEvents, ...unsupportedVivifyScreenTextures(map)];
    // one report message for each setting, so that the list groups maps by it
    this.note([...missing, ...map.unsupportedSettings.map((setting) => `rendering setting ${setting}`)]);
    if (map.unsupportedSettings.length > 0) missing.push(`rendering settings (${map.unsupportedSettings.join(', ')})`);
    if (!reportedMaps.has(map)) {
      reportedMaps.add(map);
      reportUnsupported(missing);
    }
    void this.load();
  }

  private note(messages: Iterable<string>) {
    for (const message of messages) this.messages.add(message);
  }

  private noteFailure(what: string, error: unknown) {
    this.messages.add(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }

  private sendReport() {
    this.onReport?.([...this.messages]);
    this.onReport = undefined;
  }

  private async load() {
    if (
      this.assets.length === 0 &&
      this.trailMaterials.length === 0 &&
      this.map.blits.every(({ asset }) => asset === null)
    ) {
      this.sendReport();
      return;
    }
    // not called for a download that failed: then nothing is reported
    const loaded = await loadVivify(this.map, (error) => {
      if (this.disposed) return;
      this.noteFailure('Vivify is off', error);
      this.sendReport();
    });
    if (this.disposed) loaded?.release();
    else {
      this.loaded = loaded;
      if (loaded?.partial) this.onReport = undefined;
    }
  }

  private async prepare(renderer: WebGLRenderer, pack: VivifyPack) {
    const properties = new VivifyPropertyValues(this.map, pack, this.settingProviders);
    this.properties = properties;
    const blits = vivifyBlitMaterials(this.map);
    const grabNames = new Set(
      pack.materials.flatMap(({ grabs }) => (grabs ?? []).map(({ name }) => vivifyGrabName(name))),
    );
    const namedTextures = new Set([
      ...this.map.namedTextures.map(({ id }) => id),
      ...this.map.screenTextures,
      ...grabNames,
    ]);
    const { gpu: resources, release } = acquireVivifyGpu(
      renderer,
      pack,
      this.assets,
      blits,
      properties,
      this.assignedAssets.size > 0,
      this.trailMaterials,
      [...namedTextures].sort(),
      hasVivifyPixelLights(
        this.assets.flatMap((asset) => pack.prefabs[asset] ?? []),
        automaticPixelLights(this.map),
      ),
    );
    const gpu = { renderer, resources, release };
    this.gpu = gpu;
    const works = await resources.ready;
    if (this.gpu !== gpu) return;
    if (!works) {
      // without a failure the context was lost
      if (resources.failure !== undefined) {
        this.note(resources.problems);
        this.noteFailure('Vivify is off', resources.failure);
        this.sendReport();
      }
      return;
    }
    if (resources.readsDepth || resources.readsShadows) {
      const depth = new VivifyDepth();
      this.depths.set('main', depth);
      depth.compile(renderer);
    }
    if (resources.readsShadows) {
      this.shadows = new VivifyShadows();
      this.shadows.compile(renderer);
    }
    let particles: VivifyParticles | null = null;
    if (hasVivifyParticles(pack, this.assets)) {
      particles = await VivifyParticles.load(pack, renderer).catch((error: unknown) => {
        console.warn('Vivify particle systems are off for this map:', error);
        if (error instanceof VivifyDownloadError) this.onReport = undefined;
        else this.noteFailure('Vivify particle systems are off', error);
        return null;
      });
      if (this.gpu !== gpu) return;
      this.particles = particles;
    }
    const available = new Set(
      [...this.assignedAssets].filter((asset) =>
        resources.draws.get(asset)?.some(({ particle }) => particle === undefined || particles !== null),
      ),
    );
    const availableTrails = this.trailMaterials.filter((asset) => (resources.trailDraws.get(asset)?.length ?? 0) > 0);
    const supported = new Set([...available, ...availableTrails]);
    if (supported.size > 0) this.assignments = new VivifyAssignments(this.map.assigns, (asset) => supported.has(asset));
    const missing = unsupported(this.map, pack, this.assets);
    for (const asset of this.assignedAssets) {
      // a prefab with nothing that draws or lights is no gap; one that is not in the bundle stays reported
      const nodes = pack.prefabs[asset];
      if (!available.has(asset) && (nodes === undefined || vivifyPrefabDraws(nodes)))
        missing.push(`assigned prefab ${asset} has no drawable meshes`);
      if (hasVivifyParticles(pack, [asset])) {
        if (particles === null) missing.push(`particles on assigned prefab ${asset}`);
        else this.particleAssets.add(asset);
      }
      if (hasVivifyProbes(pack.prefabs[asset])) missing.push(`reflection probes on assigned prefab ${asset}`);
    }
    for (const asset of this.trailMaterials)
      if (!supported.has(asset)) missing.push(`assigned saber trail ${asset} has no drawable material`);
    // only the sabers have a known past
    const followers = this.map.assigns.some(
      ({ asset, slot }) =>
        asset !== null &&
        !slot.endsWith('Saber') &&
        this.particleAssets.has(asset) &&
        pack.prefabs[asset]?.some(
          ({ particle }) =>
            (particle as { tag?: { moveWithTransform?: number } } | null | undefined)?.tag?.moveWithTransform === 1,
        ),
    );
    if (followers) missing.push('world space particles of assigned notes and debris, which move with them');
    if (this.map.assigns.some(({ trail }) => (trail?.granularity ?? 0) > MAX_TRAIL_ROWS))
      missing.push(`saber trails with more than ${String(MAX_TRAIL_ROWS)} rows`);
    this.note(missing);
    if (!reportedAssets.has(this.map)) {
      reportedAssets.add(this.map);
      reportUnsupported(missing);
    }
    this.note(resources.problems);
    if (!reportedGpu.has(resources)) {
      reportedGpu.add(resources);
      reportUnsupported([...resources.problems]);
    }
    const step = vivifyLoadSteps();
    const instances: Instance[] = [];
    // from here on, so that a stop of the loading releases their skins
    this.instances = instances;
    const cameraInstances: VivifyCameraInstance[] = [];
    const probeInstances: VivifyCameraInstance[] = [];
    const videoInstances: VivifyCameraInstance[] = [];
    for (const [index, event] of this.map.prefabs.entries()) {
      const draws = resources.draws.get(event.asset) ?? [];
      const inputs = vivifyAnimatorInputs(this.map.animatorEvents, event, pack, this.settingProviders);
      const placeRoot = vivifyPrefabTrackPlacement(this.map, event, this.providers);
      const handle = particles?.add(event, inputs, placeRoot) ?? -1;
      const lit = pack.prefabs[event.asset]?.some(({ lights }) => (lights?.length ?? 0) > 0) === true;
      const hasCameras = hasVivifyCameras(pack.prefabs[event.asset]);
      const hasProbes = hasVivifyProbes(pack.prefabs[event.asset]);
      const hasVideos = hasVivifyVideos(pack, pack.prefabs[event.asset]);
      if (draws.length > 0 || handle >= 0 || lit || hasCameras || hasProbes || hasVideos) {
        const animation = new PrefabAnimation(pack, event, inputs, placeRoot);
        const instance = this.createInstance(
          animation,
          draws,
          resources,
          handle,
          properties,
          `${String(index)}/${event.asset}`,
        );
        instance.tracks = event.tracks;
        const sampled: VivifyCameraInstance = {
          animation,
          worlds: instance.worlds,
          span: [event.time, event.destroyed ?? Infinity],
          sample: (time) => this.sample(instance, time),
        };
        if (hasCameras) cameraInstances.push(sampled);
        if (hasProbes) probeInstances.push(sampled);
        if (hasVideos) videoInstances.push(sampled);
        instances.push(instance);
      }
      await step();
      if (this.gpu !== gpu) return;
    }
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const textures = new Map<object, SwitchedTexture>();
    for (const draw of [...resources.draws.values(), ...resources.trailDraws.values(), resources.projectors].flat()) {
      for (const texture of draw.shader.textures) {
        if (texture.written.size > 0 || (texture.is2D && namedTextures.has(texture.name))) {
          textures.set(texture.uniform, { material: draw.material, texture });
        }
      }
    }
    this.textures = [...textures.values()];
    this.root.clear();
    // one instance of each, so that its shaders are made now and not at the first object
    for (const asset of this.particleAssets) {
      const slot = this.map.assigns.find((assign) => assign.asset === asset && assign.trail === undefined)?.slot;
      const key = `${asset}#${String(slot)}#0`;
      this.objectPools.set(key, { entries: [this.createAssigned(pack, asset, key, resources, properties)], used: 0 });
    }
    // one of each, so that the first gameplay object does not wait for it; before the probes and cameras, which
    // MapView draws as soon as they are there
    for (const asset of available) {
      if (this.particleAssets.has(asset)) continue;
      const assigned = this.createAssigned(pack, asset, asset, resources, properties);
      assigned.instance.root.visible = false;
      this.objectPools.set(asset, { entries: [assigned], used: 0 });
      await step();
      if (this.gpu !== gpu) return;
    }
    particles?.prepare();
    if (cameraInstances.length > 0) {
      this.pictureParts = instances.flatMap((instance) =>
        instance.parts
          .filter(({ draw }) => draw.shader.textures.some(showsPicture))
          .map((part) => ({ instance, part })),
      );
      this.prefabCameras = new VivifyPrefabCameras(pack, cameraInstances, (time, mask) =>
        this.picturesSeen(time, mask),
      );
    }
    if (probeInstances.length > 0) {
      this.probes = new VivifyProbes(
        probeInstances,
        (texture) => resources.cubemap(texture),
        (time) => (sampleVivifySetting(this.map.realtimeReflectionProbes, time, this.settingProviders)?.[0] ?? 0) > 0,
      );
      if (this.map.realtimeReflectionProbes.length > 0) this.probes.compile(renderer);
    }
    if (videoInstances.length > 0) this.videos = new VivifyVideos(pack, videoInstances);
    for (const { root } of instances) this.root.add(root);
    this.buffer = gl.createBuffer();
    this.alignment = Math.max(gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT) as number, 16);
    this.sharedOffsets = new Uint32Array(resources.plans.length);
    this.blits?.dispose();
    if (grabNames.size > 0) {
      this.grabs = new VivifyGrabs();
      this.grabNames = grabNames;
    }
    this.blits = new VivifyBlits(this.map, {
      pack,
      gpu: resources,
      hooks: {
        begin: (_, pass) => this.beginDraw(renderer, pass, resources.plans),
        end: (_, pass) => endDraw(renderer, pass.draw),
      },
      grabs: this.grabs,
      grabNames: this.grabNames,
      providers: this.settingProviders,
    });
    this.ready = true;
  }

  private createInstance(
    animation: PrefabAnimation,
    draws: VivifyDraw[],
    { plans, skinning }: VivifyGpu,
    particles: number,
    properties: VivifyPropertyValues,
    /** The views that give the same one share the skins; null for skins of this instance only. */
    shareKey: string | null,
    objectProperties?: VivifyObjectProperties,
  ): Instance {
    const root = new Object3D();
    // by renderer: its submeshes and passes share the vertices
    const skins = new Map<string, VivifySkin>();
    const parts = draws.flatMap((draw): Part[] => {
      const { shader, node, slot, material, skinned } = draw;
      const particle =
        draw.particle === undefined
          ? undefined
          : this.particles?.slot(particles, node, draw.particle === 'trail', draw.geometry);
      // nothing to draw with: the module is off, or the renderer draws none
      if (draw.particle !== undefined && particle === undefined) return [];
      const animated = animation.materials
        .filter((property) => property.node === node)
        .map((property) => [property.name, property] as const);
      // after the animators, which win over the events
      const written = [...properties.names].flatMap((name) => {
        const source = properties.source(material, name);
        return source === undefined ? [] : [[name, source] as const];
      });
      let skin: VivifySkin | undefined;
      if (skinned !== null) {
        const key = `${String(node)}/${String(skinned.mesh)}`;
        skin = skins.get(key) ?? skinning.acquire(skinned, node, shareKey && `${shareKey}/${key}`);
        skins.set(key, skin);
      }
      const bounds = skinned?.bounds;
      const lightBounds =
        bounds === undefined
          ? (draw.geometry.boundingBox ?? undefined)
          : new Box3().setFromCenterAndSize(new Vector3(...bounds[0]), new Vector3(...bounds[1]).multiplyScalar(2));
      const { grabBefore: grabs = [] } = shader;
      const part: Part = {
        draw,
        mesh: new Mesh(skin?.geometry(draw.geometry) ?? draw.geometry, shader.material),
        swap: animation.materialSlots.find((entry) => entry.node === node && entry.slot === slot),
        offsets: new Uint32Array(shader.blocks.length),
        animated: vivifyBlockProperties(shader.blocks, plans, [
          ...animated,
          ...(objectProperties?.sources ?? []),
          ...written,
        ]),
        particle,
        skin,
        lightBounds,
        // a geometry stage can leave the box; with a GrabPass, only what surely draws can be the first (isFirstGrab)
        cullBounds:
          shader.geometry === undefined &&
          skinned?.update_when_offscreen !== true &&
          (grabs.length === 0 || (!grabs.includes('') && draw.keywords.every(([name]) => name !== 'VERTEXLIGHT_ON')))
            ? draw.cullBounds
            : undefined,
      };
      this.setupPart(part, plans);
      root.add(part.mesh);
      return [part];
    });
    return {
      animation,
      root,
      worlds: animation.nodes.map(() => new Matrix4()),
      placed: {
        position: new Float32Array(animation.position.length),
        rotation: new Float32Array(animation.rotation.length),
        scale: new Float32Array(animation.scale.length),
        parent: [],
        valid: new Uint8Array(animation.nodes.length),
        moved: new Uint8Array(animation.nodes.length),
        inverses: animation.nodes.map(() => undefined),
      },
      parts,
      particles,
      skins: [...skins.values()],
      pose: {},
      lods: new VivifyLods(animation.nodes),
      parent: undefined,
    };
  }

  private setupPart(part: Part, plans: VivifyBlockPlan[], inShadowMap = false) {
    const { mesh, draw } = part;
    const { material } = draw.shader;
    const { side } = material;
    mesh.frustumCulled = false;
    if (draw.caster) mesh.layers.set(DEPTH_TEXTURE_LAYER);
    mesh.onBeforeRender = (renderer) => {
      if (part.projectorVolume !== undefined) draw.shader.projectorVolume?.value.copy(part.projectorVolume);
      this.bindGrabs(renderer, draw);
      bindProbe(part);
      bindShadowCube(part);
      this.beginDraw(renderer, part, plans);
      if (!inShadowMap) return;
      // Unity's own bias of the casters, on top of the pass's Offset
      material.polygonOffset = true;
      material.polygonOffsetFactor += 1;
      material.polygonOffsetUnits += 1;
      if (draw.castShadows === TWO_SIDED) material.side = DoubleSide;
    };
    if (draw.shader.cullFront || draw.shader.colorMask !== null || inShadowMap)
      mesh.onAfterRender = (renderer) => {
        endDraw(renderer, draw);
        if (!inShadowMap) return;
        material.polygonOffsetFactor -= 1;
        material.polygonOffsetUnits -= 1;
        material.side = side;
      };
  }

  private bindGrabs(renderer: WebGLRenderer, draw: VivifyDraw) {
    if (this.grabs === undefined) return;
    const { shader } = draw;
    for (const name of shader.grabBefore ?? []) this.grabs.capture(renderer, name);
    for (const { name, is2D, own, uniform, written } of shader.textures) {
      if (!is2D || !this.grabNames?.has(name)) continue;
      const asset = this.properties?.texture(draw.material, name, this.frameTime);
      const texture = this.blits?.texture(name) ?? written.get(asset ?? '') ?? own;
      if (uniform.value !== texture) {
        uniform.value = texture;
        shader.material.uniformsNeedUpdate = true;
      }
    }
  }

  /** The state of an instance at a time; false where the prefab does not exist. */
  private sample(instance: Instance, time: number) {
    if (instance.sampled !== time) {
      instance.sampled = time;
      instance.shown = instance.animation.sample(time);
      if (instance.shown) placeInstance(instance);
    }
    return instance.shown === true;
  }

  /** Whether the part of a sampled instance is on, as far as that does not depend on the lights. */
  private keyword(material: number, name: string, time: number) {
    if (name === 'SOFTPARTICLES_ON')
      return (sampleVivifySetting(this.map.quality?.softParticles, time, this.settingProviders)?.[0] ?? 1) > 0;
    return this.properties?.keyword(material, name, time);
  }

  private isPartOn({ animation }: Instance, { draw, swap }: Part, time: number) {
    const { node } = draw;
    const enabled = animation.rendererEnabled[node] ?? -1;
    const swapped = swap?.material ?? -1;
    return (
      animation.active[node] === 1 &&
      (enabled === -1 ? draw.rendererEnabled : enabled === 1) &&
      (swapped === -1 ? draw.ownMaterial : swapped === draw.material) &&
      draw.keywords.every(([name, on]) => name === 'VERTEXLIGHT_ON' || this.keyword(draw.material, name, time) === on)
    );
  }

  /** The RenderTextures on what a camera with this culling mask can see; the main camera and its Blits without one. */
  private picturesSeen(time: number, mask?: number) {
    const seen = new Set<VivifyRenderTexture>();
    const add = (texture: Texture) => {
      const picture = vivifyRenderTexture(texture);
      if (picture !== undefined) seen.add(picture);
    };
    const addPart = ({ draw }: Part) => {
      for (const { name, own, written } of draw.shader.textures)
        add(written.get(this.properties?.texture(draw.material, name, time) ?? '') ?? own);
    };
    for (const { instance, part } of this.pictureParts) {
      const layer = instance.animation.nodes[part.draw.node]?.layer ?? 0;
      if (isSeen(mask, layer) && this.sample(instance, time) && this.isPartOn(instance, part, time)) addPart(part);
    }
    // the gameplay objects are those of the last beginObjects
    if (time === this.objectTime) {
      for (const { instance } of this.activeObjects) instance.parts.forEach(addPart);
      if (isSeen(mask, SABER_LAYER)) for (const { parts } of this.activeTrails) parts.forEach(addPart);
    }
    if (mask === undefined) this.blits?.texturesAt(time).forEach(add);
    return seen;
  }

  /**
   * The faces of reflection probes to draw before a camera draws `time`: of those that a visible material reads. The
   * gameplay objects are those of the last beginObjects.
   */
  planProbes(time: number) {
    const { probes } = this;
    if (probes === null || !probes.update(time)) return [];
    const seen = new Set<VivifyProbe>();
    const add = (instance: Instance) => {
      for (const part of instance.parts) {
        if (part.draw.shader.specCubes.length === 0 || !this.isPartOn(instance, part, time)) continue;
        const probe = probes.pick(partBounds(instance, part));
        if (probe !== undefined) seen.add(probe);
      }
    };
    for (const instance of this.instances) if (this.sample(instance, time)) add(instance);
    for (const object of this.activeObjects) if (sampleObject(object, time)) add(object.instance);
    return probes.plan(seen);
  }

  /** Clears last frame's assignments and returns the sink for this frame's gameplay objects. */
  beginObjects(time: number, culling?: VivifyCulling | null): DrawVivifyGameplay | undefined {
    // what the placement of a prefab reads can change while the time stands still
    for (const instance of this.instances) instance.sampled = undefined;
    for (const { instance } of this.activeObjects) instance.root.visible = false;
    this.activeObjects.length = 0;
    for (const pool of this.objectPools.values()) pool.used = 0;
    for (const { parts } of this.activeTrails) parts.forEach(hidePart);
    this.activeTrails.length = 0;
    for (const pool of this.trailPools.values()) pool.used = 0;
    if (this.emitting.length > 0) this.particles?.invalidate();
    this.objectTime = time;
    this.objectCulling = culling;
    return this.ready && this.assignments !== null ? this.drawGameplay : undefined;
  }

  private readonly drawObject: DrawVivifyObject = (pose) => {
    if (!vivifyCullingAccepts(this.objectCulling, pose.tracks)) return true;
    const { assignments, gpu, loaded, properties } = this;
    if (assignments === null || gpu === null || loaded === null || properties === null) return false;
    const { assets, hide, since } = assignments.at(pose.slot, this.objectTime, pose.tracks);
    for (const { asset } of assets) {
      const emits = this.particleAssets.has(asset);
      // 4 sequences of random particles by the object's seed, so that a seek gives the same ones
      const variant = Math.imul(pose.seed ?? 0, 0x9e3779b9) >>> 30;
      const key = emits ? `${asset}#${pose.slot}#${String(variant)}` : asset;
      let pool = this.objectPools.get(key);
      if (pool === undefined) {
        pool = { entries: [], used: 0 };
        this.objectPools.set(key, pool);
      }
      let assigned = pool.entries[pool.used++];
      if (assigned === undefined) {
        assigned = this.createAssigned(loaded.pack, asset, key, gpu.resources, properties);
        pool.entries.push(assigned);
      }
      assigned.instance.parent = vivifyObjectParent(assigned.parent, pose.matrix, pose.root);
      assigned.properties.update(pose);
      assigned.start = pose.start ?? since;
      if (emits) this.followParticles(assigned, pose);
      this.activeObjects.push(assigned);
    }
    return hide;
  };

  /** `seed`: for the random particles. */
  private createAssigned(
    pack: VivifyPack,
    asset: string,
    seed: string,
    resources: VivifyGpu,
    properties: VivifyPropertyValues,
  ): AssignedInstance {
    const values = new VivifyObjectProperties();
    const event = { asset, time: 0, tracks: [] };
    let handle = -1;
    if (this.particleAssets.has(asset))
      try {
        handle = this.particles?.add({ ...event }, [], undefined, seed) ?? -1;
      } catch (error) {
        console.warn(`Vivify particles of ${asset} are off:`, error);
      }
    const animation = new PrefabAnimation(pack, event);
    const instance = this.createInstance(
      animation,
      resources.draws.get(asset) ?? [],
      resources,
      handle,
      properties,
      null,
      values,
    );
    if (handle >= 0) {
      instance.root.visible = false;
      this.emitting.push(instance);
    }
    this.root.add(instance.root);
    return { instance, properties: values, parent: new Matrix4(), start: 0 };
  }

  private followParticles({ instance, start }: AssignedInstance, { past, root }: VivifyObjectPose) {
    this.particles?.follow(
      instance.particles,
      start,
      past &&
        ((time) => {
          const matrix = past(time);
          return matrix && vivifyObjectParent(pastParent, matrix, root);
        }),
    );
  }

  private readonly drawTrail: DrawVivifyGameplay['trail'] = (pose) => {
    if (!vivifyCullingAccepts(this.objectCulling, undefined)) return true;
    const { assignments, gpu, properties, objectTime: time } = this;
    if (assignments === null || gpu === null || properties === null) return false;
    const { assets, hide } = assignments.at(pose.hand === 'leftHand' ? 'leftTrail' : 'rightTrail', time);
    const { resources } = gpu;
    for (const { asset, trail } of assets) {
      if (
        trail === undefined ||
        trail.bottom === trail.top ||
        trail.granularity < 2 ||
        trail.granularity > MAX_TRAIL_ROWS
      )
        continue;
      const key = `${String(trail.granularity)}/${asset}`;
      let pool = this.trailPools.get(key);
      if (pool === undefined) {
        pool = { entries: [], used: 0 };
        this.trailPools.set(key, pool);
      }
      let assigned = pool.entries[pool.used++];
      if (assigned === undefined) {
        const draws = resources.trailDraws.get(asset) ?? [];
        const geometry = new VivifyTrailGeometry(
          trail.granularity,
          draws.map((draw) => draw.geometry),
          gpu.renderer,
        );
        const values = new VivifyObjectProperties();
        const parts = draws.map((draw): Part => {
          const sources = [...properties.names].flatMap((name) => {
            const source = properties.source(draw.material, name);
            return source === undefined ? [] : [[name, source] as const];
          });
          const part = {
            draw,
            mesh: new Mesh(geometry.geometryFor(draw.geometry), draw.shader.material),
            offsets: new Uint32Array(draw.shader.blocks.length),
            animated: vivifyBlockProperties(draw.shader.blocks, resources.plans, [...values.sources, ...sources]),
            swap: undefined,
            particle: undefined,
            skin: undefined,
          };
          part.mesh.visible = false;
          this.setupPart(part, resources.plans);
          this.root.add(part.mesh);
          return part;
        });
        assigned = { geometry, properties: values, parts };
        pool.entries.push(assigned);
      }
      if (assigned.geometry.update(time, trail, pose)) {
        assigned.properties.setColor(pose.color, pose.opacity);
        this.activeTrails.push(assigned);
      }
    }
    return hide;
  };

  private readonly drawGameplay: DrawVivifyGameplay = { object: this.drawObject, trail: this.drawTrail };

  /**
   * Puts the prefabs of `time` (song seconds) into the scene until `detach`. The camera's matrices must be up to date;
   * width and height are those of the target that the scene is drawn into. With a view it is drawn as a prefab's
   * camera sees it, without Blits.
   */
  attach(
    scene: Scene,
    renderer: WebGLRenderer,
    camera: PerspectiveCamera,
    time: number,
    width: number,
    height: number,
    capture = false,
    culling?: VivifyCulling | null,
    view?: VivifyCameraView,
  ) {
    if (this.gpu !== null && this.gpu.renderer !== renderer) this.releaseGpu();
    this.frameTime = time;
    if (this.gpu === null && this.loaded !== null) {
      this.prepare(renderer, this.loaded.pack).catch((error: unknown) => {
        console.warn('Vivify is off for this map:', error);
        this.noteFailure('Vivify is off', error);
        this.sendReport();
      });
    }
    const gpu = this.gpu;
    if (!this.ready || gpu === null) {
      if (this.hasCopies) {
        this.blits ??= new VivifyBlits(this.map);
        if (this.cameras !== null) this.blits.setExternalTextures(this.cameras.textures, this.cameras.sources);
        this.blits.update(time, width, height, renderer.capabilities.maxTextureSize, capture);
      }
      return;
    }
    const { resources } = gpu;
    resources.values.setFrame(camera, time, width, height);
    if (this.fog !== undefined) resources.setFog(this.fog);
    eye.fromArray(resources.values.cameraPosition);
    projection.copy(camera.projectionMatrix);
    viewFrustum.setFromProjectionMatrix(shadowClip.fromArray(resources.values.gl.viewProjection));
    // only the sides cull: near and far are not those of the game, and a shader can write another depth
    viewFrustum.planes[4]?.setComponents(0, 0, 0, 1);
    viewFrustum.planes[5]?.setComponents(0, 0, 0, 1);
    this.sharedOffsets.fill(0);
    this.used = 0;
    this.reserveFrame(view?.height ?? height);
    let index = 0;
    for (const instance of this.instances)
      instance.root.visible = vivifyCullingAccepts(culling, instance.tracks) && this.sample(instance, time);
    for (const object of this.activeObjects) object.instance.root.visible = sampleObject(object, time);
    if (view?.probe !== true) this.probes?.update(time);
    resources.outputLimit.value = view?.probe === true ? MAX_HALF_FLOAT : 1;
    resources.outputMinimum.value = 0;
    if (view?.texture?.colorFormat === 52) {
      resources.outputLimit.value = 3.402823466e38;
      resources.outputMinimum.value = -3.402823466e38;
    } else if ((view?.texture?.signedNormalized ?? 0) > 0) {
      resources.outputMinimum.value = -1;
    }
    this.properties?.update(time);
    // not for a capture: it draws an earlier time, and the clip would seek back and forth
    if (view === undefined && !capture) this.videos?.update(renderer, time, (i) => resources.renderTexture(i));
    if (this.cameras !== null) this.blits?.setExternalTextures(this.cameras.textures, this.cameras.sources);
    const passes =
      view === undefined
        ? this.blits?.update(time, width, height, renderer.capabilities.maxTextureSize, capture)
        : undefined;
    this.blits?.setTexelSizes(resources.values, width, height);
    for (const { material, texture } of this.textures) {
      const asset = this.properties?.texture(material, texture.name, time);
      const screen = texture.is2D ? this.blits?.texture(texture.name) : undefined;
      texture.uniform.value = screen ?? texture.written.get(asset ?? '') ?? texture.own;
    }
    this.updateParticles(camera, time);
    resources.textures.setAnisotropicFiltering(
      sampleVivifySetting(this.map.quality?.anisotropicFiltering, time, this.settingProviders)?.[0] ?? 1,
    );
    // here, so that the warnings of the first particle update are in it
    this.sendReport();
    this.depthRead = resources.readsDepth && view?.probe !== true && this.readsDepth(time, view, passes);
    // the light values need every instance's matrices, the blocks need the light values
    setVivifyAmbient(resources.values, this.map.ambient, time, this.settingProviders);
    setVivifyFog(resources.values, this.map.fog, time, this.settingProviders);
    const { frameInstances } = this;
    frameInstances.length = 0;
    for (const instance of this.instances) frameInstances.push(instance);
    for (const { instance } of this.activeObjects) frameInstances.push(instance);
    this.lighting.update(
      resources.values,
      frameInstances,
      Math.trunc(sampleVivifySetting(this.map.pixelLightCount, time, this.settingProviders)?.[0] ?? 0),
    );
    this.casters.length = 0;
    this.valuesProbe = null;
    this.firstGrabs.clear();
    const light = resources.readsShadows && view?.probe !== true ? this.lighting.mainLight : undefined;
    const targetSize = Math.max(width, height);
    this.shadow = light && fitVivifyShadows(camera, light, this.shadowQuality(time), targetSize);
    this.pointShadows =
      resources.hasPointShadows && view?.probe !== true
        ? (this.pointMaps ??= new VivifyPointShadows()).fit(
            this.lighting.shadowPoints(eye),
            { eye, projection, far: camera.far },
            this.shadowQuality(time),
            targetSize,
          )
        : [];
    this.shadowMasks = [...(this.shadow === undefined ? [] : [this.shadow]), ...this.pointShadows].map(
      ({ mask }) => mask,
    );
    this.depthRead ||= this.shadow !== undefined;
    resources.values.setShadows(this.shadow?.data, this.shadowMasks.length > 0);
    resources.shadowTexture = undefined;
    for (const instance of frameInstances) {
      if (instance.root.visible) this.updateInstance(instance, resources, time, index, view);
      index += instance.parts.length;
    }
    resources.skinning.flush();
    this.particles?.flush();
    if (this.activeTrails.length > 0) {
      resources.values.setObject(identity);
      const vertexLight = this.lighting.apply(resources.values, 0, identity);
      for (const { parts } of this.activeTrails) {
        for (const part of parts) {
          const { mesh, draw } = part;
          hidePart(part);
          mesh.visible =
            draw.cameraPath !== (view?.vertexLit === true ? 'forward' : 'vertex') &&
            (!draw.caster || this.depthRead) &&
            isSeen(view?.mask, SABER_LAYER) &&
            !readsOwnTarget(part, view) &&
            draw.keywords.every(
              ([name, on]) =>
                (name === 'VERTEXLIGHT_ON' ? vertexLight : this.keyword(draw.material, name, time)) === on,
            );
          if (!mesh.visible) continue;
          mesh.matrixWorld.elements[10] = -1;
          mesh.renderOrder = vivifyRenderOrder(draw.queue, 0, index++);
          if (draw.pixelLight) this.drawPixelLights(part, resources, 0);
          else this.writeBlocks(part, resources.plans);
        }
      }
    }
    if (this.shadow !== undefined) this.writeCasters(resources, this.shadow);
    this.updateProjectors(scene, resources, view);
    for (const shadow of this.pointShadows) this.writePointCasters(resources, shadow);
    if (passes !== undefined && passes.length > 0) {
      resources.values.setBlit();
      this.lighting.reset(resources.values);
      const frames = new Map<number, number>([[height, 0]]);
      for (const pass of passes) {
        pass.update(time, pass.sourceWidth, pass.sourceHeight);
        resources.values.setScreenSize(pass.width, pass.height);
        this.sharedOffsets.fill(0);
        let frame = frames.get(pass.height);
        if (frame === undefined) {
          frame = this.reserveFrame(pass.height);
          frames.set(pass.height, frame);
        }
        this.writeBlocks(pass, resources.plans, frame);
      }
    }
    const gl = renderer.getContext() as WebGL2RenderingContext;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.buffer);
    gl.bufferData(gl.UNIFORM_BUFFER, this.memory.bytes, gl.DYNAMIC_DRAW, 0, this.used);
    scene.add(this.root);
    if (this.pointShadows.length > 0) this.pointMaps?.render(renderer, this.pointShadows);
    if (!this.depthRead) return;
    const key = view === undefined ? 'main' : 'prefab';
    const depth = this.depths.get(key) ?? new VivifyDepth();
    this.depths.set(key, depth);
    resources.depthTexture = depth.render(renderer, scene, camera, width, height, this.root);
    if (this.shadow !== undefined && this.casters.length > 0)
      resources.shadowTexture = this.shadows?.render(renderer, this.shadow, resources.depthTexture, camera);
  }

  private shadowQuality(time: number) {
    const quality = { ...GAME_SHADOWS };
    for (const name of Object.keys(quality) as (keyof VivifyShadowSettings)[])
      quality[name] = sampleVivifySetting(this.map.shadows[name], time, this.settingProviders)?.[0] ?? quality[name];
    return quality;
  }

  /** Puts the casters into each cascade that they reach. Changes the view of the values. */
  private writeCasters(resources: VivifyGpu, { cascades, tile, mask }: VivifyShadowFrame) {
    const { values } = resources;
    const { scenes } = (this.shadows ??= new VivifyShadows());
    this.lighting.reset(values);
    cascades.forEach(({ view, projection, bias }, index) => {
      values.setView(view, projection);
      values.shadowBias.set(bias);
      shadowClip.fromArray(values.gl.viewProjection);
      this.writeCasterView(resources, scenes[index], index, tile, mask, (bounds) =>
        castsInto(shadowBounds.copy(bounds).applyMatrix4(shadowClip)),
      );
    });
    values.shadowBias.fill(0);
  }

  /** The same for each face of a cube map, whose shaders put the bias on when they read it. */
  private writePointCasters(
    resources: VivifyGpu,
    { source: { position: center, range, color }, first, views, projection, size, mask }: VivifyPointShadow,
  ) {
    const { values } = resources;
    this.lighting.reset(values);
    values.setPointLight(center, range, color);
    views.forEach((view, face) => {
      values.setView(view, projection);
      shadowFrustum.setFromProjectionMatrix(shadowClip.fromArray(values.gl.viewProjection));
      const index = first + face;
      this.writeCasterView(
        resources,
        this.pointMaps?.scenes[index],
        MAX_CASCADES + index,
        size,
        mask,
        (bounds) => bounds.distanceToPoint(center) < range && shadowFrustum.intersectsBox(bounds),
        true,
      );
    });
  }

  private writeCasterView(
    { values, plans }: VivifyGpu,
    scene: Scene | undefined,
    index: number,
    size: number,
    mask: number,
    reaches: (bounds: Box3) => boolean,
    /** The view is drawn upside down. */
    flipped = false,
  ) {
    if (scene === undefined) return;
    for (const mesh of scene.children) mesh.visible = false;
    this.sharedOffsets.fill(0);
    const frame = this.reserveFrame(size);
    for (const { part, world, inverse, bounds, layer } of this.casters) {
      if (!isSeen(mask, layer) || (bounds !== undefined && !reaches(bounds))) continue;
      const { mesh } = part;
      const copies = (part.shadows ??= []);
      let copy = copies[index];
      if (copy === undefined) {
        copy = {
          ...part,
          mesh: new Mesh(mesh.geometry, mesh.material),
          offsets: new Uint32Array(part.offsets.length),
        };
        this.setupPart(copy, plans, true);
        scene.add(copy.mesh);
        copies[index] = copy;
      }
      copy.mesh.visible = true;
      copy.mesh.geometry = mesh.geometry;
      copy.mesh.matrixWorld.copy(mesh.matrixWorld);
      if (flipped) copy.mesh.matrixWorld.elements[10] *= -1;
      values.setObject(world, inverse);
      this.writeBlocks(copy, plans, frame);
    }
  }

  /** Whether a part that this view shows, or one of its Blits, reads the camera's depth. */
  private updateProjectors(scene: Scene, resources: VivifyGpu, view: VivifyCameraView | undefined) {
    for (const part of this.projectorParts) part.mesh.visible = false;
    if (resources.projectors.length === 0) return;
    const receivers: { mesh: Mesh; world: Matrix4; layer: number }[] = [];
    for (const instance of this.frameInstances) {
      if (!instance.root.visible) continue;
      const seen = new Set<string>();
      for (const part of instance.parts) {
        const { draw, mesh } = part;
        const key = `${String(draw.node)}/${String(draw.slot)}`;
        if (!mesh.visible || draw.caster || draw.pixelLight || seen.has(key)) continue;
        seen.add(key);
        const world = part.particle === undefined ? instance.worlds[part.skin?.root ?? draw.node] : identity;
        if (world !== undefined)
          receivers.push({ mesh, world, layer: instance.animation.nodes[draw.node]?.layer ?? 0 });
      }
    }
    // The native environment and game objects have ordinary three.js attributes. Keep their local
    // vertices and convert their object matrix into Unity's world space.
    scene.traverseVisible((object) => {
      if (!(object instanceof Mesh) || !object.geometry.hasAttribute('position')) return;
      for (let parent = object.parent; parent !== null; parent = parent.parent) if (parent === this.root) return;
      const material = Array.isArray(object.material) ? object.material[0] : object.material;
      if (material === undefined || !material.depthWrite || material.transparent) return;
      const layer = (object.userData as { environmentLayer?: number }).environmentLayer ?? 0;
      const matrix = new Matrix4().makeScale(1, 1, -1).multiply(object.matrixWorld);
      const instanced = object as Mesh & {
        isInstancedMesh?: boolean;
        count?: number;
        getMatrixAt?: (index: number, out: Matrix4) => void;
      };
      if (instanced.isInstancedMesh === true && instanced.getMatrixAt !== undefined) {
        for (let i = 0; i < (instanced.count ?? 0); i++) {
          const own = new Matrix4();
          instanced.getMatrixAt(i, own);
          receivers.push({ mesh: object, world: matrix.clone().multiply(own), layer });
        }
      } else receivers.push({ mesh: object, world: matrix, layer });
    });
    let used = 0;
    for (const instance of this.frameInstances) {
      if (!instance.root.visible) continue;
      instance.animation.nodes.forEach(({ projector }, node) => {
        if (
          projector == null ||
          !projector.enabled ||
          projector.material === null ||
          instance.animation.active[node] !== 1
        )
          return;
        const world = instance.worlds[node];
        if (world === undefined) return;
        const frustum = new Frustum().setFromProjectionMatrix(
          vivifyProjectorMatrices(projector, world, identity).volume,
        );
        for (const receiver of receivers) {
          if (!isSeen(view?.mask, receiver.layer) || isSeen(projector.ignore_layers, receiver.layer)) continue;
          const { geometry } = receiver.mesh;
          if (geometry.boundingBox === null) geometry.computeBoundingBox();
          if (
            geometry.boundingBox !== null &&
            !frustum.intersectsBox(probeBounds.copy(geometry.boundingBox).applyMatrix4(receiver.world))
          )
            continue;
          for (const entry of resources.projectors) {
            if (entry.material !== projector.material) continue;
            let part = this.projectorParts[used];
            if (part === undefined || part.draw.shader !== entry.shader) {
              part?.mesh.removeFromParent();
              const draw: VivifyDraw = {
                node: 0,
                slot: 0,
                material: entry.material,
                ownMaterial: true,
                rendererEnabled: true,
                queue: this.loaded?.pack.materials[entry.material]?.queue ?? 3000,
                shader: entry.shader,
                geometry,
                skinned: null,
                keywords: [],
                pixelLight: false,
                caster: false,
              };
              const sources = [...(this.properties?.names ?? [])].flatMap((name) => {
                const source = this.properties?.source(entry.material, name);
                return source === undefined ? [] : [[name, source] as const];
              });
              part = {
                draw,
                mesh: new Mesh(),
                offsets: new Uint32Array(entry.shader.blocks.length),
                animated: vivifyBlockProperties(entry.shader.blocks, resources.plans, sources),
                swap: undefined,
                particle: undefined,
                skin: undefined,
                projectorVolume: new Matrix4(),
              };
              this.setupPart(part, resources.plans);
              this.root.add(part.mesh);
              this.projectorParts[used] = part;
            }
            used++;
            part.mesh.geometry = resources.projectorGeometry(geometry, entry);
            part.mesh.material = entry.shader.material;
            part.mesh.visible = true;
            part.mesh.renderOrder = vivifyRenderOrder(
              part.draw.queue,
              position.setFromMatrixPosition(receiver.world).distanceTo(eye),
              used,
            );
            const matrices = vivifyProjectorMatrices(projector, world, receiver.world);
            part.projectorVolume?.copy(matrices.volume);
            matrices.cookie.toArray(resources.values.projector);
            matrices.falloff.toArray(resources.values.projectorClip);
            resources.values.setObject(receiver.world);
            part.mesh.matrixWorld.elements[10] = resources.values.worldTransformParams[3] === -1 ? 1 : -1;
            this.writeBlocks(part, resources.plans);
          }
        }
      });
    }
  }

  private readsDepth(time: number, view: VivifyCameraView | undefined, passes: ShaderDraw[] = []) {
    const reads = ({ draw }: Pick<ShaderDraw, 'draw'>) => draw.shader.readsDepth;
    const shows = (instance: Instance) =>
      instance.root.visible &&
      instance.parts.some(
        (part) =>
          reads(part) &&
          part.particle?.count !== 0 &&
          isSeen(view?.mask, instance.animation.nodes[part.draw.node]?.layer ?? 0) &&
          this.isPartOn(instance, part, time),
      );
    return (
      passes.some(reads) ||
      this.instances.some(shows) ||
      this.activeObjects.some(({ instance }) => shows(instance)) ||
      this.activeTrails.some(({ parts }) => parts.some(reads))
    );
  }

  /** The Blits of the last `attach`, to run around the main effect; null while nothing is loaded. */
  get screenEffects() {
    return this.blits;
  }

  get readsAudioLink() {
    return this.gpu?.resources.audioLink != null;
  }

  updateAudioLink(source: SongAudio | null, time: number, scheme: ColorScheme) {
    const audio = this.gpu?.resources.audioLink;
    if (audio == null) return;
    audio.setScheme(scheme);
    audio.update(source, time);
  }

  detach() {
    this.root.removeFromParent();
  }

  /** Puts `view` at a prefab's camera. One without a RenderTexture has the field of view of the headset. */
  placePrefabCamera(
    view: PerspectiveCamera,
    { instance, node, camera }: VivifyPrefabCamera,
    time: number,
    aspect: number,
    headsetFov: number,
  ) {
    instance.sample(time);
    const own = instance.animation.camera(node, camera);
    const settings = camera.target === null ? { ...own, orthographic: false, fov: headsetFov } : own;
    placeVivifyCamera(view, instance.worlds[node] ?? identity, settings, aspect);
  }

  /** Simulates the particle systems; the visible parts ask for their geometry for this camera. */
  private updateParticles(camera: PerspectiveCamera, time: number) {
    if (this.particles === null) return;
    const poses = (this.emitting.length === 0 ? this.instances : [...this.instances, ...this.emitting])
      .filter(({ particles }) => particles >= 0)
      .map(({ particles, root, animation, worlds }) => ({
        instance: particles,
        visible: root.visible,
        animation,
        worlds,
      }));
    cameraWorld.makeScale(1, 1, -1).multiply(camera.matrixWorld);
    const focalX = camera.projectionMatrix.elements[0] ?? 1;
    for (const warning of this.particles.update(time, poses, cameraWorld.elements, focalX)) {
      console.info(`Vivify: not drawn yet: ${warning}`);
      this.messages.add(warning);
    }
  }

  /** Draws a ForwardAdd part once for each light of the last `lighting.apply`. */
  private drawPixelLights(part: Part, { values, plans }: VivifyGpu, layer: number) {
    const lights = (part.lights ??= [part]);
    const { mesh, draw } = part;
    hidePart(part);
    let used = 0;
    for (let index = 0; ; index++) {
      const light = this.lighting.setPixel(values, index);
      if (light === undefined) break;
      const { shadow } = light;
      if (draw.shadowKinds?.includes(shadow === undefined ? 0 : shadow.soft ? 2 : 1) === false) continue;
      let copy = lights[used++];
      if (copy === undefined) {
        copy = { ...part, mesh: new Mesh(mesh.geometry, mesh.material), offsets: new Uint32Array(part.offsets.length) };
        this.setupPart(copy, plans);
        mesh.parent?.add(copy.mesh);
        lights.push(copy);
      }
      copy.mesh.visible = true;
      copy.mesh.geometry = mesh.geometry;
      copy.mesh.matrixWorld.copy(mesh.matrixWorld);
      copy.mesh.renderOrder = mesh.renderOrder;
      copy.probe = part.probe;
      copy.shadowCube = shadow?.target.depthTexture;
      this.writeBlocks(copy, plans);
    }
    this.lighting.setBase(values, layer);
  }

  private updateInstance(
    instance: Instance,
    resources: VivifyGpu,
    time: number,
    firstIndex: number,
    view: VivifyCameraView | undefined,
  ) {
    const { animation, worlds, parts, lods } = instance;
    const { inverses } = instance.placed;
    const { values, plans } = resources;
    lods.update(worlds, animation.active, eye, projection);
    let objectNode = -1;
    let lightNode = -2;
    let lightBounds: Box3 | undefined;
    let lightParticle: VivifyParticleSlot | undefined;
    let lightLayer = -1;
    let vertexLight = false;
    let cullNode = -1;
    let cullBounds: Box3 | undefined;
    let outside = false;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part === undefined) continue;
      const { draw, mesh, particle, skin } = part;
      const { node } = draw;
      hidePart(part);
      const layer = animation.nodes[node]?.layer ?? 0;
      mesh.visible =
        draw.cameraPath !== (view?.vertexLit === true ? 'forward' : 'vertex') &&
        (!draw.caster || this.depthRead || this.shadowMasks.length > 0) &&
        isSeen(view?.mask, layer) &&
        lods.hidden[node] === 0 &&
        !readsOwnTarget(part, view) &&
        this.isPartOn(instance, part, time);
      if (particle !== undefined) {
        mesh.geometry = particle.geometryFor(draw.geometry);
        mesh.visible &&= particle.count > 0;
        if (mesh.visible) this.particles?.show(particle);
      }
      // particles are in world space already
      const objectAt = skin?.root ?? node;
      const world = particle === undefined ? worlds[objectAt] : identity;
      if (!mesh.visible || world === undefined) continue;
      const object = particle === undefined ? objectAt : -1;
      if (part.cullBounds !== undefined && (cullNode !== object || cullBounds !== part.cullBounds)) {
        cullNode = object;
        cullBounds = part.cullBounds;
        // the author's bounds have room for what the shader moves, but can be smaller than the vertices
        outside =
          !viewFrustum.intersectsBox(probeBounds.copy(cullBounds).applyMatrix4(world)) &&
          !viewFrustum.intersectsBox(partBounds(instance, part));
      }
      mesh.renderOrder = vivifyRenderOrder(
        draw.queue,
        (particle === undefined ? position.setFromMatrixPosition(world) : position.copy(particle.center)).distanceTo(
          eye,
        ),
        firstIndex + i,
        animation.nodes[node]?.sorting,
      );
      const culled = part.cullBounds !== undefined && outside && !this.isFirstGrab(part);
      const casts = draw.caster && (draw.castShadows ?? 0) > 0 && this.shadowMasks.some((mask) => isSeen(mask, layer));
      // its shadow can still be in view
      if (culled && !casts) {
        mesh.visible = false;
        continue;
      }
      if (
        lightNode !== object ||
        lightBounds !== part.lightBounds ||
        lightLayer !== layer ||
        lightParticle !== particle
      ) {
        lightNode = object;
        lightBounds = part.lightBounds;
        lightLayer = layer;
        lightParticle = particle;
        vertexLight = this.lighting.apply(
          values,
          layer,
          world,
          particle === undefined ? lightBounds : undefined,
          particle?.center,
        );
      }
      mesh.visible = draw.keywords.every(([name, on]) => name !== 'VERTEXLIGHT_ON' || on === vertexLight);
      if (!mesh.visible) continue;
      if (skin !== undefined) resources.skinning.update(skin, worlds, instance.pose, animation.shapeWeights[node]);
      if (object < 0 || objectNode !== object) {
        objectNode = object;
        values.setObject(
          world,
          object < 0 ? undefined : (inverses[object] ??= { matrix: new Float32Array(16), sign: 1, known: false }),
        );
      }
      // Only the side of the determinant matters to three.js, which draws a negative one with clockwise front faces:
      // Unity's front, unless the object is mirrored. The shaders have their own matrices.
      mesh.matrixWorld.elements[10] = values.worldTransformParams[3] === -1 ? 1 : -1;
      if (casts) {
        part.caster ??= { part, world, inverse: inverses[object], bounds: part.lightBounds && new Box3(), layer };
        part.caster.bounds?.copy(partBounds(instance, part));
        this.casters.push(part.caster);
      }
      if (culled || draw.castShadows === SHADOWS_ONLY || (draw.caster && !this.depthRead)) {
        mesh.visible = false;
        continue;
      }
      if (draw.shader.specCubes.length > 0) this.setProbe(instance, part, values, view);
      if (draw.pixelLight) this.drawPixelLights(part, resources, layer);
      else this.writeBlocks(part, plans);
    }
  }

  /**
   * Whether a part out of view has to be drawn all the same: a named GrabPass captures when the first draw with it is
   * reached, and that must not be later without the part.
   */
  private isFirstGrab(part: Part) {
    const { shader } = part.draw;
    if ((shader.grabBefore?.length ?? 0) === 0) return false;
    const first = this.firstGrabs.get(shader);
    if (first !== undefined) {
      if (first.mesh.renderOrder <= part.mesh.renderOrder) return false;
      first.mesh.visible = false;
    }
    this.firstGrabs.set(shader, part);
    return true;
  }

  /** What a probe itself sees has the default reflection: its probe could hold another moment. */
  private setProbe(instance: Instance, part: Part, values: VivifyGpu['values'], view: VivifyCameraView | undefined) {
    const probe = view?.probe === true ? undefined : this.probes?.pick(partBounds(instance, part));
    part.probe = probe !== undefined && this.probes?.isDrawn(probe) === true ? probe : undefined;
    if (part.probe === this.valuesProbe) return;
    this.valuesProbe = part.probe;
    values.setProbe(
      part.probe && {
        intensity: part.probe.settings.intensity,
        projects: part.probe.settings.box_projection,
        box: part.probe.box,
        position: part.probe.position,
      },
    );
  }

  private writeBlocks({ draw, offsets, animated }: ShaderDraw, plans: VivifyBlockPlan[], frame = 0) {
    const { blocks } = draw.shader;
    for (let binding = 0; binding < blocks.length; binding++) {
      const index = blocks[binding]?.plan ?? -1;
      const plan = plans[index];
      if (plan === undefined) {
        offsets[binding] = frame;
        continue;
      }
      let offset = plan.shared ? (this.sharedOffsets[index] ?? 0) : 0;
      if (offset === 0) {
        offset = this.reserve(plan.size);
        writeVivifyBlock(plan, this.memory, offset);
        if (plan.shared) this.sharedOffsets[index] = offset;
      }
      offsets[binding] = offset;
    }
    // the first animator that writes a property wins
    for (let i = animated.length - 1; i >= 0; i--) {
      const entry = animated[i];
      if (entry === undefined || entry.source.mask === 0) continue;
      writeVivifyProperty(entry.property, entry.source, this.memory, offsets[entry.block] ?? 0);
    }
  }

  private reserveFrame(height: number) {
    const frame = this.reserve(FRAME_BLOCK_SIZE);
    this.memory.floats.fill(0, frame / 4, frame / 4 + 4);
    this.memory.floats[frame / 4] = height;
    this.memory.floats[frame / 4 + 1] = 1;
    return frame;
  }

  private reserve(size: number) {
    const offset = this.used;
    this.used = Math.ceil((offset + size) / this.alignment) * this.alignment;
    if (this.used > this.memory.bytes.length) {
      const grown = vivifyBlockMemory(new ArrayBuffer(Math.max(this.memory.bytes.length * 2, this.used)));
      grown.bytes.set(this.memory.bytes);
      this.memory = grown;
    }
    return offset;
  }

  private beginDraw(renderer: WebGLRenderer, { draw, offsets }: ShaderDraw, plans: VivifyBlockPlan[]) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const { blocks, cullFront, colorMask } = draw.shader;
    for (let binding = 0; binding < blocks.length; binding++) {
      const size = plans[blocks[binding]?.plan ?? -1]?.size ?? FRAME_BLOCK_SIZE;
      gl.bindBufferRange(gl.UNIFORM_BUFFER, binding, this.buffer, offsets[binding] ?? 0, size);
    }
    if (cullFront) renderer.state.setCullFace(CullFaceFront);
    if (colorMask !== null) {
      gl.colorMask(...colorMask);
      renderer.state.buffers.color.setLocked(true);
    }
  }

  /** The GPU objects are gone; they are made again at the next frame. */
  contextRestored() {
    this.releaseGpu();
  }

  private releaseGpu() {
    this.ready = false;
    this.cameras?.dispose();
    this.grabs?.dispose();
    this.grabs = undefined;
    this.grabNames = undefined;
    this.detach();
    this.root.clear();
    const skinning = this.gpu?.resources.skinning;
    for (const { skins } of this.instances) for (const skin of skins) skinning?.release(skin);
    this.instances = [];
    this.prefabCameras = null;
    this.probes?.dispose();
    this.probes = null;
    this.pictureParts = [];
    for (const { entries } of this.objectPools.values())
      for (const { instance } of entries) for (const skin of instance.skins) skinning?.release(skin);
    this.objectPools.clear();
    this.particleAssets.clear();
    this.emitting.length = 0;
    this.activeObjects.length = 0;
    this.frameInstances.length = 0;
    this.projectorParts.length = 0;
    for (const { entries } of this.trailPools.values()) for (const { geometry } of entries) geometry.dispose();
    this.trailPools.clear();
    this.activeTrails.length = 0;
    this.assignments = null;
    this.textures = [];
    this.blits?.dispose();
    this.blits = null;
    for (const depth of this.depths.values()) depth.dispose();
    this.depths.clear();
    this.shadows?.dispose();
    this.shadows = null;
    this.shadow = undefined;
    this.pointMaps?.dispose();
    this.pointMaps = null;
    this.pointShadows = [];
    this.casters.length = 0;
    this.firstGrabs.clear();
    this.particles?.dispose();
    this.particles = null;
    this.videos?.dispose();
    this.videos = null;
    if (this.gpu === null) return;
    const { renderer, release } = this.gpu;
    this.gpu = null;
    if (this.buffer !== null) (renderer.getContext() as WebGL2RenderingContext).deleteBuffer(this.buffer);
    this.buffer = null;
    release();
  }

  dispose() {
    this.disposed = true;
    this.releaseGpu();
    this.loaded?.release();
    this.loaded = null;
  }
}

/**
 * Whether the part shows the RenderTexture that the camera draws into, or in a probe what is drawn after the probes: a
 * RenderTexture and the camera's depth. Call after the textures of the frame are set.
 */
function readsOwnTarget({ draw }: Part, view: VivifyCameraView | undefined) {
  if (view?.probe === true)
    return (
      draw.shader.readsDepth ||
      draw.shader.textures.some(({ uniform }) => vivifyRenderTexture(uniform.value) !== undefined)
    );
  const own = view?.texture?.target.texture;
  return own !== undefined && draw.shader.textures.some(({ uniform }) => uniform.value === own);
}

/** The place of a part in Unity's space: its box, or for particles its node. */
function partBounds({ worlds }: Instance, { draw, particle, skin, lightBounds }: Part) {
  const world = worlds[skin?.root ?? draw.node] ?? identity;
  if (particle === undefined && lightBounds !== undefined) return probeBounds.copy(lightBounds).applyMatrix4(world);
  position.setFromMatrixPosition(world);
  return probeBounds.set(position, position);
}

function bindProbe({ draw: { shader }, probe }: Part) {
  for (const { uniform, own } of shader.specCubes) {
    const texture = probe?.texture ?? own;
    if (uniform.value === texture) continue;
    uniform.value = texture;
    shader.material.uniformsNeedUpdate = true;
  }
}

function bindShadowCube({ draw: { shader }, shadowCube = null }: Part) {
  const uniform = shader.shadowCube;
  if (uniform === undefined || uniform.value === shadowCube) return;
  uniform.value = shadowCube;
  shader.material.uniformsNeedUpdate = true;
}

/** The state of a gameplay object at a time; false where it does not show. */
function sampleObject({ instance, start }: AssignedInstance, time: number) {
  const shown = instance.animation.sample(Math.max(0, time - start));
  if (shown) placeInstance(instance);
  return shown;
}

/** Copies a range and tells whether a value was another one. Object.is: the sign of a zero counts, NaN is equal to NaN. */
function keep(to: Float32Array | number[], from: ArrayLike<number>, start: number, count: number) {
  let changed = false;
  for (let i = start; i < start + count; i++) {
    const value = from[i] ?? 0;
    if (Object.is(to[i], value)) continue;
    to[i] = value;
    changed = true;
  }
  return changed;
}

/** The world matrices of the active nodes, in Unity's space. Calculates those whose local values or parent changed. */
function placeInstance(instance: Instance) {
  const { animation, worlds, placed, skins, parent: objectParent } = instance;
  const { nodes, active } = animation;
  const rootParent = objectParent ?? animation.trackParent;
  const rootMoved = keep(placed.parent, (rootParent ?? noParent).elements, 0, 16);
  let changed = false;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const world = worlds[i];
    if (node === undefined || world === undefined) continue;
    // a bone can be inactive
    if (active[i] === 0 && skins.length === 0) {
      placed.valid[i] = 0;
      continue;
    }
    let moved = placed.valid[i] === 0 || (node.parent === null ? rootMoved : placed.moved[node.parent] === 1);
    if (keep(placed.position, animation.position, i * 3, 3)) moved = true;
    if (keep(placed.rotation, animation.rotation, i * 4, 4)) moved = true;
    if (keep(placed.scale, animation.scale, i * 3, 3)) moved = true;
    placed.moved[i] = Number(moved);
    if (!moved) continue;
    placed.valid[i] = 1;
    const inverse = placed.inverses[i];
    if (inverse !== undefined) inverse.known = false;
    if (skins.length > 0) previousWorld.copy(world);
    position.fromArray(animation.position, i * 3);
    rotation.fromArray(animation.rotation, i * 4);
    scale.fromArray(animation.scale, i * 3);
    world.compose(position, rotation, scale);
    const parent = node.parent === null ? rootParent : worlds[node.parent];
    if (parent !== undefined) world.premultiply(parent);
    if (node.position_only) world.makeTranslation(position.setFromMatrixPosition(world));
    if (skins.length > 0 && !previousWorld.equals(world)) changed = true;
  }
  if (changed) instance.pose = {};
}

/** Leaves three.js's idea of the state true again. */
function endDraw(renderer: WebGLRenderer, { shader }: ShaderDraw['draw']) {
  const { color } = renderer.state.buffers;
  if (shader.cullFront) renderer.state.setCullFace(CullFaceBack);
  if (shader.colorMask === null) return;
  color.setLocked(false);
  // off and on, or its cache would skip the call
  color.setMask(false);
  color.setMask(true);
}
