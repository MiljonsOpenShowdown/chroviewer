// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-pack/src/{lib,read,texture}.rs, changed for WebGL2/three.js
import type { GameMaterialEntry } from './material-entry';
import type { PackParticleMesh, PackParticleSystem } from './particles-data';

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
type Rgba = [number, number, number, number];
/** Unity animation curve keys: time, value, in slope, out slope. */
export type PackCurve = [number, number, number, number][];

interface PackTube {
  _addWidthToLength: number;
  _bakedGlowWidthScale: number;
  _bloomFogIntensityMultiplier: number;
  _boostToWhite: number;
  _center: number;
  _colorAlphaMultiplier: number;
  _disableRenderersOnZeroAlpha: number;
  _endAlpha: number;
  _endWidth: number;
  _fakeBloomIntensityMultiplier: number;
  _forceUseBakedGlow: number;
  _length: number;
  _lightWidthMultiplier: number;
  _limitAlpha: number;
  _maxAlpha: number;
  _maxDistance: number;
  _maxWidthMultiplier: number;
  _minAlpha: number;
  _minDistance: number;
  _minWidthMultiplier: number;
  _multiplyLengthByAlpha: number;
  _overrideChildrenAlpha: number;
  _overrideChildrenLength: number;
  _overrideChildrenWidth: number;
  _startAlpha: number;
  _startWidth: number;
  _thickenWithDistance: number;
  _width: number;
  m_Enabled?: number;
}

/** One light component of a node. The class decides which of the values count. */
export interface PackLight {
  class?: string;
  lightId?: number;
  reg?: number;
  static?: boolean;
  tubeRef?: number;
  tube?: PackTube;
  color?: Rgba;
  setColorOnly?: boolean;
  setAlphaOnly?: boolean;
  forceBakedGlow?: boolean;
  lightType?: string;
  box?: {
    alphaStart: number;
    alphaEnd: number;
    height: number;
    heightCenter: number;
    length: number;
    width: number;
    widthStart: number;
    widthEnd: number;
    m_Enabled: number;
  } | null;
  boxNode?: string | null;
  boxMaterial?: string | null;
  sprite?: {
    _widthMultiplier: number;
    alphaStart: number;
    alphaEnd: number;
    center: number;
    length: number;
    width: number;
    widthStart: number;
    widthEnd: number;
    m_Enabled: number;
  } | null;
  glowNode?: string | null;
  spriteMaterial?: string | null;
  glowTex?: string | null;
  capUVSize?: number;
  whiteBoostMultiplier?: number;
  thickenCurve?: PackCurve;
  alphaToLengthCurve?: PackCurve;
  alphaToLengthBloomFogCurve?: PackCurve;
  colorProperty?: string;
  alphaProperty?: string;
  hdr?: boolean;
  intensity?: number;
  minAlpha?: number;
  multiplyColorByAlpha?: number;
  multiplyColorWithAlpha?: boolean;
  multiplyColor?: boolean;
  colorMultiplier?: number;
  saturateIntensity?: boolean;
  inverseAlpha?: boolean;
  disableOnZeroAlpha?: boolean;
  hideIfAlphaOutOfRange?: boolean;
  hideAlphaRangeMin?: number;
  hideAlphaRangeMax?: number;
  alphaMul?: number;
  alphaIntensity?: number;
  alphaIntoColor?: boolean;
}

interface PackMixedLight {
  reg?: number;
  lightIds: { intensity: number; lightId: number }[];
  property?: string;
  colorProperty?: string;
  mixType: number;
  intensity: number;
  maxIntensity: number;
  multiplyColorByAlpha: boolean;
  lightMultiplier?: number;
  setAlphaOnly?: boolean;
  setColorOnly?: boolean;
  alphaIntoColor?: boolean;
  class?: string;
  inverseAlpha?: boolean;
  multiplyWithAlpha?: boolean;
  disableOnZeroAlpha?: boolean;
}

export interface PackLaserRotation {
  axis: Vec3;
  eventType: number;
  randomSign: number;
  rotId: number;
  speedMult: number;
  startAngle: number;
  pair?: {
    effectZ: number;
    overrideRandom: boolean;
    switchEvent: number;
    useZOffset: boolean;
    zOffsetScale: number;
  } | null;
}

export interface PackGroupTransform {
  axis: 'x' | 'y' | 'z';
  elementId: number;
  groupId: number;
  mirror: boolean;
}

export interface PackSmoothStep {
  effectId: number;
  eventType: number;
  kind: 'single' | 'group';
  index?: number;
  ease?: number;
  clamp?: boolean;
  valueMin?: number;
  valueMax?: number;
  stepSize?: number;
  moveVec?: Vec3;
  baseOffset?: Vec3;
}

export interface PackMoveEvent {
  moveId: number;
  eventType: number;
  offsets?: Vec3[];
  speed?: number;
}

export interface PackSinMove {
  eventType: number;
  switchEvent?: number;
  pairId?: number;
  side?: number;
  startValueOffset?: number;
  overrideRandom?: boolean;
  startOffset?: Vec3;
  endOffset?: Vec3;
}

export interface PackFloating {
  floatId?: number;
  amp: [[number, number], [number, number], [number, number]];
  freq: [[number, number], [number, number], [number, number]];
  ampZMaxFromX?: boolean;
  posMult?: Vec3;
}

export interface PackAnimationClip {
  length: number;
  wrapMode?: number;
  /** Per key the time, the values, the slopes in and the slopes out. */
  curves: { path?: string; prop: 'rotation' | 'euler' | 'position' | 'scale'; keys: (number | null)[] }[];
}

interface PackFireEffect {
  id: number;
  type: 'burst' | 'continuous';
  groupId: number;
  /** The light id of a fire without a group. */
  lightId?: number;
  elementId?: number;
  fadeInDuration?: number;
  fadeOutDuration?: number;
  sustainDuration?: number;
  flipbookSustainCurve?: PackCurve;
  flipbookFadeOutCurve?: PackCurve;
  bloomSustainCurve?: PackCurve;
  bloomFadeOutCurve?: PackCurve;
  bloomIntensityMultiplier?: number;
  fireColor: Quat;
  pointLightColor?: Quat;
  useEmissionColor?: boolean;
}

export interface PackFx {
  type: string;
  groupId: number;
  elementId: number;
  property?: string;
  granularity?: number;
  min?: number;
  max?: number;
  multiplier?: number;
  stepFactor?: number;
  stepSize?: number;
  on0?: boolean;
  idx?: number;
  thresholds?: number[];
  component?: number;
  channel?: number;
  parameter?: number;
  default?: Quat;
  materials?: string[];
  dir?: Vec3;
  base?: Vec3;
  scale?: number;
  ranges?: Vec3;
  curves?: { x: PackCurve; y: PackCurve; z: PackCurve };
}

export interface PackCollisionSegment {
  curve?: PackCurve;
  hitLight?: number;
  hitPoint?: number;
  hitPointT?: number;
  /** Unity layers the light collides with. */
  mask?: number;
  scaleT?: number;
  showHitPoint?: boolean;
  tube: number;
}

interface PackMotionChannel {
  kernel?: number;
  tex?: number;
  speed?: number;
  scale?: number;
  phase?: number;
  p1?: number;
  p2?: number;
  off?: number;
}

/** TextureProcessor3D */
interface PackMotionPresets {
  rows: number;
  cols: number;
  depth: number;
  activePreset?: number;
  presets: Record<'a' | 'b' | 'c' | 'd', PackMotionChannel>[];
  inputTextures?: string[];
  inputData?: {
    width: number;
    height: number;
    red: number[];
    filter?: number;
    wrapU?: number;
    wrapV?: number;
  }[];
}

interface PackCollider {
  type: 'box' | 'sphere' | 'capsule' | 'mesh';
  center?: Vec3;
  size?: Vec3;
  radius?: number;
  height?: number;
  direction?: number;
  mesh?: string;
  layer?: number;
}

export interface PackExtras extends PackLight {
  layer?: number;
  prefabRoot?: boolean;
  /** The prefab that shows the direction the next objects come from. */
  chevron?: { id: number };
  /** Turns with the lane of a 90 or 360 degree map. */
  hudRotation?: { smooth: number };
  gameHud?: boolean;
  inactive?: boolean;
  ringTemplate?: number | number[];
  ringManager?: number;
  ringSpawn?: { ringCount: number; ringPositionStep: number; spawnAsChildren: boolean };
  lights2?: PackLight[];
  /** The registrations of its components that listen to several light ids. */
  lightRegs?: number[];
  mixedLights?: PackMixedLight[];
  dirLight?: number;
  mirror?: { mat: string | null; noMat: string | null };
  mirrorPlane?: boolean;
  disableWhenMirror?: boolean;
  fakeGlow?: { _color: Rgba; _edgeSize: number; _size: [number, number] };
  matProps?: Record<string, number | number[]>;
  lightmapST?: Quat;
  laserRot?: PackLaserRotation[];
  rot?: PackGroupTransform[];
  trans?: PackGroupTransform[];
  smoothStep?: PackSmoothStep[];
  moveEvent?: PackMoveEvent[];
  sinMove?: PackSinMove[];
  floating?: PackFloating;
  /** A node with a copyPosition stays where the node with the same cpSource is. */
  copyPosition?: number;
  cpSource?: number;
  legacyAnimation?: { clip: string; playAutomatically?: boolean; randomStart?: boolean; wrapMode?: number };
  goId?: number;
  fx?: PackFx[];
  intSwitch?: { defaultValue: number; eventType: number; value: number; ignoreOnFail?: boolean }[];
  boostSwitch?: { activateOnBoost: boolean };
  rendererSwitch?: { activateOn: boolean; eventType: number; initialOn: boolean }[];
  texSwitch?: { defaultIndex: number; eventType: number; property: string; values: { tex: string; value: number }[] }[];
  colorArray?: { count: number; offset?: number; property?: string; entries: { index: number; lightId: number }[] };
  /** `inst`: the property block entries its instanced draw takes over, as [kind, name]. */
  bgNonLight?: {
    exec: number;
    keep: boolean;
    mat: string | null;
    inst?: { props: [number, string][] } | null;
    /** The component that registers the pass, and the place in its list. */
    reg?: number;
    regIdx?: number;
  };
  /** MaterialPropertyBlockPositionUpdater, and the node with the `tpSource` it follows. */
  targetPoint?: { id: number; property?: string } | number;
  tpSource?: number;
  gfxActivator?: { type: string; activateOnFalse: boolean };
  condActivator?: { source: string; value: boolean; activateOnFalse: boolean };
  collider?: PackCollider[];
  colliderFx?: { value: number };
  spec?: { axis: number; band: number; min: number; max: number };
  specRow?: { band: number; property: string; multiplier?: number; curve?: PackCurve }[];
  specFlat?: { band: number };
  fire?: { id: number; role: 'flipbook' | 'bloom' | 'pointLight' | 'emissionColor' }[];
  fireEffect?: PackFireEffect;
  sdfPoint?: number;
  gridAnchor?: number;
  gridElement?: { anchor?: number; id: Vec3 };
  tp3d?: PackMotionPresets;
  collisionTube?: number;
  collisionHitPoint?: number;
  collisionHitPointT?: number;
  collisionHitLight?: number;
  collisionScaleT?: number;
  tubeCollision?: PackCollisionSegment[];
  tubeReflection?: { mask?: number; segs: PackCollisionSegment[] }[];
  psys?: PackParticleSystem;
  psysGate?: { eventType: number }[];
  psysEvent?: { eventType: number; lightColor0: PackSwitchColor; lightColor1: PackSwitchColor }[];
}

interface PackNode {
  name: string;
  parent: number | null;
  children: number[];
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
  mesh: number | null;
  extras?: PackExtras | null;
}

interface PackPrimitive {
  base_vertex: number;
  vertex_count: number;
  first_index: number;
  index_count: number;
  material: number | null;
}

export interface PackMesh {
  name: string;
  primitives: PackPrimitive[];
}

interface PackMaterial {
  name: string;
  entry: GameMaterialEntry | null;
  textures?: Record<string, number | null>;
  /** The sprite of a SpriteRenderer: it replaces _MainTex. */
  main_texture?: number | null;
  double_sided?: boolean;
}

export interface PackTexture {
  file: string;
  format: string;
  levels: { offset: number; size: number; width: number; height: number }[];
  srgb: boolean;
  /** 0 point, 1 bilinear, 2 trilinear */
  filter: number;
  aniso: number;
  /** 0 repeat, 1 clamp, 2 mirror */
  wrap_u: number;
  wrap_v: number;
  /** 6 for a cube map: +X -X +Y -Y +Z -Z back to back in every level */
  faces: number;
}

export interface PackSwitchColor {
  source: string;
  sourceColor?: Quat;
  multiplier?: Quat;
}

type PackSwitchColors = Record<
  `${'lightColor' | 'highlightColor'}${'0' | '1' | '0Boost' | '1Boost'}`,
  PackSwitchColor | undefined
>;

interface PackBackground {
  /** The path of its object. */
  node?: string;
  elements?: { color: Rgba; exp: number; startT: number }[];
  executionTimeType?: number;
  fromColorScheme?: { color: Rgba; environmentColor: number; intensity: number; loadFromColorScheme: boolean }[] | null;
  tintColor?: Rgba;
  tintDrivers?: PackTintDriver[];
}

interface PackTintDriver {
  enabled?: boolean;
  /** The colour of the light as it is. */
  direct?: boolean;
  reg?: number;
  /** The path of its object. */
  node?: string;
  useGrayscale?: boolean;
  grayscaleFactor?: number;
  lightIds: { intensity: number; lightId: number }[];
  mixType?: number;
  intensity?: number;
  maxIntensity?: number;
  multiplyColorByAlpha?: boolean;
}

interface PackBakeLight {
  reg?: number;
  bakeId?: number;
  entries: { bakeId?: number; intensity: number; lightId: number; probeMult?: number; weight?: number }[];
  intensity?: number;
  probeIntensity?: number;
  mixType?: number;
  maxTotalIntensity?: number;
  selfNormalized?: boolean;
}

interface PackRing {
  id: number;
  positionStep: { eventType: number; maxPositionStep: number; minPositionStep: number; moveSpeed: number } | null;
  ringCount: number;
  ringPositionStep: number;
  rotation: {
    eventType: number;
    flexySpeed: number;
    propagationSpeed: number;
    rotation: number;
    startupAngle: number;
    startupFlexySpeed: number;
    startupPropagationSpeed: number;
    startupStep: number;
    step: number;
    stepType: number;
  } | null;
  spawnAsChildren: boolean;
}

export interface PackColorScheme {
  color0: Rgba;
  color1: Rgba;
  colorW: Rgba;
  color0Boost: Rgba;
  color1Boost: Rgba;
  colorWBoost: Rgba;
  obstacle: Rgba;
  saberA: Rgba;
  saberB: Rgba;
  supportsBoost: boolean;
}

export interface PackLighting {
  animationClips?: Record<string, PackAnimationClip> | null;
  colliderMeshes?: Record<string, { verts: number[]; tris: number[] }>;
  sceneName: string;
  background: PackBackground | null;
  bakeLights: PackBakeLight[];
  colorScheme: PackColorScheme;
  directionalLights: {
    color: number[];
    driven?: {
      defaultColor: number[];
      intensity: number;
      lightIds: { intensity: number; lightId: number }[];
      maxIntensity: number;
      mixType: number;
      multiplyColorByAlpha: boolean;
      setIntensityOnly: boolean;
    } | null;
    enabled: boolean;
    index: number;
    intensity: number;
    radius: number;
  }[];
  environmentColorAssets: Record<string, string> | null;
  fog: {
    attenuation: number;
    autoExposureLimit: number;
    heightFogHeight: number;
    heightFogStartY: number;
    legacyAutoExposure: boolean;
    offset: number;
  };
  groups: {
    count: number;
    groupId: number;
    startLightId: number;
    whiteColorOrAlpha?: Quat | null;
    ignoreEffectManager?: boolean;
  }[];
  particleMeshes?: Record<string, PackParticleMesh>;
  reflectionProbe: { position: Vec3; offset?: Vec3; size: Vec3 } | null;
  registration: { cls: string; ids: number[]; reg: number }[];
  rings: PackRing[];
  /** The stage of the 90 and 360 degree maps. */
  spawnRotation?: {
    chevrons: {
      fadeInTime: number;
      fadeOutTime: number;
      jumpStartOffsetTime: number;
      cutOffsetTime: number;
      fadeInCurve: PackCurve;
      fadeOutCurve: PackCurve;
    };
    env: { aheadTime: number; smooth: number };
    beatLines?: {
      id: number;
      linesYPosition: number;
      alphaMul: number;
      maxAlpha: number;
      arriveFadeCurve: PackCurve;
      jumpFadeCurve: PackCurve;
      tube: PackLight;
    };
  } | null;
  startupLights: { alpha?: number; color: PackSwitchColor; lightsId: number }[];
  switches: {
    colors?: Partial<PackSwitchColors>;
    eventType: number;
    lightOnStart?: boolean;
    lightsId: number;
    offColorIntensity?: number;
    reg?: number;
  }[];
  translationGroups: {
    groupId: number;
    axis: 'x' | 'y' | 'z';
    translationLimits: [number, number];
    distributionLimits: [number, number];
  }[];
}

export interface GamePack {
  nodes: PackNode[];
  meshes: PackMesh[];
  materials: PackMaterial[];
  textures: PackTexture[];
  extra: {
    chromaMaterials?: Record<string, GameMaterialEntry>;
    lightIdTable?: Record<string, Record<string, number>>;
    lighting: PackLighting;
    probeTextures?: [number, number];
    lightmapTextures?: [number, number];
  };
  vertices: DataView<ArrayBuffer>;
  indices: Uint16Array;
  texels: Uint8Array<ArrayBuffer>;
}

export const VERTEX_STRIDE = 68;
const SUPPORTED_VERSION = 2;
const sectionNames = ['NODE', 'MESH', 'MATL', 'TEXR', 'XTRA', 'VTX ', 'IDX ', 'TEXD'] as const;

/** Reads the sections of an unpacked game stage pack. The binary parts stay views on the buffer. */
export function readGamePack(buffer: ArrayBuffer): GamePack {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const text = new TextDecoder();
  if (buffer.byteLength < 16 || text.decode(bytes.subarray(0, 5)) !== 'BSENV') throw new Error('not a game stage pack');
  const version = view.getUint32(8, true);
  if (version !== SUPPORTED_VERSION) throw new Error(`game stage pack version ${String(version)} is not supported`);
  const sections = new Map<string, Uint8Array<ArrayBuffer>>();
  for (let index = 0; index < view.getUint32(12, true); index++) {
    const entry = 16 + index * 24;
    const offset = Number(view.getBigUint64(entry + 8, true));
    const length = Number(view.getBigUint64(entry + 16, true));
    if (offset + length > buffer.byteLength) throw new Error('game stage pack is cut off');
    sections.set(text.decode(bytes.subarray(entry, entry + 4)), bytes.subarray(offset, offset + length));
  }
  function section(name: (typeof sectionNames)[number]) {
    const data = sections.get(name);
    if (data === undefined) throw new Error(`game stage pack has no ${name.trim()} section`);
    return data;
  }
  const json = (name: (typeof sectionNames)[number]): unknown => JSON.parse(text.decode(section(name)));
  const vertices = section('VTX ');
  const indices = section('IDX ');
  const materials = json('MATL') as PackMaterial[];
  const meshes = json('MESH') as PackMesh[];
  for (const mesh of meshes) {
    if (mesh.primitives.length < 2) continue;
    // The game does not draw the parts of a mesh whose material has no shader
    mesh.primitives = mesh.primitives.filter(({ material }) => materials[material ?? -1]?.entry != null);
  }
  return {
    nodes: json('NODE') as PackNode[],
    meshes,
    materials,
    textures: json('TEXR') as PackTexture[],
    extra: json('XTRA') as GamePack['extra'],
    vertices: new DataView(buffer, vertices.byteOffset, vertices.byteLength),
    // Copied: the section need not start on an even byte
    indices: new Uint16Array(indices.slice().buffer),
    texels: section('TEXD'),
  };
}
