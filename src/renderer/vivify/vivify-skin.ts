// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/skinning.rs, changed for WebGL2/three.js (skinned with transform feedback)
import { BufferGeometry, GLBufferAttribute, Matrix4, Sphere, type WebGLRenderer } from 'three';

import type { VivifyPack, VivifySkinnedRenderer } from './pack';
import {
  setVivifyPlaces,
  VIVIFY_MESH_PLACES,
  vivifyMeshInput,
  vivifyRowWord,
  vivifyStageInputs,
  vivifyWordRows,
  VivifyWords,
} from './vivify-pulled-vertices';
import { VivifyShapes } from './vivify-shapes';

/** Floats per vertex of the pack: position, normal and tangent come first. */
const STRIDE = 46;

/** What the bones move: the attributes of the converted shaders with their components, in the order of the outputs. */
const MOVED = [
  ['_p2vs_location0', 3],
  ['_p2vs_location1', 3],
  ['_p2vs_location2', 4],
] as const;

/** Words per vertex that go in: position, normal, tangent, 4 bones, 4 weights. */
const INPUT_WORDS = 18;
const FLOATS_PER_BONE = 12;
/** The bones are a table of 3 texels each: the rows of their 3 x 4 matrices. */
const BONES_PER_ROW = 256;

export const SKIN_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D bones;
uniform int firstBone;
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec4 tangent;
layout(location = 3) in uvec4 joints;
layout(location = 4) in vec4 weights;
layout(location = 5) in vec3 shapedPosition;
layout(location = 6) in vec3 shapedNormal;
layout(location = 7) in vec3 shapedTangent;
out vec3 skinnedPosition;
out vec3 skinnedNormal;
out vec4 skinnedTangent;

vec4 row(int bone, int index) {
  int texel = bone % ${String(BONES_PER_ROW)} * 3 + index;
  return texelFetch(bones, ivec2(texel, bone / ${String(BONES_PER_ROW)}), 0);
}

vec3 direction(vec3 value) {
  float size = length(value);
  return size > 0.0 ? value / size : value;
}

void main() {
  vec3 p = position + shapedPosition;
  vec3 n = normal + shapedNormal;
  vec3 t = tangent.xyz + shapedTangent;
  vec4 x = vec4(0.0);
  vec4 y = vec4(0.0);
  vec4 z = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    if (weights[i] == 0.0) continue;
    int bone = firstBone + int(joints[i]);
    x += row(bone, 0) * weights[i];
    y += row(bone, 1) * weights[i];
    z += row(bone, 2) * weights[i];
  }
  skinnedPosition = vec3(dot(x, vec4(p, 1.0)), dot(y, vec4(p, 1.0)), dot(z, vec4(p, 1.0)));
  skinnedNormal = direction(vec3(dot(x.xyz, n), dot(y.xyz, n), dot(z.xyz, n)));
  skinnedTangent = vec4(direction(vec3(dot(x.xyz, t), dot(y.xyz, t), dot(z.xyz, t))), tangent.w);
  gl_Position = vec4(0.0);
}`;

/** The vertex attributes of what the blend shapes add. */
const SHAPE_LOCATIONS = [5, 6, 7];

const FRAGMENT_SHADER = `#version 300 es
void main() {}`;

interface SkinMesh {
  vertexCount: number;
  buffer: WebGLBuffer;
  vertexArray: WebGLVertexArrayObject;
  /** The bones that its vertices use, and the bind pose of each. */
  used: number[];
  /** Null for a mesh that is drawn as it is. */
  bind: Matrix4[] | null;
}

const world = new Matrix4();
const inverse = new Matrix4();

/**
 * One SkinnedMeshRenderer. Its vertices are in the space of the root bone, as Unity draws them. The views of a renderer
 * can share it: the buffers have the pose of the last update.
 */
export class VivifySkin {
  /** The node whose world matrix is the object matrix. */
  readonly root: number;
  /** The rows of the bones' matrices, as they are in the buffers after the next flush. */
  readonly bones: Float32Array;
  readonly feedback: WebGLTransformFeedback;
  readonly vertexArray: WebGLVertexArrayObject;
  private readonly shapes: { values: VivifyShapes; buffer: WebGLBuffer } | null = null;
  /** The buffers again, each from the start of a row, for the shaders with a geometry stage. */
  private words: VivifyWords | null = null;
  users = 0;
  private pose: object | undefined;
  private readonly buffers: WebGLBuffer[];
  private readonly attributes: Map<string, GLBufferAttribute>;
  private readonly geometries = new Map<BufferGeometry, BufferGeometry>();

  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly mesh: SkinMesh,
    private readonly skinned: VivifySkinnedRenderer,
    node: number,
    pack: Pick<VivifyPack, 'floats'>,
    private readonly renderer: Pick<WebGLRenderer, 'getContext' | 'state'>,
  ) {
    this.root = skinned.root ?? node;
    this.vertexArray = mesh.vertexArray;
    if (skinned.shapes !== undefined) {
      const values = new VivifyShapes(pack, skinned.shapes, mesh.vertexCount);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, values.vertices, gl.DYNAMIC_DRAW);
      this.shapes = { values, buffer };
      this.vertexArray = createVertexArray(gl, mesh.buffer, buffer);
    }
    // no pose yet: NaN differs from every one
    this.bones = new Float32Array(mesh.used.length * FLOATS_PER_BONE).fill(NaN);
    this.feedback = gl.createTransformFeedback();
    this.buffers = MOVED.map(([, size]) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertexCount * size * 4, gl.DYNAMIC_COPY);
      return buffer;
    });
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.feedback);
    this.buffers.forEach((buffer, i) => gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, i, buffer));
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
    this.attributes = new Map(
      MOVED.map(([name, size], i) => [
        name,
        new GLBufferAttribute(this.buffers[i] as WebGLBuffer, gl.FLOAT, size, 4, mesh.vertexCount),
      ]),
    );
  }

  /** The geometry of one submesh with the vertices of this renderer. */
  geometry(shared: BufferGeometry) {
    const known = this.geometries.get(shared);
    if (known !== undefined) return known;
    const inputs = vivifyStageInputs.get(shared);
    const geometry = inputs === undefined ? new BufferGeometry() : shared.clone();
    geometry.setIndex(shared.index);
    for (const [name, attribute] of Object.entries(shared.attributes))
      geometry.setAttribute(name, (this.attributes.get(name) as typeof attribute | undefined) ?? attribute);
    geometry.boundingSphere = new Sphere();
    this.geometries.set(shared, geometry);
    if (inputs === undefined) return geometry;
    if (this.words === null) {
      this.words = new VivifyWords(this.renderer);
      // the next update writes them
      this.pose = undefined;
      this.bones.fill(NaN);
    }
    const rows = this.rows();
    if (!this.words.reserve(rows[MOVED.length] ?? 0)) geometry.setDrawRange(0, 0);
    const places = setVivifyPlaces(
      VIVIFY_MESH_PLACES.slice(),
      (location) => {
        const size = MOVED[location]?.[1];
        if (size === undefined) return { ...vivifyMeshInput(location), mesh: true };
        return { offset: vivifyRowWord(rows[location] ?? 0), stride: size, size };
      },
      () => undefined,
    );
    vivifyStageInputs.set(geometry, { ...inputs, vertex: this.words.texture, mesh: inputs.vertex, places });
    return geometry;
  }

  /** The first row of each buffer in the words, and the row after the last. */
  private rows() {
    const rows = [0];
    for (const [, size] of MOVED) rows.push((rows.at(-1) ?? 0) + vivifyWordRows(this.mesh.vertexCount * size));
    return rows;
  }

  /** After the feedback of a new pose. */
  writeWords() {
    const { words } = this;
    if (words === null || words.texture.sourceTexture === null) return;
    const rows = this.rows();
    MOVED.forEach(([, size], i) => {
      const buffer = this.buffers[i];
      if (buffer !== undefined) words.write(buffer, this.mesh.vertexCount * size, rows[i]);
    });
  }

  /**
   * True when the bones or shapes are not those in the buffers. The matrices of one `pose` object never change;
   * `shapeWeights` can.
   */
  update(worlds: readonly Matrix4[], pose: object, shapeWeights: ArrayLike<number> = []) {
    const { gl, shapes } = this;
    const reshaped = shapes?.values.update(shapeWeights) === true;
    if (reshaped) {
      gl.bindBuffer(gl.ARRAY_BUFFER, shapes.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, shapes.values.vertices);
    }
    const root = worlds[this.root];
    if (this.pose === pose || root === undefined) return reshaped;
    this.pose = pose;
    const { bones, mesh, skinned } = this;
    inverse.copy(root).invert();
    let changed = reshaped;
    for (let i = 0; i < mesh.used.length; i++) {
      const bind = mesh.bind?.[i];
      const own = worlds[skinned.bones[mesh.used[i] ?? -1] ?? -1];
      world.identity();
      if (bind !== undefined) {
        world.copy(bind);
        if (own !== undefined) world.premultiply(own);
        world.premultiply(inverse);
      }
      const { elements } = world;
      for (let c = 0; c < FLOATS_PER_BONE; c++) {
        const value = Math.fround(elements[(c % 4) * 4 + (c >> 2)] ?? 0);
        const at = i * FLOATS_PER_BONE + c;
        if (bones[at] !== value) changed = true;
        bones[at] = value;
      }
    }
    return changed;
  }

  dispose() {
    for (const geometry of this.geometries.values()) {
      // these belong to the meshes of the pack
      geometry.setIndex(null);
      for (const name of Object.keys(geometry.attributes))
        if (!this.attributes.has(name)) geometry.deleteAttribute(name);
      geometry.dispose();
    }
    this.geometries.clear();
    this.words?.dispose();
    for (const buffer of this.buffers) this.gl.deleteBuffer(buffer);
    if (this.shapes !== null) {
      this.gl.deleteBuffer(this.shapes.buffer);
      this.gl.deleteVertexArray(this.vertexArray);
    }
    this.gl.deleteTransformFeedback(this.feedback);
  }
}

/** Writes the vertices of the skins of one pack on one renderer. */
export class VivifySkinning {
  private readonly gl: WebGL2RenderingContext;
  private readonly meshes = new Map<number, SkinMesh>();
  private readonly shared = new Map<string, VivifySkin>();
  private readonly queue: VivifySkin[] = [];
  private program: { program: WebGLProgram; firstBone: WebGLUniformLocation | null } | null = null;
  private texture: WebGLTexture | null = null;
  /** The rows of the bone texture. */
  private data = new Float32Array();

  constructor(
    private readonly renderer: Pick<WebGLRenderer, 'getContext' | 'state'>,
    private readonly pack: Pick<VivifyPack, 'meshes' | 'bytes' | 'floats'>,
  ) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
  }

  /** The skin of a renderer. Views that give the same key get the same one. */
  acquire(skinned: VivifySkinnedRenderer, node: number, key: string | null) {
    let skin = key === null ? undefined : this.shared.get(key);
    if (skin === undefined) {
      this.program ??= createProgram(this.gl);
      skin = new VivifySkin(this.gl, this.mesh(skinned.mesh), skinned, node, this.pack, this.renderer);
      if (key !== null) this.shared.set(key, skin);
    }
    skin.users += 1;
    return skin;
  }

  release(skin: VivifySkin) {
    skin.users -= 1;
    if (skin.users > 0) return;
    for (const [key, entry] of this.shared) if (entry === skin) this.shared.delete(key);
    skin.dispose();
  }

  /** Before `flush`, for each skin that is drawn. */
  update(skin: VivifySkin, worlds: readonly Matrix4[], pose: object, shapeWeights?: ArrayLike<number>) {
    if (skin.update(worlds, pose, shapeWeights)) this.queue.push(skin);
  }

  /** Writes the vertices of the skins that got another pose. */
  flush() {
    const { gl, queue } = this;
    if (queue.length === 0 || this.program === null) return;
    const { program, firstBone } = this.program;
    const previous = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    this.uploadBones();
    // not gl.useProgram: three.js would not know of it
    this.renderer.state.useProgram(program);
    gl.enable(gl.RASTERIZER_DISCARD);
    // three.js can leave an output bound here, and WebGL does not write a buffer that has another use
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    // for the skins without blend shapes: three.js sets such constants for its own shaders
    for (const location of SHAPE_LOCATIONS) gl.vertexAttrib3f(location, 0, 0, 0);
    let first = 0;
    for (const { mesh, feedback, vertexArray } of queue) {
      gl.uniform1i(firstBone, first);
      first += mesh.used.length;
      gl.bindVertexArray(vertexArray);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, mesh.vertexCount);
      gl.endTransformFeedback();
    }
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindVertexArray(previous);
    for (const skin of queue) skin.writeWords();
    queue.length = 0;
  }

  /** The bones of the queue in its order, at texture unit 0. */
  private uploadBones() {
    const { gl, queue } = this;
    const { state } = this.renderer;
    const count = queue.reduce((sum, { mesh }) => sum + mesh.used.length, 0);
    const rows = Math.ceil(count / BONES_PER_ROW);
    const rowLength = BONES_PER_ROW * FLOATS_PER_BONE;
    const grow = rows * rowLength > this.data.length;
    if (grow) {
      this.data = new Float32Array(Math.max(rows * rowLength, this.data.length * 2));
      gl.deleteTexture(this.texture);
      this.texture = gl.createTexture();
    }
    let at = 0;
    for (const { bones } of queue) {
      this.data.set(bones, at);
      at += bones.length;
    }
    state.activeTexture(gl.TEXTURE0);
    state.bindTexture(gl.TEXTURE_2D, this.texture as WebGLTexture, gl.TEXTURE0);
    state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    const width = BONES_PER_ROW * 3;
    if (grow) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, this.data.length / rowLength);
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, rows, gl.RGBA, gl.FLOAT, this.data);
  }

  private mesh(index: number) {
    let mesh = this.meshes.get(index);
    if (mesh === undefined) {
      mesh = createMesh(this.gl, this.pack, index);
      this.meshes.set(index, mesh);
    }
    return mesh;
  }

  dispose() {
    const { gl } = this;
    // of a view that stopped while it loaded
    for (const skin of this.shared.values()) skin.dispose();
    this.shared.clear();
    for (const mesh of this.meshes.values()) {
      gl.deleteVertexArray(mesh.vertexArray);
      gl.deleteBuffer(mesh.buffer);
    }
    this.meshes.clear();
    gl.deleteTexture(this.texture);
    if (this.program !== null) gl.deleteProgram(this.program.program);
  }
}

function createMesh(
  gl: WebGL2RenderingContext,
  pack: Pick<VivifyPack, 'meshes' | 'bytes' | 'floats'>,
  index: number,
): SkinMesh {
  const mesh = pack.meshes[index];
  const skin = mesh?.skin;
  const vertices = mesh === undefined ? new Float32Array() : pack.floats(mesh.vertices);
  const words = skin ? pack.bytes(skin.vertices) : new Uint8Array();
  // 8 words per vertex: 4 bones, 4 weights
  const indices = new Uint32Array(words.buffer, words.byteOffset, words.length / 4);
  const weights = new Float32Array(words.buffer, words.byteOffset, words.length / 4);
  const poses = skin ? pack.floats(skin.bind_poses) : new Float32Array();
  const boneCount = Math.max(poses.length / 16, 1);
  const vertexCount = Math.floor(Math.min(vertices.length / STRIDE, skin ? indices.length / 8 : Infinity));
  const floats = new Float32Array(vertexCount * INPUT_WORDS);
  const integers = new Uint32Array(floats.buffer);
  const places = new Map<number, number>();
  for (let v = 0; v < vertexCount; v++) {
    const to = v * INPUT_WORDS;
    floats.set(vertices.subarray(v * STRIDE, v * STRIDE + 10), to);
    for (let j = 0; j < 4; j++) {
      const bone = indices[v * 8 + j] ?? 0;
      const weight = weights[v * 8 + 4 + j] ?? Number(j === 0);
      if (weight === 0 || bone >= boneCount) continue;
      const place = places.get(bone) ?? places.size;
      places.set(bone, place);
      integers[to + 10 + j] = place;
      floats[to + 14 + j] = weight;
    }
  }
  const used = [...places.keys()];
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, floats, gl.STATIC_DRAW);
  return {
    vertexCount,
    buffer,
    vertexArray: createVertexArray(gl, buffer, null),
    used,
    bind: poses.length > 0 ? used.map((bone) => new Matrix4().fromArray(poses, bone * 16)) : null,
  };
}

function createVertexArray(gl: WebGL2RenderingContext, mesh: WebGLBuffer, shapes: WebGLBuffer | null) {
  const previous = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
  const vertexArray = gl.createVertexArray();
  gl.bindVertexArray(vertexArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh);
  [3, 3, 4, 4, 4].reduce((offset, size, location) => {
    gl.enableVertexAttribArray(location);
    if (location === 3) gl.vertexAttribIPointer(location, size, gl.UNSIGNED_INT, INPUT_WORDS * 4, offset);
    else gl.vertexAttribPointer(location, size, gl.FLOAT, false, INPUT_WORDS * 4, offset);
    return offset + size * 4;
  }, 0);
  if (shapes !== null) {
    gl.bindBuffer(gl.ARRAY_BUFFER, shapes);
    SHAPE_LOCATIONS.forEach((location, i) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 36, i * 12);
    });
  }
  gl.bindVertexArray(previous);
  return vertexArray;
}

function createProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, SKIN_VERTEX_SHADER],
    [gl.FRAGMENT_SHADER, FRAGMENT_SHADER],
  ] as const;
  for (const [type, source] of shaders) {
    const shader = gl.createShader(type);
    if (shader === null) continue;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.transformFeedbackVaryings(program, ['skinnedPosition', 'skinnedNormal', 'skinnedTangent'], gl.SEPARATE_ATTRIBS);
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true && !gl.isContextLost())
    throw new Error(`Vivify skinning: ${gl.getProgramInfoLog(program) ?? ''}`);
  // the sampler stays at texture unit 0
  return { program, firstBone: gl.getUniformLocation(program, 'firstBone') };
}
