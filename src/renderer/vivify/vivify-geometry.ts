// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/{env/primitives,vivify/layout,vivify/resources}.rs, changed for WebGL2/three.js
import { Box3, BufferAttribute, BufferGeometry, Int32BufferAttribute, IntType, Sphere, Vector3 } from 'three';

import type { VivifyPack, VivifyProgram } from './pack';

type Vector3Value = readonly [number, number, number];
type Profile = (readonly [radius: number, y: number, normal: readonly [number, number], v: number])[];

/** Vertices in the pack's layout, and the index range of each submesh. */
interface MeshData {
  vertices: ArrayBufferView<ArrayBuffer>;
  vertexCount: number;
  indices: Uint32Array;
  submeshes: [first: number, count: number, baseVertex: number][];
}

const STRIDE = 184;

/** Byte offset of a shader location: position, normal, tangent, colour, then 8 UV sets. */
export const attributeOffset = (location: number) =>
  location === 0
    ? 0
    : location === 1
      ? 12
      : location === 2
        ? 24
        : location >= 4 && location < 12
          ? 56 + 16 * (location - 4)
          : 40;

class MeshBuilder {
  readonly vertices: number[] = [];
  readonly indices: number[] = [];

  get count() {
    return this.vertices.length / (STRIDE / 4);
  }

  vertex(
    position: Vector3Value,
    normal: Vector3Value,
    tangent: Vector3Value,
    uv: readonly [number, number],
    uv1: readonly [number, number] = uv,
  ) {
    this.vertices.push(...position, ...normal, ...tangent, -1, 1, 1, 1, 1, ...uv, 0, 1, ...uv1, 0, 1);
    for (let set = 2; set < 8; set++) this.vertices.push(0, 0, 0, 1);
    return this.count - 1;
  }

  /** Clockwise (Unity's front face) seen from the side its normals point to. */
  triangle(a: number, b: number, c: number) {
    const value = (vertex: number, component: number) => this.vertices[(vertex * STRIDE) / 4 + component] ?? 0;
    const edge = (vertex: number, i: number) => value(vertex, i % 3) - value(a, i % 3);
    let facing = 0;
    let area = 0;
    for (let i = 0; i < 3; i++) {
      const cross = edge(b, i + 1) * edge(c, i + 2) - edge(b, i + 2) * edge(c, i + 1);
      facing += cross * (value(a, 3 + i) + value(b, 3 + i) + value(c, 3 + i));
      area += cross * cross;
    }
    if (area < 1e-14) return;
    if (facing >= 0) this.indices.push(a, b, c);
    else this.indices.push(a, c, b);
  }

  quad(a: number, b: number, c: number, d: number) {
    this.triangle(a, b, c);
    this.triangle(a, c, d);
  }

  /** Turns the profile around y. u goes from 0 to 1 over the angles, which start at +x and grow to +z. */
  lathe(profile: Profile, segments: number, from = 0, to = Math.PI * 2) {
    const base = this.count;
    for (const [radius, y, [out, up], v] of profile) {
      for (let s = 0; s <= segments; s++) {
        const angle = from + (s / segments) * (to - from);
        const sin = Math.sin(angle);
        const cos = Math.cos(angle);
        this.vertex([radius * cos, y, radius * sin], [out * cos, up, out * sin], [-sin, 0, cos], [s / segments, v]);
      }
    }
    for (let row = 0; row < profile.length - 1; row++) {
      for (let s = 0; s < segments; s++) {
        const a = base + row * (segments + 1) + s;
        const b = a + segments + 1;
        this.quad(a, a + 1, b + 1, b);
      }
    }
  }

  cap(y: number, radius: number, up: number, segments: number) {
    // both caps read the right way round from outside
    const center = this.vertex([0, y, 0], [0, up, 0], [-up, 0, 0], [0.5, 0.5]);
    for (let s = 0; s <= segments; s++) {
      const angle = (s / segments) * Math.PI * 2;
      const sin = Math.sin(angle);
      const cos = Math.cos(angle);
      this.vertex([radius * cos, y, radius * sin], [0, up, 0], [-up, 0, 0], [0.5 - 0.5 * up * cos, 0.5 - 0.5 * sin]);
    }
    for (let s = 1; s <= segments; s++) this.triangle(center, center + s, center + s + 1);
  }
}

/** Unity's cube, a vertex per row: position, normal, tangent, uv, lightmap uv. */
const CUBE_VERTICES = [
  [0.5, -0.5, 0.5, 0, 0, 1, -1, 0, 0, 0, 0, 0.6909865, 0.3471644],
  [-0.5, -0.5, 0.5, 0, 0, 1, -1, 0, 0, 1, 0, 0.9966581, 0.3471644],
  [0.5, 0.5, 0.5, 0, 0, 1, -1, 0, 0, 0, 1, 0.6909865, 0.65283585],
  [-0.5, 0.5, 0.5, 0, 0, 1, -1, 0, 0, 1, 1, 0.9966581, 0.65283585],
  [0.5, 0.5, -0.5, 0, 1, 0, -1, 0, 0, 0, 1, 0.3097273, 0.34716424],
  [-0.5, 0.5, -0.5, 0, 1, 0, -1, 0, 0, 1, 1, 0.0040557664, 0.34716424],
  [0.5, -0.5, -0.5, 0, 0, -1, -1, 0, 0, 0, 1, 0.34716424, 0.65283585],
  [-0.5, -0.5, -0.5, 0, 0, -1, -1, 0, 0, 1, 1, 0.65283585, 0.65283585],
  [0.5, 0.5, 0.5, 0, 1, 0, -1, 0, 0, 0, 0, 0.3097273, 0.65283585],
  [-0.5, 0.5, 0.5, 0, 1, 0, -1, 0, 0, 1, 0, 0.0040557664, 0.65283585],
  [0.5, 0.5, -0.5, 0, 0, -1, -1, 0, 0, 0, 0, 0.34716424, 0.34716424],
  [-0.5, 0.5, -0.5, 0, 0, -1, -1, 0, 0, 1, 0, 0.65283585, 0.34716424],
  [0.5, -0.5, -0.5, 0, -1, 0, -1, 0, 0, 0, 0, 0.34716424, 0.0040557664],
  [0.5, -0.5, 0.5, 0, -1, 0, -1, 0, 0, 0, 1, 0.34716424, 0.3097273],
  [-0.5, -0.5, 0.5, 0, -1, 0, -1, 0, 0, 1, 1, 0.65283585, 0.3097273],
  [-0.5, -0.5, -0.5, 0, -1, 0, -1, 0, 0, 1, 0, 0.65283585, 0.0040557664],
  [-0.5, -0.5, 0.5, -1, 0, 0, 0, 0, -1, 0, 0, 0.6902728, 0.3097273],
  [-0.5, 0.5, 0.5, -1, 0, 0, 0, 0, -1, 0, 1, 0.99594426, 0.3097273],
  [-0.5, 0.5, -0.5, -1, 0, 0, 0, 0, -1, 1, 1, 0.99594426, 0.0040557664],
  [-0.5, -0.5, -0.5, -1, 0, 0, 0, 0, -1, 1, 0, 0.6902728, 0.0040557664],
  [0.5, -0.5, -0.5, 1, 0, 0, 0, 0, 1, 0, 0, 0.3097273, 0.0040557664],
  [0.5, 0.5, -0.5, 1, 0, 0, 0, 0, 1, 0, 1, 0.0040557664, 0.0040557664],
  [0.5, 0.5, 0.5, 1, 0, 0, 0, 0, 1, 1, 1, 0.0040557664, 0.3097273],
  [0.5, -0.5, 0.5, 1, 0, 0, 0, 0, 1, 1, 0, 0.3097273, 0.3097273],
] as const;
const CUBE_INDICES = [
  0, 2, 3, 0, 3, 1, 8, 4, 5, 8, 5, 9, 10, 6, 7, 10, 7, 11, 12, 13, 14, 12, 14, 15, 16, 17, 18, 16, 18, 19, 20, 21, 22,
  20, 22, 23,
];

function arc(from: number, to: number, rings: number, centerY: number, v: (y: number) => number): Profile {
  return Array.from({ length: rings + 1 }, (_, ring) => {
    const angle = from + ((to - from) * ring) / rings;
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    const y = centerY + 0.5 * sin;
    return [0.5 * cos, y, [cos, sin], v(y)] as const;
  });
}

// Fitted to the game's meshes, which are not made of rings: v follows the height, on the sphere up to near the poles
const sphereV = (y: number) => 0.5 + (2 / Math.PI) * y + 0.155 * (2 * y) ** 19;
const capsuleV = (y: number) => 0.5 + y / 2;

/** Unity's built-in meshes by their path id. */
function builtinMesh(id: number): MeshData | undefined {
  const mesh = new MeshBuilder();
  switch (id) {
    case 10202:
      for (const [x, y, z, nx, ny, nz, tx, ty, tz, u, v, u1, v1] of CUBE_VERTICES)
        mesh.vertex([x, y, z], [nx, ny, nz], [tx, ty, tz], [u, v], [u1, v1]);
      mesh.indices.push(...CUBE_INDICES);
      break;
    case 10206:
      // the texture goes around twice
      for (const from of [0, Math.PI]) {
        mesh.lathe(
          [
            [0.5, -1, [1, 0], 0],
            [0.5, 1, [1, 0], 1],
          ],
          10,
          from,
          from + Math.PI,
        );
      }
      mesh.cap(1, 0.5, 1, 20);
      mesh.cap(-1, 0.5, -1, 20);
      break;
    case 10207:
      // the seam is at -x
      mesh.lathe(arc(-Math.PI / 2, Math.PI / 2, 16, 0, sphereV), 24, -Math.PI, Math.PI);
      break;
    case 10208:
      mesh.lathe([...arc(-Math.PI / 2, 0, 8, -0.5, capsuleV), ...arc(0, Math.PI / 2, 8, 0.5, capsuleV)], 24);
      break;
    case 10209:
      for (let z = 0; z <= 10; z++)
        for (let x = 0; x <= 10; x++) mesh.vertex([5 - x, 0, 5 - z], [0, 1, 0], [-1, 0, 0], [x / 10, z / 10]);
      for (let z = 0; z < 10; z++)
        for (let x = 0; x < 10; x++) mesh.quad(z * 11 + x, z * 11 + x + 1, z * 11 + x + 12, z * 11 + x + 11);
      break;
    case 10210:
      for (const [u, v] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const)
        mesh.vertex([u - 0.5, v - 0.5, 0], [0, 0, -1], [1, 0, 0], [u, v]);
      mesh.indices.push(0, 3, 1, 3, 0, 2);
      break;
    default:
      return undefined;
  }
  return {
    vertices: new Float32Array(mesh.vertices),
    vertexCount: mesh.count,
    indices: new Uint32Array(mesh.indices),
    submeshes: [[0, mesh.indices.length, 0]],
  };
}

/** The quad of Graphics.Blit. */
export function blitMesh(): MeshData {
  const mesh = new MeshBuilder();
  for (const [x, y] of [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ] as const)
    mesh.vertex([x, y, 0.1], [0, 0, 1], [1, 0, 0], [x, y]);
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2]);
  return { vertices: new Float32Array(mesh.vertices), vertexCount: 4, indices, submeshes: [[0, 6, 0]] };
}

type VivifyMeshRef = VivifyPack['prefabs'][string][number]['renderers'][number]['mesh'];

/** The mesh of a renderer. Point submeshes are only used by geometry programs. */
export function vivifyMesh(pack: VivifyPack, ref: VivifyMeshRef, includePoints = false): MeshData | undefined {
  if (ref === null || 'Game' in ref) return undefined;
  if ('Builtin' in ref) return builtinMesh(ref.Builtin);
  const mesh = pack.meshes[ref.Bundle];
  if (mesh === undefined) return undefined;
  const indices = pack.bytes(mesh.indices);
  return {
    vertices: pack.bytes(mesh.vertices),
    vertexCount: mesh.vertex_count,
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.length / 4),
    submeshes: includePoints
      ? mesh.submeshes
      : mesh.submeshes.map((range, i) => (mesh.points[i] === true ? [0, 0, 0] : range)),
  };
}

type VertexInput = VivifyProgram['reflection']['inputs'][number];

function vertexAttribute({ vertices, vertexCount }: MeshData, { location, components, kind }: VertexInput) {
  const size = location <= 1 ? Math.min(components, 3) : components;
  const integer = kind === 'i' || kind === 'u';
  const View = integer ? Int32Array : Float32Array;
  const source = new View(vertices.buffer, vertices.byteOffset, vertices.byteLength / 4);
  const out = new View(vertexCount * size);
  const offset = attributeOffset(location) / 4;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const from = (vertex * STRIDE) / 4 + offset;
    for (let c = 0; c < size; c++) out[vertex * size + c] = source[from + c] ?? 0;
  }
  if (!integer) return new BufferAttribute(out, size);
  const attribute = new Int32BufferAttribute(out as Int32Array, size);
  attribute.gpuType = IntType;
  return attribute;
}

/** naga's name of a vertex input. */
const inputName = (location: number) => `_p2vs_location${String(location)}`;

/** One geometry per submesh, with the vertex data that the shaders read. */
export function createVivifyGeometries(mesh: MeshData, inputs: Iterable<VertexInput>) {
  const attributes = new Map<string, BufferAttribute>();
  for (const input of inputs) {
    const name = inputName(input.location);
    if (!attributes.has(name)) attributes.set(name, vertexAttribute(mesh, input));
  }
  const { vertices, vertexCount } = mesh;
  const vertexData = new Float32Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 4);
  const bounds = new Box3();
  const point = new Vector3();
  for (let vertex = 0; vertex < vertexCount; vertex++)
    bounds.expandByPoint(point.fromArray(vertexData, vertex * (STRIDE / 4)));
  return mesh.submeshes.map(([first, count, baseVertex]) => {
    const geometry = new BufferGeometry();
    for (const [name, attribute] of attributes) geometry.setAttribute(name, attribute);
    // WebGL2 has no base vertex
    const indices = mesh.indices.subarray(first, first + count).map((index) => index + baseVertex);
    const valid = indices.every((index) => index < mesh.vertexCount);
    geometry.setIndex(new BufferAttribute(valid ? indices : new Uint32Array(), 1));
    if (!bounds.isEmpty()) geometry.boundingBox = bounds;
    // three.js would look for a position attribute; VivifyScene sorts and does not cull
    geometry.boundingSphere = new Sphere();
    return geometry;
  });
}
