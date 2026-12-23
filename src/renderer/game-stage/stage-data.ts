// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-pack/src/texture.rs and
// crates/bsr-engine/src/env/geometry.rs, changed for WebGL2/three.js
import { DataUtils } from 'three';

import type { EnvironmentData } from '../environment/types';
import { decodeBcn } from './bcn';
import { convertGamePack, meshKey } from './convert-pack';
import { readGamePack, VERTEX_STRIDE, type GamePack, type PackMesh, type PackTexture } from './pack-format';

/** Which block compressed formats the browser can take. */
export interface BlockCompressionSupport {
  s3tc: boolean;
  bptc: boolean;
  rgtc: boolean;
}

export interface StageMeshData {
  key: string;
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  tangents: Float32Array<ArrayBuffer>;
  colors: Uint8Array<ArrayBuffer>;
  /** Left out where the mesh has only zeros. */
  uvs: (Float32Array<ArrayBuffer> | undefined)[];
  indices: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
  groups: { start: number; count: number; materialIndex: number }[];
}

type StageTextureFormat = 'bc1' | 'bc3' | 'bc5' | 'bc7' | 'rgba8' | 'r8' | 'r16f' | 'rg16f';

export interface StageTextureData {
  index: number;
  format: StageTextureFormat;
  srgb: boolean;
  filter: number;
  anisotropy: number;
  wrapU: number;
  wrapV: number;
  faces: number;
  /** Per level the faces back to back. */
  levels: { data: Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>; width: number; height: number }[];
}

/** SongTimeSyncedVideoPlayer and VideoProjectionEffect: the object that is the screen. */
export interface StageVideoData {
  node: string;
  eventType: number;
  lightId: number;
}

export interface GameStageData {
  data: EnvironmentData;
  video?: StageVideoData;
  meshes: StageMeshData[];
  textures: StageTextureData[];
  probeTextures?: [number, number];
  lightmapTextures?: [number, number];
}

function meshData(pack: GamePack, mesh: PackMesh, key: string): StageMeshData {
  const vertexCount = mesh.primitives.reduce((sum, primitive) => sum + primitive.vertex_count, 0);
  const indexCount = mesh.primitives.reduce((sum, primitive) => sum + primitive.index_count, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const tangents = new Float32Array(vertexCount * 4);
  const colors = new Uint8Array(vertexCount * 4);
  const uvs = [44, 52, 60].map((offset) => ({ offset, values: new Float32Array(vertexCount * 2), used: false }));
  const indices = vertexCount > 65_535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  const groups: StageMeshData['groups'] = [];
  const { vertices } = pack;
  let vertex = 0;
  let index = 0;
  for (const [materialIndex, primitive] of mesh.primitives.entries()) {
    const firstVertex = vertex;
    for (let source = 0; source < primitive.vertex_count; source++, vertex++) {
      const at = (primitive.base_vertex + source) * VERTEX_STRIDE;
      const float = (offset: number) => vertices.getFloat32(at + offset, true);
      // Unity is left handed: z is negated and the winding turns around
      positions.set([float(0), float(4), -float(8)], vertex * 3);
      normals.set([float(12), float(16), -float(20)], vertex * 3);
      tangents.set([float(24), float(28), -float(32), -float(36)], vertex * 4);
      for (let channel = 0; channel < 4; channel++) {
        colors[vertex * 4 + channel] = vertices.getUint8(at + 40 + channel);
      }
      for (const uv of uvs) {
        const u = float(uv.offset);
        const v = float(uv.offset + 4);
        uv.values.set([u, v], vertex * 2);
        uv.used ||= u !== 0 || v !== 0;
      }
    }
    groups.push({ start: index, count: primitive.index_count, materialIndex });
    for (let triangle = 0; triangle < primitive.index_count; triangle += 3, index += 3) {
      const at = primitive.first_index + triangle;
      indices[index] = firstVertex + (pack.indices[at] ?? 0);
      indices[index + 1] = firstVertex + (pack.indices[at + 2] ?? 0);
      indices[index + 2] = firstVertex + (pack.indices[at + 1] ?? 0);
    }
  }
  return {
    key,
    positions,
    normals,
    tangents,
    colors,
    uvs: uvs.map((uv) => (uv.used ? uv.values : undefined)),
    indices,
    groups,
  };
}

function blockFormat(format: string, width: number, height: number, support: BlockCompressionSupport) {
  // WebGL takes S3TC only when the first level is made of whole blocks
  const wholeBlocks = width % 4 === 0 && height % 4 === 0;
  if (format.startsWith('bc1-')) return support.s3tc && wholeBlocks ? 'bc1' : undefined;
  if (format.startsWith('bc3-')) return support.s3tc && wholeBlocks ? 'bc3' : undefined;
  if (format.startsWith('bc5-')) return support.rgtc && wholeBlocks ? 'bc5' : undefined;
  if (format.startsWith('bc7-')) return support.bptc ? 'bc7' : undefined;
  return undefined;
}

function halfFloats(source: Uint8Array<ArrayBuffer>) {
  const floats = new Float32Array(source.slice().buffer);
  return Uint16Array.from(floats, (value) => DataUtils.toHalfFloat(Math.min(Math.max(value, -65_504), 65_504)));
}

function textureData(
  pack: GamePack,
  texture: PackTexture,
  index: number,
  support: BlockCompressionSupport,
): StageTextureData {
  const [base] = texture.levels;
  const isBlock = texture.format.startsWith('bc');
  const block = isBlock ? blockFormat(texture.format, base?.width ?? 0, base?.height ?? 0, support) : undefined;
  let format: StageTextureFormat;
  if (isBlock) format = block ?? 'rgba8';
  else if (texture.format.startsWith('rgba8')) format = 'rgba8';
  else if (texture.format === 'r8unorm') format = 'r8';
  else if (texture.format === 'r32float') format = 'r16f';
  else if (texture.format === 'rg32float') format = 'rg16f';
  else throw new Error(`texture format ${texture.format} is not supported`);
  return {
    index,
    format,
    srgb: texture.srgb,
    filter: texture.filter,
    anisotropy: texture.aniso,
    wrapU: texture.wrap_u,
    wrapV: texture.wrap_v,
    faces: texture.faces,
    levels: texture.levels.map(({ offset, size, width, height }) => {
      const source = pack.texels.subarray(offset, offset + size);
      if (format === 'r16f' || format === 'rg16f') return { data: halfFloats(source), width, height };
      const decoded =
        isBlock && block === undefined ? decodeBcn(texture.format, source, width, height) : source.slice();
      return { data: new Uint8Array(decoded), width, height };
    }),
  };
}

function stageVideo({ nodes }: GamePack): StageVideoData | undefined {
  for (const { name, extras } of nodes) {
    const { video } = (extras ?? {}) as { video?: Omit<StageVideoData, 'node'> };
    if (video !== undefined) return { node: name, eventType: video.eventType, lightId: video.lightId };
  }
  return undefined;
}

export function unpackGameStage(
  buffer: ArrayBuffer,
  id: string,
  title: string,
  support: BlockCompressionSupport,
): GameStageData {
  const pack = readGamePack(buffer);
  const data = convertGamePack(pack, id, title);
  const { probeTextures, lightmapTextures } = pack.extra;
  const usedMeshes = new Set(data.objects.map((object) => object.mesh));
  const usedTextures = new Set([...(probeTextures ?? []), ...(lightmapTextures ?? [])]);
  for (const { game } of Object.values(data.materials)) {
    for (const texture of Object.values(game?.textures ?? {})) usedTextures.add(texture);
  }
  return {
    data,
    video: stageVideo(pack),
    meshes: pack.meshes.flatMap((mesh, index) => {
      const key = meshKey(index);
      return usedMeshes.has(key) ? [meshData(pack, mesh, key)] : [];
    }),
    textures: pack.textures.flatMap((texture, index) =>
      usedTextures.has(index) ? [textureData(pack, texture, index, support)] : [],
    ),
    probeTextures,
    lightmapTextures,
  };
}

/** The buffers of a stage, to hand them over without a copy. */
export function stageBuffers({ meshes, textures }: GameStageData): ArrayBuffer[] {
  return [
    ...meshes.flatMap((mesh) => [
      mesh.positions.buffer,
      mesh.normals.buffer,
      mesh.tangents.buffer,
      mesh.colors.buffer,
      mesh.indices.buffer,
      ...mesh.uvs.flatMap((uv) => uv?.buffer ?? []),
    ]),
    ...textures.flatMap((texture) => texture.levels.map(({ data }) => data.buffer)),
  ];
}
