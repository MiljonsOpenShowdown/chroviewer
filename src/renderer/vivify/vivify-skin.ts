// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/skinning.rs, changed for WebGL2/three.js (skinned on the CPU)
import { type BufferAttribute, BufferGeometry, DynamicDrawUsage, Matrix4, Sphere } from 'three';

import type { VivifyPack, VivifySkinnedRenderer } from './pack';

/** Floats per vertex of the pack: position, normal and tangent come first. */
const STRIDE = 46;

/** The vertex attributes that the bones move, with their offset in a vertex. */
const MOVED = new Map([
  ['_p2vs_location0', 0],
  ['_p2vs_location1', 3],
  ['_p2vs_location2', 6],
]);

/** One SkinnedMeshRenderer of one instance. Its vertices are in the space of the root bone, as Unity draws them. */
export class VivifySkin {
  /** The node whose world matrix is the object matrix. */
  readonly root: number;
  private readonly geometries: BufferGeometry[] = [];
  private readonly attributes = new Map<string, BufferAttribute>();
  private readonly source: Float32Array;
  private readonly indices: Uint32Array;
  private readonly weights: Float32Array;
  private readonly bind: Float32Array;
  /** 12 per bone: the columns of its 3 x 4 matrix */
  private readonly bones: Float32Array;
  private readonly blend = new Float32Array(12);
  private readonly work = new Matrix4();
  private readonly inverse = new Matrix4();

  constructor(
    pack: Pick<VivifyPack, 'meshes' | 'bytes' | 'floats'>,
    private readonly skinned: VivifySkinnedRenderer,
    node: number,
  ) {
    this.root = skinned.root ?? node;
    const mesh = pack.meshes[skinned.mesh];
    const skin = mesh?.skin;
    this.source = mesh === undefined ? new Float32Array() : pack.floats(mesh.vertices);
    const words = skin ? pack.bytes(skin.vertices) : new Uint8Array();
    // 8 words per vertex: 4 bones, 4 weights
    this.indices = new Uint32Array(words.buffer, words.byteOffset, words.length / 4);
    this.weights = new Float32Array(words.buffer, words.byteOffset, words.length / 4);
    this.bind = skin ? pack.floats(skin.bind_poses) : new Float32Array();
    this.bones = new Float32Array(skin ? Math.max(this.bind.length / 16, 1) * 12 : 0);
  }

  /** The geometry of one submesh with vertices of this renderer's own. */
  geometry(shared: BufferGeometry) {
    const geometry = new BufferGeometry();
    geometry.setIndex(shared.index);
    for (const [name, attribute] of Object.entries(shared.attributes)) {
      let own = this.attributes.get(name);
      if (own === undefined && MOVED.has(name)) {
        own = (attribute as BufferAttribute).clone().setUsage(DynamicDrawUsage);
        this.attributes.set(name, own);
      }
      geometry.setAttribute(name, own ?? attribute);
    }
    geometry.boundingSphere = new Sphere();
    this.geometries.push(geometry);
    return geometry;
  }

  update(worlds: readonly Matrix4[]) {
    const root = worlds[this.root];
    if (root === undefined) return;
    const { bind, bones, work, inverse } = this;
    inverse.copy(root).invert();
    let changed = false;
    for (let bone = 0; bone < bones.length / 12; bone++) {
      const node = this.skinned.bones[bone];
      const world = node === null || node === undefined ? undefined : worlds[node];
      work.identity();
      if (bind.length > 0) {
        work.fromArray(bind, bone * 16);
        if (world !== undefined) work.premultiply(world);
        work.premultiply(inverse);
      }
      for (let c = 0; c < 12; c++) {
        const value = Math.fround(work.elements[c + Math.floor(c / 3)] ?? 0);
        if (bones[bone * 12 + c] !== value) changed = true;
        bones[bone * 12 + c] = value;
      }
    }
    if (changed) this.move();
  }

  private move() {
    const { bones, indices, weights, source, blend } = this;
    const vertexCount = Math.min(source.length / STRIDE, indices.length / 8);
    for (let v = 0; v < vertexCount; v++) {
      blend.fill(0);
      for (let j = 0; j < 4; j++) {
        const weight = weights[v * 8 + 4 + j] ?? 0;
        if (weight === 0) continue;
        const from = (indices[v * 8 + j] ?? 0) * 12;
        for (let c = 0; c < 12; c++) blend[c] = (blend[c] ?? 0) + (bones[from + c] ?? 0) * weight;
      }
      for (const [name, offset] of MOVED) {
        const attribute = this.attributes.get(name);
        if (attribute === undefined) continue;
        const at = v * STRIDE + offset;
        const x = source[at] ?? 0;
        const y = source[at + 1] ?? 0;
        const z = source[at + 2] ?? 0;
        const point = offset === 0 ? 1 : 0;
        const out = attribute.array;
        const size = attribute.itemSize;
        const to = v * size;
        const movedX = (blend[0] ?? 0) * x + (blend[3] ?? 0) * y + (blend[6] ?? 0) * z + (blend[9] ?? 0) * point;
        const movedY = (blend[1] ?? 0) * x + (blend[4] ?? 0) * y + (blend[7] ?? 0) * z + (blend[10] ?? 0) * point;
        const movedZ = (blend[2] ?? 0) * x + (blend[5] ?? 0) * y + (blend[8] ?? 0) * z + (blend[11] ?? 0) * point;
        const length = point === 0 ? Math.hypot(movedX, movedY, movedZ) || 1 : 1;
        out[to] = movedX / length;
        if (size >= 2) out[to + 1] = movedY / length;
        if (size >= 3) out[to + 2] = movedZ / length;
      }
    }
    for (const attribute of this.attributes.values()) attribute.needsUpdate = true;
  }

  dispose() {
    for (const geometry of this.geometries) geometry.dispose();
  }
}
