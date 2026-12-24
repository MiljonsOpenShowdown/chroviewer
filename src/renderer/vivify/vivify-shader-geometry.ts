import {
  BufferGeometry,
  DataTexture,
  RedIntegerFormat,
  Sphere,
  UnsignedIntType,
  type IUniform,
  type Texture,
  type WebGLRenderer,
} from 'three';

import type { VivifyGeometryProgram, VivifyPack } from './pack';
import { vivifyMesh } from './vivify-geometry';

export interface VivifyGeometryUniforms {
  vertex?: IUniform<Texture | null>;
  index?: IUniform<Texture | null>;
}

interface MeshWords {
  data: NonNullable<ReturnType<typeof vivifyMesh>>;
  vertex: DataTexture;
  indices: Map<number, DataTexture>;
}

interface GeometryDraw {
  vertex: DataTexture;
  index: DataTexture;
  geometry: BufferGeometry;
}

/** Geometry shader inputs stay in data textures. gl_VertexID selects one possible output corner. */
export class VivifyShaderGeometry {
  private readonly meshes = new Map<string, MeshWords>();
  private readonly draws = new Map<string, GeometryDraw>();
  private readonly inputs = new WeakMap<BufferGeometry, GeometryDraw>();

  constructor(
    private readonly pack: VivifyPack,
    private readonly renderer: Pick<WebGLRenderer, 'capabilities' | 'initTexture'>,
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
    const { primitive_vertices: primitive, vertices_per_triangle: emitted } = program;
    const vertices = Math.floor(count / primitive) * emitted;
    if (primitive <= 0 || !Number.isSafeInteger(vertices) || vertices <= 0 || vertices > 0x7fffffff) return undefined;
    const key = `${mesh}/${String(slot)}/${String(primitive)}/${String(emitted)}`;
    const known = this.draws.get(key);
    if (known !== undefined) return known.geometry;

    let index = words.indices.get(slot);
    if (index === undefined) {
      const indices = words.data.indices.subarray(first, first + count).map((vertex) => vertex + base);
      if (indices.length !== count || indices.some((vertex) => vertex >= words.data.vertexCount)) return undefined;
      index = this.texture(indices);
      words.indices.set(slot, index);
    }
    const geometry = new BufferGeometry();
    geometry.boundingSphere = new Sphere();
    geometry.setDrawRange(0, vertices);
    const draw = { vertex: words.vertex, index, geometry };
    this.draws.set(key, draw);
    this.inputs.set(geometry, draw);
    return geometry;
  }

  bind(geometry: BufferGeometry, uniforms: VivifyGeometryUniforms) {
    const draw = this.inputs.get(geometry);
    if (uniforms.vertex !== undefined) uniforms.vertex.value = draw?.vertex ?? null;
    if (uniforms.index !== undefined) uniforms.index.value = draw?.index ?? null;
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
    for (const { geometry } of this.draws.values()) geometry.dispose();
    this.draws.clear();
    for (const { vertex, indices } of this.meshes.values()) {
      vertex.dispose();
      for (const index of indices.values()) index.dispose();
    }
    this.meshes.clear();
  }
}
