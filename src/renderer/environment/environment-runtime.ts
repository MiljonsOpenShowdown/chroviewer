import type { CubeTexture, Group, Object3D, ShaderMaterial, Vector3, Vector4 } from 'three';

import type { ChromaEnvironmentData } from '../../core/chroma-environment';
import type { Rgb } from '../../core/colors';
import type { RingPositionConfig, RingRotationConfig } from '../../core/lighting/ring-motion';
import type { LightSegment } from '../bloomfog/light-quads';
import type { BeatLineObjects } from '../game-stage/beat-lines';
import type { EnvironmentFire } from '../game-stage/fire-effects';
import type { GameMotion } from '../game-stage/game-motion';
import type { MotionPresets } from '../game-stage/motion-presets';
import type { GameParticles } from '../game-stage/particles-scene';
import type { EnvironmentSpectrum } from '../game-stage/spectrum-effects';
import type { StageLight } from '../game-stage/stage-lights';
import type { EnvironmentColorArray } from '../game-stage/stage-switches';
import type { BloomFogControllerData, EnvironmentData, GroupLightReference, StageGateData } from './types';

export interface EnvironmentBackgroundGradient {
  ramp: Uint8Array;
  tint: [number, number, number, number];
}

export interface LoadedEnvironment {
  /** Game look: why the classic stage stands in for the game's own. */
  gameStageError?: string;
  root: Group;
  lightSegments: EnvironmentLightSegment[];
  materialLights: EnvironmentMaterialLight[];
  backgroundGradient: EnvironmentBackgroundGradient | null;
  rotations: EnvironmentRotation[];
  ringGroups: EnvironmentRingGroup[];
  glsColorGroups: EnvironmentGlsColorGroup[];
  glsRotationGroups: EnvironmentGlsRotationGroup[];
  glsTranslationGroups: EnvironmentGlsTranslationGroup[];
  glsFxGroups: EnvironmentGlsFxGroup[];
  eventSwitches: EnvironmentEventSwitch[];
  boostSwitches: EnvironmentBoostSwitch[];
  directionalLights: EnvironmentDirectionalLight[];
  /** Game look only. */
  fires?: EnvironmentFire[];
  /** Game look only. */
  colorArrays?: EnvironmentColorArray[];
  /** Game look only. */
  beatLines?: BeatLineObjects;
  /** Game look only. */
  gameMotion?: GameMotion;
  /** Game look only. */
  motionPresets?: MotionPresets;
  /** Game look only. */
  spectrum?: EnvironmentSpectrum;
  /** Game look only. */
  particles?: GameParticles;
  bakedReflectionProbe?: EnvironmentBakedReflectionProbe;
  data: EnvironmentData;
  chromaEnvironment?: ChromaEnvironmentData;
  /** Game look: the objects that are only there with Chroma. */
  chromaOnlyNodes?: Object3D[];
  chromaTracks?: Map<string, Object3D[]>;
  /** Cinema's screen and its copies, where Chroma's environment enhancements name it. */
  cinemaScreens?: Object3D[];
  chromaMaterialTracks?: Map<string, ShaderMaterial[]>;
  chromaFogTracks?: Set<string>;
  chromaTubeTracks?: Map<string, EnvironmentChromaTubeTarget[]>;
  applyChromaRemoval: (ids: readonly string[]) => void;
  enforceChromaRemoval: () => void;
  setWorldSmokeVisible: (visible: boolean) => void;
  setWorldParticlesVisible: (visible: boolean) => void;
  applyConstraints: () => boolean;
  syncInstancedMeshes: () => void;
  applyReflections: (segments: EnvironmentLightSegment[]) => void;
  dispose: () => void;
}

export interface EnvironmentBakedReflectionProbe {
  textures: [CubeTexture, CubeTexture];
  position: Vector3;
  boxMin: Vector3;
  boxMax: Vector3;
  lightColors: Vector4[];
  /** Game look: the colors of the light maps, driven by the same lights. */
  lightmapColors?: Vector4[];
  lights: NonNullable<EnvironmentData['bakedReflectionProbe']>['lights'];
}

export interface EnvironmentChromaTubeTarget {
  segments: EnvironmentLightSegment[];
  materialLights: EnvironmentMaterialLight[];
}

export interface EnvironmentDirectionalLight {
  node: Object3D;
  color: Rgb;
  intensity: number;
  controllerIntensity: number;
  radius: number;
  maxIntensity: number;
  multiplyColorByAlpha: boolean;
  mixType: number;
  /** Game look only. */
  stage?: StageLight;
  /** Game look: what switches the light. */
  gates?: StageGateData[];
  inputs: { binding?: EnvironmentLightBinding; groupLight?: GroupLightReference; intensity: number }[];
}

export interface EnvironmentGlsColorTarget {
  id: number;
  node?: Object3D;
  materials: ShaderMaterial[];
  colorProperty: string;
  segments: EnvironmentLightSegment[];
  materialLights: EnvironmentMaterialLight[];
  transform: (color: Rgb, alpha: number) => { color: Rgb; alpha: number; visible: boolean };
}

export interface EnvironmentGlsColorGroup {
  color?: Rgb;
  switchedIds?: number[];
  groupId: number;
  count: number;
  targets: EnvironmentGlsColorTarget[];
}

export interface EnvironmentGlsTransformEntry {
  id: number;
  axis: number;
  mirrored: boolean;
  targets: Object3D[];
}

export interface EnvironmentGlsRotationGroup {
  groupId: number;
  count: number;
  entries: EnvironmentGlsTransformEntry[];
}

export interface EnvironmentGlsTranslationGroup extends EnvironmentGlsRotationGroup {
  translationLimits: [number, number][];
  distributionLimits: [number, number][];
}

export interface EnvironmentGlsFxGroup {
  groupId: number;
  count: number;
  trigger: boolean;
  entries: { id: number; targets: EnvironmentGlsFxTarget[] }[];
}

export interface EnvironmentGlsFxTarget {
  apply: (value: number) => void;
  reset: () => void;
}

export interface EnvironmentEventSwitch {
  eventType: number;
  defaultValue: number;
  /** Game look: the event values that switch it, the others change nothing. */
  accepts?: (value: number) => boolean;
  apply: (value: number) => void;
}

export interface EnvironmentBoostSwitch {
  apply: (boosted: boolean) => void;
}

export interface EnvironmentLightBinding {
  eventType: number;
  offIntensity: number;
  lightOnStart: boolean;
  invertColorScheme: boolean;
  lightId: number;
  lightIdRemap: [number, number][];
}

export interface EnvironmentLightSegment extends LightSegment {
  bindings: EnvironmentLightBinding[];
  /** Game look only. */
  stage?: StageLight;
  node: Object3D;
  localStart: [number, number, number];
  localEnd: [number, number, number];
  baseLength: number;
  center: number;
  multiplyLengthByAlpha: boolean;
  alphaToLengthCurve: BloomFogControllerData['AlphaToLengthCurve'];
  alphaToBloomLengthCurve: BloomFogControllerData['AlphaToLengthBloomFogCurve'];
}

export interface EnvironmentMaterialLight {
  materials: ShaderMaterial[];
  /** Game look only. */
  stage?: StageLight;
  bindings: EnvironmentLightBinding[];
  intensityMultiplier: number;
  initialVisible?: boolean;
  combined?: {
    inputs: { bindings: EnvironmentLightBinding[]; groupLight?: GroupLightReference; intensity: number }[];
    intensity: number;
    maxIntensity: number;
    lightMultiplier?: number;
    multiplyColorByAlpha: boolean;
    mixType: number;
    setAlphaOnly: boolean;
    alphaIntoColor: boolean;
    setColorOnly: boolean;
    grayscale?: number;
  };
  minimumAlpha?: number;
  applyAlpha?: (alpha: number) => void;
  node?: Object3D;
  transform?: EnvironmentGlsColorTarget['transform'];
  colorProperty?: string;
}

export interface EnvironmentRotation {
  target: Object3D;
  eventType: number;
  startRotation: [number, number, number, number];
  axis: [number, number, number];
  speedMultiplier: number;
  seed: number;
  pair?: { mirrored: boolean; startAngle: number };
}

export interface EnvironmentRingGroup {
  rings: {
    target: Object3D;
    positionOffset: [number, number, number];
    initialPosition: number;
    movedByChroma?: boolean;
    turnedByChroma?: boolean;
  }[];
  rotationEventType?: number;
  rotationConfig?: RingRotationConfig;
  initialRotations: number[];
  positionEventType?: number;
  positionConfig?: RingPositionConfig;
  seed: number;
  /** Game look only. */
  randomId?: number;
}
