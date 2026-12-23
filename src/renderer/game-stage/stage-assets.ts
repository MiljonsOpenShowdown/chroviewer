import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  CompressedTexture,
  CubeTexture,
  Data3DTexture,
  DataTexture,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearMipmapNearestFilter,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapNearestFilter,
  NoColorSpace,
  RED_GREEN_RGTC2_Format,
  RedFormat,
  RepeatWrapping,
  RGBA_BPTC_Format,
  RGBA_S3TC_DXT1_Format,
  RGBA_S3TC_DXT5_Format,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  Vector4,
  type CompressedPixelFormat,
  type Texture,
} from 'three';

import type { LoadedEnvironmentAssets } from '../environment/environment-assets';
import { environmentCatalog } from '../environment/environment-catalog';
import type { EnvironmentBakedReflectionProbe } from '../environment/environment-runtime';
import { WORLD_NOISE_SIZE, worldNoiseSample } from '../materials/world-noise-texture';
import { GAME_BOX_MESH, GAME_SPRITE_MESH } from './convert-pack';
import type { GameStageResources } from './material-entry';
import type { BlockCompressionSupport, GameStageData, StageMeshData, StageTextureData } from './stage-data';
import { gameStagePack } from './stage-packs';
import type { StageWorkerRequest, StageWorkerResponse } from './stage-worker';

interface LoadedGameStageAssets extends LoadedEnvironmentAssets {
  gameStage: GameStageResources & { lightmapColors: Vector4[] };
}

interface SharedStage {
  data: GameStageData['data'];
  video: GameStageData['video'];
  resources: GameStageResources;
  probe?: [CubeTexture, CubeTexture];
  dispose: () => void;
}

interface CachedStage {
  refs: number;
  stage?: SharedStage;
  promise: Promise<SharedStage>;
}

const stages = new Map<string, CachedStage>();
const assetRoot = () => `${import.meta.env.BASE_URL}game-assets/`;

let manifest: Promise<Record<string, string>> | undefined;

function loadManifest() {
  manifest ??= fetch(`${assetRoot()}manifest.json`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`game stage manifest failed to load (${String(response.status)})`);
      const { packs } = (await response.json()) as { packs?: Record<string, string> };
      return packs ?? {};
    })
    .catch((error: unknown) => {
      manifest = undefined;
      throw error;
    });
  return manifest;
}

let blockCompression: BlockCompressionSupport | undefined;

function blockCompressionSupport() {
  if (blockCompression !== undefined) return blockCompression;
  const gl = document.createElement('canvas').getContext('webgl2');
  const has = (name: string) => gl?.getExtension(name) != null;
  blockCompression = {
    s3tc: has('WEBGL_compressed_texture_s3tc') && has('WEBGL_compressed_texture_s3tc_srgb'),
    bptc: has('EXT_texture_compression_bptc'),
    rgtc: has('EXT_texture_compression_rgtc'),
  };
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return blockCompression;
}

function unpackInWorker(request: StageWorkerRequest) {
  const worker = new Worker(new URL('./stage-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<GameStageData>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<StageWorkerResponse>) => {
      if (event.data.ok) resolve(event.data.stage);
      else reject(new Error(event.data.error));
    };
    worker.onerror = (event) => reject(new Error(event.message || 'game stage worker failed'));
    worker.onmessageerror = () => reject(new Error('game stage worker returned unreadable data'));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

const wrapping = (mode: number) =>
  mode === 1 ? ClampToEdgeWrapping : mode === 2 ? MirroredRepeatWrapping : RepeatWrapping;

const blockFormats: Partial<Record<StageTextureData['format'], CompressedPixelFormat>> = {
  bc1: RGBA_S3TC_DXT1_Format,
  bc3: RGBA_S3TC_DXT5_Format,
  bc5: RED_GREEN_RGTC2_Format,
  bc7: RGBA_BPTC_Format,
};

function setSampling(texture: Texture, source: StageTextureData) {
  const mipmapped = source.levels.length > 1;
  texture.wrapS = wrapping(source.wrapU);
  texture.wrapT = wrapping(source.wrapV);
  texture.magFilter = source.filter === 0 ? NearestFilter : LinearFilter;
  if (!mipmapped) texture.minFilter = texture.magFilter;
  else if (source.filter === 0) texture.minFilter = NearestMipmapNearestFilter;
  else texture.minFilter = source.filter === 1 ? LinearMipmapNearestFilter : LinearMipmapLinearFilter;
  texture.anisotropy = Math.max(source.anisotropy, 1);
  texture.colorSpace = source.srgb ? SRGBColorSpace : NoColorSpace;
  texture.generateMipmaps = false;
  // The pack holds the bottom row first, as WebGL wants it
  texture.flipY = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

function createStageTexture(source: StageTextureData): Texture {
  const [base] = source.levels;
  if (base === undefined) throw new Error('game stage texture has no levels');
  const block = blockFormats[source.format];
  if (block !== undefined) {
    const mipmaps = source.levels.map(({ data, width, height }) => ({
      data: data as Uint8Array<ArrayBuffer>,
      width,
      height,
    }));
    return setSampling(new CompressedTexture(mipmaps, base.width, base.height, block), source);
  }
  const half = source.format === 'r16f' || source.format === 'rg16f';
  const format = source.format === 'rgba8' ? RGBAFormat : source.format === 'rg16f' ? RGFormat : RedFormat;
  const texture = new DataTexture(base.data, base.width, base.height, format, half ? HalfFloatType : UnsignedByteType);
  if (source.levels.length > 1) texture.mipmaps = source.levels;
  return setSampling(texture, source);
}

function createStageCube(source: StageTextureData): CubeTexture {
  const faces = (level: StageTextureData['levels'][number]) => {
    const size = level.data.length / 6;
    return Array.from({ length: 6 }, (_, face) => {
      const data = level.data.subarray(face * size, (face + 1) * size);
      return new DataTexture(data as Uint8Array<ArrayBuffer>, level.width, level.height, RGBAFormat);
    });
  };
  const [base, ...mips] = source.levels;
  if (base === undefined || source.format !== 'rgba8') throw new Error('game stage probe is not readable');
  const texture = new CubeTexture(faces(base));
  // three.js takes the smaller levels of a data cube as further cubes
  texture.mipmaps = mips.map((level) => new CubeTexture(faces(level)));
  setSampling(texture, { ...source, wrapU: 1, wrapV: 1 });
  return texture;
}

function createStageGeometry(mesh: StageMeshData) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(mesh.normals, 3));
  geometry.setAttribute('tangent', new BufferAttribute(mesh.tangents, 4));
  geometry.setAttribute('color', new BufferAttribute(mesh.colors, 4, true));
  mesh.uvs.forEach((uv, index) => {
    if (uv !== undefined) geometry.setAttribute(index === 0 ? 'uv' : `uv${String(index)}`, new BufferAttribute(uv, 2));
  });
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  if (mesh.groups.length > 1) {
    for (const { start, count, materialIndex } of mesh.groups) geometry.addGroup(start, count, materialIndex);
  }
  geometry.computeBoundingSphere();
  return geometry;
}

function generatedGeometry(positions: number[], normals: number[] | undefined, indices: number[]) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  if (normals !== undefined) geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/** The box of ParametricBoxController: half extents of 1, the node scales it. */
function boxGeometry() {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const [axis, sign] of [0, 1, 2].flatMap((value) => [[value, 1] as const, [value, -1] as const])) {
    const first = positions.length / 3;
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      const corner = [0, 0, 0];
      const normal = [0, 0, 0];
      corner[axis] = sign;
      corner[u] = a * sign;
      corner[v] = b;
      normal[axis] = sign;
      positions.push(...corner);
      normals.push(...normal);
    }
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  return generatedGeometry(positions, normals, indices);
}

/** The strip of Parametric3SliceSpriteController: x is the side, y the row (cap, two of the body, cap). */
function spriteGeometry() {
  const positions = [0, 1, 2, 3].flatMap((row) => [-1, row, 0, 1, row, 0]);
  const indices = [0, 2, 4].flatMap((a) => [a, a + 1, a + 2, a + 1, a + 3, a + 2]);
  return generatedGeometry(positions, undefined, indices);
}

function solidTexture(value: number) {
  const texture = new DataTexture(new Uint8Array([value, value, value, 255]), 1, 1, RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

function noiseTexture() {
  const size = WORLD_NOISE_SIZE;
  const values = Uint8Array.from({ length: size ** 3 }, (_, index) =>
    worldNoiseSample(index % size, Math.floor(index / size) % size, Math.floor(index / size ** 2)),
  );
  const texture = new Data3DTexture(values, size, size, size);
  texture.format = RedFormat;
  texture.type = UnsignedByteType;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.wrapR = RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

async function loadStage(id: string): Promise<SharedStage> {
  const stem = gameStagePack(id);
  const file = stem === undefined ? undefined : (await loadManifest())[stem];
  if (file === undefined) throw new Error(`there is no game stage for ${id}`);
  const title = environmentCatalog.find((entry) => entry.id === id)?.title ?? id;
  const stage = await unpackInWorker({
    id,
    title,
    url: new URL(`${assetRoot()}${file}`, location.href).href,
    support: blockCompressionSupport(),
  });
  return createSharedStage(stage);
}

function createSharedStage(stage: GameStageData): SharedStage {
  const textures: (Texture | undefined)[] = [];
  for (const texture of stage.textures) {
    textures[texture.index] = texture.faces === 6 ? createStageCube(texture) : createStageTexture(texture);
  }
  const geometries = new Map(stage.meshes.map((mesh) => [mesh.key, createStageGeometry(mesh)]));
  geometries.set(GAME_BOX_MESH, boxGeometry());
  geometries.set(GAME_SPRITE_MESH, spriteGeometry());
  const white = solidTexture(255);
  const black = solidTexture(0);
  const cutoutNoise = noiseTexture();
  const [probe1, probe2] = (stage.probeTextures ?? []).map((index) => textures[index]);
  const [lightmap1, lightmap2] = (stage.lightmapTextures ?? []).map((index) => textures[index]);
  return {
    data: stage.data,
    video: stage.video,
    resources: {
      textures,
      geometries,
      white,
      black,
      cutoutNoise,
      lightmaps: [lightmap1 ?? black, lightmap2 ?? black],
      spectrum: { value: new Float32Array(64) },
    },
    probe: probe1 instanceof CubeTexture && probe2 instanceof CubeTexture ? [probe1, probe2] : undefined,
    dispose() {
      for (const texture of [...textures, white, black, cutoutNoise]) texture?.dispose();
      for (const geometry of geometries.values()) geometry.dispose();
    },
  };
}

function releaseStage(id: string, entry: CachedStage) {
  entry.refs -= 1;
  if (entry.refs > 0 || entry.stage === undefined) return;
  if (stages.get(id) === entry) stages.delete(id);
  entry.stage.dispose();
}

function cachedStage(id: string) {
  const cached = stages.get(id);
  if (cached !== undefined) return cached;
  const entry: CachedStage = { refs: 0, promise: loadStage(id) };
  stages.set(id, entry);
  entry.promise.then(
    (stage) => {
      entry.stage = stage;
      // Everyone who asked for it has left again
      if (entry.refs > 0) return;
      if (stages.get(id) === entry) stages.delete(id);
      stage.dispose();
    },
    () => {
      if (stages.get(id) === entry) stages.delete(id);
    },
  );
  return entry;
}

function bakedProbe(
  { data, probe }: SharedStage,
  lightmapColors: Vector4[],
): EnvironmentBakedReflectionProbe | undefined {
  if (probe === undefined || data.bakedReflectionProbe === undefined) return undefined;
  const position = new Vector3(...data.bakedReflectionProbe.position);
  const boxCenter = new Vector3(...(data.bakedReflectionProbe.boxOffset ?? [0, 0, 0])).add(position);
  const halfSize = new Vector3(...data.bakedReflectionProbe.size).multiplyScalar(0.5);
  return {
    textures: probe,
    position,
    boxMin: boxCenter.clone().sub(halfSize),
    boxMax: boxCenter.clone().add(halfSize),
    lightColors: Array.from({ length: 6 }, () => new Vector4()),
    lightmapColors,
    lights: data.bakedReflectionProbe.lights,
  };
}

function viewStage(stage: SharedStage) {
  const lightmapColors = Array.from({ length: 6 }, () => new Vector4());
  return {
    data: stage.data,
    textures: new Map<string, Texture>(),
    bakedReflectionProbe: bakedProbe(stage, lightmapColors),
    gameStage: { ...stage.resources, lightmapColors },
  };
}

/** The video screen of a stage that is loaded. */
export function gameStageVideo(id: string) {
  return stages.get(id)?.stage?.video;
}

/** The stage of the game look, shared by every view that shows it. Throws where there is no pack for the id. */
export async function loadGameStageAssets(id: string, signal?: AbortSignal): Promise<LoadedGameStageAssets> {
  const entry = cachedStage(id);
  entry.refs += 1;
  let released = false;
  const dispose = () => {
    if (released) return;
    released = true;
    releaseStage(id, entry);
  };
  try {
    const stage = await entry.promise;
    signal?.throwIfAborted();
    return { ...viewStage(stage), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
