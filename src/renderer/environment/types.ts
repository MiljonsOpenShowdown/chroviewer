import type { EnvironmentColorScheme } from '../../core/colors';
import type { FogParams } from '../fog-math';
import type { BeatLineData } from '../game-stage/beat-lines';
import type { GameMotionData } from '../game-stage/game-motion';
import type { GameMaterialData } from '../game-stage/material-entry';
import type { MotionPresetsData } from '../game-stage/motion-presets';
import type { GameParticleSystemData } from '../game-stage/particles-data';
import type { SdfPointData } from '../game-stage/sdf-points';
import type { ChevronTimes } from '../game-stage/spawn-rotation';
import type { StageLightData, StageLightsData } from '../game-stage/stage-lights';
import type {
  ColorArrayLightsData,
  MaterialSwitchFxData,
  MaterialVectorFxData,
  RendererSwitchData,
  TextureSwitchData,
} from '../game-stage/stage-switches';
import type { AnimationCurveData } from './animation-curve';

export type MaterialFamily =
  | 'lit'
  | 'lightTubeOpaque'
  | 'lightTubeTransparent'
  | 'fakeGlow'
  | 'glowing'
  | 'customParticles'
  | 'rain'
  | 'lightning'
  | 'depthOnly'
  | 'clouds'
  | 'mirror'
  | 'stencil'
  | 'skip'
  | 'unknown';

export interface EnvironmentMaterialData {
  name: string;
  shader: string;
  family: MaterialFamily;
  colors: Record<string, [number, number, number, number]>;
  floats: Record<string, number>;
  textures?: Record<string, EnvironmentTextureData>;
  keywords: string[];
  /** Game look: the material as its game stage pack stores it. tubeBox marks the box of a light tube. */
  game?: GameMaterialData & { tubeBox: boolean };
}

export interface EnvironmentTextureData {
  asset: string;
  scale: [number, number];
  offset: [number, number];
}

export interface EnvironmentMeshData {
  positions: number[];
  normals?: number[];
  uvs?: number[];
  secondaryUvs?: number[];
  colors?: number[];
  indices: number[];
  groups?: { start: number; count: number; materialIndex: number }[];
  /** Game look: the geometry comes ready made with the game stage and is shared between views. */
  shared?: boolean;
}

export const particleEmitterTypeProperty = 'shapeType';
export const particleEmitterRadiusProperty = 'shapeRadius';
export const particleEmitterPositionProperty = 'shapePosition';
export const particleEmitterRotationProperty = 'shapeRotation';
export const particleEmitterScaleProperty = 'shapeScale';

export interface EnvironmentParticleSystemData {
  name: string;
  path: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
  prewarm: boolean;
  maxParticles: number;
  rate: number;
  lifetime: [number, number];
  speed: [number, number];
  size: [number, number];
  rotationRange: [number, number];
  [particleEmitterTypeProperty]: number;
  [particleEmitterRadiusProperty]: number;
  [particleEmitterPositionProperty]: [number, number, number];
  [particleEmitterRotationProperty]: [number, number, number];
  [particleEmitterScaleProperty]: [number, number, number];
  randomDirection: number;
  alphaKeys: [number, number][];
  texture: string;
  tint: [number, number, number, number];
  alphaChannelRed: boolean;
  squareAlpha: boolean;
  whiteBoost: boolean;
  brightness: number;
  alphaMultiplier: number;
  fogEnabled: boolean;
  heightFogEnabled: boolean;
  sortingOrder: number;
}

export interface PositionConstraintData {
  enabled: boolean;
  m_Weight: number;
  m_TranslationAtRest: [number, number, number];
  m_TranslationOffset: [number, number, number];
  m_AffectTranslationX: number;
  m_AffectTranslationY: number;
  m_AffectTranslationZ: number;
  m_Active: number;
  m_Sources: { sourceTransform: ObjectReference; weight: number }[];
}

export interface ObjectReference {
  obj: number;
  component?: keyof NonNullable<EnvironmentObjectData['components']>;
  componentIndex?: number;
}

export interface GenericCallbackEventEffectData {
  ID: number;
  enabled: boolean;
}

export interface ColorBoostEffectData {
  ID: number;
  enabled: boolean;
}

export interface GameObjectIntSwitchData {
  Effect: ObjectReference;
  GameObjectsValueContainers: {
    Value: number;
    GameObjects: ObjectReference[];
  }[];
  DefaultValue: number;
  /** Game look: an event value of -1 changes nothing. */
  IgnoreOnFail?: boolean;
  enabled: boolean;
}

export interface GameObjectSwitchData {
  Effect: ObjectReference;
  NormalGameObjects: ObjectReference[];
  BoostGameObjects: ObjectReference[];
  enabled: boolean;
}

export interface BloomFogControllerData {
  ID: number;
  Length: number;
  Center: number;
  BloomFogIntensityMultiplier: number;
  LightWidthMultiplier: number;
  StartWidth: number;
  EndWidth: number;
  StartAlpha: number;
  EndAlpha: number;
  BoostToWhite: number;
  ColorAlphaMultiplier: number;
  FakeBloomIntensityMultiplier: number;
  Width: number;
  OverrideChildrenLength: number;
  AddWidthToLength: number;
  BakedGlowWidthScale: number;
  ThickenWithDistance: number;
  ThickenCurve: AnimationCurveData;
  MinDistance: number;
  MaxDistance: number;
  MinWidthMultiplier: number;
  MaxWidthMultiplier: number;
  DisableRenderersOnZeroAlpha: number;
  MultiplyLengthByAlpha: number;
  AlphaToLengthCurve: AnimationCurveData;
  AlphaToLengthBloomFogCurve: AnimationCurveData;
  LimitAlpha: number;
  MinAlpha: number;
  MaxAlpha: number;
  OverrideChildrenAlpha: number;
  OverrideChildrenWidth: number;
  BoxLight: ObjectReference | null;
  SpriteLight: ObjectReference | null;
  BlendMode?: 'add' | 'max';
  /** Game look: gamma rgb and alpha of a light that no event drives. */
  StaticColor?: [number, number, number, number];
  /** Game look only. */
  StageLight?: StageLightData;
  enabled: boolean;
}

export interface ParametricBoxLightData {
  Width: number;
  Height: number;
  Length: number;
  Center: number;
  AlphaStart: number;
  AlphaEnd: number;
  WidthStart: number;
  WidthEnd: number;
  UpdateTransform?: number;
  enabled: boolean;
}

export interface ParametricSpriteLightData {
  WidthMultiplier: number;
  Width: number;
  Length: number;
  Center: number;
  AlphaStart: number;
  AlphaEnd: number;
  WidthStart: number;
  WidthEnd: number;
  enabled: boolean;
}

export interface ColliderFxData {
  Collider: ObjectReference;
  Value: number;
  enabled: boolean;
}

export interface BoxColliderData {
  Center: [number, number, number];
  Size: [number, number, number];
  enabled: boolean;
}

export interface MeshColliderData {
  Mesh: string;
  enabled: boolean;
}

export interface ReflectedLightData {
  Light: ObjectReference;
  ShowHitPoint: number;
  HitPointGameObject: ObjectReference;
  HitPointTransform: ObjectReference;
  HitPointLightWithId: ObjectReference;
  HitPointDistanceToAlphaCurve: AnimationCurveData;
}

export interface LightReflectionData {
  MainParametricLight: ReflectedLightData;
  ParametricLightReflection: ReflectedLightData[];
  enabled: boolean;
}

export interface BasicLightEffectData {
  ID: number;
  OffIntensity: number;
  LightOnStart: number;
  InvertColorScheme: number;
  LightIdRemapEntries: [number, number][];
  lightEntries: ObjectReference[];
  enabled: boolean;
}

export interface LightRotationEffectData {
  ID: number;
  enabled: boolean;
}

export interface LightRotationData {
  Effect: ObjectReference;
  Transform: ObjectReference;
  StartRotation: [number, number, number, number];
  RotationVector: [number, number, number];
  SpeedMultiplier: number;
  enabled: boolean;
}

export interface TrackLaneRingData {
  PositionOffset: [number, number, number];
  PositionZ: number;
  /** What Chroma's environment enhancements changed. */
  MovedByChroma?: boolean;
  TurnedByChroma?: boolean;
  enabled: boolean;
}

export interface TrackLaneRingsManagerData {
  Rings: ObjectReference[];
  RingPositionStep: number;
  SpawnAsChildren: number;
  /** Game look: the seed of the random turns. */
  RandomId?: number;
  enabled: boolean;
}

export interface TrackLaneRingsRotationData {
  Manager: ObjectReference;
  StartupRotationAngle: number;
  StartupRotationStep: number;
  StartupRotationPropagationSpeed: number;
  StartupRotationFlexySpeed: number;
  RotationStep: number;
  CounterSpin: number;
  enabled: boolean;
}

export interface TrackLaneRingsRotationEffectData {
  ID: number;
  Effect: ObjectReference;
  Rotation: number;
  Step: number;
  StepType: number;
  PropagationSpeed: number;
  FlexySpeed: number;
  enabled: boolean;
}

export interface TrackLaneRingsPositionEffectData {
  ID: number;
  enabled: boolean;
}

export interface TrackLaneRingsPositionSpawnerData {
  RingManager: ObjectReference;
  EffectManager: ObjectReference;
  MinPositionStep: number;
  MaxPositionStep: number;
  MoveSpeed: number;
  enabled: boolean;
}

export interface GroupEffectManagerData {
  effectEntries: { Group: number; Effect: ObjectReference }[];
  enabled: boolean;
}

export interface LightColorGroupEffectData {
  /** Game look: WhiteColorOrAlphaGroupEffect, takes the place of the scheme's two light colors. */
  Color?: [number, number, number];
  /** Game look: the elements that a basic event drives while the map has no events for their group. */
  SwitchedIDs?: number[];
  ID: number;
  Count: number;
  lightEntries: ObjectReference[];
  enabled: boolean;
}

export interface TransformEntryData {
  ID: number;
  Transforms: ObjectReference[];
  Axis: number;
  Mirrored: number;
}

export interface LightRotationGroupEffectData {
  ID: number;
  Count: number;
  transformEntries: TransformEntryData[];
  enabled: boolean;
}

export interface LightPairRotationData {
  LeftEffect: ObjectReference;
  RightEffect: ObjectReference;
  SwitchEffect: ObjectReference | null;
  Transforms: { Transform: ObjectReference }[];
  RotationVector: [number, number, number];
  OverrideRandomValues: number;
  UseZPositionForAngleOffset: number;
  ZPositionAngleOffsetScale: number;
  StartRotation: number;
  enabled: boolean;
}

export interface LightTranslationGroupEffectData extends LightRotationGroupEffectData {
  TranslationLimits: [number, number][];
  DistributionLimits: [number, number][];
}

export interface FloatFxGroupEffectData {
  ID: number;
  Count: number;
  Trigger: number;
  fxEntries: { ID: number; Targets: ObjectReference[] }[];
  enabled: boolean;
}

export interface VertexDisplacementFxData {
  Ranges: [number, number, number];
  XCurve: AnimationCurveData;
  YCurve: AnimationCurveData;
  ZCurve: AnimationCurveData;
  enabled: boolean;
}

export interface BackgroundGradientControllerData {
  ID: number;
  LightIntensity: number;
  Intensity: number;
  MaxIntensity: number;
  MultiplyColorByAlpha: number;
  MixType: number;
  /** Game look: all the lights that mix the tint, in place of ID and LightIntensity. */
  LightIntensityData?: ObjectReference[];
  /** Game look only. */
  StageLight?: StageLightData;
  /** Game look: how far the tint goes to the grey of its highest channel. */
  Grayscale?: number;
  TintColor: [number, number, number, number];
  Elements: {
    color: [number, number, number, number];
    startT: number;
    exp: number;
  }[];
  enabled: boolean;
}

export interface BackgroundGradientData {
  ExecutionTime: number;
  TintColor: [number, number, number, number];
  Elements: {
    color: [number, number, number, number];
    startT: number;
    exp: number;
  }[];
  enabled: boolean;
}

export interface GroupLightControllerData {
  ID: number;
  Intensity?: number;
  /** Game look only. */
  StageLight?: StageLightData;
  enabled: boolean;
}

/** A light of a light group event box: the group and the element in it. */
export interface GroupLightReference {
  Group: number;
  ID: number;
}

export interface LightIntensityControllerData extends GroupLightControllerData {
  GroupLight?: GroupLightReference;
}

/** What switches an object of a game look stage on and off: an event value or the color boost. */
export type StageGateData =
  | { EventType: number; Values: number[]; DefaultValue: number; IgnoreOnFail: boolean }
  | { ActivateOnBoost: boolean };

export interface DirectionalLightData {
  Color: [number, number, number, number];
  Intensity: number;
  Radius: number;
  /** Game look: what switches the light, and its place among the lights of the stage. */
  Gates?: StageGateData[];
  Order?: number;
  enabled: boolean;
}

export interface DirectionalLightsControllerData {
  LightIntensityData: ObjectReference[];
  Intensity: number;
  MaxIntensity: number;
  MultiplyColorByAlpha: number;
  MixType: number;
  Light: ObjectReference;
  SetIntensityOnly: number;
  DefaultColor: [number, number, number, number];
  /** Game look only. */
  StageLight?: StageLightData;
  enabled: boolean;
}

export interface MaterialLightsControllerData {
  LightIntensityData: ObjectReference[];
  Intensity: number;
  MaxIntensity: number;
  MultiplyColorByAlpha: number;
  MixType: number;
  MeshRenderer: ObjectReference | null;
  /** Game look only. */
  StageLight?: StageLightData;
  /** Game look: scales the mixed color, after MaxIntensity. */
  LightMultiplier?: number;
  SetAlphaOnly: number;
  AlphaIntoColor: number;
  SetColorOnly: number;
  ColorProperty: string;
  enabled: boolean;
}

export interface MaterialLightControllerData extends GroupLightControllerData {
  Renderer: ObjectReference | null;
  SetAlphaOnly: number;
  AlphaIntensity: number;
  AlphaIntoColor: number;
  SetColorOnly: number;
  MultiplyColorWithAlpha: number;
  MultiplyColor: number;
  ColorMultiplier: number;
  Alpha: number;
  Property: string;
}

export interface InstancedMaterialLightControllerData extends GroupLightControllerData {
  MpbColorSetter: ObjectReference;
  Intensity: number;
  HDR: number;
  MinAlpha: number;
  SetColorOnly: number;
  MultiplyColorByAlpha: number;
  SaturateIntensity: number;
  InverseAlpha?: number;
  HideOnZeroAlpha?: number;
}

export interface SpriteLightControllerData extends GroupLightControllerData {
  Renderer: ObjectReference | null;
  HideIfAlphaOutOfRange: number;
  HideAlphaRangeMin: number;
  HideAlphaRangeMax: number;
  Intensity: number;
  MinAlpha: number;
  MultiplyColorByAlpha: number;
  SetColorOnly: number;
  SetAlphaOnly: number;
}

export interface MaterialPropertyBlockColorSetterData {
  Controller: ObjectReference;
  Property: string;
  MultiplyWithAlpha: number;
  /** Game look: a second property that takes the alpha. */
  AlphaProperty?: string;
  enabled: boolean;
}

export interface MaterialPropertyBlockControllerData {
  Renderers: ObjectReference[];
  enabled: boolean;
}

export interface MaterialPropertyBlockFloatSetterData {
  Controller: ObjectReference;
  Values: Record<string, number | number[]>;
  enabled: boolean;
}

export interface MaterialPropertyBlockPositionAnimatorData {
  Controller: ObjectReference;
  Property: string;
  TargetTransform: ObjectReference;
  enabled: boolean;
}

export interface RectangleFakeGlowLightControllerData extends GroupLightControllerData {
  MpbController: ObjectReference;
  MinAlpha: number;
  AlphaMultiplier: number;
  Size: [number, number];
  EdgeSize: number;
}

export interface MpbFxData {
  MpbController: ObjectReference;
  PropertyName: string;
  ValueBounds: [number, number];
  GranularityMultiplier: number;
  /** Game look: steps of the value, and how far each one moves the property. */
  Step?: [number, number];
  enabled: boolean;
}

export interface MpbArrayFxData extends Omit<MpbFxData, 'MpbController'> {
  MpbControllers: ObjectReference[];
}

export interface LocalScaleFxData {
  TargetTransforms: ObjectReference[];
  /** Game look: the scale at 1, where it is not the scale at rest. */
  Base?: [number, number, number];
  ValueBounds: [number, number];
  enabled: boolean;
}

export interface MoveInDirectionFxData {
  TargetTransform: ObjectReference;
  MoveOrigin: [number, number, number];
  MoveScale: number;
  enabled: boolean;
}

export interface AlphaFxData {
  MpbControllers: ObjectReference[];
  Property: string;
  StaticColor: [number, number, number, number];
  enabled: boolean;
}

export interface SwitchGameObjectFxData {
  GameObjectA: ObjectReference;
  GameObjectB: ObjectReference;
  enabled: boolean;
}

export interface SwitchGameObjectArrayFxData {
  GameObjects: { Threshold: number; GameObject: ObjectReference }[];
  enabled: boolean;
}

export interface CollectionFxData {
  Targets: ObjectReference[];
  enabled: boolean;
}

export interface ParametricSliceEndWidthFxData {
  SpriteLight: ObjectReference;
  ValueBounds: [number, number];
  ValueMultiplier: number;
  enabled: boolean;
}

export interface EnvironmentObjectData {
  name: string;
  parent: number;
  active: boolean;
  customEnvironmentOnly?: boolean;
  /** Game look: only shown with a map that Chroma runs on. */
  chromaOnly?: boolean;
  chromaGenerated?: boolean;
  /** Cinema's screen or a copy of it, which the video is drawn at. */
  cinemaScreen?: boolean;
  layer?: number;
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
  mesh?: string;
  materials?: (string | null)[];
  rendererEnabled?: boolean;
  /** Game look: also (or, without keep, only) drawn into the bloom fog. */
  fogPass?: {
    execution: 'beforeBlur' | 'afterBlur';
    material?: string;
    keep: boolean;
    /** Drawn instanced: only these per renderer values reach the fog, the others are the material's. */
    properties?: string[];
    /** Of these, the numbers that the renderer never sets: the game hands over 0, not the material's value. */
    zeros?: string[];
    /** Its place among all fog passes: nothing tests the depth there, so the last one covers the others. */
    order: number;
  };
  components?: {
    ChromaIDMarker?: { ChromaID: string; enabled: boolean }[];
    ParametricBloomFogLightController?: BloomFogControllerData[];
    ParametricBoxLight?: ParametricBoxLightData[];
    ParametricSpriteLight?: ParametricSpriteLightData[];
    BasicLightEffect?: BasicLightEffectData[];
    ColorBoostEffect?: ColorBoostEffectData[];
    GenericCallbackEventEffect?: GenericCallbackEventEffectData[];
    GameObjectIntSwitch?: GameObjectIntSwitchData[];
    GameObjectSwitch?: GameObjectSwitchData[];
    LightRotationEffect?: LightRotationEffectData[];
    LightRotation?: LightRotationData[];
    LightPairRotation?: LightPairRotationData[];
    GameMotion?: GameMotionData[];
    TrackLaneRing?: TrackLaneRingData[];
    TrackLaneRingsManager?: TrackLaneRingsManagerData[];
    TrackLaneRingsRotation?: TrackLaneRingsRotationData[];
    TrackLaneRingsRotationEffect?: TrackLaneRingsRotationEffectData[];
    TrackLaneRingsPositionEffect?: TrackLaneRingsPositionEffectData[];
    TrackLaneRingsPositionSpawner?: TrackLaneRingsPositionSpawnerData[];
    LightColorGroupEffectManager?: GroupEffectManagerData[];
    LightRotationGroupEffectManager?: GroupEffectManagerData[];
    LightTranslationGroupEffectManager?: GroupEffectManagerData[];
    FloatFxGroupEffectManager?: GroupEffectManagerData[];
    LightColorGroupEffect?: LightColorGroupEffectData[];
    LightRotationGroupEffect?: LightRotationGroupEffectData[];
    LightTranslationGroupEffect?: LightTranslationGroupEffectData[];
    FloatFxGroupEffect?: FloatFxGroupEffectData[];
    MaterialLightController?: MaterialLightControllerData[];
    InstancedMaterialLightController?: InstancedMaterialLightControllerData[];
    SpriteLightController?: SpriteLightControllerData[];
    LightIntensityController?: LightIntensityControllerData[];
    DirectionalLight?: DirectionalLightData[];
    DirectionalLightsController?: DirectionalLightsControllerData[];
    MaterialLightsController?: MaterialLightsControllerData[];
    LightSink?: GroupLightControllerData[];
    MaterialPropertyBlockController?: MaterialPropertyBlockControllerData[];
    MaterialPropertyBlockFloatSetter?: MaterialPropertyBlockFloatSetterData[];
    MaterialPropertyBlockPositionAnimator?: MaterialPropertyBlockPositionAnimatorData[];
    RectangleFakeGlowLightController?: RectangleFakeGlowLightControllerData[];
    MaterialPropertyBlockColorSetter?: MaterialPropertyBlockColorSetterData[];
    MpbFx?: MpbFxData[];
    MpbArrayFx?: MpbArrayFxData[];
    LocalScaleFx?: LocalScaleFxData[];
    MoveInDirectionFx?: MoveInDirectionFxData[];
    AlphaFx?: AlphaFxData[];
    SwitchGameObjectFx?: SwitchGameObjectFxData[];
    SwitchGameObjectArrayFx?: SwitchGameObjectArrayFxData[];
    CollectionFx?: CollectionFxData[];
    ParametricSliceEndWidthFx?: ParametricSliceEndWidthFxData[];
    VertexDisplacementFx?: VertexDisplacementFxData[];
    BackgroundGradientController?: BackgroundGradientControllerData[];
    BackgroundGradient?: BackgroundGradientData[];
    PositionConstraint?: PositionConstraintData[];
    ColliderFx?: ColliderFxData[];
    BoxCollider?: BoxColliderData[];
    MeshCollider?: MeshColliderData[];
    LightReflection?: LightReflectionData[];
    PlanarReflection?: object[];
    FireEffect?: FireEffectData[];
    ParticleSystem?: GameParticleSystemData[];
    RendererSwitch?: RendererSwitchData[];
    TextureSwitch?: TextureSwitchData[];
    ColorArrayLights?: ColorArrayLightsData[];
    MaterialSwitchFx?: MaterialSwitchFxData[];
    MaterialVectorFx?: MaterialVectorFxData[];
    SdfPoint?: SdfPointData[];
    SpectrumRow?: SpectrumRowData[];
    SpectrumTransform?: SpectrumTransformData[];
    SpectrumMultiplierFx?: SpectrumMultiplierFxData[];
    StageCollider?: StageColliderData[];
    TubeCollision?: TubeCollisionData[];
  };
}

/** Game look: what the colliding tube lights of a stage can hit. */
export interface StageColliderData {
  Shape: 'box' | 'sphere' | 'capsule' | 'mesh';
  Layer: number;
  Center: [number, number, number];
  Size: [number, number, number];
  Radius: number;
  Height: number;
  /** The axis of a capsule. */
  Direction: number;
  /** A key of colliderMeshes. */
  Mesh?: string;
  /** Above 0 the lights that reflect go on from here. */
  Gate?: number;
}

export interface StageColliderMeshData {
  verts: number[];
  tris: number[];
}

export interface TubeCollisionLightData {
  Light: ObjectReference;
  HitPoint?: {
    Object: ObjectReference;
    Transform: ObjectReference;
    Light?: ObjectReference;
    /** The intensity of the light at the hit point, by the part of the length that is left. */
    Curve: AnimationCurveData;
  };
}

/** Game look: a tube light that ends at the first collider above its object, and its reflections. */
export interface TubeCollisionData {
  LayerMask: number;
  /** Its height scales the length of the light. */
  ScaleTransform?: ObjectReference;
  /** The light, then its reflections. */
  Lights: TubeCollisionLightData[];
}

/** Game look: a flame that the events of one light of a light group start and stop. */
export interface FireEffectData {
  GroupLight: GroupLightReference;
  /** The light id that takes the color of the fire. */
  LightId?: number;
  Burst: boolean;
  FadeInDuration: number;
  FadeOutDuration: number;
  SustainDuration: number;
  FlipbookCurve: AnimationCurveData;
  BloomCurve: AnimationCurveData;
  BloomIntensityMultiplier: number;
  Color: [number, number, number, number];
  PointLightColor: [number, number, number, number];
  UseEmissionColor: boolean;
  Flipbooks: { obj: number }[];
  Blooms: { obj: number }[];
  Fixtures: { obj: number }[];
}

/** Game look: a material float that follows one band of the song's spectrum. */
export interface SpectrumRowData {
  MpbController: ObjectReference;
  Band: number;
  Property: string;
  /** Without a curve the property is the band itself. */
  Curve?: AnimationCurveData;
  Multiplier: { value: number };
}

/** Game look: an object that one band of the song's spectrum moves. */
export interface SpectrumTransformData {
  Band: number;
  Axis: 'x' | 'y' | 'z';
  Min: number;
  Max: number;
}

/** Game look: an effect that sets the multiplier of the spectrum rows of its object. */
export interface SpectrumMultiplierFxData {
  Rows: SpectrumRowData[];
}

/** Ambient systems from world-particles.json, see scripts/environments/extract-world-particles.py. */
export interface EnvironmentWorldParticleData {
  name: string;
  chromaId: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
  render: 'billboard' | 'cube';
  count: number;
  /** Seconds between two births of the same particle, 0 for a particle that never dies. */
  cycle: number;
  lifetime: [number, number];
  speed: [number, number];
  size: [number, number];
  startRotation: [number, number];
  angularVelocity: [number, number];
  shape: {
    type: 'sphere' | 'hemisphere' | 'box' | 'circle';
    position: [number, number, number];
    /** Euler degrees in YXZ order. */
    rotation: [number, number, number];
    scale: [number, number, number];
    radius: number;
    radiusThickness: number;
    arc: number;
  };
  randomDirection: boolean;
  acceleration: [number, number, number];
  /** [life fraction, x, y, z] displacement over life. */
  offsetKeys?: [number, number, number, number][];
  color: [[number, number, number, number], [number, number, number, number]];
  alphaKeys: [number, number][];
  tiles: [number, number];
  /** First texture sheet frame, random in this range. */
  frame?: [number, number];
  fps: number;
  texture: string;
  alphaChannelRed: boolean;
  squareAlpha: boolean;
  whiteBoost: boolean;
  alphaMultiplier: number;
  brightness: number;
  /** Colour is multiplied by the bloom fog behind the pixel. */
  fogColor: boolean;
  alphaBlend: boolean;
  bloomAlpha: boolean;
  fogEnabled: boolean;
  heightFogEnabled: boolean;
  fogStartOffset: number;
  fogScale: number;
  /** Largest billboard as a fraction of the viewport, 0 for no limit. */
  maxParticleSize: number;
  sortingOrder: number;
  /** The game keeps the emitter on the player camera. */
  followCamera: boolean;
}

export interface EnvironmentData {
  version: number;
  id: string;
  title: string;
  colorScheme: EnvironmentColorScheme;
  fogParams: FogParams;
  meshes: Record<string, EnvironmentMeshData>;
  materials: Record<string, EnvironmentMaterialData>;
  reflectionProbe?: [string, string, string, string, string, string];
  bakedReflectionProbe?: {
    textures: [[string, string, string, string, string, string], [string, string, string, string, string, string]];
    position: [number, number, number];
    /** Game look: from the probe to the middle of its box. */
    boxOffset?: [number, number, number];
    size: [number, number, number];
    lights: {
      bakeId: number;
      intensity: number;
      probeIntensity: number;
      mixType: number;
      /** Lights of one group share a total brightness limit. */
      normalized?: { group: number; weight: number; maxTotalIntensity: number };
      inputs: {
        lightId: number;
        groupLight?: GroupLightReference;
        /** Game look: the id in the stage, `lightId` is an event type. */
        stageLightId?: number;
        /** Its place among the lights of that id. */
        stageLightSlot?: number;
        invertColorScheme?: boolean;
        intensity: number;
        probeHighlightsIntensityMultiplier: number;
      }[];
    }[];
  };
  particleSystems?: EnvironmentParticleSystemData[];
  worldParticles?: EnvironmentWorldParticleData[];
  /** Game look only. */
  stageLights?: StageLightsData;
  /** Game look only. */
  colliderMeshes?: Record<string, StageColliderMeshData>;
  /** Game look only. */
  motionPresets?: MotionPresetsData;
  /** Game look only: the lane of the stage of the 90 and 360 degree maps. */
  spawnRotation?: { chevrons: ChevronTimes; ahead: number; smooth: number; beatLines?: BeatLineData };
  objects: EnvironmentObjectData[];
}
