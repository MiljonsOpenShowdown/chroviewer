// Vertices and indices that a geometry stage reads from textures, for those that change: particles, skins and trails.
import { BufferGeometry, ExternalTexture, Sphere, type Texture, type WebGLRenderer } from 'three';

/** Words per vertex of a mesh in the pack: position, normal, tangent, colour and 8 texture coordinates. */
const MESH_WORDS = 46;
const TEXTURE_WIDTH = 2048;

/** What a geometry stage reads for a geometry. */
interface StageInputs {
  vertex: Texture;
  index: Texture;
  /** The vertices of the mesh, for the words that are not in `vertex`. */
  mesh?: Texture;
  /** By word of a vertex, see `pulledVertexShader`. Without it `vertex` has the layout of a mesh. */
  places?: Float32Array;
  /** The vertices that a primitive draws. */
  emitted: number;
  /** The words of a vertex that the programs read. */
  words: Set<number>;
}

export const vivifyStageInputs = new WeakMap<BufferGeometry, StageInputs>();

export const vivifyWordLocation = (word: number) =>
  word < 3 ? 0 : word < 6 ? 1 : word < 10 ? 2 : 3 + Math.floor((word - 10) / 4);

const component = (word: number) => (word < 3 ? word : word < 6 ? word - 3 : word < 10 ? word - 6 : (word - 10) % 4);

/**
 * Where the words of a vertex input are: at `offset`, one vertex every `stride` words. A packed colour is one word; the
 * words of the mesh are in its own texture.
 */
export interface VivifyPulledInput {
  offset: number;
  stride: number;
  size: number;
  packed?: boolean;
  mesh?: boolean;
}

/** Sets and returns the places of all words. An input without a place has the value of `constant`. */
export function setVivifyPlaces(
  places: Float32Array,
  input: (location: number) => VivifyPulledInput | undefined,
  constant: (location: number) => ArrayLike<number> | undefined,
) {
  for (let word = 0; word < MESH_WORDS; word++) {
    const location = vivifyWordLocation(word);
    const at = component(word);
    const source = input(location);
    if (source?.packed === true) places.set([source.offset, source.stride, 0, at * 8], word * 4);
    else if (source !== undefined && at < source.size)
      places.set([source.offset + at, source.stride, 0, source.mesh === true ? -2 : -1], word * 4);
    // what WebGL gives an attribute for the components that its buffer does not have
    else
      places.set(
        [-1, 0, (source === undefined ? constant(location)?.[at] : undefined) ?? Number(at === 3), -1],
        word * 4,
      );
  }
  return places;
}

/** The place of an input in the vertices of a mesh. */
export const vivifyMeshInput = (location: number): VivifyPulledInput => ({
  offset: location < 3 ? location * 3 : 10 + (location - 3) * 4,
  stride: MESH_WORDS,
  size: 4,
});

export const VIVIFY_MESH_PLACES = setVivifyPlaces(new Float32Array(MESH_WORDS * 4), vivifyMeshInput, () => undefined);

/**
 * The shader with a `gvb_read` that finds each word by its place: first word, stride, value and first bit. The value
 * counts where the first word is -1. The first bit is that of a normalized byte, -1 for a float and -2 for a float of
 * the mesh.
 */
export function pulledVertexShader(source: string, vertexTexture: string) {
  const found = /float gvb_read\(uint \w+\) \{[^}]*\}/.exec(source)?.[0];
  if (found === undefined) return undefined;
  return source.replace(
    found,
    () => `uniform vec4 vivifyPlaces[${String(MESH_WORDS)}];
uniform highp usampler2D vivifyMesh;
float gvb_read(uint i) {
    vec4 place = vivifyPlaces[i % ${String(MESH_WORDS)}u];
    if (place.x < 0.0) return place.z;
    uint at = uint(place.x) + i / ${String(MESH_WORDS)}u * uint(place.y);
    if (place.w < -1.0) {
        uint width = uint(textureSize(vivifyMesh, 0).x);
        return uintBitsToFloat(texelFetch(vivifyMesh, ivec2(at % width, at / width), 0).x);
    }
    uint width = uint(textureSize(${vertexTexture}, 0).x);
    uint word = texelFetch(${vertexTexture}, ivec2(at % width, at / width), 0).x;
    return place.w < 0.0 ? uintBitsToFloat(word) : float((word >> uint(place.w)) & 255u) / 255.0;
}`,
  );
}

type Renderer = Pick<WebGLRenderer, 'getContext' | 'state'>;

/** Words in a texture that grows. */
export class VivifyWords {
  readonly texture = new ExternalTexture();
  private rows = 0;

  constructor(private readonly renderer: Renderer) {}

  /** Makes place for so many rows, which loses the words. False when the device has no texture of that size. */
  reserve(rows: number) {
    if (rows <= this.rows) return true;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (rows > limit) return false;
    const height = Math.min(Math.max(rows, Math.ceil(this.rows * 1.5)), limit);
    this.dispose();
    this.texture.sourceTexture = gl.createTexture();
    this.rows = height;
    this.bind(gl);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, TEXTURE_WIDTH, height);
    return true;
  }

  /** Writes the first `count` words of an array or a GPU buffer from the start of a row. */
  write(source: Uint32Array | WebGLBuffer, count: number, row = 0) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const { state } = this.renderer;
    this.bind(gl);
    // a buffer cannot be read with these two on
    state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    const full = Math.floor(count / TEXTURE_WIDTH);
    const parts = [
      [row, TEXTURE_WIDTH, full, 0],
      [row + full, count % TEXTURE_WIDTH, 1, full * TEXTURE_WIDTH],
    ] as const;
    const isArray = source instanceof Uint32Array;
    if (!isArray) gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, source);
    for (const [y, width, height, from] of parts) {
      if (width === 0 || height === 0) continue;
      const area = [gl.TEXTURE_2D, 0, 0, y, width, height, gl.RED_INTEGER, gl.UNSIGNED_INT] as const;
      if (isArray) gl.texSubImage2D(...area, source, from);
      else gl.texSubImage2D(...area, from * 4);
    }
    if (!isArray) gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  }

  private bind(gl: WebGL2RenderingContext) {
    const { state } = this.renderer;
    state.activeTexture(gl.TEXTURE0);
    state.bindTexture(gl.TEXTURE_2D, this.texture.sourceTexture as WebGLTexture, gl.TEXTURE0);
  }

  dispose() {
    this.renderer.getContext().deleteTexture(this.texture.sourceTexture as WebGLTexture | null);
    this.texture.sourceTexture = null;
    this.rows = 0;
  }
}

/** The rows that so many words take. */
export const vivifyWordRows = (count: number) => Math.ceil(count / TEXTURE_WIDTH);
/** The first word of a row. */
export const vivifyRowWord = (row: number) => row * TEXTURE_WIDTH;

/** Triangles for the geometry stages that draw them, with a geometry for each kind of stage. */
export class VivifyPulledTriangles {
  readonly places = new Float32Array(MESH_WORDS * 4);
  private readonly vertex: VivifyWords;
  private readonly index: VivifyWords;
  private readonly geometries = new Map<number, BufferGeometry>();

  constructor(renderer: Renderer) {
    this.vertex = new VivifyWords(renderer);
    this.index = new VivifyWords(renderer);
  }

  /** The geometry for a stage that `template` is for; undefined without one. */
  geometry(template: BufferGeometry) {
    const inputs = vivifyStageInputs.get(template);
    if (inputs === undefined) return undefined;
    let geometry = this.geometries.get(inputs.emitted);
    if (geometry === undefined) {
      geometry = new BufferGeometry();
      geometry.boundingSphere = new Sphere();
      geometry.setDrawRange(0, 0);
      const { places } = this;
      vivifyStageInputs.set(geometry, {
        ...inputs,
        vertex: this.vertex.texture,
        index: this.index.texture,
        mesh: undefined,
        places,
      });
      this.geometries.set(inputs.emitted, geometry);
    }
    return geometry;
  }

  setIndices(indices: Uint32Array, count: number) {
    if (count > 0 && this.index.reserve(vivifyWordRows(count))) this.index.write(indices, count);
  }

  /** The vertices of `triangles`, in `count` words. */
  setVertices(source: Uint32Array | WebGLBuffer, count: number, triangles: number) {
    const fits = count > 0 && this.vertex.reserve(vivifyWordRows(count));
    if (fits) this.vertex.write(source, count);
    const drawn = fits && this.index.texture.sourceTexture !== null ? triangles : 0;
    for (const [emitted, geometry] of this.geometries) geometry.setDrawRange(0, drawn * emitted);
  }

  /** Frees the textures until the next `setIndices` and `setVertices`. */
  release() {
    this.vertex.dispose();
    this.index.dispose();
  }

  dispose() {
    this.release();
    for (const geometry of this.geometries.values()) geometry.dispose();
  }
}
