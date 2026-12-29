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
  tessellation?: VivifyTessellation;
  /** The words of a mesh vertex that a geometry stage reads. */
  pulled?: number[];
}

/** An instance of the draw is a patch. */
export interface VivifyTessellation {
  /** D3D11's partitioning: 1 integer, 2 power of two, 3 fractional odd, 4 fractional even. */
  mode: number;
  /** The most segments per edge that the shader asks for. */
  segments: number;
  /** Vertices per triangle of a patch. */
  vertices: number;
  /** Whether these are a triangle strip. */
  strip: boolean;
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
  tessellation?: VivifyTessellation;
  pulled?: number[];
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
  /** The passes tagged LightMode Vertex, selected by VertexLit prefab cameras. */
  vertex_lit?: VivifyPass[];
  /** POINT variant of the ForwardAdd pass, where the shader includes one. */
  add?: VivifyPass | null;
  /** The same with a cube shadow map: SHADOWS_CUBE, and with SHADOWS_SOFT where a light of the map has soft shadows. */
  add_shadows?: { hard: VivifyPass; soft: VivifyPass | null };
  /** What draws it into the camera's depth texture: its ShadowCaster pass, in an opaque queue. */
  caster?: VivifyPass | null;
  textures: { name: string; texture: number | null; scale: [number, number]; offset: [number, number] }[];
  floats: [string, number][];
  colors: [string, [number, number, number, number]][];
  keywords: string[];
  switches: string[];
  problem: string | null;
  /** Each GrabPass and the pass it comes before. */
  grabs?: { before: number; name: string }[];
  /** The material that this is a copy of. */
  source?: number;
}

export interface VivifyBlendShapes {
  channels: {
    /** Of the name of the shape */
    hash: number;
    /** By weight; first and count are places in `vertices`. */
    frames: { weight: number; first: number; count: number }[];
  }[];
  /** Per changed vertex its index (u32) and what is added to its position, normal and tangent (f32 x 3 each). */
  vertices: VivifyBlob;
}

/** A SkinnedMeshRenderer; bones and root are node indices, null outside the prefab. */
export interface VivifySkinnedRenderer {
  mesh: number;
  bones: (number | null)[];
  root: number | null;
  bounds?: [center: [number, number, number], extent: [number, number, number]];
  /** SkinnedMeshRenderer.updateWhenOffscreen: Unity finds its bounds again from the bones in each frame. */
  update_when_offscreen?: boolean;
  shapes?: VivifyBlendShapes;
  /** By channel of the shapes; Unity leaves out zeros at the end. */
  shape_weights?: number[];
}

interface VivifyRenderer {
  mesh: { Bundle: number } | { Builtin: number } | { Game: string } | null;
  materials: (number | null)[];
  kind: string;
  enabled: boolean;
  skinned: VivifySkinnedRenderer | null;
  /** ShadowCastingMode: 0 Off, 1 On, 2 TwoSided, 3 ShadowsOnly */
  cast_shadows: number;
  receive_shadows: boolean;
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
  /** LightShadows: 0 none, 1 hard, 2 soft */
  shadows: number;
  shadow_strength: number;
  shadow_bias: number;
  shadow_normal_bias: number;
  shadow_near_plane: number;
  /** -1: from the quality settings */
  shadow_custom_resolution: number;
  culling_mask: number;
  draw_halo: boolean;
}

/** A LODGroup; center and size are in the space of its node. */
export interface VivifyLodGroup {
  enabled: boolean;
  center: [number, number, number];
  size: number;
  /** Has a fade mode */
  fades: boolean;
  /** height: the lowest share of the screen height; nodes: those of the renderers. */
  levels: { height: number; nodes: number[] }[];
}

/** Parents come before their children. Transforms are in Unity's space. */
export interface VivifyNode {
  projector?: VivifyProjector | null;
  name: string;
  parent: number | null;
  active: boolean;
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
  renderers: VivifyRenderer[];
  animator: {
    controller: number | null;
    enabled: boolean;
    paths: [number, number][];
    avatar: number | null;
    /** Animator.applyRootMotion */
    apply_root_motion?: boolean;
  } | null;
  layer: number;
  /** A terrain surface: at its world position, never rotated or scaled. */
  position_only: boolean;
  lights?: VivifyLight[];
  particle?: object | null;
  video?: object | null;
  camera?: object | null;
  probe?: object | null;
  lod?: VivifyLodGroup;
  /** Of the node's Renderer: the sorting layer (0 Default, 1 the game's Overlay) and the order in it, where not 0. */
  sorting?: [layer: number, order: number];
  /** The class of a UI element, which is not drawn. */
  graphic?: string;
  /** The class ids of its other components. */
  other?: number[];
}

export interface VivifyProjector {
  enabled: boolean;
  material: number | null;
  near: number;
  far: number;
  fov: number;
  aspect: number;
  orthographic: boolean;
  size: number;
  ignore_layers: number;
}

interface VivifyMesh {
  name: string;
  vertex_count: number;
  vertices: VivifyBlob;
  indices: VivifyBlob;
  /** (first index, index count, base vertex) */
  submeshes: [number, number, number][];
  points: boolean[];
  /** The author's (center, extent), which can be larger than the vertices. Older packs have none, generated meshes zeros. */
  bounds?: VivifySkinnedRenderer['bounds'];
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
  blend_tree?: VivifyBlendTree | null;
  speed: number;
  cycle_offset: number;
  looped: boolean;
  transitions: VivifyTransition[];
  speed_param: number | null;
}

export type VivifyBlendTree =
  | { clip: number }
  | {
      kind: number;
      param: number;
      children: { threshold: number; param: number; node: VivifyBlendTree }[];
    };

/** An AvatarMask: a bit per human value, and the paths with their weights (none: all). */
interface VivifyLayerMask {
  body: [number, number, number];
  paths: [hash: number, weight: number][];
}

export interface VivifyController {
  name: string;
  layers: {
    default_state: number;
    states: VivifyAnimatorState[];
    weight: number;
    any_state: VivifyTransition[];
    mask?: VivifyLayerMask;
  }[];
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
  | { Light: string }
  /** The hash of the name of the shape */
  | { BlendShape: number };

/** The import settings of a humanoid clip: Bake Into Pose, and what a root transform is based upon at the start. */
export interface VivifyRootMotionSettings {
  bake_orientation: boolean;
  bake_position_y: boolean;
  bake_position_xz: boolean;
  /** False: the body's orientation */
  keep_original_orientation: boolean;
  /** Both false: the centre of mass */
  keep_original_position_y: boolean;
  height_from_feet: boolean;
  /** False: the centre of mass */
  keep_original_position_xz: boolean;
}

export interface VivifyClip {
  name: string;
  start: number;
  stop: number;
  looped: boolean;
  curves: { path: number; target: VivifyAnimTarget; comp: number; keys: VivifyBlob }[];
  /** The materials of the material slot curves. */
  pptr: (number | null)[];
  root_motion?: VivifyRootMotionSettings;
}

/** A humanoid avatar. The nodes are the human skeleton in its default pose, parents first. */
export interface VivifyAvatar {
  name: string;
  /** path: the hash of the path below the Animator; parent and axes (an index in `axes`) are -1 for none. */
  nodes: {
    path: number;
    parent: number;
    axes: number;
    t: [number, number, number];
    q: [number, number, number, number];
    s: [number, number, number];
  }[];
  /** The space of the muscles of a bone, their directions and their limits in radians. */
  axes: {
    pre: [number, number, number, number];
    post: [number, number, number, number];
    sgn: [number, number, number];
    min: [number, number, number];
    max: [number, number, number];
  }[];
  /** Per body bone its node, -1 where the avatar lacks it. */
  body: number[];
  /** Left and right: 3 nodes per finger, from the thumb. */
  hands: number[][];
  /** The centre of mass and orientation of the default pose. */
  root_t: [number, number, number];
  root_q: [number, number, number, number];
  /** Animator.humanScale */
  scale: number;
  /** The share of a bone's twist that the bone below it takes. */
  twist?: { arm: number; forearm: number; upper_leg: number; leg: number };
}

/** A VideoClip: the encoded file as the bundle stores it. */
interface VivifyVideoClip {
  name: string;
  data: VivifyBlob;
  /** The file's extension, lower case */
  container: string;
  width: number;
  height: number;
  frame_rate: number;
  frame_count: number;
  srgb: boolean;
}

/** What our converter adds to the pack, by the pack's indices. */
interface VivifyComponents {
  log: string[];
  nodes: [
    prefab: string,
    node: number,
    found: Pick<VivifyNode, 'lod' | 'sorting' | 'graphic'> & {
      apply_root_motion?: boolean;
      shapes?: { mesh: number; weights: number[] };
    },
  ][];
  clips: [clip: number, found: { root_motion: VivifyRootMotionSettings; curves: VivifyClip['curves'] }][];
  masks: [controller: number, layers: VivifyLayerMask[]][];
  /** By avatar */
  twists: (NonNullable<VivifyAvatar['twist']> | null)[];
  shapes: VivifyBlendShapes[];
  /** Texts that TextMeshPro draws with their font's material and atlas. */
  fonts?: [
    prefab: string,
    node: number,
    material: Pick<VivifyMaterial, 'floats' | 'colors'>,
    atlas: { width: number; height: number; data: VivifyBlob },
  ][];
  /** SpriteRenderers and TextMeshes as meshes. Their indices go on where the pack's end. */
  drawn?: {
    programs: (VivifyProgram & { glsl: VivifyWebGlProgram })[];
    shaders: VivifyShader[];
    materials: VivifyMaterial[];
    textures: VivifyTexture[];
    meshes: VivifyMesh[];
    /** A null renderer shows nothing in Unity either. */
    renderers: [prefab: string, node: number, component: number, renderer: VivifyRenderer | null][];
    /** How the log names font textures that have no texels in the bundle. */
    empty: string[];
  };
}

/** What the converter's `point_shadows` gives. */
interface VivifyPointShadowPrograms {
  programs: (VivifyProgram & { glsl: VivifyWebGlProgram })[];
  /** Places in `programs`. */
  materials: { hard: number | null; soft: number | null; caster: VivifyPass | null }[];
  /** Where the prefabs have them; `found` is a place in `materials`. */
  places: [prefab: string, node: number, renderer: number, slot: number, found: number][];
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
  avatars: VivifyAvatar[];
  videos: VivifyVideoClip[];
  log: string[];
  /** Views into the converter's buffer, no copies. */
  bytes: (blob: VivifyBlob) => Uint8Array<ArrayBuffer>;
  floats: (blob: VivifyBlob) => Float32Array<ArrayBuffer>;
}

const align = (value: number) => Math.ceil(value / 16) * 16;

/** A copy of the text's material per font material: the shared one also draws with its own atlas. */
function addFonts(
  fonts: NonNullable<VivifyComponents['fonts']>,
  { prefabs, materials, textures }: Pick<VivifyPack, 'prefabs' | 'materials' | 'textures'>,
) {
  for (const [prefab, index, own, { width, height, data }] of fonts) {
    const renderer = prefabs[prefab]?.[index]?.renderers.find(({ kind }) => kind === 'text');
    const shared = materials[renderer?.materials[0] ?? -1];
    if (renderer === undefined || shared === undefined) continue;
    const texture = textures.push({
      name: `${shared.name} font atlas`,
      width,
      height,
      faces: 1,
      layers: 0,
      mips: 1,
      format: 'Rgba8',
      srgb: false,
      filter: 1,
      wrap_u: 1,
      wrap_v: 1,
      aniso: 1,
      levels: [{ face: 0, level: 0, width, height, bytes_per_row: width * 4, rows: height, data }],
      render_target: null,
    });
    renderer.materials[0] =
      materials.push({
        ...shared,
        floats: [...new Map([...shared.floats, ...own.floats])],
        colors: [...new Map([...shared.colors, ...own.colors])],
        textures: shared.textures.map((entry) =>
          entry.name === '_MainTex' ? { ...entry, texture: texture - 1 } : entry,
        ),
      }) - 1;
  }
}

/** Before anything else is added to the pack. */
function addDrawn(
  { programs: found, renderers, empty, ...own }: NonNullable<VivifyComponents['drawn']>,
  pack: Pick<VivifyPack, 'glsl' | 'programs' | 'shaders' | 'materials' | 'textures' | 'meshes' | 'prefabs' | 'log'>,
) {
  for (const { glsl, ...program } of found) {
    pack.glsl.push(glsl);
    pack.programs.push(program);
  }
  pack.shaders.push(...own.shaders);
  pack.materials.push(...own.materials);
  pack.textures.push(...own.textures);
  pack.meshes.push(...own.meshes);
  for (const [prefab, index, component, renderer] of renderers) {
    const node = pack.prefabs[prefab]?.[index];
    if (node === undefined) continue;
    node.other = node.other?.filter((id) => id !== component);
    if (renderer === null) continue;
    // the MeshRenderer of a text is there already, without a mesh
    const bare = node.renderers.findIndex(({ kind, mesh }) => kind === 'mesh' && mesh === null);
    node.renderers.splice(bare < 0 ? node.renderers.length : bare, bare < 0 ? 0 : 1, renderer);
  }
  const kept = pack.log.filter((line) => !empty.some((name) => line.startsWith(name)));
  pack.log.splice(0, pack.log.length, ...kept);
}

function addComponents(
  { nodes, clips, masks, twists, shapes, fonts = [] }: VivifyComponents,
  { prefabs, ...pack }: Pick<VivifyPack, 'prefabs' | 'clips' | 'controllers' | 'avatars' | 'materials' | 'textures'>,
) {
  addFonts(fonts, { prefabs, ...pack });
  for (const [prefab, index, { apply_root_motion, shapes: own, ...found }] of nodes) {
    const node = prefabs[prefab]?.[index];
    if (node === undefined) continue;
    Object.assign(node, found);
    if (node.animator !== null && apply_root_motion !== undefined) node.animator.apply_root_motion = apply_root_motion;
    const skinned = node.renderers.find((renderer) => renderer.skinned !== null)?.skinned;
    if (own === undefined || skinned == null) continue;
    skinned.shapes = shapes[own.mesh];
    skinned.shape_weights = own.weights;
  }
  for (const [index, { root_motion, curves }] of clips) {
    const clip = pack.clips[index];
    if (clip === undefined) continue;
    clip.root_motion = root_motion;
    clip.curves.push(...curves);
  }
  for (const [controller, layers] of masks)
    pack.controllers[controller]?.layers.forEach((layer, i) => (layer.mask = layers[i]));
  twists.forEach((twist, i) => {
    const avatar = pack.avatars[i];
    if (avatar !== undefined && twist !== null) avatar.twist = twist;
  });
}

function addPointShadows(
  { programs: found, materials: own, places }: VivifyPointShadowPrograms,
  { glsl, programs, materials, prefabs }: Pick<VivifyPack, 'glsl' | 'programs' | 'materials' | 'prefabs'>,
) {
  const first = programs.length;
  for (const { glsl: source, ...program } of found) {
    glsl.push(source);
    programs.push(program);
  }
  for (const [prefab, node, renderer, slot, index] of places) {
    const material = materials[prefabs[prefab]?.[node]?.renderers[renderer]?.materials[slot] ?? -1];
    const { hard, soft, caster } = own[index] ?? {};
    if (material === undefined) continue;
    // on D3D11 the caster of a cube map is the one of the other maps
    if (caster != null) material.caster ??= { ...caster, program: first + caster.program };
    const { add } = material;
    if (add == null || hard == null) continue;
    const pass = (program: number) => ({ ...add, program: first + program });
    material.add_shadows ??= { hard: pass(hard), soft: soft == null ? null : pass(soft) };
  }
}

/** `pointShadows` is the JSON of the converter's `point_shadows`. */
export function readVivifyPack(buffer: ArrayBuffer, pointShadows = ''): VivifyPack {
  const view = new DataView(buffer);
  const decoder = new TextDecoder();
  const json = (offset: number, length: number): unknown => {
    if (offset + length > buffer.byteLength) throw new Error('Vivify pack truncated');
    return JSON.parse(decoder.decode(new Uint8Array(buffer, offset, length)));
  };
  const programsLength = view.getUint32(0, true);
  const { programs: glsl, components } = json(4, programsLength) as {
    programs: VivifyWebGlProgram[];
    components?: VivifyComponents;
  };
  const packAt = align(4 + programsLength);
  if (packAt + 16 > buffer.byteLength || decoder.decode(new Uint8Array(buffer, packAt, 8)) !== MAGIC)
    throw new Error('not a Vivify pack');
  const version = view.getUint32(packAt + 8, true);
  if (version !== VERSION)
    throw new Error(`Vivify pack version ${String(version)}, the viewer reads ${String(VERSION)}`);
  const headLength = view.getUint32(packAt + 12, true);
  const head = json(packAt + 16, headLength) as {
    sections: Record<string, VivifyBlob>;
    log: string[];
    videos?: VivifyVideoClip[];
  };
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
  const animation = section<{ controllers: VivifyController[]; clips: VivifyClip[]; avatars: VivifyAvatar[] }>(
    'animation',
    {
      controllers: [],
      clips: [],
      avatars: [],
    },
  );
  const prefabs = section<Record<string, VivifyNode[]>>('prefabs', {});
  const textures = section<VivifyTexture[]>('textures', []);
  const programs = section<VivifyProgram[]>('programs', []);
  const shaders = section<VivifyShader[]>('shaders', []);
  const meshes = section<VivifyMesh[]>('meshes', []);
  const log = [...head.log];
  // the map is drawn without them when they do not fit
  try {
    if (components !== undefined) {
      log.push(...components.log);
      if (components.drawn !== undefined)
        addDrawn(components.drawn, {
          glsl,
          programs,
          shaders,
          materials: materials.materials,
          textures,
          meshes,
          prefabs,
          log,
        });
      addComponents(components, { prefabs, materials: materials.materials, textures, ...animation });
    }
  } catch (error) {
    log.push(`prefab components: ${String(error)}`);
  }
  try {
    if (pointShadows !== '')
      addPointShadows(JSON.parse(pointShadows) as VivifyPointShadowPrograms, {
        glsl,
        programs,
        materials: materials.materials,
        prefabs,
      });
  } catch (error) {
    log.push(`prefab components: ${String(error)}`);
  }
  return {
    glsl,
    programs,
    shaders,
    materials: materials.materials,
    materialNames: materials.material_names,
    textureNames: materials.texture_names ?? {},
    prefabs,
    meshes,
    textures,
    controllers: animation.controllers,
    clips: animation.clips,
    avatars: animation.avatars,
    videos: head.videos ?? [],
    log,
    bytes: ({ offset, len }) => new Uint8Array(buffer, dataAt + offset, len),
    // the writer aligns float blobs to 4 bytes
    floats: ({ offset, len }) => new Float32Array(buffer, dataAt + offset, len / 4),
  };
}
