import { Color, MathUtils, Mesh, ShaderMaterial, Vector3, type IUniform, type Object3D, type Vector4 } from 'three';

import type { PointSampleContext } from '../../core/animation/point-definition';
import { createBpmConverter, songBpmTimeToSeconds } from '../../core/beatmap/bpm';
import type { EventBox, LightColorEvent } from '../../core/beatmap/types';
import { DEFAULT_COLORS, resolveColorScheme, type ColorScheme, type Rgb } from '../../core/colors';
import {
  basicLightSettledUntil,
  boostAt,
  createBasicLightTimeline,
  GAME_LIGHT_BOOST_NORMAL_ALPHA,
  GAME_LIGHT_HIGHLIGHT_ALPHA,
  GAME_LIGHT_NORMAL_ALPHA,
  isFullLightshowMode,
  latestBasicLightTimelineBeat,
  lightTimelineForMode,
  resolveBasicLightAlpha,
  resolveBasicLightColor,
  sampleBasicLightTimeline,
  type BasicLightSample,
  type BasicLightTimeline,
  type LightshowMode,
} from '../../core/lighting/basic-light';
import { expandGlsEvents } from '../../core/lighting/gls-events';
import {
  glsColorSettledUntil,
  glsColorTween,
  sampleGlsColorTween,
  type GlsColorSample,
} from '../../core/lighting/gls-sampling';
import type { MapRenderData } from '../../core/placement/map-render-data';
import { evaluateAnimationCurve } from '../environment/animation-curve';
import type {
  EnvironmentBakedReflectionProbe,
  EnvironmentGlsColorTarget,
  EnvironmentLightBinding,
  EnvironmentLightSegment,
  LoadedEnvironment,
} from '../environment/environment-runtime';
import { environmentMaterialFamily } from '../environment/materials/create-environment-material';
import type { GroupLightReference } from '../environment/types';
import { BeatLines } from '../game-stage/beat-lines';
import {
  applyFire,
  fireSegments,
  sampleFire,
  type EnvironmentFire,
  type FireSegment,
} from '../game-stage/fire-effects';
import { SongSpectrum } from '../game-stage/song-spectrum';
import { ChevronSlots } from '../game-stage/spawn-rotation';
import { applySpectrum } from '../game-stage/spectrum-effects';
import { usesChromaLights } from '../game-stage/stage-chroma';
import { LIVE_STAGE_CLOCK, type StageClock } from '../game-stage/stage-clock';
import { canHide, gammaToLinear, linearToGamma, StageLights, type StageLight } from '../game-stage/stage-lights';
import { applyColorArray, directionalLightOrders } from '../game-stage/stage-switches';
import { shaderColorUniform, shaderNumberUniform, shaderUniformValue } from '../materials/shared';
import { ChromaTrackRuntime } from './chroma-track-runtime';
import { lightBindingKey, rebuildEnvironmentLightEventCache } from './environment-light-timeline-routing';
import { EnvironmentTransformRuntime } from './environment-transform-runtime';
import { menuLightshowRandom } from './menu-lightshow';

// `settled` is the sampled tween, still valid for beats from `settledFrom` until `settledUntil` in `settledGeneration`
interface GlsColorSource {
  tween: ReturnType<typeof glsColorTween>;
  settled?: GlsColorSample;
  settledFrom: number;
  settledUntil: number;
  settledGeneration: number;
  // Of the light group, and the scheme it makes out of `schemeBase`
  color?: Rgb;
  scheme?: ColorScheme;
  schemeBase?: ColorScheme;
}

interface GlsColorRuntime {
  target: EnvironmentGlsColorTarget;
  source: GlsColorSource;
  // The target's last transformed light, kept while its sample and the brightness stay the same
  controlled?: ReturnType<EnvironmentGlsColorTarget['transform']>;
  controlledSample?: GlsColorSample;
  controlledBrightness: number;
  directMaterials: GlsDirectMaterial[];
  initialVisible?: boolean;
  initialMaterials: {
    material: ShaderMaterial;
    colorProperty: string;
    color?: Color;
    alpha?: number;
    multiplier?: number;
  }[];
}

/** A material a GLS color target sets directly, with its uniforms looked up once. */
interface GlsDirectMaterial {
  // Lights with one key overwrite each other: a game look material takes one light per property
  key: ShaderMaterial | MaterialLightUniforms;
  material: ShaderMaterial;
  colorProperty: string;
  alphaProperty: string;
  uniforms: MaterialLightUniforms;
  controlled: ControlledLight;
}

/** A material's light uniforms, looked up once instead of by name every frame. */
interface MaterialLightUniforms {
  color?: IUniform<Color>;
  alpha?: IUniform<number>;
  multiplier?: IUniform<number>;
}

/** A material light's materials with their uniforms, so each frame skips the per-material lookups. */
interface LightMaterialUniforms {
  colorProperty: string;
  alphaProperty: string;
  materials: ShaderMaterial[];
  uniforms: MaterialLightUniforms[];
}

/** A light's sample, still valid for beats from `from` until `until` while nothing else changed. */
interface SettledLightSample {
  sampled: ControlledLight | null;
  from: number;
  until: number;
  generation: number;
}

const alphaUniformNames = new Map<string, string>();

function alphaUniformName(colorProperty: string) {
  let name = alphaUniformNames.get(colorProperty);
  if (name === undefined) {
    name = `${colorProperty}Alpha`;
    alphaUniformNames.set(colorProperty, name);
  }
  return name;
}

// Most lights hold their value between frames, so unchanged uniforms are left alone
function writeColorUniform(uniform: IUniform<Color> | undefined, color: Rgb) {
  const value = uniform?.value;
  if (value === undefined || (value.r === color[0] && value.g === color[1] && value.b === color[2])) return;
  value.setRGB(color[0], color[1], color[2]);
}

function writeNumberUniform(uniform: IUniform<number> | undefined, value: number) {
  if (uniform !== undefined && uniform.value !== value) uniform.value = value;
}

interface ControlledLight {
  color: Rgb;
  alpha: number;
  rawAlpha?: number;
  fading?: boolean;
  visible?: boolean;
}

interface ResolvedBindingSample extends ControlledLight {
  stateAlpha: number;
}

function basicEventValueAt(events: MapRenderData['lightEvents'], beat: number, accepts?: (value: number) => boolean) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((events[middle]?.songBpmTime ?? Number.POSITIVE_INFINITY) <= beat) low = middle + 1;
    else high = middle;
  }
  if (accepts !== undefined) {
    while (low > 0 && !accepts(events[low - 1]?.value ?? 0)) low--;
  }
  return low === 0 ? undefined : events[low - 1]?.value;
}

function visibleInHierarchy(node: Object3D) {
  for (let current: Object3D | null = node; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

const groupLightKey = (group: number, id: number) => `${String(group)}:${String(id)}`;

function groupLightInputs({ materialLights, directionalLights, bakedReflectionProbe, fires }: LoadedEnvironment) {
  return [
    ...(fires ?? []).map(({ data }) => ({ groupLight: data.GroupLight })),
    ...materialLights.flatMap((light) => light.combined?.inputs ?? []),
    ...directionalLights.flatMap((light) => light.inputs),
    ...(bakedReflectionProbe?.lights ?? []).flatMap((light) => light.inputs),
  ].flatMap(({ groupLight }) => groupLight ?? []);
}

function linearToGammaSpace(value: number) {
  if (value <= 0.0031308) return Math.max(value, 0) * 12.92;
  return 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
}

export class EnvironmentLightRuntime {
  readonly directionalLights = {
    directions: Array.from({ length: 5 }, () => new Vector3(0, 0, 1)),
    colors: Array.from({ length: 5 }, () => new Vector3()),
    positions: Array.from({ length: 5 }, () => new Vector3()),
    radii: Array.from({ length: 5 }, () => 100),
  };
  readonly songTime = { value: 0 };
  readonly lightSegments: EnvironmentLightSegment[] = [];

  private readonly position = new Vector3();
  private readonly directionalLightLinear = new Color();
  private readonly bakeTotals: number[] = [];
  private readonly transforms = new EnvironmentTransformRuntime();
  private readonly chromaTracks = new ChromaTrackRuntime();
  private readonly glsSegments = new Map<EnvironmentLightSegment, ControlledLight>();
  private readonly materialUniforms = new WeakMap<ShaderMaterial, Map<string, MaterialLightUniforms>>();
  private readonly lightMaterialUniforms = new WeakMap<
    LoadedEnvironment['materialLights'][number],
    LightMaterialUniforms
  >();
  private readonly glsMaterialLights = new Map<LoadedEnvironment['materialLights'][number], ControlledLight>();
  private readonly glsColorSamples = new Map<GlsColorSource, ReturnType<typeof sampleGlsColorTween>>();
  private readonly glsDirectMaterials = new Map<GlsDirectMaterial['key'], GlsDirectMaterial>();
  private readonly lightEventsByType = new Map<number, MapRenderData['lightEvents']>();
  private readonly lightEventsByBinding = new Map<EnvironmentLightBinding, MapRenderData['lightEvents']>();
  private readonly lightEventsByBindingKey = new Map<string, MapRenderData['lightEvents']>();
  private readonly lightTimelinesByBinding = new Map<EnvironmentLightBinding, BasicLightTimeline>();
  private readonly lightTimelinesByEvents = new Map<MapRenderData['lightEvents'], BasicLightTimeline>();
  private readonly basicLightSamples = new Map<
    BasicLightTimeline,
    Map<number, [BasicLightSample | undefined, BasicLightSample | undefined]>
  >();
  private readonly resolvedBasicLightSamples = new Map<
    BasicLightSample,
    [ResolvedBindingSample | undefined, ResolvedBindingSample | undefined]
  >();
  private readonly latestTimelineBeats = new Map<BasicLightTimeline, number>();
  private readonly menuLightSamples = new Map<string, ResolvedBindingSample>();
  private readonly transparentLights = new Set<ShaderMaterial>();

  private environment: LoadedEnvironment | null = null;
  private data: MapRenderData | null = null;
  private menuLightshowSeed: number | null = null;
  private colors: ColorScheme = DEFAULT_COLORS;
  private lightshowMode: LightshowMode = 'full';
  // Scales every map light's level (lights, bloom and fog glow); notes and sabers are unaffected
  private lightBrightness = 1;
  private glsColorRuntime: GlsColorRuntime[] = [];
  // By group and element, for what mixes several lights
  private readonly mixedGlsSources = new Map<string, GlsColorSource>();
  private songSpectrum: SongSpectrum | null = null;
  private stageClock = LIVE_STAGE_CLOCK;
  private fires: { fire: EnvironmentFire; segments: FireSegment[] }[] = [];
  // The light a fire gives to what mixes several lights
  private readonly fireLights = new Map<string, ResolvedBindingSample>();
  // Game look: the colors by light id, and the same while they drive the stage
  private stageLights: StageLights | null = null;
  private activeStage: StageLights | null = null;
  private directionalOrders: { beat: number; lights: number[] }[] | null = null;
  private readonly hiddenMaterials = new Set<ShaderMaterial>();
  private jsonTimeToSongBpmTime: (jsonTime: number) => number = (jsonTime) => jsonTime;
  private basicLightSampleBeat = Number.NaN;
  private basicLightSampleBoosted = false;
  private basicLightSampleSongBpm = Number.NaN;
  private basicLightSampleMode?: LightshowMode;
  private basicLightSampleColors?: ColorScheme;
  // Bumped when anything but the beat changes what lights sample, which drops the settled samples
  private sampleGeneration = 0;
  // By index in environment.materialLights and environment.lightSegments
  private readonly settledMaterialSamples: (SettledLightSample | undefined)[] = [];
  private readonly settledSegmentSamples: (SettledLightSample | undefined)[] = [];

  setEnvironment(environment: LoadedEnvironment) {
    this.environment = environment;
    this.rebuildTimelineCaches();
    environment.applyChromaRemoval(this.data?.environmentRemoval ?? []);
    this.copyLightSegments(environment, 0);
    if (this.data === null) this.colors = resolveColorScheme(environment.data.colorScheme);
    this.transparentLights.clear();
    environment.root.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      for (const material of [object.material].flat()) {
        if (
          material instanceof ShaderMaterial &&
          !material.stencilWrite &&
          environmentMaterialFamily(material) === 'lightTubeTransparent'
        ) {
          this.transparentLights.add(material);
        }
      }
    });
    this.chromaTracks.rebuild(environment);
    this.rebuildRuntime();
  }

  private copyLightSegments({ lightSegments }: LoadedEnvironment, first: number) {
    this.lightSegments.length = first;
    for (const segment of lightSegments.slice(first)) {
      this.lightSegments.push({
        ...segment,
        stage: undefined,
        start: [...segment.start],
        end: [...segment.end],
        color: [...segment.color],
        intensityMultiplier: segment.intensityMultiplier ?? 1,
      });
    }
  }

  private resizeBeatLines(count: number) {
    const { environment } = this;
    if (environment?.beatLines === undefined) return;
    environment.beatLines.resize(count);
    this.copyLightSegments(environment, environment.beatLines.firstSegment);
  }

  setMap(data: MapRenderData, colors: ColorScheme) {
    this.data = data;
    this.colors = colors;
    this.environment?.applyChromaRemoval(data.environmentRemoval);
    this.rebuildTimelineCaches();
    this.rebuildRuntime();
  }

  setMenuLightshow(seed: number) {
    this.menuLightshowSeed = seed;
    this.basicLightSampleBeat = Number.NaN;
    this.rebuildRuntime();
  }

  setColors(colors: ColorScheme) {
    this.colors = colors;
    this.basicLightSampleColors = undefined;
  }

  clearMap() {
    this.data = null;
    this.resizeBeatLines(0);
    this.environment?.applyChromaRemoval([]);
  }

  /** The first channel of the song, for the stages of the game look that move with its spectrum. */
  setSongAudio(samples: Float32Array | null, rate: number) {
    this.songSpectrum = samples === null ? null : new SongSpectrum(samples, rate, this.stageClock);
  }

  /** Game look: the recorded frames that the random draws and the spectrum follow. */
  setStageClock(clock: StageClock) {
    if (clock === this.stageClock) return;
    this.stageClock = clock;
    this.songSpectrum = this.songSpectrum?.withClock(clock) ?? null;
    this.rebuildRuntime();
  }

  setLightshowMode(mode: LightshowMode) {
    this.lightshowMode = mode;
    this.basicLightSampleMode = undefined;
  }

  setLightBrightness(brightness: number) {
    this.lightBrightness = Math.min(Math.max(brightness, 0), 1);
    // Cached samples carry the old brightness
    this.basicLightSampleMode = undefined;
  }

  update(beat: number, context?: PointSampleContext) {
    const environment = this.environment;
    if (environment === null) return;

    const songBpm = this.data?.songBpm ?? 120;
    this.songTime.value = songBpmTimeToSeconds(beat, songBpm);
    const menuLightshow = this.data === null && this.menuLightshowSeed !== null;
    const full = menuLightshow || isFullLightshowMode(this.lightshowMode);
    const boosted = menuLightshow ? false : full ? boostAt(this.lightEventsByType.get(5) ?? [], beat) : false;
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    this.setActiveStage(full ? this.stageLights : null);
    const fireStates = this.sampleFires(full);
    this.activeStage?.update(this.songTime.value, this.colors, this.lightBrightness);
    environment.beatLines?.update(this.activeStage?.beatLines);
    this.updateBakedReflectionProbe(beat, boosted, songBpm);
    for (const target of environment.boostSwitches) target.apply(boosted);
    for (const target of environment.eventSwitches) {
      const value = full
        ? basicEventValueAt(this.lightEventsByType.get(target.eventType) ?? [], beat, target.accepts)
        : undefined;
      target.apply(value ?? target.defaultValue);
    }

    const chromaFog = this.chromaTracks.update(beat, this.data?.noodle, context);
    if (this.activeStage === null) this.updateGlsColors(beat, boosted, full);
    this.updateLightSegments(beat, boosted, songBpm);
    this.updateMaterialLights(beat, boosted, songBpm);
    for (const array of environment.colorArrays ?? []) applyColorArray(array, this.activeStage);
    this.fires.forEach(({ fire }, index) => {
      const state = fireStates[index];
      if (state !== undefined) applyFire(fire, state);
    });
    this.transforms.update(beat, full);
    if (environment.spectrum !== undefined) {
      if (this.songSpectrum === null) environment.spectrum.bands.fill(0);
      else this.songSpectrum.read(this.songTime.value, environment.spectrum.bands);
      applySpectrum(environment.spectrum);
    }
    environment.enforceChromaRemoval();
    return chromaFog;
  }

  /** Game look: the alpha of a light id after `update`. */
  lightAlpha(id: number) {
    if (this.activeStage !== null) return this.activeStage.colorOf(id)[3];
    return this.lightshowMode === 'none' ? 0 : 1;
  }

  updateWorldLights(beat: number) {
    this.environment?.applyReflections(this.lightSegments);
    for (const segment of this.lightSegments) {
      this.position.fromArray(segment.localStart).applyMatrix4(segment.node.matrixWorld);
      segment.start[0] = this.position.x;
      segment.start[1] = this.position.y;
      segment.start[2] = this.position.z;
      this.position.fromArray(segment.localEnd).applyMatrix4(segment.node.matrixWorld);
      segment.end[0] = this.position.x;
      segment.end[1] = this.position.y;
      segment.end[2] = this.position.z;
    }
    this.updateDirectionalLights(beat);
    for (const material of this.transparentLights) {
      material.visible = material.uniforms._ColorMultiplier?.value !== 0 && !this.hiddenMaterials.has(material);
    }
    const particles = this.environment?.particles;
    if (particles?.shown() === true) {
      const full = isFullLightshowMode(this.lightshowMode);
      particles.update({
        songTime: this.songTime.value,
        songBpm: this.data?.songBpm ?? 120,
        songSpeed: this.stageClock.speed,
        events: (type) => (full ? this.lightEventsByType.get(type) : undefined),
        colors: this.colors,
      });
    }
  }

  private rebuildTimelineCaches() {
    this.lightTimelinesByBinding.clear();
    this.lightTimelinesByEvents.clear();
    this.basicLightSampleMode = undefined;
    this.basicLightSamples.clear();
    this.resolvedBasicLightSamples.clear();
    this.latestTimelineBeats.clear();
    this.glsColorSamples.clear();
    rebuildEnvironmentLightEventCache(this.data, this.environment, {
      byType: this.lightEventsByType,
      byBinding: this.lightEventsByBinding,
      byBindingKey: this.lightEventsByBindingKey,
    });
  }

  private rebuildRuntime() {
    this.glsColorRuntime = [];
    this.mixedGlsSources.clear();
    this.fires = [];
    this.fireLights.clear();
    this.glsSegments.clear();
    this.glsMaterialLights.clear();
    this.glsDirectMaterials.clear();
    this.setActiveStage(null);
    this.stageLights = null;
    this.directionalOrders = null;
    const data = this.data;
    const environment = this.environment;
    if (environment === null) {
      this.transforms.clear();
      this.chromaTracks.clear();
      return;
    }
    const chroma = data !== null && (usesChromaLights(data) || (data.chromaEnvironment?.enhancements.length ?? 0) > 0);
    for (const node of environment.chromaOnlyNodes ?? []) node.visible = chroma;
    const stageData = environment.data.stageLights;
    if (stageData !== undefined) {
      this.directionalOrders = directionalLightOrders(
        environment.directionalLights.map(({ gates }) => gates),
        (eventType) => (data === null ? [] : (this.lightEventsByType.get(eventType) ?? [])),
      );
      if (data !== null) {
        const fires = (environment.fires ?? []).map((fire) => fire.data);
        const { spawnRotation } = environment.data;
        const chevrons = spawnRotation && new ChevronSlots(data, spawnRotation.chevrons, this.stageClock);
        const lines = data.rotationMode ? spawnRotation?.beatLines : undefined;
        const beatLines = lines && new BeatLines(data, lines, this.stageClock);
        this.stageLights = new StageLights(stageData, data, fires, this.stageClock, chevrons, beatLines);
      }
    }
    this.resizeBeatLines(this.stageLights?.beatLines?.capacity ?? 0);
    if (data === null) {
      if (this.menuLightshowSeed === null) this.transforms.clear();
      else this.transforms.rebuildMenuLightshow(environment, this.menuLightshowSeed);
      return;
    }
    this.jsonTimeToSongBpmTime = createBpmConverter(data.bpmEvents, data.songBpm);

    for (const segment of environment.lightSegments) {
      for (const binding of segment.bindings) this.timelineForBinding(binding);
    }
    for (const light of environment.materialLights) {
      for (const binding of light.bindings) this.timelineForBinding(binding);
    }
    for (const light of environment.directionalLights) {
      for (const { binding } of light.inputs) if (binding !== undefined) this.timelineForBinding(binding);
    }

    const colorGroupsById = new Map<number, typeof data.lightColorEventBoxGroups>();
    const colorGroupIds = new Set(environment.glsColorGroups.map((group) => group.groupId));
    if (colorGroupIds.size > 0) {
      for (const group of data.lightColorEventBoxGroups) {
        if (!colorGroupIds.has(group.id)) continue;
        const groups = colorGroupsById.get(group.id);
        if (groups === undefined) colorGroupsById.set(group.id, [group]);
        else groups.push(group);
      }
    }
    const glsColorSources = new Map<string, GlsColorSource>();
    const mixedGroupLights = groupLightInputs(environment);
    for (const environmentGroup of environment.glsColorGroups) {
      const groups = colorGroupsById.get(environmentGroup.groupId) ?? [];
      const expanded = expandGlsEvents<LightColorEvent, EventBox<LightColorEvent>>(groups, environmentGroup.count);
      const expandedByElement = new Map<number, typeof expanded>();
      const targetIds = new Set(environmentGroup.targets.map((target) => target.id));
      for (const { Group, ID } of mixedGroupLights) if (Group === environmentGroup.groupId) targetIds.add(ID);
      for (const event of expanded) {
        if (!targetIds.has(event.element)) continue;
        const events = expandedByElement.get(event.element);
        if (events === undefined) expandedByElement.set(event.element, [event]);
        else events.push(event);
      }
      const sourceFor = (id: number) => {
        const sourceKey = `${String(environmentGroup.groupId)}:${String(environmentGroup.count)}:${String(id)}`;
        let source = glsColorSources.get(sourceKey);
        if (source === undefined) {
          source = {
            tween: glsColorTween(expandedByElement.get(id) ?? [], this.jsonTimeToSongBpmTime),
            settledFrom: Number.NaN,
            settledUntil: Number.NaN,
            settledGeneration: -1,
            color: environmentGroup.color,
          };
          glsColorSources.set(sourceKey, source);
        }
        return source;
      };
      for (const { Group, ID } of mixedGroupLights) {
        if (Group === environmentGroup.groupId) this.mixedGlsSources.set(groupLightKey(Group, ID), sourceFor(ID));
      }
      for (const target of environmentGroup.targets) {
        if (!expandedByElement.has(target.id) && environmentGroup.switchedIds?.includes(target.id) === true) continue;
        const source = sourceFor(target.id);
        this.glsColorRuntime.push({
          target,
          source,
          controlledBrightness: Number.NaN,
          directMaterials: target.materials.map((material) => ({
            key:
              material.userData.gameStage === true
                ? this.materialLightUniforms(material, target.colorProperty)
                : material,
            material,
            colorProperty: target.colorProperty,
            alphaProperty: alphaUniformName(target.colorProperty),
            uniforms: this.materialLightUniforms(material, target.colorProperty),
            // Set every frame before it is read
            controlled: { color: [0, 0, 0], alpha: 0 },
          })),
          initialVisible: target.node?.visible,
          initialMaterials: target.materials.map((material) => {
            const color = shaderColorUniform(material, target.colorProperty);
            const alpha = shaderNumberUniform(material, `${target.colorProperty}Alpha`);
            const multiplier = shaderUniformValue(material, '_ColorMultiplier');
            return {
              material,
              colorProperty: target.colorProperty,
              color: color?.clone(),
              alpha,
              multiplier,
            };
          }),
        });
      }
    }
    this.fires = (environment.fires ?? []).map((fire, index) => ({
      fire: this.withoutLitFixtures(fire, environment),
      segments: fireSegments(fire.data, this.stageLights?.fireTimeline(index) ?? [], (seconds) => seconds),
    }));
    this.transforms.rebuild(
      environment,
      data,
      this.jsonTimeToSongBpmTime,
      (eventType) => this.lightEventsByType.get(eventType) ?? [],
      this.stageClock,
      this.stageLights?.chevrons,
    );
  }

  private setActiveStage(stage: StageLights | null) {
    if (stage === this.activeStage) return;
    this.activeStage = stage;
    for (const material of this.hiddenMaterials) this.showMaterial(material, true);
    this.hiddenMaterials.clear();
    if (stage === null) return;
    // What the lights of the other way left behind
    this.updateGlsColors(0, false, false);
    for (const { node, stage: light, initialVisible } of this.environment?.materialLights ?? []) {
      if (light !== undefined && node !== undefined) node.visible = initialVisible !== false;
    }
  }

  private showMaterial(material: ShaderMaterial, visible: boolean) {
    material.visible = visible;
    const twin: unknown = material.userData.fogTwin;
    if (twin instanceof ShaderMaterial) twin.visible = visible;
  }

  /** Game look: the light with its color of this frame. */
  private stageLight(light: StageLight | undefined) {
    const stage = this.activeStage;
    return light === undefined || stage === null ? undefined : stage.resolve(light);
  }

  /** A light on the same property of a fixture has it, not the fire. */
  private withoutLitFixtures(fire: EnvironmentFire, { materialLights }: LoadedEnvironment): EnvironmentFire {
    const property = fire.data.UseEmissionColor ? '_EmissionTexColor' : '_PrivatePointLightColor';
    const lit = new Set(
      materialLights.flatMap(({ colorProperty, materials }) => (colorProperty === property ? materials : [])),
    );
    return { ...fire, fixtures: fire.fixtures.filter((material) => !lit.has(material)) };
  }

  private sampleFires(full: boolean) {
    return this.fires.map(({ fire, segments }, index) => {
      const state = sampleFire(fire.data, full ? segments : [], this.songTime.value);
      this.activeStage?.setFire(index, state.active ? state.bloom : 0, state.changedAt);
      state.flipbook *= this.lightBrightness;
      state.bloom *= this.lightBrightness;
      const { GroupLight, Color: color } = fire.data;
      this.fireLights.set(groupLightKey(GroupLight.Group, GroupLight.ID), {
        color: [color[0], color[1], color[2]],
        alpha: state.bloom,
        stateAlpha: state.bloom,
      });
      return state;
    });
  }

  private updateGlsColors(beat: number, boosted: boolean, full: boolean) {
    this.glsColorSamples.clear();
    if (full) {
      // The same runtimes set the same targets in the same order every frame, so
      // overwriting leaves the maps as clearing and filling them again would
      const samples = this.glsColorSamples;
      for (const runtime of this.glsColorRuntime) {
        let sample = samples.get(runtime.source);
        if (sample === undefined) {
          sample = this.sampleGlsColorSource(runtime.source, beat, boosted);
          samples.set(runtime.source, sample);
        }
        let controlled = runtime.controlled;
        if (
          controlled === undefined ||
          runtime.controlledSample !== sample ||
          runtime.controlledBrightness !== this.lightBrightness
        ) {
          controlled = runtime.target.transform(sample.color, sample.alpha * this.lightBrightness);
          runtime.controlled = controlled;
          runtime.controlledSample = sample;
          runtime.controlledBrightness = this.lightBrightness;
        }
        if (runtime.target.node !== undefined) {
          runtime.target.node.visible = runtime.initialVisible !== false && controlled.visible;
        }
        for (const segment of runtime.target.segments) this.glsSegments.set(segment, controlled);
        for (const light of runtime.target.materialLights) this.glsMaterialLights.set(light, controlled);
        for (const direct of runtime.directMaterials) {
          direct.controlled = controlled;
          this.glsDirectMaterials.set(direct.key, direct);
        }
      }
      return;
    }

    this.glsSegments.clear();
    this.glsMaterialLights.clear();
    this.glsDirectMaterials.clear();
    for (const runtime of this.glsColorRuntime) {
      if (runtime.target.node !== undefined && runtime.initialVisible !== undefined) {
        runtime.target.node.visible = runtime.initialVisible;
      }
      for (const initial of runtime.initialMaterials) {
        const color = shaderColorUniform(initial.material, initial.colorProperty);
        if (color !== undefined && initial.color !== undefined) color.copy(initial.color);
        const alpha = initial.material.uniforms[alphaUniformName(initial.colorProperty)];
        if (initial.alpha !== undefined && alpha !== undefined) alpha.value = initial.alpha;
        if (initial.multiplier !== undefined && initial.material.uniforms._ColorMultiplier !== undefined) {
          initial.material.uniforms._ColorMultiplier.value = initial.multiplier;
        }
      }
    }
  }

  private updateLightSegments(beat: number, boosted: boolean, songBpm: number) {
    const environment = this.environment;
    if (environment === null) return;
    for (const [index, segment] of environment.lightSegments.entries()) {
      const output = this.lightSegments[index];
      if (output === undefined) continue;
      output.intensityMultiplier = segment.intensityMultiplier;
      const stage = this.stageLight(segment.stage);
      const gls = stage === undefined ? this.glsSegments.get(segment) : undefined;
      if (stage !== undefined) {
        output.color = stage.color;
        output.alpha = stage.alpha;
      } else if (gls === undefined) this.sampleLightSegment(segment, index, output, beat, boosted, songBpm);
      else {
        output.color = gls.color;
        output.alpha = segment.alpha * gls.alpha;
      }
      if (!visibleInHierarchy(segment.node)) output.alpha = 0;
      const lengthAlpha = segment.multiplyLengthByAlpha
        ? evaluateAnimationCurve(segment.alphaToLengthCurve, output.alpha)
        : 1;
      const bloomLengthAlpha = segment.multiplyLengthByAlpha
        ? evaluateAnimationCurve(segment.alphaToBloomLengthCurve, output.alpha)
        : 1;
      const length = segment.baseLength * bloomLengthAlpha;
      output.localStart[1] = -length * segment.center;
      output.localEnd[1] = length * (1 - segment.center);
      output.endAlpha = (segment.endAlpha ?? 1) * lengthAlpha;
    }
  }

  private updateMaterialLights(beat: number, boosted: boolean, songBpm: number) {
    const environment = this.environment;
    if (environment === null) return;
    // Runs for every light material of every tile each frame (thousands in V3
    // environments like Collider), so it avoids per-material lookups and objects.
    for (const material of this.hiddenMaterials) this.showMaterial(material, true);
    this.hiddenMaterials.clear();
    for (let lightIndex = 0; lightIndex < environment.materialLights.length; lightIndex++) {
      const light = environment.materialLights[lightIndex];
      if (light === undefined) continue;
      const stage = this.stageLight(light.stage);
      if (stage !== undefined) {
        this.writeStageLight(light, stage);
        continue;
      }
      const gls = this.glsMaterialLights.get(light);
      const sampled =
        gls ??
        (light.combined === undefined
          ? this.sampleSettledLight(this.settledMaterialSamples, lightIndex, light.bindings, beat, boosted, songBpm)
          : this.sampleCombinedMaterialLight(light.combined, beat, boosted, songBpm));
      if (sampled === null) continue;
      let color: Rgb;
      let alpha: number;
      let visible: boolean;
      const transformed = gls === undefined ? light.transform?.(sampled.color, sampled.alpha) : undefined;
      if (transformed !== undefined) {
        color = transformed.color;
        alpha = transformed.alpha;
        visible = transformed.visible ?? true;
      } else {
        color = sampled.color;
        alpha = Math.max(sampled.alpha * light.intensityMultiplier, light.minimumAlpha ?? 0);
        visible = gls?.visible ?? true;
      }
      if (light.node !== undefined) {
        light.node.visible = light.initialVisible !== false && visible;
      }
      light.applyAlpha?.(sampled.rawAlpha ?? sampled.alpha);
      const setColor = light.combined?.setAlphaOnly !== true;
      const setAlpha = light.combined?.setColorOnly !== true;
      const cached = this.uniformsForLight(light);
      for (let index = 0; index < light.materials.length; index++) {
        const material = light.materials[index];
        if (material === undefined) continue;
        let uniforms = cached.uniforms[index];
        if (cached.materials[index] !== material || uniforms === undefined) {
          uniforms = this.materialLightUniforms(material, cached.colorProperty);
          cached.materials[index] = material;
          cached.uniforms[index] = uniforms;
        } else {
          // Looked up again while one is missing, as materialLightUniforms does
          uniforms.color ??= material.uniforms[cached.colorProperty];
          uniforms.alpha ??= material.uniforms[cached.alphaProperty];
          uniforms.multiplier ??= material.uniforms._ColorMultiplier;
        }
        if (setColor) writeColorUniform(uniforms.color, color);
        if (setAlpha) {
          writeNumberUniform(uniforms.alpha, alpha);
          writeNumberUniform(uniforms.multiplier, alpha);
        }
      }
    }
    for (const { material, colorProperty, alphaProperty, uniforms, controlled } of this.glsDirectMaterials.values()) {
      // Looked up again while one is missing, as materialLightUniforms does
      uniforms.color ??= material.uniforms[colorProperty];
      uniforms.alpha ??= material.uniforms[alphaProperty];
      uniforms.multiplier ??= material.uniforms._ColorMultiplier;
      writeColorUniform(uniforms.color, controlled.color);
      writeNumberUniform(uniforms.alpha, controlled.alpha);
      writeNumberUniform(uniforms.multiplier, controlled.alpha);
    }
  }

  private writeStageLight(light: LoadedEnvironment['materialLights'][number], stage: StageLight) {
    const { color, alpha, visible, data } = stage;
    const isTube = data.kind === 'tube';
    const written = isTube ? Math.max(alpha * light.intensityMultiplier, light.minimumAlpha ?? 0) : alpha;
    if (isTube) light.applyAlpha?.(alpha);
    const property = light.colorProperty ?? '_Color';
    for (const material of light.materials) {
      const uniforms = this.materialLightUniforms(material, property);
      writeColorUniform(uniforms.color, color);
      writeNumberUniform(uniforms.alpha, written);
      if (isTube) writeNumberUniform(uniforms.multiplier, written);
      if (visible || !canHide(stage)) continue;
      this.hiddenMaterials.add(material);
      this.showMaterial(material, false);
    }
  }

  /**
   * The light's per-material uniforms, the same objects materialLightUniforms
   * keeps. Starts over when the light's color property or material count changes.
   */
  private uniformsForLight(light: LoadedEnvironment['materialLights'][number]) {
    const colorProperty = light.colorProperty ?? '_Color';
    let cached = this.lightMaterialUniforms.get(light);
    if (
      cached === undefined ||
      cached.colorProperty !== colorProperty ||
      cached.materials.length !== light.materials.length
    ) {
      cached = { colorProperty, alphaProperty: alphaUniformName(colorProperty), materials: [], uniforms: [] };
      this.lightMaterialUniforms.set(light, cached);
    }
    return cached;
  }

  private materialLightUniforms(material: ShaderMaterial, colorProperty: string) {
    let byProperty = this.materialUniforms.get(material);
    if (byProperty === undefined) {
      byProperty = new Map();
      this.materialUniforms.set(material, byProperty);
    }
    let uniforms = byProperty.get(colorProperty);
    if (uniforms === undefined) {
      uniforms = {};
      byProperty.set(colorProperty, uniforms);
    }
    // GLS FX can add a missing uniform later, so missing ones are looked up again
    uniforms.color ??= material.uniforms[colorProperty];
    uniforms.alpha ??= material.uniforms[alphaUniformName(colorProperty)];
    uniforms.multiplier ??= material.uniforms._ColorMultiplier;
    return uniforms;
  }

  private sampleCombinedMaterialLight(
    controller: NonNullable<LoadedEnvironment['materialLights'][number]['combined']>,
    beat: number,
    boosted: boolean,
    songBpm: number,
  ): ControlledLight {
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    for (const input of controller.inputs) {
      const sample =
        input.groupLight === undefined
          ? this.sampleEnvironmentLight(input.bindings, beat, boosted, songBpm)
          : this.sampleGroupLight(input.groupLight, beat, boosted);
      if (sample === null) continue;
      const inputAlpha =
        controller.mixType === 0
          ? Math.sqrt(Math.max(sample.alpha * input.intensity, 0))
          : sample.alpha * input.intensity;
      const weight = controller.multiplyColorByAlpha ? inputAlpha : 1;
      const inputRed = sample.color[0] * weight;
      const inputGreen = sample.color[1] * weight;
      const inputBlue = sample.color[2] * weight;
      if (controller.mixType === 0) {
        red = Math.max(red, inputRed);
        green = Math.max(green, inputGreen);
        blue = Math.max(blue, inputBlue);
        alpha = Math.max(alpha, inputAlpha);
      } else {
        red += inputRed;
        green += inputGreen;
        blue += inputBlue;
      }
    }

    if (controller.multiplyColorByAlpha) {
      red *= controller.intensity;
      green *= controller.intensity;
      blue *= controller.intensity;
      alpha *= controller.intensity;
      const grayscale = red * 0.299 + green * 0.587 + blue * 0.114;
      if (grayscale > controller.maxIntensity) {
        const scale = controller.maxIntensity / grayscale;
        red *= scale;
        green *= scale;
        blue *= scale;
        alpha *= scale;
      }
    } else {
      alpha = Math.min(alpha * controller.intensity, controller.maxIntensity);
    }
    if (controller.lightMultiplier !== undefined) {
      red *= controller.lightMultiplier;
      green *= controller.lightMultiplier;
      blue *= controller.lightMultiplier;
      alpha *= controller.lightMultiplier;
    }
    if (controller.grayscale !== undefined) {
      const highest = Math.max(red, green, blue);
      red += (highest - red) * controller.grayscale;
      green += (highest - green) * controller.grayscale;
      blue += (highest - blue) * controller.grayscale;
    }
    const color: Rgb = controller.alphaIntoColor ? [alpha, alpha, alpha] : [red, green, blue];
    return { color, alpha, visible: true };
  }

  /** A light of a light group, null while the map has none or the lights are off. */
  private sampleGroupLight({ Group, ID }: GroupLightReference, beat: number, boosted: boolean) {
    const key = groupLightKey(Group, ID);
    const fire = this.fireLights.get(key);
    if (fire !== undefined) return fire;
    const source = this.mixedGlsSources.get(key);
    if (source === undefined || !isFullLightshowMode(this.lightshowMode)) return null;
    const { color, alpha: sampled } = this.sampleGlsColorSource(source, beat, boosted);
    const alpha = sampled * this.lightBrightness;
    const sample: ResolvedBindingSample = { color, alpha, stateAlpha: alpha };
    return sample;
  }

  private groupColorScheme(source: GlsColorSource, color: Rgb) {
    if (source.scheme === undefined || source.schemeBase !== this.colors) {
      source.schemeBase = this.colors;
      source.scheme = {
        ...this.colors,
        environmentLeft: color,
        environmentRight: color,
        environmentLeftBoost: color,
        environmentRightBoost: color,
        environmentWhiteBoost: this.colors.environmentWhite,
      };
    }
    return source.scheme;
  }

  /** sampleGlsColorTween, kept from earlier frames while the tween holds (most do, most of the time). */
  private sampleGlsColorSource(source: GlsColorSource, beat: number, boosted: boolean) {
    if (
      source.settled !== undefined &&
      source.settledGeneration === this.sampleGeneration &&
      source.settledFrom <= beat &&
      beat < source.settledUntil
    ) {
      return source.settled;
    }
    const scheme = source.color === undefined ? this.colors : this.groupColorScheme(source, source.color);
    const sample = sampleGlsColorTween(source.tween, beat, scheme, boosted);
    source.settled = sample;
    source.settledFrom = beat;
    source.settledUntil = glsColorSettledUntil(source.tween, beat);
    source.settledGeneration = this.sampleGeneration;
    return sample;
  }

  private sampleLightSegment(
    segment: EnvironmentLightSegment,
    index: number,
    output: EnvironmentLightSegment,
    beat: number,
    boosted: boolean,
    songBpm: number,
  ) {
    const sampled = this.sampleSettledLight(
      this.settledSegmentSamples,
      index,
      segment.bindings,
      beat,
      boosted,
      songBpm,
    );
    output.color = sampled?.color ?? segment.color;
    output.alpha =
      sampled === null ? (this.lightshowMode === 'none' ? 0 : segment.alpha) : segment.alpha * sampled.alpha;
  }

  /**
   * sampleEnvironmentLight, kept from earlier frames while every binding's
   * timeline is settled (no flash, fade, transition or gradient running) and no
   * event comes up. Most lights sit still most of the time, so most frames skip
   * sampling. Not for the menu lightshow, which changes every frame.
   */
  private sampleSettledLight(
    cache: (SettledLightSample | undefined)[],
    index: number,
    bindings: EnvironmentLightBinding[],
    beat: number,
    boosted: boolean,
    songBpm: number,
  ) {
    const cached = cache[index];
    if (
      cached !== undefined &&
      cached.generation === this.sampleGeneration &&
      cached.from <= beat &&
      beat < cached.until
    ) {
      return cached.sampled;
    }
    const sampled = this.sampleEnvironmentLight(bindings, beat, boosted, songBpm);
    if (this.data === null) return sampled;
    let until = Number.POSITIVE_INFINITY;
    for (const binding of bindings) {
      // The base timeline picks the binding, the lightshow mode's one gives the sample
      const base = this.timelineForBinding(binding);
      const timeline = lightTimelineForMode(this.lightshowMode, base);
      until = Math.min(until, basicLightSettledUntil(base, beat, songBpm));
      if (timeline !== base) until = Math.min(until, basicLightSettledUntil(timeline, beat, songBpm));
    }
    // NaN (still changing) fails this too
    if (!(until > beat)) {
      if (cached !== undefined) cached.generation = -1;
      return sampled;
    }
    if (cached === undefined) {
      cache[index] = { sampled, from: beat, until, generation: this.sampleGeneration };
    } else {
      cached.sampled = sampled;
      cached.from = beat;
      cached.until = until;
      cached.generation = this.sampleGeneration;
    }
    return sampled;
  }

  private sampleEnvironmentLight(bindings: EnvironmentLightBinding[], beat: number, boosted: boolean, songBpm: number) {
    // Most lights have one binding: nothing to pick between, so no latest-event lookups
    if (bindings.length === 1) {
      const only = bindings[0];
      return only === undefined ? null : this.sampleEnvironmentBinding(only, beat, boosted, songBpm);
    }
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    let binding: EnvironmentLightBinding | undefined;
    let latest = Number.NEGATIVE_INFINITY;
    for (const candidate of bindings) {
      const timeline = this.timelineForBinding(candidate);
      let eventBeat = this.latestTimelineBeats.get(timeline);
      if (eventBeat === undefined) {
        eventBeat = latestBasicLightTimelineBeat(timeline, beat);
        this.latestTimelineBeats.set(timeline, eventBeat);
      }
      if (binding === undefined || eventBeat >= latest) {
        binding = candidate;
        latest = eventBeat;
      }
    }
    if (binding === undefined) return null;
    return this.sampleEnvironmentBinding(binding, beat, boosted, songBpm);
  }

  private sampleEnvironmentBinding(binding: EnvironmentLightBinding, beat: number, boosted: boolean, songBpm: number) {
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    if (this.data === null && this.menuLightshowSeed !== null) {
      return this.sampleMenuLight(
        this.menuLightshowSeed,
        binding.eventType,
        binding.lightId,
        binding.invertColorScheme,
        beat,
      );
    }
    const timeline = lightTimelineForMode(this.lightshowMode, this.timelineForBinding(binding));
    return this.sampleBasicTimeline(
      timeline,
      beat,
      boosted,
      songBpm,
      binding.offIntensity,
      binding.lightOnStart,
      binding.invertColorScheme,
    );
  }

  private sampleEventType(eventType: number, beat: number, boosted: boolean, songBpm: number, inverted = false) {
    if (this.data === null && this.menuLightshowSeed !== null) {
      return this.sampleMenuLight(this.menuLightshowSeed, eventType, 0, inverted, beat);
    }
    const events = this.lightEventsByType.get(eventType);
    if (events === undefined) return null;
    const sourceTimeline = this.lightTimelinesByEvents.get(events) ?? createBasicLightTimeline(events);
    this.lightTimelinesByEvents.set(events, sourceTimeline);
    const timeline = lightTimelineForMode(this.lightshowMode, sourceTimeline);
    return this.sampleBasicTimeline(timeline, beat, boosted, songBpm, 0, false, inverted);
  }

  private sampleBasicTimeline(
    timeline: BasicLightTimeline,
    beat: number,
    boosted: boolean,
    songBpm: number,
    offIntensity: number,
    lightOnStart: boolean,
    invertColorScheme: boolean,
  ) {
    let samplesByOffIntensity = this.basicLightSamples.get(timeline);
    if (samplesByOffIntensity === undefined) {
      samplesByOffIntensity = new Map();
      this.basicLightSamples.set(timeline, samplesByOffIntensity);
    }
    let samplesByLightOnStart = samplesByOffIntensity.get(offIntensity);
    if (samplesByLightOnStart === undefined) {
      samplesByLightOnStart = [undefined, undefined];
      samplesByOffIntensity.set(offIntensity, samplesByLightOnStart);
    }
    const lightOnStartIndex = lightOnStart ? 1 : 0;
    let sample = samplesByLightOnStart[lightOnStartIndex];
    if (sample === undefined) {
      sample = sampleBasicLightTimeline(timeline, beat, {
        songBpm,
        offIntensity,
        lightOnStart,
        normalAlpha: boosted ? GAME_LIGHT_BOOST_NORMAL_ALPHA : GAME_LIGHT_NORMAL_ALPHA,
        highlightAlpha: GAME_LIGHT_HIGHLIGHT_ALPHA,
      });
      samplesByLightOnStart[lightOnStartIndex] = sample;
    }
    let resolvedByInversion = this.resolvedBasicLightSamples.get(sample);
    if (resolvedByInversion === undefined) {
      resolvedByInversion = [undefined, undefined];
      this.resolvedBasicLightSamples.set(sample, resolvedByInversion);
    }
    const inversionIndex = invertColorScheme ? 1 : 0;
    const cached = resolvedByInversion[inversionIndex];
    if (cached !== undefined) return cached;
    const alpha = resolveBasicLightAlpha(sample) * this.lightBrightness;
    const resolved = {
      color: resolveBasicLightColor(sample, this.colors, invertColorScheme, boosted),
      alpha: sample.fading === true ? Math.max(alpha, 0) : alpha,
      rawAlpha: alpha,
      // event envelope without the chroma color alpha; game directional lights ignore it
      stateAlpha: (sample.fading === true ? Math.max(sample.alpha, 0) : sample.alpha) * this.lightBrightness,
      fading: sample.fading === true,
    };
    resolvedByInversion[inversionIndex] = resolved;
    return resolved;
  }

  private updateBakedReflectionProbe(beat: number, boosted: boolean, songBpm: number) {
    const probe = this.environment?.bakedReflectionProbe;
    if (probe === undefined) return;
    for (const color of probe.lightColors) color.set(0, 0, 0, 0);
    if (probe.lightmapColors !== undefined) {
      this.updateGameBakeLights(probe, probe.lightmapColors, beat, boosted, songBpm);
      return;
    }
    for (const light of probe.lights) {
      const output = probe.lightColors[light.bakeId - 1];
      if (output === undefined) continue;
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (const input of light.inputs) {
        const sample = this.sampleEventType(input.lightId, beat, boosted, songBpm);
        if (sample === null) continue;
        const inputAlpha = sample.rawAlpha ?? sample.alpha;
        const colorWeight = linearToGammaSpace(inputAlpha) * input.intensity;
        const inputRed = sample.color[0] * colorWeight;
        const inputGreen = sample.color[1] * colorWeight;
        const inputBlue = sample.color[2] * colorWeight;
        const inputHighlight = inputAlpha * 2 * input.intensity * input.probeHighlightsIntensityMultiplier;
        if (light.mixType === 0) {
          red = Math.max(red, inputRed);
          green = Math.max(green, inputGreen);
          blue = Math.max(blue, inputBlue);
          alpha = Math.max(alpha, inputHighlight);
        } else {
          red += inputRed;
          green += inputGreen;
          blue += inputBlue;
          alpha += inputHighlight;
        }
      }
      this.directionalLightLinear
        .setRGB(red * light.probeIntensity, green * light.probeIntensity, blue * light.probeIntensity)
        .convertSRGBToLinear();
      output.set(
        this.directionalLightLinear.r,
        this.directionalLightLinear.g,
        this.directionalLightLinear.b,
        alpha * light.probeIntensity,
      );
    }
  }

  /**
   * Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/apply.rs (lightmap_light and
   * lightmap_lights), changed for WebGL2/three.js: the reflection probe and light map color of every baked light.
   */
  private updateGameBakeLights(
    { lights, lightColors }: EnvironmentBakedReflectionProbe,
    lightmapColors: Vector4[],
    beat: number,
    boosted: boolean,
    songBpm: number,
  ) {
    for (const color of lightmapColors) color.set(0, 0, 0, 0);
    const sampleInput = ({
      lightId,
      groupLight,
      stageLightId,
      stageLightSlot,
      invertColorScheme,
    }: (typeof lights)[number]['inputs'][number]): ControlledLight | null => {
      const stage = this.activeStage;
      if (stage !== null && stageLightId !== undefined) {
        const [red, green, blue, alpha] = stage.colorOf(stageLightId, stageLightSlot);
        return { color: [red, green, blue], alpha };
      }
      return groupLight === undefined
        ? this.sampleEventType(lightId, beat, boosted, songBpm, invertColorScheme)
        : this.sampleGroupLight(groupLight, beat, boosted);
    };
    this.bakeTotals.fill(0);
    for (const { normalized, inputs } of lights) {
      const sample = normalized === undefined || inputs[0] === undefined ? null : sampleInput(inputs[0]);
      if (normalized === undefined || sample === null) continue;
      const [red, green, blue] = sample.color;
      const total = (red * 0.299 + green * 0.587 + blue * 0.114) * normalized.weight;
      this.bakeTotals[normalized.group] = (this.bakeTotals[normalized.group] ?? 0) + total;
    }
    for (const light of lights) {
      const probeColor = lightColors[light.bakeId - 1];
      const lightmapColor = lightmapColors[light.bakeId - 1];
      if (probeColor === undefined || lightmapColor === undefined) continue;
      const total = light.normalized === undefined ? 0 : (this.bakeTotals[light.normalized.group] ?? 0);
      const maxTotal = light.normalized?.maxTotalIntensity ?? 0;
      const scale = total > maxTotal ? linearToGamma(maxTotal / total) : 1;
      for (const input of light.inputs) {
        const sample = sampleInput(input);
        if (sample === null) continue;
        const alpha = sample.rawAlpha ?? sample.alpha;
        const [red, green, blue] = sample.color;
        const lightmap = input.intensity * alpha;
        const probe = linearToGamma(alpha) * input.intensity;
        const highlight = alpha * 2 * input.intensity * input.probeHighlightsIntensityMultiplier;
        if (light.mixType === 0) {
          lightmapColor.x = Math.max(lightmapColor.x, red * lightmap);
          lightmapColor.y = Math.max(lightmapColor.y, green * lightmap);
          lightmapColor.z = Math.max(lightmapColor.z, blue * lightmap);
          probeColor.x = Math.max(probeColor.x, red * probe);
          probeColor.y = Math.max(probeColor.y, green * probe);
          probeColor.z = Math.max(probeColor.z, blue * probe);
          probeColor.w = Math.max(probeColor.w, highlight);
        } else {
          lightmapColor.x += red * lightmap;
          lightmapColor.y += green * lightmap;
          lightmapColor.z += blue * lightmap;
          probeColor.x += red * probe;
          probeColor.y += green * probe;
          probeColor.z += blue * probe;
          probeColor.w += highlight;
        }
      }
      this.toLinear(lightmapColor.multiplyScalar(light.intensity * scale));
      this.toLinear(probeColor.multiplyScalar(light.probeIntensity * scale));
    }
  }

  private toLinear(color: Vector4) {
    color.set(gammaToLinear(color.x), gammaToLinear(color.y), gammaToLinear(color.z), color.w);
  }

  private prepareBasicLightSamples(beat: number, boosted: boolean, songBpm: number) {
    if (
      this.basicLightSampleBeat === beat &&
      this.basicLightSampleBoosted === boosted &&
      this.basicLightSampleSongBpm === songBpm &&
      this.basicLightSampleMode === this.lightshowMode &&
      this.basicLightSampleColors === this.colors
    ) {
      return;
    }
    if (
      this.basicLightSampleBoosted !== boosted ||
      this.basicLightSampleSongBpm !== songBpm ||
      this.basicLightSampleMode !== this.lightshowMode ||
      this.basicLightSampleColors !== this.colors
    ) {
      this.sampleGeneration++;
    }
    this.basicLightSampleBeat = beat;
    this.basicLightSampleBoosted = boosted;
    this.basicLightSampleSongBpm = songBpm;
    this.basicLightSampleMode = this.lightshowMode;
    this.basicLightSampleColors = this.colors;
    this.basicLightSamples.clear();
    this.resolvedBasicLightSamples.clear();
    this.latestTimelineBeats.clear();
    this.menuLightSamples.clear();
  }

  private sampleMenuLight(seed: number, eventType: number, lightId: number, invertColorScheme: boolean, beat: number) {
    const key = `${eventType}:${lightId}:${invertColorScheme ? 1 : 0}`;
    const cached = this.menuLightSamples.get(key);
    if (cached !== undefined) return cached;
    const channel = Math.imul(eventType + 1, 4_099) ^ lightId;
    const period = 9 + menuLightshowRandom(seed, channel, 0) * 5;
    const position = (beat + menuLightshowRandom(seed, channel, 1) * period) / period;
    const step = Math.floor(position);
    const amount = MathUtils.smoothstep(position - step, 0.68, 1);
    const left = invertColorScheme ? this.colors.environmentRight : this.colors.environmentLeft;
    const right = invertColorScheme ? this.colors.environmentLeft : this.colors.environmentRight;
    const state = (stateStep: number) => {
      const stateRandom = menuLightshowRandom(seed, channel, stateStep + 2);
      const color = menuLightshowRandom(seed, channel ^ 0x5bd1e995, stateStep) < 0.5 ? left : right;
      const alpha = stateRandom < 0.22 ? 0 : 0.48 + menuLightshowRandom(seed, channel ^ 0x27d4eb2d, stateStep) * 0.24;
      return { color, alpha };
    };
    const current = state(step);
    const next = state(step + 1);
    const mixedColor: Rgb = [
      MathUtils.lerp(current.color[0], next.color[0], amount),
      MathUtils.lerp(current.color[1], next.color[1], amount),
      MathUtils.lerp(current.color[2], next.color[2], amount),
    ];
    const palettePeriod = 24;
    const palettePosition = (beat + menuLightshowRandom(seed, 0x68bc21eb, 0) * palettePeriod) / palettePeriod;
    const paletteStep = Math.floor(palettePosition);
    const infectionOffset = menuLightshowRandom(seed, channel ^ 0x165667b1, paletteStep);
    const infectionStart = 0.56 + infectionOffset * 0.3;
    const paletteAmount = MathUtils.smoothstep(palettePosition - paletteStep, infectionStart, infectionStart + 0.14);
    const paletteColor = (paletteIndex: number) => {
      const palette = menuLightshowRandom(seed, 0x68bc21eb, paletteIndex + 1);
      if (palette < 0.2) return this.colors.environmentLeft;
      if (palette < 0.4) return this.colors.environmentRight;
      return mixedColor;
    };
    const currentPalette = paletteColor(paletteStep);
    const nextPalette = paletteColor(paletteStep + 1);
    const alpha = MathUtils.lerp(current.alpha, next.alpha, amount);
    const sample: ResolvedBindingSample = {
      color: [
        MathUtils.lerp(currentPalette[0], nextPalette[0], paletteAmount),
        MathUtils.lerp(currentPalette[1], nextPalette[1], paletteAmount),
        MathUtils.lerp(currentPalette[2], nextPalette[2], paletteAmount),
      ],
      alpha,
      stateAlpha: alpha,
      fading: (amount > 0 && amount < 1) || (paletteAmount > 0 && paletteAmount < 1),
      visible: true,
    };
    this.menuLightSamples.set(key, sample);
    return sample;
  }

  private eventsForBinding(binding: EnvironmentLightBinding) {
    const cached = this.lightEventsByBinding.get(binding);
    if (cached !== undefined) return cached;
    const events = this.lightEventsByBindingKey.get(lightBindingKey(binding)) ?? [];
    this.lightEventsByBinding.set(binding, events);
    return events;
  }

  private timelineForBinding(binding: EnvironmentLightBinding) {
    const cached = this.lightTimelinesByBinding.get(binding);
    if (cached !== undefined) return cached;
    const events = this.eventsForBinding(binding);
    const timeline = this.lightTimelinesByEvents.get(events) ?? createBasicLightTimeline(events);
    this.lightTimelinesByBinding.set(binding, timeline);
    this.lightTimelinesByEvents.set(events, timeline);
    return timeline;
  }

  /** Game look: the lights that are on, null for every light in its place. */
  private directionalOrder(beat: number) {
    const orders = this.directionalOrders;
    if (orders === null) return null;
    let index = isFullLightshowMode(this.lightshowMode) ? orders.length - 1 : 0;
    while (index > 0 && (orders[index]?.beat ?? 0) > beat) index--;
    return orders[index]?.lights ?? null;
  }

  private updateDirectionalLights(beat: number) {
    const { colors, directions, positions, radii } = this.directionalLights;
    for (const color of colors) color.set(0, 0, 0);
    if (this.directionalOrders !== null) radii.fill(100);
    const environment = this.environment;
    if (environment === null) return;
    const boosted = isFullLightshowMode(this.lightshowMode)
      ? boostAt(this.lightEventsByType.get(5) ?? [], beat)
      : false;
    const songBpm = this.data?.songBpm ?? 120;
    this.prepareBasicLightSamples(beat, boosted, songBpm);
    const order = this.directionalOrder(beat);
    for (let index = 0; index < Math.min(order?.length ?? environment.directionalLights.length, 5); index++) {
      const light = environment.directionalLights[order?.[index] ?? index];
      if (light === undefined) continue;
      const direction = directions[index];
      const color = colors[index];
      const position = positions[index];
      if (direction === undefined || color === undefined || position === undefined) return;
      light.node.getWorldDirection(direction);
      light.node.getWorldPosition(position);
      radii[index] = light.radius;
      const stage = this.stageLight(light.stage);
      if (stage !== undefined) {
        const [red, green, blue] = stage.color;
        color.set(
          gammaToLinear(red * light.intensity),
          gammaToLinear(green * light.intensity),
          gammaToLinear(blue * light.intensity),
        );
        continue;
      }
      if (light.inputs.length === 0) {
        color.fromArray(light.color).multiplyScalar(light.intensity);
        this.directionalLightLinear.setRGB(color.x, color.y, color.z).convertSRGBToLinear();
        color.set(this.directionalLightLinear.r, this.directionalLightLinear.g, this.directionalLightLinear.b);
        continue;
      }
      // game combines in gamma space and converts once at upload (LightManager)
      for (const input of light.inputs) {
        const sample =
          input.binding === undefined
            ? input.groupLight && this.sampleGroupLight(input.groupLight, beat, boosted)
            : this.sampleEnvironmentBinding(input.binding, beat, boosted, songBpm);
        if (sample == null) continue;
        const weightedAlpha = sample.stateAlpha * input.intensity;
        const alpha = light.mixType === 0 ? Math.sqrt(Math.max(weightedAlpha, 0)) : weightedAlpha;
        const colorWeight = light.multiplyColorByAlpha ? alpha : 1;
        const [r, g, b] = sample.color;
        if (light.mixType === 0) {
          color.x = Math.max(color.x, r * colorWeight);
          color.y = Math.max(color.y, g * colorWeight);
          color.z = Math.max(color.z, b * colorWeight);
        } else {
          color.x += r * colorWeight;
          color.y += g * colorWeight;
          color.z += b * colorWeight;
        }
      }
      if (light.multiplyColorByAlpha) {
        color.multiplyScalar(light.controllerIntensity);
        const grayscale = color.x * 0.299 + color.y * 0.587 + color.z * 0.114;
        if (grayscale > light.maxIntensity) color.multiplyScalar(light.maxIntensity / grayscale);
      }
      color.multiplyScalar(light.intensity);
      this.directionalLightLinear.setRGB(color.x, color.y, color.z).convertSRGBToLinear();
      color.set(this.directionalLightLinear.r, this.directionalLightLinear.g, this.directionalLightLinear.b);
    }
  }
}
