// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-vivify/src/pack/, changed for WebGL2/three.js
// Reads the converter's output: a WebGL2 program table, then the unchanged BSRVIVPK pack.

const MAGIC = 'BSRVIVPK';
const VERSION = 21;

interface VivifyBlob {
  offset: number;
  len: number;
}

interface VivifyGlslProgram {
  vertex: string;
  fragment: string;
  blocks: { name: string; binding: number; stage: 'vertex' | 'fragment' }[];
  textures: { name: string; texture: number; sampler: number | null }[];
}

type VivifyWebGlProgram = VivifyGlslProgram | { error: string };

export interface VivifyBlockMember {
  name: string;
  offset: number;
  kind: 'f' | 'i' | 'u' | 'b';
  components: number;
  count: number;
  stride: number;
}

export interface VivifyGeometryProgram {
  primitive_vertices: number;
  vertices_per_triangle: number;
  vertex_binding: number;
  index_binding: number;
}

export interface VivifyProgram {
  shader: string;
  reflection: {
    blocks: {
      name: string;
      binding: number;
      size: number;
      members: VivifyBlockMember[];
      vertex: boolean;
      fragment: boolean;
    }[];
    textures: {
      name: string;
      dim: 'D2' | 'D2Array' | 'D3' | 'Cube' | 'CubeArray';
      shadow: boolean;
      texture_binding: number;
      sampler_binding: number;
      kind: 'f' | 'u' | 'i';
    }[];
    inputs: { name: string; location: number; components: number; kind: string }[];
    samplers: { binding: number; packed: number; comparison: boolean }[];
    d3d: boolean;
    geometry: VivifyGeometryProgram | null;
  };
}

interface VivifyShader {
  name: string;
  props: {
    name: string;
    kind: number;
    default: [number, number, number, number];
    default_texture: string;
    tex_dim: number;
    flags: number;
  }[];
}

export interface VivifyPass {
  program: number;
  state: {
    blend: [number, number, number, number, number, number] | null;
    color_mask: number;
    zwrite: boolean;
    ztest: number;
    cull: number;
    offset: [number, number];
    stencil: {
      reference: number;
      read_mask: number;
      write_mask: number;
      front: [number, number, number, number];
      back: [number, number, number, number];
    } | null;
  };
  light_mode: string;
  keywords: string[];
  variants: { on: string[]; program: number }[];
}

export interface VivifyMaterial {
  name: string;
  shader: number | null;
  queue: number;
  passes: VivifyPass[];
  /** POINT variant of the ForwardAdd pass, where the shader includes one. */
  add?: VivifyPass | null;
  textures: { name: string; texture: number | null; scale: [number, number]; offset: [number, number] }[];
  floats: [string, number][];
  colors: [string, [number, number, number, number]][];
  keywords: string[];
  switches: string[];
  problem: string | null;
  /** Each GrabPass and the pass it comes before. */
  grabs?: { before: number; name: string }[];
}

/** A SkinnedMeshRenderer; bones and root are node indices, null outside the prefab. */
export interface VivifySkinnedRenderer {
  mesh: number;
  bones: (number | null)[];
  root: number | null;
  bounds?: [center: [number, number, number], extent: [number, number, number]];
}

interface VivifyRenderer {
  mesh: { Bundle: number } | { Builtin: number } | { Game: string } | null;
  materials: (number | null)[];
  kind: string;
  enabled: boolean;
  skinned: VivifySkinnedRenderer | null;
  /** ShadowCastingMode: 0 Off, 1 On, 2 TwoSided, 3 ShadowsOnly */
  cast_shadows: number;
}

/** A Light as serialized: the colour in gamma space, the intensity its multiplier. */
export interface VivifyLight {
  /** LightType: 0 spot, 1 directional, 2 point, 3 area */
  kind: number;
  enabled: boolean;
  color: [number, number, number, number];
  intensity: number;
  range: number;
  spot_angle: number;
  /** LightRenderMode: 0 auto, 1 per pixel, 2 per vertex */
  render_mode: number;
  /** LightShadows: 0 none */
  shadows: number;
  culling_mask: number;
  draw_halo: boolean;
}

/** Parents come before their children. Transforms are in Unity's space. */
export interface VivifyNode {
  name: string;
  parent: number | null;
  active: boolean;
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
  renderers: VivifyRenderer[];
  animator: { controller: number | null; enabled: boolean; paths: [number, number][]; avatar: number | null } | null;
  layer: number;
  /** A terrain surface: at its world position, never rotated or scaled. */
  position_only: boolean;
  lights?: VivifyLight[];
  particle?: object | null;
  video?: object | null;
  camera?: object | null;
  probe?: object | null;
}

interface VivifyMesh {
  name: string;
  vertex_count: number;
  vertices: VivifyBlob;
  indices: VivifyBlob;
  /** (first index, index count, base vertex) */
  submeshes: [number, number, number][];
  points: boolean[];
  /** `vertices`: per vertex 4 bone indices (u32) and 4 weights (f32); `bind_poses`: a 4 x 4 matrix per bone. */
  skin?: { vertices: VivifyBlob; bind_poses: VivifyBlob } | null;
}

export interface VivifyTexture {
  name: string;
  width: number;
  height: number;
  faces: number;
  layers: number;
  mips: number;
  format: 'Bc1' | 'Bc3' | 'Bc4' | 'Bc5' | 'Bc7' | 'Rgba8' | 'Bgra8' | 'R8' | 'Rg8' | 'Rgba16f' | 'Bc6h';
  srgb: boolean;
  filter: number;
  wrap_u: number;
  wrap_v: number;
  aniso: number;
  levels: {
    face: number;
    level: number;
    width: number;
    height: number;
    bytes_per_row: number;
    rows: number;
    data: VivifyBlob;
  }[];
  render_target: object | null;
}

export interface VivifyTransition {
  dest: number;
  duration: number;
  offset: number;
  exit_time: number;
  has_exit_time: boolean;
  fixed_duration: boolean;
  can_self: boolean;
  conditions: { mode: number; param: number; threshold: number }[];
}

export interface VivifyAnimatorState {
  clip: number | null;
  speed: number;
  cycle_offset: number;
  looped: boolean;
  transitions: VivifyTransition[];
  speed_param: number | null;
}

export interface VivifyController {
  name: string;
  layers: { default_state: number; states: VivifyAnimatorState[]; weight: number; any_state: VivifyTransition[] }[];
  /** kind: 1 Float, 3 Int, 4 Bool, 9 Trigger */
  params: { hash: number; name: string; kind: number; default: number }[];
}

type VivifyAnimTarget =
  | 'Position'
  | 'Rotation'
  | 'Euler'
  | 'Scale'
  | 'Active'
  | 'MaterialSlot'
  | 'RendererEnabled'
  | { Material: string }
  | { MaterialColor: string }
  | { Other: string }
  | { Human: number }
  | { Particle: string }
  | { Camera: string }
  | { Light: string };

export interface VivifyClip {
  name: string;
  start: number;
  stop: number;
  looped: boolean;
  curves: { path: number; target: VivifyAnimTarget; comp: number; keys: VivifyBlob }[];
  /** The materials of the material slot curves. */
  pptr: (number | null)[];
}

export interface VivifyPack {
  /** By the pack's program index. */
  glsl: VivifyWebGlProgram[];
  programs: VivifyProgram[];
  shaders: VivifyShader[];
  materials: VivifyMaterial[];
  materialNames: Record<string, number>;
  textureNames: Record<string, number>;
  prefabs: Record<string, VivifyNode[]>;
  meshes: VivifyMesh[];
  textures: VivifyTexture[];
  controllers: VivifyController[];
  clips: VivifyClip[];
  log: string[];
  /** Views into the converter's buffer, no copies. */
  bytes: (blob: VivifyBlob) => Uint8Array<ArrayBuffer>;
  floats: (blob: VivifyBlob) => Float32Array<ArrayBuffer>;
}

const align = (value: number) => Math.ceil(value / 16) * 16;

export function readVivifyPack(buffer: ArrayBuffer): VivifyPack {
  const view = new DataView(buffer);
  const decoder = new TextDecoder();
  const json = (offset: number, length: number): unknown => {
    if (offset + length > buffer.byteLength) throw new Error('Vivify pack truncated');
    return JSON.parse(decoder.decode(new Uint8Array(buffer, offset, length)));
  };
  const programsLength = view.getUint32(0, true);
  const { programs: glsl } = json(4, programsLength) as { programs: VivifyWebGlProgram[] };
  const packAt = align(4 + programsLength);
  if (packAt + 16 > buffer.byteLength || decoder.decode(new Uint8Array(buffer, packAt, 8)) !== MAGIC)
    throw new Error('not a Vivify pack');
  const version = view.getUint32(packAt + 8, true);
  if (version !== VERSION)
    throw new Error(`Vivify pack version ${String(version)}, the viewer reads ${String(VERSION)}`);
  const headLength = view.getUint32(packAt + 12, true);
  const head = json(packAt + 16, headLength) as { sections: Record<string, VivifyBlob>; log: string[] };
  const dataAt = packAt + align(16 + headLength);
  const section = <T>(name: string, empty: T): T => {
    const blob = head.sections[name];
    return blob === undefined ? empty : (json(dataAt + blob.offset, blob.len) as T);
  };
  const materials = section<{
    materials: VivifyMaterial[];
    material_names: Record<string, number>;
    texture_names?: Record<string, number>;
  }>('materials', { materials: [], material_names: {} });
  const animation = section<{ controllers: VivifyController[]; clips: VivifyClip[] }>('animation', {
    controllers: [],
    clips: [],
  });
  return {
    glsl,
    programs: section<VivifyProgram[]>('programs', []),
    shaders: section<VivifyShader[]>('shaders', []),
    materials: materials.materials,
    materialNames: materials.material_names,
    textureNames: materials.texture_names ?? {},
    prefabs: section<Record<string, VivifyNode[]>>('prefabs', {}),
    meshes: section<VivifyMesh[]>('meshes', []),
    textures: section<VivifyTexture[]>('textures', []),
    controllers: animation.controllers,
    clips: animation.clips,
    log: head.log,
    bytes: ({ offset, len }) => new Uint8Array(buffer, dataAt + offset, len),
    // the writer aligns float blobs to 4 bytes
    floats: ({ offset, len }) => new Float32Array(buffer, dataAt + offset, len / 4),
  };
}
