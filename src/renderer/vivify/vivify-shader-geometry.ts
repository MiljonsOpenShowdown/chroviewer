import {
  BufferGeometry,
  DataTexture,
  InstancedBufferGeometry,
  RedIntegerFormat,
  Sphere,
  UnsignedIntType,
  type IUniform,
  type Texture,
  type WebGLRenderer,
} from 'three';

import type { VivifyGeometryProgram, VivifyPack, VivifyTessellation } from './pack';
import { vivifyMesh } from './vivify-geometry';
import { VIVIFY_MESH_PLACES, vivifyStageInputs } from './vivify-pulled-vertices';

export interface VivifyGeometryUniforms {
  vertex?: IUniform<Texture | null>;
  index?: IUniform<Texture | null>;
  mesh?: IUniform<Texture | null>;
  places?: IUniform<Float32Array>;
}

/** The most vertices of a draw with tessellation. */
const MAX_TESSELLATED_VERTICES = 600_000;

interface MeshWords {
  data: NonNullable<ReturnType<typeof vivifyMesh>>;
  vertex: DataTexture;
  indices: Map<string, DataTexture>;
}

/** Geometry shader inputs stay in data textures. gl_VertexID selects one possible output corner. */
export class VivifyShaderGeometry {
  private readonly meshes = new Map<string, MeshWords>();
  private readonly draws = new Map<string, BufferGeometry>();

  constructor(
    private readonly pack: VivifyPack,
    private readonly renderer: Pick<WebGLRenderer, 'capabilities' | 'initTexture'>,
    private readonly problems?: Set<string>,
  ) {}

  create(mesh: string, submesh: number, program: VivifyGeometryProgram) {
    let words = this.meshes.get(mesh);
    if (words === undefined) {
      const data = vivifyMesh(this.pack, JSON.parse(mesh) as { Bundle: number } | { Builtin: number }, true);
      if (data === undefined || data.vertexCount === 0) return undefined;
      const { buffer, byteOffset, byteLength } = data.vertices;
      const vertex = this.texture(new Uint32Array(buffer, byteOffset, byteLength / 4));
      words = { data, vertex, indices: new Map() };
      this.meshes.set(mesh, words);
    }
    const slot = Math.min(submesh, words.data.submeshes.length - 1);
    const range = words.data.submeshes[slot];
    if (range === undefined) return undefined;
    const [first, count, base] = range;
    const { primitive_vertices: primitive, vertices_per_triangle: emitted, tessellation, pulled = [] } = program;
    const primitives = Math.floor(count / primitive);
    const segments = tessellation && this.segments(tessellation, primitives);
    const vertices = primitives * emitted;
    if (primitive <= 0 || !Number.isSafeInteger(vertices) || vertices <= 0 || vertices > 0x7fffffff) return undefined;
    const key = `${mesh}/${String(slot)}/${String(primitive)}/${String(emitted)}${tessellation === undefined ? '' : `/${JSON.stringify(tessellation)}`}`;
    const known = this.draws.get(key);
    if (known !== undefined) {
      for (const word of pulled) vivifyStageInputs.get(known)?.words.add(word);
      return known;
    }

    const indexKey = `${String(slot)}/${String(segments)}`;
    let index = words.indices.get(indexKey);
    if (index === undefined) {
      const indices = words.data.indices.subarray(first, first + count).map((vertex) => vertex + base);
      if (indices.length !== count || indices.some((vertex) => vertex >= words.data.vertexCount)) return undefined;
      let data = indices;
      if (segments !== undefined) {
        data = new Uint32Array(count + 1);
        data[0] = segments;
        data.set(indices, 1);
      }
      index = this.texture(data);
      words.indices.set(indexKey, index);
    }
    let geometry = new BufferGeometry();
    if (tessellation === undefined || segments === undefined) geometry.setDrawRange(0, vertices);
    else geometry = patches(tessellation, segments, primitives);
    geometry.boundingSphere = new Sphere();
    this.draws.set(key, geometry);
    vivifyStageInputs.set(geometry, { vertex: words.vertex, index, emitted, words: new Set(pulled) });
    return geometry;
  }

  /** The most segments per edge that stay below the limit of vertices. */
  private segments({ mode, segments: wanted, vertices }: VivifyTessellation, patchCount: number) {
    // the fractional modes only have odd or even counts
    const step = mode < 3 ? 1 : 2;
    const least = mode === 4 ? 2 : 1;
    const most = Math.min(mode === 3 ? 63 : 64, least + step * Math.ceil(Math.max(wanted - least, 0) / step));
    let best: number | undefined;
    for (let n = least; n <= most; n += step) {
      if (patchCount * trianglesOf(n) * vertices <= MAX_TESSELLATED_VERTICES) best = n;
    }
    if (best === undefined) throw new Error('tessellation of a mesh with too many triangles');
    if (best < most)
      this.problems?.add(`tessellation: ${String(best)} segments per edge at most, a shader allows ${String(most)}`);
    return best;
  }

  bind(geometry: BufferGeometry, uniforms: VivifyGeometryUniforms) {
    const draw = vivifyStageInputs.get(geometry);
    if (uniforms.vertex !== undefined) uniforms.vertex.value = draw?.vertex ?? null;
    if (uniforms.index !== undefined) uniforms.index.value = draw?.index ?? null;
    if (uniforms.mesh !== undefined) uniforms.mesh.value = draw?.mesh ?? draw?.vertex ?? null;
    if (uniforms.places !== undefined) uniforms.places.value = draw?.places ?? VIVIFY_MESH_PLACES;
  }

  private texture(words: Uint32Array<ArrayBuffer>) {
    const { maxTextureSize } = this.renderer.capabilities;
    const width = Math.min(words.length, maxTextureSize);
    const height = Math.ceil(words.length / width);
    if (height > maxTextureSize) throw new Error('geometry input exceeds the device texture size');
    let data = words;
    if (words.length !== width * height) {
      data = new Uint32Array(width * height);
      data.set(words);
    }
    const texture = new DataTexture(data, width, height, RedIntegerFormat, UnsignedIntType);
    texture.needsUpdate = true;
    this.renderer.initTexture(texture);
    return texture;
  }

  dispose() {
    for (const geometry of this.draws.values()) geometry.dispose();
    this.draws.clear();
    for (const { vertex, indices } of this.meshes.values()) {
      vertex.dispose();
      for (const index of indices.values()) index.dispose();
    }
    this.meshes.clear();
  }
}

/** The triangles of a patch with `n` segments on each edge and inside: rings around a point or a triangle. */
const trianglesOf = (n: number) => (n === 1 ? 1 : 6 * Math.floor(n / 2) * Math.ceil(n / 2) + (n % 2));

function patches({ vertices, strip }: VivifyTessellation, segments: number, count: number) {
  const geometry = new InstancedBufferGeometry();
  geometry.instanceCount = count;
  const triangles = trianglesOf(segments);
  if (strip) {
    const indices: number[] = [];
    for (let first = 0; first < triangles * vertices; first += vertices)
      for (let i = first; i < first + vertices - 2; i++)
        indices.push(i + ((i - first) % 2), i + 1 - ((i - first) % 2), i + 2);
    geometry.setIndex(indices);
    geometry.setDrawRange(0, indices.length);
  } else geometry.setDrawRange(0, triangles * vertices);
  return geometry;
}
