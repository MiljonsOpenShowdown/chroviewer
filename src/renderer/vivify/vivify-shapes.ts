import type { VivifyBlendShapes, VivifyPack } from './pack';

/** Position, normal and tangent. */
const VALUES = 9;
/** Words per changed vertex: its index, then the values. */
const CHANGE = VALUES + 1;

type Frame = VivifyBlendShapes['channels'][number]['frames'][number];

/** The blend shapes of one SkinnedMeshRenderer of one instance. */
export class VivifyShapes {
  /** Per vertex what the shapes of the last update add to its position, normal and tangent. */
  readonly vertices: Float32Array;
  private readonly changes: Float32Array;
  private readonly indices: Uint32Array;
  private readonly weights: Float32Array;

  constructor(
    pack: Pick<VivifyPack, 'floats'>,
    private readonly shapes: VivifyBlendShapes,
    vertexCount: number,
  ) {
    this.vertices = new Float32Array(vertexCount * VALUES);
    this.changes = pack.floats(shapes.vertices);
    this.indices = new Uint32Array(this.changes.buffer, this.changes.byteOffset, this.changes.length);
    this.weights = new Float32Array(shapes.channels.length);
  }

  /** `weights`: one per channel. True when they are others than before. */
  update(weights: ArrayLike<number>) {
    const { channels } = this.shapes;
    let changed = false;
    for (let i = 0; i < channels.length; i++) {
      // the game's player settings have legacyClampBlendShapeWeights on
      const most = channels[i]?.frames.at(-1)?.weight ?? 0;
      const weight = Math.fround(Math.min(Math.max(weights[i] ?? 0, 0), most));
      if (this.weights[i] !== weight) changed = true;
      this.weights[i] = weight;
    }
    if (!changed) return false;
    this.vertices.fill(0);
    for (let i = 0; i < channels.length; i++) {
      const weight = this.weights[i] ?? 0;
      const frames = channels[i]?.frames ?? [];
      const next = weight > 0 ? frames.findIndex((frame) => weight <= frame.weight) : -1;
      const to = frames[next];
      if (to === undefined) continue;
      const from = frames[next - 1];
      const start = from?.weight ?? 0;
      const share = (weight - start) / (to.weight - start);
      if (from !== undefined) this.add(from, 1 - share);
      this.add(to, share);
    }
    return true;
  }

  private add(frame: Frame, amount: number) {
    const { vertices, changes, indices } = this;
    for (let at = frame.first * CHANGE; at < (frame.first + frame.count) * CHANGE; at += CHANGE) {
      const vertex = (indices[at] ?? 0) * VALUES;
      for (let c = 0; c < VALUES; c++)
        vertices[vertex + c] = (vertices[vertex + c] ?? 0) + amount * (changes[at + 1 + c] ?? 0);
    }
  }
}
