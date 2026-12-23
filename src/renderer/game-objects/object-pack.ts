// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/objects/asset.rs, changed for
// WebGL2/three.js
import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  CubeTexture,
  Data3DTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearMipmapNearestFilter,
  MirroredRepeatWrapping,
  NearestFilter,
  NoColorSpace,
  RedFormat,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  TextureLoader,
  type Texture,
} from 'three';
import { z } from 'zod';

const MAGIC = 'BSOBJ';
const VERSION = 1;
const VERTEX_FLOATS = 12;

const range = z.tuple([z.number(), z.number()]);
const headerSchema = z.object({
  meshes: z.array(
    z.object({
      name: z.string(),
      baseVertex: z.number(),
      vertexCount: z.number(),
      firstIndex: z.number(),
      indexCount: z.number(),
    }),
  ),
  textures: z.array(
    z.object({
      name: z.string(),
      format: z.enum(['rgba8unorm', 'rgba8unorm-srgb', 'r8unorm']),
      dimension: z.enum(['2d', 'cube', '3d']),
      levels: z.array(
        z.object({
          offset: z.number(),
          size: z.number(),
          width: z.number(),
          height: z.number(),
          layers: z.number(),
        }),
      ),
      filter: z.number(),
      aniso: z.number(),
      wrapU: z.number(),
      wrapV: z.number(),
      wrapW: z.number(),
    }),
  ),
  vertices: range,
  indices: range,
});
const manifestSchema = z.object({ objects: z.string() });

type PackHeader = z.infer<typeof headerSchema>;
type PackTexture = PackHeader['textures'][number];

type ObjectMesh =
  | 'note_cube'
  | 'chain_head'
  | 'chain_link'
  | 'bomb'
  | 'bomb_debris'
  | 'arrow'
  | 'saber_blade'
  | 'saber_edges'
  | 'saber_handle'
  | 'wall_frame'
  | 'wall_core';

type ObjectTexture =
  | 'notes_reflection'
  | 'cutout_noise'
  | 'arrow_glow'
  | 'circle_glow'
  | 'mist_noise'
  | 'displacement_noise'
  | 'saber_noise'
  | 'gradient_stripe'
  | 'distortion_wave'
  | 'sparkle';

const WRAPPINGS = [RepeatWrapping, ClampToEdgeWrapping, MirroredRepeatWrapping] as const;

function createTexture(entry: PackTexture, bytes: Uint8Array<ArrayBuffer>) {
  const format = entry.format === 'r8unorm' ? RedFormat : RGBAFormat;
  const images = entry.levels.map(({ offset, size, width, height }) => ({
    data: bytes.subarray(offset, offset + size),
    width,
    height,
  }));
  const base = images[0];
  const baseLevel = entry.levels[0];
  if (base === undefined || baseLevel === undefined) throw new Error(`object texture ${entry.name} is empty`);

  let texture: Texture;
  if (entry.dimension === '3d') {
    const volume = new Data3DTexture(base.data, base.width, base.height, baseLevel.layers);
    volume.wrapR = WRAPPINGS[entry.wrapW as 0 | 1 | 2];
    texture = volume;
  } else if (entry.dimension === 'cube') {
    const faces = images.map(({ data, width, height }) => {
      const faceSize = data.length / 6;
      return Array.from(
        { length: 6 },
        (_, face) => new DataTexture(data.subarray(face * faceSize, (face + 1) * faceSize), width, height, format),
      );
    });
    const cube = new CubeTexture(faces[0]);
    // three.js uploads the levels of a cube of data textures from `image` lists, which its types do not know
    cube.mipmaps = faces.slice(1).map((image) => ({ image })) as unknown as CubeTexture['mipmaps'];
    texture = cube;
  } else {
    texture = new DataTexture(base.data, base.width, base.height);
    if (images.length > 1) texture.mipmaps = images;
  }
  texture.format = format;
  texture.colorSpace = entry.format === 'rgba8unorm-srgb' ? SRGBColorSpace : NoColorSpace;
  texture.wrapS = WRAPPINGS[entry.wrapU as 0 | 1 | 2];
  texture.wrapT = WRAPPINGS[entry.wrapV as 0 | 1 | 2];
  texture.magFilter = entry.filter === 0 ? NearestFilter : LinearFilter;
  if (images.length === 1) texture.minFilter = texture.magFilter;
  else texture.minFilter = entry.filter === 2 ? LinearMipmapLinearFilter : LinearMipmapNearestFilter;
  texture.anisotropy = entry.aniso;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/** The game's object meshes and textures. Textures are created on first use and shared by every view. */
export class ObjectPack {
  private readonly textures = new Map<ObjectTexture, Texture>();
  private trail: Texture | null = null;

  constructor(
    private readonly header: PackHeader,
    private readonly bytes: Uint8Array<ArrayBuffer>,
    private readonly vertices: Float32Array,
    private readonly indices: Uint16Array,
  ) {}

  texture(name: ObjectTexture) {
    let texture = this.textures.get(name);
    if (texture === undefined) {
      const entry = this.header.textures.find((candidate) => candidate.name === name);
      if (entry === undefined) throw new Error(`object texture ${name} is missing`);
      texture = createTexture(entry, this.bytes);
      this.textures.set(name, texture);
    }
    return texture;
  }

  // The pack does not have this one: their player embeds it (crates/bsr-engine/src/objects/full_trail.rgb)
  trailTexture() {
    if (this.trail === null) {
      this.trail = new TextureLoader().load(`${import.meta.env.BASE_URL}textures/game-saber-trail.png`);
      this.trail.colorSpace = SRGBColorSpace;
      this.trail.generateMipmaps = false;
      this.trail.minFilter = LinearFilter;
      this.trail.flipY = false;
    }
    return this.trail;
  }

  /**
   * A new geometry in scene space: Unity's z is negated, so the triangles turn over. The caller owns it.
   * Saber parts are modelled along y and get the saber model's own Euler(-90, 0, 0) too, so the blade points to -z.
   */
  geometry(name: ObjectMesh) {
    const mesh = this.header.meshes.find((candidate) => candidate.name === name);
    if (mesh === undefined) throw new Error(`object mesh ${name} is missing`);
    const saber = name.startsWith('saber_');
    const position = new Float32Array(mesh.vertexCount * 3);
    const normal = new Float32Array(mesh.vertexCount * 3);
    const tangent = new Float32Array(mesh.vertexCount * 4);
    const uv = new Float32Array(mesh.vertexCount * 2);
    const { vertices } = this;
    for (let index = 0; index < mesh.vertexCount; index++) {
      const at = (mesh.baseVertex + index) * VERTEX_FLOATS;
      const read = (offset: number) => vertices[at + offset] ?? 0;
      for (const [target, offset] of [
        [position, 0],
        [normal, 3],
      ] as const) {
        const [x, y, z] = [read(offset), read(offset + 1), read(offset + 2)];
        target.set(saber ? [x, z, y] : [x, y, -z], index * 3);
      }
      tangent.set([read(6), read(7), -read(8), -read(9)], index * 4);
      uv.set([read(10), read(11)], index * 2);
    }
    const triangles = this.indices.slice(mesh.firstIndex, mesh.firstIndex + mesh.indexCount);
    for (let index = 0; index < triangles.length; index += 3) {
      const second = triangles[index + 1] ?? 0;
      triangles[index + 1] = triangles[index + 2] ?? 0;
      triangles[index + 2] = second;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setAttribute('normal', new BufferAttribute(normal, 3));
    geometry.setAttribute('uv', new BufferAttribute(uv, 2));
    if (name === 'wall_core') geometry.setAttribute('tangent', new BufferAttribute(tangent, 4));
    geometry.setIndex(new BufferAttribute(triangles, 1));
    return geometry;
  }

  dispose() {
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
    this.trail?.dispose();
    this.trail = null;
  }
}

export function parseObjectPack(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, MAGIC.length));
  if (magic !== MAGIC || view.getUint32(8, true) !== VERSION) throw new Error('not a BSOBJ version 1 file');
  const headerLength = view.getUint32(12, true);
  const json: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 16, headerLength)));
  const header = headerSchema.parse(json);
  // The data starts at the next multiple of 16, so the typed arrays below are aligned
  const start = Math.ceil((16 + headerLength) / 16) * 16;
  const [vertexOffset, vertexLength] = header.vertices;
  const [indexOffset, indexLength] = header.indices;
  return new ObjectPack(
    header,
    new Uint8Array(buffer, start),
    new Float32Array(buffer, start + vertexOffset, vertexLength / 4),
    new Uint16Array(buffer, start + indexOffset, indexLength / 2),
  );
}

async function loadObjectPack() {
  const base = `${import.meta.env.BASE_URL}game-assets/`;
  const manifestResponse = await fetch(`${base}manifest.json`);
  if (!manifestResponse.ok) throw new Error(`manifest.json: HTTP ${manifestResponse.status}`);
  const manifest = manifestSchema.parse(await manifestResponse.json());
  const response = await fetch(base + manifest.objects);
  if (!response.ok) throw new Error(`${manifest.objects}: HTTP ${response.status}`);
  let blob = await response.blob();
  // Some servers send .gz files with Content-Encoding: gzip, then the browser has unpacked it already
  const start = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  if (start[0] === 0x1f && start[1] === 0x8b) {
    blob = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  }
  return parseObjectPack(await blob.arrayBuffer());
}

let shared: { pack: Promise<ObjectPack | null>; users: number } | null = null;

/**
 * Loads the pack once for all views, away from the main thread. `ready` runs when it is there; without the files it
 * never runs and the caller keeps the classic objects. The returned function gives the pack back: with the last user
 * its memory goes too.
 */
export function acquireObjectPack(ready: (pack: ObjectPack) => void) {
  shared ??= {
    users: 0,
    pack: loadObjectPack().catch((error: unknown) => {
      console.error('game objects failed to load, the classic objects stay', error);
      return null;
    }),
  };
  const current = shared;
  current.users++;
  let released = false;
  void current.pack.then((pack) => {
    if (pack !== null && !released) ready(pack);
  });
  return () => {
    if (released) return;
    released = true;
    current.users--;
    if (current.users > 0) return;
    if (shared === current) shared = null;
    void current.pack.then((pack) => pack?.dispose());
  };
}
