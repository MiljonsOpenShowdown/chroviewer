// The vertices of particles. A record per particle goes to the GPU, where transform feedback makes the vertices that the
// converted shaders read; those of trails come from the CPU.
import {
  type BufferAttribute,
  BufferGeometry,
  GLBufferAttribute,
  InstancedBufferAttribute,
  type InterleavedBuffer,
  InterleavedBufferAttribute,
  Sphere,
  Vector3,
  type WebGLRenderer,
} from 'three';

import {
  setVivifyPlaces,
  type VivifyPulledInput,
  VivifyPulledTriangles,
  vivifyStageInputs,
  vivifyWordLocation,
} from './vivify-pulled-vertices';

// the shader inputs of the pack's layout, as `_p2vs_location` numbers; TEXCOORD0 to 7 follow the colour
const POSITION = 0;
const NORMAL = 1;
const TANGENT = 2;
const COLOR = 3;
const TEXCOORD = 4;

/** Floats per vertex of a mesh: position, normal, uv. */
const MESH_FLOATS = 8;
/** Points of a trail in the module, with two vertices each. */
const TRAIL_POINTS = 13;

/** What each particle repeats: a mesh, the quad of a billboard or the strip of a trail. */
export interface VivifyParticleShape {
  vertexCount: number;
  indices: Uint32Array;
  /** Null for a trail. */
  buffer: WebGLBuffer | null;
}

/** An input of the feedback shader. Its offset is in bytes, in the mesh's vertices or in the record of a particle. */
interface Input {
  name: string;
  type: 'uint' | 'vec2' | 'vec3' | 'vec4';
  offset: number;
  record: boolean;
}

interface Program {
  program: WebGLProgram;
  vertexArray: WebGLVertexArrayObject;
  inputs: Input[];
}

interface Layout {
  /** Floats per vertex. */
  stride: number;
  index: GLBufferAttribute;
  /** Null for trails. */
  program: Program | null;
  /** By location: the inputs in the vertices. */
  places: Map<number, VivifyPulledInput>;
}

/** What the module gives for a slot, see `Slot` in expand.rs. Views of its memory. */
interface Expanded {
  floats: Float32Array;
  counts: Uint32Array;
  order: Uint32Array;
}

/** The geometry of one system's particles or trails, shared by the passes of its material. */
export class VivifyParticleSlot {
  readonly geometry = new BufferGeometry();
  /** The mean of the live particles, after `show`. */
  readonly center = new Vector3();
  /** The live particles or trails. */
  count = 0;
  /** Whether the geometry is that of the last update. */
  shown = false;
  /** Null until it is first drawn: every shader adds its inputs before. */
  layout: Layout | null = null;
  readonly vertices: WebGLBuffer;
  readonly indices: WebGLBuffer;
  vertexBytes = 0;
  /** The `order` that the indices are for. */
  indexed = new Uint32Array();
  /** The attribute names of the shaders by location. */
  readonly inputs = new Map<number, string>();
  /** The same triangles for the shaders with a geometry stage. */
  stage: VivifyPulledTriangles | null = null;

  constructor(
    gl: WebGL2RenderingContext,
    readonly slot: number,
    readonly node: number,
    readonly shapes: readonly VivifyParticleShape[],
    /** `layout` in expand.rs: the sources of the custom vertex streams' texture coordinates. */
    readonly streams: readonly number[],
  ) {
    this.vertices = gl.createBuffer();
    this.indices = gl.createBuffer();
    this.geometry.boundingSphere = new Sphere();
  }

  /** Adds the vertex inputs of one more shader, given as a geometry with those attributes. */
  addInputs(template: BufferGeometry) {
    for (const [name, attribute] of Object.entries(template.attributes)) {
      const location = Number(/\d+$/.exec(name)?.[0]);
      // the particle vertices are floats; an integer attribute is that of another user of the template
      if (!(attribute.array instanceof Int32Array) && !Number.isNaN(location)) this.inputs.set(location, name);
    }
  }

  /** The geometry for a shader that `template` is for. */
  geometryFor(template: BufferGeometry) {
    return this.stage?.geometry(template) ?? this.geometry;
  }
}

export class VivifyParticleGpu {
  readonly quad: VivifyParticleShape;
  readonly trail: VivifyParticleShape;
  readonly gl: WebGL2RenderingContext;
  private readonly buffers: WebGLBuffer[] = [];
  private readonly records: WebGLBuffer;
  private readonly feedback: WebGLTransformFeedback;
  private readonly programs = new Map<string, Program>();
  private readonly queue: VivifyParticleSlot[] = [];
  private readonly released: VivifyParticleSlot[] = [];
  private indexData = new Uint32Array();
  // the same for every vertex of a camera
  private readonly right = constantAttribute(1, 0, 0, 1);
  private readonly back = constantAttribute(0, 0, 1, 0);
  private readonly coordinates = constantAttribute(0, 0, 0, 1);

  constructor(private readonly renderer: Pick<WebGLRenderer, 'getContext' | 'state'>) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.records = this.gl.createBuffer();
    this.feedback = this.gl.createTransformFeedback();
    // the module's matrix takes u and v as x and y, and gives z the normal
    const corners = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ] as const;
    this.quad = this.shape(
      new Float32Array(corners.flatMap(([u, v]) => [u, v, 0, 0, 0, 1, u, v])),
      Uint32Array.of(0, 2, 1, 0, 3, 2),
    );
    const strip = Array.from({ length: TRAIL_POINTS - 1 }, (_, i) => [0, 1, 3, 0, 3, 2].map((k) => 2 * i + k));
    this.trail = { vertexCount: 2 * TRAIL_POINTS, indices: new Uint32Array(strip.flat()), buffer: null };
  }

  /** A mesh for particles. */
  shape(vertices: Float32Array, indices: Uint32Array): VivifyParticleShape {
    const { gl } = this;
    const buffer = gl.createBuffer();
    this.buffers.push(buffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    return { vertexCount: vertices.length / MESH_FLOATS, indices, buffer };
  }

  /** The camera of the next slots; its matrix in Unity's space. */
  setCamera(world: ArrayLike<number>) {
    for (const [attribute, column] of [
      [this.right, 0],
      [this.back, 8],
    ] as const) {
      for (let i = 0; i < 3; i++) attribute.array[i] = world[column + i] ?? 0;
      attribute.needsUpdate = true;
    }
  }

  /** Adds the inputs of a shader with a geometry stage, given as the geometry of a mesh for it. */
  addStage(slot: VivifyParticleSlot, template: BufferGeometry) {
    const inputs = vivifyStageInputs.get(template);
    if (inputs === undefined) return;
    for (const word of inputs.words) {
      const location = vivifyWordLocation(word);
      slot.inputs.set(location, `_p2vs_location${String(location)}`);
    }
    if (slot.stage === null) {
      slot.stage = new VivifyPulledTriangles(this.renderer);
      slot.indexed = new Uint32Array();
    }
    slot.stage.geometry(template);
  }

  /** Makes what the slot needs before its first draw. */
  prepare(slot: VivifyParticleSlot) {
    slot.layout ??= this.createLayout(slot);
    return slot.layout;
  }

  /** For the next `flush`. */
  draw(slot: VivifyParticleSlot) {
    this.queue.push(slot);
  }

  /** Frees the GPU memory of a slot until it is drawn again. */
  release(slot: VivifyParticleSlot) {
    if (slot.vertexBytes > 0) this.released.push(slot);
  }

  /** Writes the vertices of the queue. */
  flush(read: (slot: VivifyParticleSlot) => Expanded) {
    const { gl, queue, released } = this;
    if (queue.length === 0 && released.length === 0) return;
    const previous = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    // the binding of an index buffer belongs to the vertex array
    gl.bindVertexArray(null);
    for (const slot of released) {
      slot.vertexBytes = 0;
      slot.indexed = new Uint32Array();
      slot.stage?.release();
      gl.bindBuffer(gl.ARRAY_BUFFER, slot.vertices);
      gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_COPY);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, slot.indices);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
    }
    released.length = 0;

    const draws = queue.map((slot) => ({ slot, layout: this.prepare(slot), bytes: 0, ...read(slot) }));
    queue.length = 0;
    let recordBytes = 0;
    for (const draw of draws) {
      const { slot, layout, floats, counts, order } = draw;
      this.writeIndices(slot, order);
      const { shapes, geometry } = slot;
      const single = shapes.length === 1 ? shapes[0] : undefined;
      const sum = (each: (shape: VivifyParticleShape) => number) =>
        single === undefined
          ? shapes.reduce((total, shape, i) => total + (counts[i] ?? 0) * each(shape), 0)
          : order.length * each(single);
      layout.index.count = sum(({ indices }) => indices.length);
      geometry.setDrawRange(0, layout.index.count);
      const bytes = sum(({ vertexCount }) => vertexCount) * layout.stride * 4;
      draw.bytes = bytes;
      gl.bindBuffer(gl.ARRAY_BUFFER, slot.vertices);
      if (bytes > slot.vertexBytes) {
        slot.vertexBytes = Math.max(bytes, Math.ceil(slot.vertexBytes * 1.5));
        gl.bufferData(gl.ARRAY_BUFFER, slot.vertexBytes, gl.DYNAMIC_COPY);
      }
      if (layout.program === null) gl.bufferSubData(gl.ARRAY_BUFFER, 0, floats);
      else recordBytes += floats.byteLength;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    if (recordBytes > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.records);
      gl.bufferData(gl.ARRAY_BUFFER, recordBytes, gl.STREAM_DRAW);
      gl.enable(gl.RASTERIZER_DISCARD);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.feedback);
      let start = 0;
      for (const { slot, layout, floats, counts } of draws) {
        if (layout.program === null) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.records);
        gl.bufferSubData(gl.ARRAY_BUFFER, start, floats);
        this.writeVertices(slot, layout.program, layout.stride, counts, start);
        start += floats.byteLength;
      }
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
      gl.disable(gl.RASTERIZER_DISCARD);
    }
    for (const { slot, layout, bytes } of draws) {
      if (slot.stage === null) continue;
      setVivifyPlaces(
        slot.stage.places,
        (location) => layout.places.get(location),
        (location) => (location === NORMAL ? this.back.array : location === TANGENT ? this.right.array : undefined),
      );
      slot.stage.setVertices(slot.vertices, bytes / 4, Math.floor(layout.index.count / 3));
    }
    gl.bindVertexArray(previous);
  }

  private writeVertices(
    { shapes, streams, vertices }: VivifyParticleSlot,
    { program, vertexArray, inputs }: Program,
    stride: number,
    counts: Uint32Array,
    start: number,
  ) {
    const { gl } = this;
    // not gl.useProgram: three.js would not know of it
    this.renderer.state.useProgram(program);
    gl.bindVertexArray(vertexArray);
    const recordStride = recordFloats(streams) * 4;
    let record = start;
    let vertex = 0;
    shapes.forEach(({ vertexCount, buffer }, i) => {
      const count = counts[i] ?? 0;
      if (count === 0 || vertexCount === 0) return;
      inputs.forEach(({ type, offset, record: ofRecord }, location) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, ofRecord ? this.records : buffer);
        const step = ofRecord ? recordStride : MESH_FLOATS * 4;
        const at = ofRecord ? record + offset : offset;
        if (type === 'uint') gl.vertexAttribIPointer(location, 1, gl.UNSIGNED_INT, step, at);
        else gl.vertexAttribPointer(location, Number(type[3]), gl.FLOAT, false, step, at);
      });
      const bytes = count * vertexCount * stride * 4;
      gl.bindBufferRange(gl.TRANSFORM_FEEDBACK_BUFFER, 0, vertices, vertex, bytes);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArraysInstanced(gl.POINTS, 0, vertexCount, count);
      gl.endTransformFeedback();
      record += count * recordStride;
      vertex += bytes;
    });
  }

  /** The indices of the particles in drawing order. They stay as long as the particles have the same shapes. */
  private writeIndices(slot: VivifyParticleSlot, order: Uint32Array) {
    const { shapes, indexed } = slot;
    const single = shapes.length === 1;
    // with one shape the indices of more particles start with those of fewer
    const fits = single ? order.length <= indexed.length : order.length === indexed.length;
    if (fits && order.every((value, i) => value === indexed[i])) return;
    let length = order.length;
    if (single) length = fits ? indexed.length : Math.ceil(length * 1.5);
    const next = new Uint32Array(length);
    next.set(order);
    slot.indexed = next;
    const vertex = new Uint32Array(shapes.length + 1);
    let total = 0;
    for (const value of next) {
      const shape = shapes[value >> 1];
      total += shape?.indices.length ?? 0;
      vertex[(value >> 1) + 1] = (vertex[(value >> 1) + 1] ?? 0) + (shape?.vertexCount ?? 0);
    }
    for (let i = 1; i < vertex.length; i++) vertex[i] = (vertex[i] ?? 0) + (vertex[i - 1] ?? 0);
    if (total > this.indexData.length) this.indexData = new Uint32Array(total);
    const out = this.indexData;
    let at = 0;
    for (const value of next) {
      const shape = shapes[value >> 1];
      if (shape === undefined) continue;
      const base = vertex[value >> 1] ?? 0;
      const { indices } = shape;
      if ((value & 1) === 0) for (let i = 0; i < indices.length; i++) out[at + i] = base + (indices[i] ?? 0);
      else
        for (let i = 0; i + 2 < indices.length; i += 3) {
          out[at + i] = base + (indices[i] ?? 0);
          out[at + i + 1] = base + (indices[i + 2] ?? 0);
          out[at + i + 2] = base + (indices[i + 1] ?? 0);
        }
      at += indices.length;
      vertex[value >> 1] = base + shape.vertexCount;
    }
    const { gl } = this;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, slot.indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, out, gl.DYNAMIC_DRAW, 0, total);
    slot.stage?.setIndices(out, total);
  }

  private createLayout(slot: VivifyParticleSlot): Layout {
    const { gl } = this;
    const { geometry, inputs, streams, vertices } = slot;
    const isTrail = slot.shapes[0]?.buffer === null;
    // position, normal, colour and uv; the streams have whole vectors. The rest is constant
    const all = [
      { location: POSITION, size: 3 },
      ...(isTrail ? [] : [{ location: NORMAL, size: 3 }]),
      { location: COLOR, size: 1 },
      ...(streams.length === 0 || isTrail
        ? [{ location: TEXCOORD, size: 2 }]
        : Array.from({ length: streams.length / 4 }, (_, set) => ({ location: TEXCOORD + set, size: 4 }))),
    ];
    // the module writes all of a trail's vertices
    const outputs = isTrail ? all : all.filter(({ location }) => location === POSITION || inputs.has(location));
    const stride = outputs.reduce((sum, { size }) => sum + size, 0);
    // three.js reads only these fields of an interleaved buffer
    const view = (type: GLenum, size: 1 | 4) =>
      Object.assign(new GLBufferAttribute(vertices, type, 1, size, 0), {
        isInterleavedBuffer: true,
        array: size === 1 ? new Uint8Array() : new Float32Array(),
        stride: (stride * 4) / size,
      }) as unknown as InterleavedBuffer;
    const floats = view(gl.FLOAT, 4);
    const bytes = view(gl.UNSIGNED_BYTE, 1);
    const constants = new Map([
      [NORMAL, this.back],
      [TANGENT, this.right],
    ]);
    let offset = 0;
    const attributes = new Map<number, InterleavedBufferAttribute>();
    const places = new Map<number, VivifyPulledInput>();
    for (const { location, size } of outputs) {
      attributes.set(
        location,
        location === COLOR
          ? new InterleavedBufferAttribute(bytes, 4, offset * 4, true)
          : new InterleavedBufferAttribute(floats, size, offset),
      );
      places.set(location, { offset, stride, size, packed: location === COLOR });
      offset += size;
    }
    for (const [location, name] of inputs)
      geometry.setAttribute(name, attributes.get(location) ?? constants.get(location) ?? this.coordinates);
    const index = new GLBufferAttribute(slot.indices, gl.UNSIGNED_INT, 1, 4, 0);
    geometry.setIndex(index as unknown as BufferAttribute);
    const program = isTrail
      ? null
      : this.program(
          outputs.map(({ location }) => location),
          streams,
        );
    return { stride, index, program, places };
  }

  private program(outputs: number[], streams: readonly number[]) {
    const { inputs, vertex, varyings } = vivifyParticleShader(outputs, streams);
    let known = this.programs.get(vertex);
    if (known === undefined) {
      const { gl } = this;
      const previous = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
      const vertexArray = gl.createVertexArray();
      gl.bindVertexArray(vertexArray);
      inputs.forEach(({ record }, location) => {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribDivisor(location, Number(record));
      });
      gl.bindVertexArray(previous);
      known = { program: createProgram(gl, vertex, varyings), vertexArray, inputs };
      this.programs.set(vertex, known);
    }
    return known;
  }

  dispose(slots: readonly VivifyParticleSlot[]) {
    const { gl } = this;
    for (const { geometry, stage, vertices, indices } of slots) {
      geometry.dispose();
      stage?.dispose();
      gl.deleteBuffer(vertices);
      gl.deleteBuffer(indices);
    }
    for (const { program, vertexArray } of this.programs.values()) {
      gl.deleteProgram(program);
      gl.deleteVertexArray(vertexArray);
    }
    for (const buffer of [...this.buffers, this.records]) gl.deleteBuffer(buffer);
    gl.deleteTransformFeedback(this.feedback);
  }
}

/** Matrix, colour and tile; with custom streams the next tile and the coordinates too. */
const recordFloats = (streams: readonly number[]) => 17 + (streams.length > 0 ? 4 + streams.length : 0);

/** One value for all vertices: a divisor makes a draw without instances read only the first. */
const constantAttribute = (...value: number[]) => new InstancedBufferAttribute(new Float32Array(value), 4);

/** The feedback shader for vertices with these inputs of the pack's layout. */
export function vivifyParticleShader(outputs: readonly number[], streams: readonly number[]) {
  const inputs: Input[] = [
    { name: 'position', type: 'vec3', offset: 0, record: false },
    { name: 'normal', type: 'vec3', offset: 12, record: false },
    { name: 'uv', type: 'vec2', offset: 24, record: false },
    { name: 'row0', type: 'vec4', offset: 0, record: true },
    { name: 'row1', type: 'vec4', offset: 16, record: true },
    { name: 'row2', type: 'vec4', offset: 32, record: true },
    { name: 'color', type: 'uint', offset: 48, record: true },
    { name: 'tile', type: 'vec4', offset: 52, record: true },
  ];
  if (streams.some((source) => source === 3 || source === 4))
    inputs.push({ name: 'nextTile', type: 'vec4', offset: 68, record: true });
  const varyings: string[] = [];
  const lines: string[] = [];
  const declarations: string[] = [];
  const write = (type: string, name: string, value: string) => {
    varyings.push(name);
    declarations.push(`${type === 'uint' ? 'flat ' : ''}out ${type} ${name};`);
    lines.push(`${name} = ${value};`);
  };
  for (const location of outputs) {
    const set = location - TEXCOORD;
    if (location === POSITION)
      write('vec3', 'outPosition', 'vec3(dot(row0, vertex), dot(row1, vertex), dot(row2, vertex))');
    else if (location === NORMAL)
      write(
        'vec3',
        'outNormal',
        'direction(vec3(dot(row0.xyz, normal), dot(row1.xyz, normal), dot(row2.xyz, normal)))',
      );
    else if (location === COLOR) write('uint', 'outColor', 'color');
    else if (set * 4 >= streams.length) write('vec2', 'outUv', 'vec2(tile.x + uv.x * tile.z, tile.y + uv.y * tile.w)');
    else {
      const sources = streams.slice(set * 4, set * 4 + 4);
      const name = `stream${String(set)}`;
      if (sources.includes(0)) inputs.push({ name, type: 'vec4', offset: 84 + set * 16, record: true });
      const components = sources.map((source, i) => {
        const axis = 'xyzw'[i] ?? 'x';
        if (source === 0) return `${name}.${axis}`;
        if (source === 5) return 'float(gl_VertexID)';
        const [tile, uv] = [source < 3 ? 'tile' : 'nextTile', source % 2 === 1 ? 'x' : 'y'];
        return `${tile}.${uv} + uv.${uv} * ${tile}.${uv === 'x' ? 'z' : 'w'}`;
      });
      write('vec4', `outTexcoord${String(set)}`, `vec4(${components.join(', ')})`);
    }
  }
  const vertex = `#version 300 es
precision highp float;
${inputs.map(({ name, type }, i) => `layout(location = ${String(i)}) in ${type} ${name};`).join('\n')}
${declarations.join('\n')}

vec3 direction(vec3 value) {
  float size = length(value);
  return size > 0.0 ? value / size : value;
}

void main() {
  vec4 vertex = vec4(position, 1.0);
  ${lines.join('\n  ')}
  gl_Position = vec4(0.0);
}`;
  return { inputs, vertex, varyings };
}

function createProgram(gl: WebGL2RenderingContext, vertex: string, varyings: string[]) {
  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, '#version 300 es\nvoid main() {}'],
  ] as const;
  for (const [type, source] of shaders) {
    const shader = gl.createShader(type);
    if (shader === null) continue;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.transformFeedbackVaryings(program, varyings, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true && !gl.isContextLost())
    throw new Error(`Vivify particles: ${gl.getProgramInfoLog(program) ?? ''}`);
  return program;
}
