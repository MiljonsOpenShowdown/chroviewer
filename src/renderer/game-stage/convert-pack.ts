// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/{load,build,tubes,hierarchy}.rs and
// crates/bsr-game/src/lights/{registration,scene_setup,node_effects,consumers}.rs, changed for WebGL2/three.js
import type { AnimationCurveData } from '../environment/animation-curve';
import type {
  BasicLightEffectData,
  EnvironmentData,
  EnvironmentMaterialData,
  EnvironmentObjectData,
  LightColorGroupEffectData,
  ObjectReference,
  StageGateData,
  TubeCollisionLightData,
} from '../environment/types';
import type { GameMotionData } from './game-motion';
import type { GameMaterialEntry } from './material-entry';
import type { MotionPresetsData } from './motion-presets';
import type {
  GamePack,
  PackCollisionSegment,
  PackColorScheme,
  PackCurve,
  PackExtras,
  PackFx,
  PackLight,
  PackLighting,
  PackSwitchColor,
  Quat,
  Vec3,
} from './pack-format';
import { gameParticleSystem } from './particles-data';
import { CHEVRON_COPIES } from './spawn-rotation';
import type { StageSlotData } from './stage-chroma';
import type { StageColorData, StageLightData, StageLightsData, StageMixData } from './stage-lights';

type Components = NonNullable<EnvironmentObjectData['components']>;

/** A light in the order in which the game registers them. */
interface LightSlot {
  key: string;
  /** The place in a registration of several ids. */
  entry?: number;
  /** The object of a light with a single id. */
  index?: number;
  reg?: number;
}

type ComponentOf<Name extends keyof Components> = NonNullable<Components[Name]>[number];

/** From here on, the Chroma id of a light that is in no table: its place among the lights of its light id is added. */
const UNLISTED_LIGHT_ID = 10_000;
/** The pack does not have the layer of the lines on the floor. */
const NEON_LIGHT_LAYER = 13;
export const GAME_BOX_MESH = '__game_box';
export const GAME_SPRITE_MESH = '__game_sprite';
/** Prefix of the presets that Chroma geometry materials start from (chroma-material-assets.ts). */
const CHROMA_PRESET_PREFIX = '__chroma_preset_';
// Chroma names the clones of a ring prefab after the scene that spawns them
const RING_CLONE_SCENE = 'GameCore';
const CHROMA_HIDDEN_SKY = 'Environment/GradientBackground';
// Their engine draws these only as the parts of a tube light
/** The numbers that the instanced fog draw of a renderer hands over as 0 when nothing sets them. */
const FOG_ZERO_FLOATS = new Set([
  '_TimeOffset',
  '_MaskStrength',
  '_EmissionMaskIntensity',
  '_SecondaryEmissionMaskIntensity',
  '_OcclusionDetailIntensity',
  '_IridescenceColorInfluence',
  '_DisplacementStrength',
  '_EmissionGradientPosition',
  '_SDFNoiseIntensity',
  '_SDFNoiseScale',
  '_EmissionBrightness',
  '_DissolveProgress',
]);
const TUBE_ONLY_SHADERS = ['Custom/TransparentNeonLight', 'Custom/Parametric3SliceSprite'];

/** The rounding of Convert.ToInt32. */
function roundToEven(value: number) {
  const rounded = Math.round(value);
  return Math.abs(value % 1) === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
}

const flipPosition = ([x, y, z]: Vec3): Vec3 => [x, y, -z];
const flipRotation = ([x, y, z, w]: Quat): Quat => [-x, -y, z, w];
const bit = (value: boolean | undefined) => (value === true ? 1 : 0);

function curve(keys: PackCurve | undefined): AnimationCurveData {
  return {
    keys: (keys ?? []).map(([time, value, inSlope, outSlope]) => ({ time, value, inSlope, outSlope })),
  };
}

function add<Name extends keyof Components>(
  objects: EnvironmentObjectData[],
  index: number,
  component: Name,
  value: ComponentOf<Name>,
): ObjectReference {
  const object = objects[index];
  if (object === undefined) throw new Error(`game stage object ${String(index)} is missing`);
  const components = (object.components ??= {});
  const list = (components[component] ?? []) as ComponentOf<Name>[];
  list.push(value);
  Object.assign(components, { [component]: list });
  return { obj: index, component, componentIndex: list.length - 1 };
}

function schemeColor(scheme: PackColorScheme, asset: string | undefined): Quat {
  switch (asset) {
    case 'color0':
      return scheme.color0;
    case 'color1':
      return scheme.color1;
    case 'color0Boost':
      return scheme.supportsBoost ? scheme.color0Boost : scheme.color0;
    case 'color1Boost':
      return scheme.supportsBoost ? scheme.color1Boost : scheme.color1;
    case 'colorW':
      return scheme.colorW;
    case 'colorWBoost':
      return scheme.supportsBoost ? scheme.colorWBoost : scheme.colorW;
    default:
      return [1, 1, 1, 1];
  }
}

const multiplyRotation = ([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat => [
  ax * bw + aw * bx + ay * bz - az * by,
  ay * bw + aw * by + az * bx - ax * bz,
  az * bw + aw * bz + ax * by - ay * bx,
  aw * bw - ax * bx - ay * by - az * bz,
];

function multiplyMatrix(position: Vec3, rotation: Quat, scale: Vec3, point: Vec3): Vec3 {
  const [x, y, z] = [point[0] * scale[0], point[1] * scale[1], point[2] * scale[2]];
  const [qx, qy, qz, qw] = rotation;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    position[0] + x + qw * tx + qy * tz - qz * ty,
    position[1] + y + qw * ty + qz * tx - qx * tz,
    position[2] + z + qw * tz + qx * ty - qy * tx,
  ];
}

class PackConverter {
  private readonly objects: EnvironmentObjectData[] = [];
  /** Per object the extras of the node it came from, null for objects made here. */
  private readonly extras: (PackExtras | null)[] = [];
  /** Per object the index of the node it came from, -1 for objects made here. */
  private readonly nodes: number[] = [];
  private readonly children: number[][] = [];
  private readonly clones = new Set<number>();
  private readonly templates = new Set<number>();
  /** The objects of the chevrons, each with the copy it belongs to. */
  private readonly chevronCopies = new Map<number, number>();
  private readonly materials: Record<string, EnvironmentMaterialData> = {};
  private readonly materialByName = new Map<string, number>();
  private readonly lighting: PackLighting;
  /** Light id to the lights registered with it, in the order Chroma counts them. */
  private readonly lightSlots = new Map<number, LightSlot[]>();
  private readonly ringPositions = new Map<number, number>();
  private readonly chromaIds = new Map<number, Map<number, number>>();
  private readonly lightEffects = new Map<number, BasicLightEffectData[]>();
  private readonly colorGroups = new Map<number, LightColorGroupEffectData>();

  constructor(
    private readonly pack: GamePack,
    private readonly id: string,
    private readonly title: string,
  ) {
    this.lighting = pack.extra.lighting;
    pack.materials.forEach((material, index) => {
      if (!this.materialByName.has(material.name)) this.materialByName.set(material.name, index);
    });
  }

  convert(): EnvironmentData {
    this.addNodes();
    this.addRings();
    this.collectLightSlots();
    this.lightChevron();
    this.addLightEffects();
    const collisionMask = this.objects.reduce((mask, _, index) => mask | this.collisionMask(index), 0);
    for (let index = 0; index < this.extras.length; index++) {
      const extras = this.extras[index];
      if (extras === null || extras === undefined || this.templates.has(index)) continue;
      this.addRenderer(index, extras);
      for (const light of [extras, ...(extras.lights2 ?? [])]) this.addLight(index, light);
      this.addMixedLights(index, extras);
      this.addDirectionalLight(index, extras);
      this.addSwitches(index, extras);
      this.addRendererSwitches(index, extras);
      this.addColorArray(index, extras);
      this.addColliders(index, extras, collisionMask);
      this.addFire(index, extras);
      this.addParticles(index, extras);
      this.addSpectrum(index, extras);
      this.addMotion(index, extras);
    }
    this.orderFogPasses();
    this.addGroupFx();
    this.addBackground();
    this.addChromaIds();
    this.addChromaPresets();
    const { colorScheme: scheme, fog } = this.lighting;
    return {
      version: 1,
      id: this.id,
      title: this.title,
      colorScheme: {
        colorLeft: rgb(scheme.saberA),
        colorRight: rgb(scheme.saberB),
        obstacleColor: rgb(scheme.obstacle),
        envColorLeft: rgb(scheme.color0),
        envColorRight: rgb(scheme.color1),
        envColorWhite: rgb(scheme.colorW),
        envColorLeftBoost: rgb(scheme.color0Boost),
        envColorRightBoost: rgb(scheme.color1Boost),
        envColorWhiteBoost: rgb(scheme.colorWBoost),
        supportsEnvironmentColorBoost: scheme.supportsBoost,
      },
      fogParams: {
        attenuation: fog.attenuation,
        offset: fog.offset,
        startY: fog.heightFogStartY,
        height: fog.heightFogHeight,
        autoExposureLimit: fog.autoExposureLimit,
        legacyAutoExposure: fog.legacyAutoExposure,
      },
      meshes: {
        ...Object.fromEntries(
          this.pack.meshes.map((_, index) => [meshKey(index), { positions: [], indices: [], shared: true }]),
        ),
        [GAME_BOX_MESH]: { positions: [], indices: [], shared: true },
        [GAME_SPRITE_MESH]: { positions: [], indices: [], shared: true },
      },
      materials: this.materials,
      bakedReflectionProbe: this.reflectionProbe(),
      stageLights: this.stageLights(),
      colliderMeshes: this.lighting.colliderMeshes,
      motionPresets: this.motionPresets(),
      spawnRotation: this.spawnRotation(),
      objects: this.objects,
    };
  }

  private push(object: EnvironmentObjectData, extras: PackExtras | null, node = -1) {
    const index = this.objects.push(object) - 1;
    this.extras.push(extras);
    this.nodes.push(node);
    this.children.push([]);
    if (object.parent >= 0) this.children[object.parent]?.push(index);
    return index;
  }

  /** An object without a node, for components that only need a place to live. */
  private pushHelper(name: string) {
    return this.push(
      { name, parent: -1, active: true, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      null,
    );
  }

  private addParticles(index: number, extras: PackExtras) {
    const particles = gameParticleSystem(this.objects[index]?.name ?? '', extras, this.lighting, (name) => {
      const key = this.namedMaterial(name);
      return key !== null && this.materials[key]?.shader === 'Custom/CustomParticles' ? key : null;
    });
    if (particles !== undefined) add(this.objects, index, 'ParticleSystem', particles);
  }

  private addNodes() {
    for (const [index, node] of this.pack.nodes.entries()) {
      const extras = node.extras ?? {};
      this.push(
        {
          name: node.name,
          parent: node.parent ?? -1,
          active:
            (extras.prefabRoot !== true || extras.chevron !== undefined) &&
            extras.gameHud !== true &&
            nodeActive(extras),
          layer: extras.layer,
          position: flipPosition(node.translation),
          rotation: flipRotation(node.rotation),
          scale: [...node.scale],
        },
        extras,
        index,
      );
    }
    // A parent can come after its child
    this.children.forEach((list) => (list.length = 0));
    this.objects.forEach((object, index) => this.children[object.parent]?.push(index));
    this.extras.forEach((extras, index) => {
      if (extras?.chevron !== undefined) return;
      if (extras?.prefabRoot === true || extras?.gameHud === true) this.markTemplate(index);
    });
  }

  private markTemplate(index: number) {
    this.templates.add(index);
    for (const child of this.children[index] ?? []) this.markTemplate(child);
  }

  private subtree(index: number): number[] {
    return [index, ...(this.children[index] ?? []).flatMap((child) => this.subtree(child))];
  }

  private worldPosition(index: number, point: Vec3): Vec3 {
    let result = point;
    for (let current = index; current >= 0;) {
      const object = this.objects[current];
      if (object === undefined) break;
      result = multiplyMatrix(object.position, object.rotation, object.scale, result);
      current = object.parent;
    }
    return result;
  }

  private clone(source: number, parent: number, isRoot: boolean): number {
    const object = this.objects[source];
    if (object === undefined) throw new Error('game stage ring prefab is missing');
    const index = this.push(
      {
        ...object,
        name: isRoot ? `${object.name}(Clone)` : object.name,
        parent,
        active: isRoot || object.active,
        position: [...object.position],
        rotation: [...object.rotation],
        scale: [...object.scale],
      },
      this.extras[source] ?? null,
      this.nodes[source],
    );
    this.clones.add(index);
    for (const child of this.children[source] ?? []) this.clone(child, index, false);
    return index;
  }

  private addRings() {
    const managers = this.extras.flatMap((extras, index) =>
      extras?.ringManager === undefined || this.templates.has(index)
        ? []
        : [{ index, id: extras.ringManager, spawn: extras.ringSpawn, active: this.activeInHierarchy(index) }],
    );
    const effects = managers.length === 0 ? -1 : this.pushHelper('RingEffects');
    for (const { index, id, spawn, active } of managers) {
      const ring = this.lighting.rings.find((candidate) => candidate.id === id);
      const template = this.extras.findIndex(
        (extras, node) => !this.clones.has(node) && [extras?.ringTemplate].flat().includes(id),
      );
      const count = ring?.ringCount ?? spawn?.ringCount ?? 0;
      const step = ring?.ringPositionStep ?? spawn?.ringPositionStep ?? 0;
      const asChildren = ring?.spawnAsChildren ?? spawn?.spawnAsChildren ?? false;
      // The game never starts an inactive manager, but Chroma spawns its rings. They stay at their places.
      if (template < 0 || count === 0 || (!active && asChildren)) continue;
      const origin = asChildren ? ([0, 0, 0] as Vec3) : flipPosition(this.worldPosition(index, [0, 0, 0]));
      const rings = Array.from({ length: count }, (_, position) => {
        const root = this.clone(template, asChildren ? index : -1, true);
        this.ringPositions.set(root, position);
        const z = origin[2] + position * step;
        const object = this.objects[root];
        if (object !== undefined) {
          object.position = [origin[0], origin[1], -z];
          if (!active) object.chromaOnly = true;
        }
        return add(this.objects, root, 'TrackLaneRing', { PositionOffset: [...origin], PositionZ: z, enabled: true });
      });
      if (!active) continue;
      const manager = add(this.objects, index, 'TrackLaneRingsManager', {
        Rings: rings,
        RingPositionStep: step,
        SpawnAsChildren: bit(asChildren),
        RandomId: id,
        enabled: true,
      });
      if (ring?.rotation != null) {
        const rotation = add(this.objects, index, 'TrackLaneRingsRotation', {
          Manager: manager,
          StartupRotationAngle: ring.rotation.startupAngle,
          StartupRotationStep: ring.rotation.startupStep,
          StartupRotationPropagationSpeed: ring.rotation.startupPropagationSpeed,
          StartupRotationFlexySpeed: ring.rotation.startupFlexySpeed,
          RotationStep: ring.rotation.rotation,
          CounterSpin: 0,
          enabled: true,
        });
        add(this.objects, index, 'TrackLaneRingsRotationEffect', {
          ID: ring.rotation.eventType,
          Effect: rotation,
          Rotation: ring.rotation.rotation,
          Step: ring.rotation.step,
          StepType: ring.rotation.stepType,
          PropagationSpeed: ring.rotation.propagationSpeed,
          FlexySpeed: ring.rotation.flexySpeed,
          enabled: true,
        });
      }
      if (ring?.positionStep != null) {
        add(this.objects, index, 'TrackLaneRingsPositionSpawner', {
          RingManager: manager,
          EffectManager: add(this.objects, effects, 'TrackLaneRingsPositionEffect', {
            ID: ring.positionStep.eventType,
            enabled: true,
          }),
          MinPositionStep: ring.positionStep.minPositionStep,
          MaxPositionStep: ring.positionStep.maxPositionStep,
          MoveSpeed: ring.positionStep.moveSpeed,
          enabled: true,
        });
      }
    }
  }

  private activeInHierarchy(index: number) {
    for (let current = index; current >= 0; current = this.objects[current]?.parent ?? -1) {
      if (this.objects[current]?.active === false) return false;
    }
    return true;
  }

  private slotKey(index: number, light: PackLight) {
    return `${this.clones.has(index) ? String(index) : ''}:${String(light.reg ?? index)}`;
  }

  /** The graphics settings turn the object off before its lights register. */
  private isSwitchedOff(index: number): boolean {
    const extras = this.extras[index];
    const activator = extras?.gfxActivator ?? extras?.condActivator;
    if (extras?.inactive !== true && activator?.activateOnFalse === true) return true;
    const parent = this.objects[index]?.parent ?? -1;
    return parent >= 0 && this.isSwitchedOff(parent);
  }

  private collectLightSlots() {
    const slotsOf = (lightId: number) => {
      const slots = this.lightSlots.get(lightId) ?? [];
      this.lightSlots.set(lightId, slots);
      return slots;
    };
    const switchedOff = new Set(
      this.extras.flatMap((extras, index) => (this.isSwitchedOff(index) ? (extras?.lightRegs ?? []) : [])),
    );
    for (const { cls, ids, reg } of this.lighting.registration) {
      if (cls.endsWith('GroupEntry') || switchedOff.has(reg)) continue;
      ids.forEach((lightId, entry) => slotsOf(lightId).push({ key: `:${String(reg)}`, entry, reg }));
    }
    // The rings spawn before the rest of the scene registers
    for (const spawned of [true, false]) {
      this.extras.forEach((extras, index) => {
        if (extras === null || this.templates.has(index) || this.clones.has(index) !== spawned) return;
        if (!spawned && this.isSwitchedOff(index)) return;
        for (const light of [extras, ...(extras.lights2 ?? [])]) {
          if (light.lightId === undefined) continue;
          const slots = slotsOf(light.lightId);
          const key = this.slotKey(index, light);
          const known = slots.find((slot) => slot.key === key);
          if (known === undefined) slots.push({ key, index, reg: spawned ? undefined : light.reg });
          else known.index ??= index;
        }
      });
    }
    for (const [lightId, table] of Object.entries(this.pack.extra.lightIdTable ?? {})) {
      this.chromaIds.set(
        Number(lightId),
        new Map(Object.entries(table).map(([chromaId, slot]) => [slot, Number(chromaId)])),
      );
    }
  }

  /** The chevron gives its tubes the color of a light id and its own alpha. They have no slot of that id. */
  private lightChevron() {
    const root = this.extras.findIndex((extras) => extras?.chevron !== undefined);
    const lightId = this.extras[root]?.chevron?.id;
    if (lightId === undefined) return;
    for (const index of this.subtree(root)) {
      const extras = this.extras[index];
      if (extras?.class !== 'TubeBloomPrePassLight') continue;
      this.extras[index] = {
        ...extras,
        class: 'TubeBloomPrePassLightWithId',
        lightId,
        setColorOnly: true,
        color: [1, 1, 1, 1],
      };
    }
    for (let copy = 0; copy < CHEVRON_COPIES; copy++) {
      const object = copy === 0 ? root : this.clone(root, -1, true);
      const chevron = this.objects[object];
      if (chevron !== undefined) chevron.active = copy === 0;
      for (const part of this.subtree(object)) this.chevronCopies.set(part, copy);
    }
  }

  private spawnRotation(): EnvironmentData['spawnRotation'] {
    const { spawnRotation } = this.lighting;
    if (spawnRotation == null) return undefined;
    const { chevrons, env, beatLines } = spawnRotation;
    return {
      chevrons: {
        ...chevrons,
        fadeInCurve: curve(chevrons.fadeInCurve),
        fadeOutCurve: curve(chevrons.fadeOutCurve),
      },
      ahead: env.aheadTime,
      smooth: env.smooth,
      beatLines: beatLines && {
        height: beatLines.linesYPosition,
        alphaMultiplier: beatLines.alphaMul,
        maxAlpha: beatLines.maxAlpha,
        arriveCurve: curve(beatLines.arriveFadeCurve),
        jumpCurve: curve(beatLines.jumpFadeCurve),
        ...this.beatLineTube(beatLines),
      },
    };
  }

  /** The tube light of a line on the floor. It is not in the scene, so all that it adds leaves the lists again. */
  private beatLineTube({ id, tube }: NonNullable<NonNullable<PackLighting['spawnRotation']>['beatLines']>) {
    const line = this.pushHelper('BeatLine');
    const box = this.pushHelper(tube.boxNode ?? '');
    this.children[line]?.push(box);
    const known = new Set(Object.keys(this.materials));
    this.addTube(line, tube);
    const objects = this.objects.splice(line);
    const materials: EnvironmentData['materials'] = {};
    for (const name of objects.flatMap((object) => object.materials ?? [])) {
      const material = name === null ? undefined : this.materials[name];
      if (name === null || material === undefined) continue;
      materials[name] = material;
      if (!known.has(name)) delete this.materials[name];
    }
    for (const object of objects) object.layer = NEON_LIGHT_LAYER;
    const [root, body] = objects;
    if (body !== undefined) body.parent = 0;
    for (const light of root?.components?.ParametricBloomFogLightController ?? []) {
      if (light.BoxLight !== null) light.BoxLight.obj -= line;
      light.StageLight = { kind: 'tube', ids: [id], slots: [-1] };
    }
    return { objects, materials };
  }

  /** The place of a light among the lights of its id, -1 for none. */
  private lightSlot(lightId: number, key: string, entry?: number) {
    const slots = this.lightSlots.get(lightId) ?? [];
    return slots.findIndex((slot) => slot.key === key && (entry === undefined || slot.entry === entry));
  }

  /** The places of the lights of a component that listens to several light ids. */
  private entrySlots(lights: { lightId: number }[], reg: number | undefined, index = -1) {
    return lights.map(({ lightId }, entry) =>
      reg === undefined || this.clones.has(index) ? -1 : this.lightSlot(lightId, `:${String(reg)}`, entry),
    );
  }

  /** The lights of an id that Chroma events choose from. */
  private slotData(lightId: number, switchReg: number | undefined): StageSlotData[] {
    const lanes: number[] = [];
    return (this.lightSlots.get(lightId) ?? []).map(({ reg, index }) => {
      let lane: number | undefined;
      if (index !== undefined) {
        const ring = this.ringPositions.get(this.cloneRoot(index));
        const depth = -this.worldPosition(index, [0, 0, 0])[2];
        const place = ring === undefined ? roundToEven(depth) : 1000 + ring;
        lane = lanes.indexOf(place);
        if (lane < 0) lane = lanes.push(place) - 1;
      }
      return {
        lane,
        late: switchReg !== undefined && (reg === undefined || reg <= switchReg),
      };
    });
  }

  private chromaLightId(index: number, light: PackLight, lightId: number) {
    const slot = this.lightSlot(lightId, this.slotKey(index, light));
    return this.chromaIds.get(lightId)?.get(slot) ?? UNLISTED_LIGHT_ID + slot;
  }

  private addLightEffects() {
    const switches = this.pushHelper('LightSwitches');
    for (const source of this.lighting.switches) {
      const color = source.colors?.lightColor0?.source;
      const effect: BasicLightEffectData = {
        ID: source.eventType,
        OffIntensity: source.offColorIntensity ?? 0,
        LightOnStart: bit(source.lightOnStart),
        // Light events of colour 0 take the right environment colour in most stages
        InvertColorScheme: bit(color !== undefined && this.lighting.environmentColorAssets?.[color] === 'color0'),
        LightIdRemapEntries: [],
        lightEntries: [],
        enabled: true,
      };
      add(this.objects, switches, 'BasicLightEffect', effect);
      const effects = this.lightEffects.get(source.lightsId);
      if (effects === undefined) this.lightEffects.set(source.lightsId, [effect]);
      else effects.push(effect);
    }
    if (this.lighting.groups.length === 0) return;
    const groups = this.pushHelper('LightGroups');
    const effectEntries = this.lighting.groups.map(({ groupId, count, startLightId, whiteColorOrAlpha }) => {
      const effect: LightColorGroupEffectData = { ID: groupId, Count: count, lightEntries: [], enabled: true };
      const switched = Array.from({ length: count }, (_, id) => id).filter((id) =>
        this.lightEffects.has(startLightId + id),
      );
      if (switched.length > 0) effect.SwitchedIDs = switched;
      if (whiteColorOrAlpha) effect.Color = rgb(whiteColorOrAlpha);
      this.colorGroups.set(groupId, effect);
      return { Group: groupId, Effect: add(this.objects, groups, 'LightColorGroupEffect', effect) };
    });
    add(this.objects, groups, 'LightColorGroupEffectManager', { effectEntries, enabled: true });
  }

  private groupLight(lightId: number) {
    const group = this.lighting.groups.find(
      ({ startLightId, count }) => lightId >= startLightId && lightId < startLightId + count,
    );
    return group === undefined ? undefined : { Group: group.groupId, ID: lightId - group.startLightId };
  }

  /** The id a light answers to: its element in a light group, else the light id Chroma events use. */
  private controllerId(index: number, light: PackLight) {
    if (light.lightId === undefined) return 0;
    return this.groupLight(light.lightId)?.ID ?? this.chromaLightId(index, light, light.lightId);
  }

  private connect(lightId: number | undefined, reference: ObjectReference) {
    if (lightId === undefined) return false;
    const effects = this.lightEffects.get(lightId) ?? [];
    for (const effect of effects) effect.lightEntries.push(reference);
    const group = this.groupLight(lightId);
    if (group !== undefined) this.colorGroups.get(group.Group)?.lightEntries.push(reference);
    return effects.length > 0 || group !== undefined;
  }

  private stageLights(): StageLightsData {
    const { startupLights, switches, groups } = this.lighting;
    const colors = (source: (typeof switches)[number], kind: 'lightColor' | 'highlightColor') =>
      (['0', '1', '0Boost', '1Boost'] as const).map((slot) => this.stageColor(source.colors?.[`${kind}${slot}`]));
    return {
      startup: startupLights.map(({ lightsId, color, alpha }) => ({
        id: lightsId,
        color: this.stageColor(color),
        alpha,
      })),
      switches: switches.map((source) => ({
        id: source.lightsId,
        eventType: source.eventType,
        offAlpha: source.offColorIntensity ?? 0,
        lightOnStart: source.lightOnStart === true,
        normal: colors(source, 'lightColor'),
        highlight: colors(source, 'highlightColor'),
        slots: this.slotData(source.lightsId, source.reg),
        chromaIds: Object.entries(this.pack.extra.lightIdTable?.[source.lightsId] ?? {}).map(([id, slot]) => [
          Number(id),
          slot,
        ]),
      })),
      groups: groups.map(({ groupId, startLightId, count, whiteColorOrAlpha, ignoreEffectManager }) => ({
        group: groupId,
        start: startLightId,
        count,
        white: whiteColorOrAlpha ?? undefined,
        driven: ignoreEffectManager !== true,
      })),
    };
  }

  private stageColor(color: PackSwitchColor | undefined): StageColorData {
    return {
      slot: color === undefined ? undefined : this.lighting.environmentColorAssets?.[color.source],
      color: color?.sourceColor ?? [1, 1, 1, 1],
      multiplier: color?.multiplier ?? [1, 1, 1, 1],
    };
  }

  private stageMix(
    source: { mixType?: number; intensity?: number; maxIntensity?: number; multiplyColorByAlpha?: boolean },
    lights: { intensity: number; lightId: number }[],
  ): StageMixData {
    return {
      lights: lights.map(({ intensity, lightId }) => ({ id: lightId, intensity })),
      mixType: source.mixType ?? 0,
      intensity: source.intensity ?? 1,
      maxIntensity: source.maxIntensity ?? 1,
      multiplyColorByAlpha: source.multiplyColorByAlpha ?? true,
    };
  }

  /** The color that the material of an object has by itself. */
  private authoredColor(index: number, property: string): Quat {
    const primitive = this.pack.meshes[this.renderedMesh(index) ?? -1]?.primitives[0];
    const entry = this.pack.materials[primitive?.material ?? -1]?.entry;
    const value: unknown = entry?.params?.[property] ?? (property === '_Color' ? entry?.color : undefined);
    if (!Array.isArray(value) || value.length < 3) return [1, 1, 1, 1];
    const channel = (at: number) => (typeof value[at] === 'number' ? value[at] : 1);
    return [channel(0), channel(1), channel(2), channel(3)];
  }

  private stageLight(index: number, light: PackLight): StageLightData | undefined {
    const data = this.stageLightRule(index, light);
    if (data !== undefined) data.chromaId = this.controllerId(index, light);
    return data;
  }

  private stageLightRule(index: number, light: PackLight): StageLightData | undefined {
    if (light.lightId === undefined) return undefined;
    const ids = [light.lightId];
    const slots = [this.lightSlot(light.lightId, this.slotKey(index, light))];
    const setColorOnly = light.setColorOnly === true;
    const multiplyColorByAlpha = Number(light.multiplyColorByAlpha ?? 0);
    switch (light.class) {
      case 'InstancedMaterialLightWithId':
      case 'ParticleSystemLightWithId':
        // Particles keep the full alpha of their start color
        if (setColorOnly && light.class === 'ParticleSystemLightWithId') return { kind: 'tube', ids, slots, alpha: 1 };
        return {
          kind: 'instanced',
          ids,
          slots,
          intensity: light.intensity ?? 1,
          minAlpha: light.minAlpha ?? 0,
          saturate: light.saturateIntensity === true,
          multiplyColorByAlpha,
          hdr: light.hdr === true,
          setColorOnly,
          inverseAlpha: light.inverseAlpha === true,
          multiplyColorWithAlpha: light.multiplyColorWithAlpha === true,
          hides: light.disableOnZeroAlpha === true,
        };
      case 'SpriteLightWithId':
      case 'SpriteArrayLightWithId':
        return {
          kind: 'sprite',
          ids,
          slots,
          multiplyColorByAlpha,
          alpha: setColorOnly ? this.authoredColor(index, '_Color')[3] : undefined,
          minAlpha: light.minAlpha ?? 0,
          intensity: light.intensity ?? 1,
          range:
            light.hideIfAlphaOutOfRange === true
              ? [light.hideAlphaRangeMin ?? 0, light.hideAlphaRangeMax ?? 1]
              : undefined,
        };
      case 'RectangleFakeGlowLightWithId':
        return { kind: 'glow', ids, slots, alphaMultiplier: light.alphaMul ?? 1, minAlpha: light.minAlpha ?? 0 };
      case 'TubeBloomPrePassLightWithId': {
        const tubes = this.sharedTubes(index, light);
        return {
          kind: 'tube',
          // Lights that share one tube are one beam: the last change of any id colors it
          ids: tubes.map(({ lightId }) => lightId ?? -1),
          slots: tubes.map((tube) => this.lightSlot(tube.lightId ?? -1, this.slotKey(index, tube))),
          alpha: setColorOnly ? (light.color?.[3] ?? 1) : undefined,
          chevron: this.chevronCopies.get(index),
        };
      }
      default:
        return {
          kind: 'material',
          ids,
          slots,
          alphaIntensity: light.alphaIntensity ?? 1,
          setAlphaOnly: light.setAlphaOnly === true,
          setColorOnly,
          alphaIntoColor: light.alphaIntoColor === true,
          multiplyColorWithAlpha: light.multiplyColorWithAlpha === true,
          colorMultiplier: light.multiplyColor === true ? (light.colorMultiplier ?? 1) : 1,
          authored: this.authoredColor(index, light.colorProperty ?? '_Color'),
        };
    }
  }

  /** The lights of an object that color the same tube as `light`, with itself. */
  private sharedTubes(index: number, { tubeRef }: PackLight): PackLight[] {
    const extras = this.extras[index];
    return [extras, ...(extras?.lights2 ?? [])].filter(
      (light): light is PackLight =>
        light?.class === 'TubeBloomPrePassLightWithId' && light.lightId !== undefined && light.tubeRef === tubeRef,
    );
  }

  /** Registers a pack material and gives its key, or null when it is not drawn. */
  private material(index: number | null | undefined, tubeBox = false) {
    if (index === null || index === undefined) return null;
    const source = this.pack.materials[index];
    if (source?.entry == null || source.entry.shader === undefined) return null;
    const key = `${String(index)}:${source.name}${tubeBox ? ':box' : ''}`;
    this.materials[key] ??= gameMaterial(
      key,
      source.double_sided === true ? doubleSided(source.entry) : source.entry,
      Object.fromEntries(
        Object.entries({
          ...source.textures,
          ...(source.main_texture == null ? {} : { _MainTex: source.main_texture }),
        }).flatMap(([slot, texture]) => (texture === null ? [] : [[slot, texture]])),
      ),
      tubeBox,
    );
    return key;
  }

  private namedMaterial(name: string | null | undefined, tubeBox = false) {
    return name == null ? null : this.material(this.materialByName.get(name), tubeBox);
  }

  /** The baked glow of a tube: its texture, caps and white boost come from the light, not from the material. */
  private glowMaterial(light: PackLight) {
    const { glowTex, capUVSize = 0.25, whiteBoostMultiplier = 1 } = light;
    const base = this.namedMaterial(light.spriteMaterial);
    const source = base === null ? undefined : this.materials[base];
    if (base === null || source?.game === undefined) return null;
    const { entry, textures } = source.game;
    const texture = this.pack.textures.findIndex(({ file }) => file === glowTex);
    const key = `${base}:${String(texture)}:${String(capUVSize)}:${String(whiteBoostMultiplier)}`;
    this.materials[key] ??= gameMaterial(
      key,
      {
        ...entry,
        params: { ...entry.params, _CapUVSize: capUVSize, _WhiteBoostMultiplier: whiteBoostMultiplier },
      },
      texture < 0 ? textures : { ...textures, _MainTex: texture },
      false,
    );
    return key;
  }

  private addRenderer(index: number, extras: PackExtras) {
    const object = this.objects[index];
    const mesh = this.renderedMesh(index);
    // The part of a tube light has its mesh already
    if (object === undefined || mesh === undefined || object.mesh !== undefined) return;
    const primitives = this.pack.meshes[mesh]?.primitives ?? [];
    object.mesh = meshKey(mesh);
    // The planar reflection is always on in this look, so mirrors use their reflecting material
    const mirror = extras.mirror === undefined ? null : this.namedMaterial(extras.mirror.mat ?? extras.mirror.noMat);
    object.materials = primitives.map((primitive) => {
      const key = mirror ?? this.material(primitive.material);
      const shader = key === null ? '' : (this.materials[key]?.shader ?? '');
      return TUBE_ONLY_SHADERS.includes(shader) ? null : key;
    });
    if (extras.mirror !== undefined) add(this.objects, index, 'PlanarReflection', {});
    if (extras.bgNonLight !== undefined && extras.bgNonLight.exec !== 0) {
      object.fogPass = {
        execution: extras.bgNonLight.exec === 1 ? 'beforeBlur' : 'afterBlur',
        material: this.namedMaterial(extras.bgNonLight.mat) ?? undefined,
        keep: extras.bgNonLight.keep,
        properties: extras.bgNonLight.inst?.props.map(([, name]) => name),
        zeros: extras.bgNonLight.inst?.props
          .map(([, name]) => name)
          .filter((name) => FOG_ZERO_FLOATS.has(name) && !extras.fx?.some(({ property }) => property === name)),
        order: 0,
      };
    }
    this.addTargetPoint(index, extras.targetPoint);
    const values: Record<string, number | number[]> = { ...extras.matProps };
    if (extras.lightmapST !== undefined) values._LightmapST = extras.lightmapST;
    if (extras.class === 'SpriteLightWithId' || extras.class === 'SpriteArrayLightWithId') values._SpriteColor = 1;
    if (Object.keys(values).length > 0) {
      add(this.objects, index, 'MaterialPropertyBlockFloatSetter', {
        Controller: this.propertyBlock(index, [index]),
        Values: values,
        enabled: true,
      });
    }
  }

  /** The game registers them from the last component to the first. */
  private orderFogPasses() {
    this.objects
      .flatMap((object, index) => {
        const { reg = -1, regIdx = 0 } = this.extras[index]?.bgNonLight ?? {};
        return object.fogPass === undefined ? [] : [{ pass: object.fogPass, reg, regIdx }];
      })
      .sort((a, b) => b.reg - a.reg || a.regIdx - b.regIdx)
      .forEach(({ pass }, order) => {
        pass.order = order;
      });
  }

  private addTargetPoint(index: number, target: PackExtras['targetPoint']) {
    if (target === undefined || this.clones.has(index)) return;
    const id = typeof target === 'number' ? target : target.id;
    const source = this.extras.findIndex(
      (extras, object) => extras?.tpSource === id && !this.clones.has(object) && !this.templates.has(object),
    );
    if (source < 0) return;
    add(this.objects, index, 'MaterialPropertyBlockPositionAnimator', {
      Controller: this.propertyBlock(index, [index]),
      Property: '_TargetPoint',
      TargetTransform: { obj: source },
      enabled: true,
    });
  }

  private renderedMesh(index: number) {
    return this.pack.nodes[this.nodes[index] ?? -1]?.mesh ?? undefined;
  }

  private rendererObjects(index: number) {
    return this.subtree(index).filter((object) => this.renderedMesh(object) !== undefined);
  }

  private propertyBlock(index: number, renderers: number[]) {
    return add(this.objects, index, 'MaterialPropertyBlockController', {
      Renderers: renderers.map((obj) => ({ obj })),
      enabled: true,
    });
  }

  private addLight(index: number, light: PackLight) {
    if (light.tube !== undefined) this.addTube(index, light);
    if (light.lightId === undefined) return;
    switch (light.class) {
      case 'InstancedMaterialLightWithId':
        this.addInstancedLight(index, light, light.lightId);
        break;
      case 'ParticleSystemLightWithId':
        this.addInstancedLight(index, { ...light, colorProperty: '_StartColor' }, light.lightId);
        break;
      case 'SpriteLightWithId':
      case 'SpriteArrayLightWithId':
        if (this.renderedMesh(index) === undefined) return;
        this.connect(
          light.lightId,
          add(this.objects, index, 'SpriteLightController', {
            ID: this.controllerId(index, light),
            Renderer: { obj: index },
            StageLight: this.stageLight(index, light),
            HideIfAlphaOutOfRange: bit(light.hideIfAlphaOutOfRange),
            HideAlphaRangeMin: light.hideAlphaRangeMin ?? 0,
            HideAlphaRangeMax: light.hideAlphaRangeMax ?? 1,
            Intensity: light.intensity ?? 1,
            MinAlpha: light.minAlpha ?? 0,
            MultiplyColorByAlpha: light.multiplyColorByAlpha ?? 0,
            SetColorOnly: bit(light.setColorOnly),
            SetAlphaOnly: bit(light.setAlphaOnly),
            enabled: true,
          }),
        );
        break;
      case 'RectangleFakeGlowLightWithId': {
        const { fakeGlow } = this.extras[index] ?? {};
        if (fakeGlow === undefined) return;
        this.connect(
          light.lightId,
          add(this.objects, index, 'RectangleFakeGlowLightController', {
            ID: this.controllerId(index, light),
            MpbController: this.propertyBlock(index, [index]),
            StageLight: this.stageLight(index, light),
            MinAlpha: light.minAlpha ?? 0,
            AlphaMultiplier: light.alphaMul ?? 1,
            Size: fakeGlow._size,
            EdgeSize: fakeGlow._edgeSize,
            enabled: true,
          }),
        );
        break;
      }
      case 'MaterialLightWithId':
        for (const renderer of this.rendererObjects(index)) {
          this.connect(
            light.lightId,
            add(this.objects, index, 'MaterialLightController', {
              ID: this.controllerId(index, light),
              Renderer: { obj: renderer },
              StageLight: this.stageLight(index, light),
              SetAlphaOnly: bit(light.setAlphaOnly),
              AlphaIntensity: light.alphaIntensity ?? 1,
              AlphaIntoColor: bit(light.alphaIntoColor),
              SetColorOnly: bit(light.setColorOnly),
              MultiplyColorWithAlpha: bit(light.multiplyColorWithAlpha),
              MultiplyColor: bit(light.multiplyColor),
              ColorMultiplier: light.colorMultiplier ?? 1,
              Alpha: light.color?.[3] ?? 1,
              Property: light.colorProperty ?? '_Color',
              enabled: true,
            }),
          );
        }
        break;
      default:
    }
  }

  private addInstancedLight(index: number, light: PackLight, lightId: number) {
    const renderers = this.extras[index]?.psys === undefined ? this.rendererObjects(index) : [index];
    if (renderers.length === 0) return;
    const setter = add(this.objects, index, 'MaterialPropertyBlockColorSetter', {
      Controller: this.propertyBlock(index, renderers),
      Property: light.colorProperty ?? '_Color',
      MultiplyWithAlpha: bit(light.multiplyColorWithAlpha),
      AlphaProperty: light.alphaProperty ?? undefined,
      enabled: true,
    });
    this.connect(
      lightId,
      add(this.objects, index, 'InstancedMaterialLightController', {
        ID: this.controllerId(index, light),
        MpbColorSetter: setter,
        StageLight: this.stageLight(index, light),
        Intensity: light.intensity ?? 1,
        HDR: bit(light.hdr),
        MinAlpha: light.minAlpha ?? 0,
        SetColorOnly: bit(light.setColorOnly),
        MultiplyColorByAlpha: light.multiplyColorByAlpha ?? 0,
        SaturateIntensity: bit(light.saturateIntensity),
        InverseAlpha: bit(light.inverseAlpha),
        HideOnZeroAlpha: bit(light.disableOnZeroAlpha),
        enabled: true,
      }),
    );
  }

  private childNamed(index: number, name: string | null | undefined) {
    if (name == null) return undefined;
    let found: number | undefined = index;
    for (const part of name.split('/')) {
      const parent: number = found;
      found = this.subtree(parent).find((child) => child !== parent && this.objects[child]?.name === part);
      if (found === undefined) return undefined;
    }
    return found;
  }

  private addTube(index: number, light: PackLight) {
    const { tube, box, sprite } = light;
    if (tube === undefined || tube.m_Enabled === 0) return;
    const [first, ...sharing] = this.sharedTubes(index, light);
    if (sharing.includes(light)) return;
    let boxReference: ObjectReference | null = null;
    let spriteReference: ObjectReference | null = null;
    const boxObject = box == null || box.m_Enabled === 0 ? undefined : this.childNamed(index, light.boxNode);
    if (box != null && boxObject !== undefined) {
      const material = this.namedMaterial(light.boxMaterial, true);
      const own = this.renderedMesh(boxObject);
      // Glass lights have a mesh of their own
      if (own === undefined) this.setGenerated(boxObject, GAME_BOX_MESH, material);
      else this.setGenerated(boxObject, meshKey(own), material, this.pack.meshes[own]?.primitives.length);
      boxReference = add(this.objects, boxObject, 'ParametricBoxLight', {
        Width: box.width,
        Height: box.height,
        Length: box.length,
        Center: box.heightCenter,
        AlphaStart: box.alphaStart,
        AlphaEnd: box.alphaEnd,
        WidthStart: box.widthStart,
        WidthEnd: box.widthEnd,
        UpdateTransform: 1,
        enabled: true,
      });
    }
    // With the bloom on, the game draws the baked glow only where it is forced
    const baked = light.forceBakedGlow === true || tube._forceUseBakedGlow !== 0;
    // The tube also draws the glow of a sprite that is off by itself
    const spriteObject = !baked || sprite == null ? undefined : (this.childNamed(index, light.glowNode) ?? index);
    if (sprite != null && spriteObject !== undefined) {
      this.setGenerated(spriteObject, GAME_SPRITE_MESH, this.glowMaterial(light));
      spriteReference = add(this.objects, spriteObject, 'ParametricSpriteLight', {
        WidthMultiplier: sprite._widthMultiplier,
        Width: sprite.width,
        Length: sprite.length,
        Center: sprite.center,
        AlphaStart: sprite.alphaStart,
        AlphaEnd: sprite.alphaEnd,
        WidthStart: sprite.widthStart,
        WidthEnd: sprite.widthEnd,
        enabled: true,
      });
    }
    const controller: ComponentOf<'ParametricBloomFogLightController'> = {
      ID: this.controllerId(index, light),
      Length: tube._length,
      Center: tube._center,
      BloomFogIntensityMultiplier: tube._bloomFogIntensityMultiplier,
      LightWidthMultiplier: tube._lightWidthMultiplier,
      StartWidth: tube._startWidth,
      EndWidth: tube._endWidth,
      StartAlpha: tube._startAlpha,
      EndAlpha: tube._endAlpha,
      BoostToWhite: tube._boostToWhite,
      ColorAlphaMultiplier: tube._colorAlphaMultiplier,
      FakeBloomIntensityMultiplier: tube._fakeBloomIntensityMultiplier,
      Width: tube._width,
      OverrideChildrenLength: tube._overrideChildrenLength,
      AddWidthToLength: tube._addWidthToLength,
      BakedGlowWidthScale: tube._bakedGlowWidthScale,
      ThickenWithDistance: tube._thickenWithDistance,
      ThickenCurve: curve(light.thickenCurve),
      MinDistance: tube._minDistance,
      MaxDistance: tube._maxDistance,
      MinWidthMultiplier: tube._minWidthMultiplier,
      MaxWidthMultiplier: tube._maxWidthMultiplier,
      DisableRenderersOnZeroAlpha: tube._disableRenderersOnZeroAlpha,
      MultiplyLengthByAlpha: tube._multiplyLengthByAlpha,
      AlphaToLengthCurve: curve(light.alphaToLengthCurve),
      AlphaToLengthBloomFogCurve: curve(light.alphaToLengthBloomFogCurve),
      LimitAlpha: tube._limitAlpha,
      MinAlpha: tube._limitAlpha === 0 ? 0 : tube._minAlpha,
      MaxAlpha: tube._maxAlpha,
      OverrideChildrenAlpha: tube._overrideChildrenAlpha,
      OverrideChildrenWidth: tube._overrideChildrenWidth,
      BoxLight: boxReference,
      SpriteLight: spriteReference,
      BlendMode: light.lightType === 'max' ? 'max' : 'add',
      StageLight: first === light ? this.stageLight(index, light) : undefined,
      enabled: true,
    };
    const reference = add(this.objects, index, 'ParametricBloomFogLightController', controller);
    if (!this.connect(light.lightId, reference)) controller.StaticColor = this.staticColor(light);
    for (const { lightId } of sharing) this.connect(lightId, reference);
  }

  /** What a light no event reaches keeps showing. */
  private staticColor(light: PackLight): Quat {
    const startup = this.lighting.startupLights.find(({ lightsId }) => lightsId === light.lightId);
    if (startup === undefined) return light.color ?? [1, 1, 1, 1];
    const [r, g, b, a] = schemeColor(
      this.lighting.colorScheme,
      this.lighting.environmentColorAssets?.[startup.color.source],
    );
    return [r, g, b, startup.alpha ?? a];
  }

  private setGenerated(index: number, mesh: string, material: string | null, parts = 1) {
    const object = this.objects[index];
    if (object === undefined || material === null) return;
    object.mesh = mesh;
    object.materials = Array.from({ length: parts }, () => material);
  }

  private lightInputs(index: number, lights: { intensity: number; lightId: number }[]) {
    return lights.map(({ intensity, lightId }) => {
      const reference = add(this.objects, index, 'LightIntensityController', {
        ID: UNLISTED_LIGHT_ID,
        Intensity: intensity,
        GroupLight: this.groupLight(lightId),
        enabled: true,
      });
      for (const effect of this.lightEffects.get(lightId) ?? []) effect.lightEntries.push(reference);
      return reference;
    });
  }

  private addMixedLights(index: number, extras: PackExtras) {
    for (const mixed of extras.mixedLights ?? []) {
      const inputs = this.lightInputs(index, mixed.lightIds);
      const single = mixed.class === 'materialLightWithIds';
      const stageLight: StageLightData = {
        kind: 'mixed',
        ids: mixed.lightIds.map(({ lightId }) => lightId),
        slots: this.entrySlots(mixed.lightIds, mixed.reg, index),
        mix: this.stageMix(mixed, mixed.lightIds),
        lightMultiplier: mixed.lightMultiplier ?? 1,
        alphaIntoColor: single && mixed.alphaIntoColor === true && mixed.setAlphaOnly !== true,
        inverseAlpha: !single && mixed.inverseAlpha === true,
        multiplyWithAlpha: !single && mixed.multiplyWithAlpha === true,
        hides: mixed.disableOnZeroAlpha === true,
      };
      for (const renderer of this.rendererObjects(index)) {
        add(this.objects, index, 'MaterialLightsController', {
          LightIntensityData: inputs,
          Intensity: mixed.intensity,
          LightMultiplier: mixed.lightMultiplier,
          StageLight: stageLight,
          MaxIntensity: mixed.maxIntensity,
          MultiplyColorByAlpha: bit(mixed.multiplyColorByAlpha),
          MixType: mixed.mixType,
          MeshRenderer: { obj: renderer },
          SetAlphaOnly: bit(mixed.setAlphaOnly),
          AlphaIntoColor: bit(mixed.alphaIntoColor),
          SetColorOnly: bit(mixed.setColorOnly),
          ColorProperty: mixed.property ?? mixed.colorProperty ?? '_Color',
          enabled: true,
        });
      }
    }
  }

  private addDirectionalLight(index: number, extras: PackExtras) {
    const light = this.lighting.directionalLights.find((candidate) => candidate.index === extras.dirLight);
    const gates = this.gates(index);
    if (extras.dirLight === undefined || light === undefined || !light.enabled || gates === null) return;
    const reference = add(this.objects, index, 'DirectionalLight', {
      Color: [light.color[0] ?? 0, light.color[1] ?? 0, light.color[2] ?? 0, 1],
      Intensity: light.intensity,
      Radius: light.radius,
      Gates: gates,
      Order: this.lighting.directionalLights.indexOf(light),
      enabled: true,
    });
    const { driven } = light;
    if (driven == null) return;
    add(this.objects, index, 'DirectionalLightsController', {
      LightIntensityData: this.lightInputs(index, driven.lightIds),
      Intensity: driven.intensity,
      MaxIntensity: driven.maxIntensity,
      MultiplyColorByAlpha: bit(driven.multiplyColorByAlpha),
      MixType: driven.mixType,
      Light: reference,
      SetIntensityOnly: bit(driven.setIntensityOnly),
      StageLight:
        driven.lightIds.length === 0
          ? undefined
          : {
              kind: 'mixed',
              ids: driven.lightIds.map(({ lightId }) => lightId),
              slots: this.entrySlots(
                driven.lightIds,
                extras.lightRegs?.find((reg) => this.registers(reg, driven.lightIds)),
              ),
              mix: this.stageMix(driven, driven.lightIds),
              lightMultiplier: 1,
              alphaIntoColor: false,
              inverseAlpha: false,
              multiplyWithAlpha: false,
              hides: false,
              fixedColor: driven.setIntensityOnly
                ? [driven.defaultColor[0] ?? 0, driven.defaultColor[1] ?? 0, driven.defaultColor[2] ?? 0]
                : undefined,
            },
      DefaultColor: [driven.defaultColor[0] ?? 0, driven.defaultColor[1] ?? 0, driven.defaultColor[2] ?? 0, 1],
      enabled: true,
    });
  }

  /** What switches an object, null for one that is always off. */
  private gates(index: number): StageGateData[] | null {
    const gates: StageGateData[] = [];
    for (let current = index; current >= 0; current = this.objects[current]?.parent ?? -1) {
      const { intSwitch = [], boostSwitch } = this.extras[current] ?? {};
      const [first] = intSwitch;
      if (first !== undefined) {
        gates.push({
          EventType: first.eventType,
          Values: intSwitch.map(({ value }) => value),
          DefaultValue: first.defaultValue,
          IgnoreOnFail: first.ignoreOnFail === true,
        });
      }
      if (boostSwitch !== undefined) gates.push({ ActivateOnBoost: boostSwitch.activateOnBoost });
      if (first === undefined && boostSwitch === undefined && this.objects[current]?.active === false) return null;
    }
    return gates;
  }

  private addSwitches(index: number, extras: PackExtras) {
    const object = this.objects[index];
    if (object === undefined) return;
    for (const { eventType, defaultValue, value, ignoreOnFail } of extras.intSwitch ?? []) {
      object.active = true;
      add(this.objects, index, 'GameObjectIntSwitch', {
        Effect: add(this.objects, index, 'GenericCallbackEventEffect', { ID: eventType, enabled: true }),
        GameObjectsValueContainers: [{ Value: value, GameObjects: [{ obj: index }] }],
        DefaultValue: defaultValue,
        IgnoreOnFail: ignoreOnFail === true,
        enabled: true,
      });
    }
    if (extras.boostSwitch === undefined) return;
    object.active = true;
    const { activateOnBoost } = extras.boostSwitch;
    add(this.objects, index, 'GameObjectSwitch', {
      Effect: add(this.objects, index, 'ColorBoostEffect', { ID: 5, enabled: true }),
      NormalGameObjects: activateOnBoost ? [] : [{ obj: index }],
      BoostGameObjects: activateOnBoost ? [{ obj: index }] : [],
      enabled: true,
    });
  }

  private addRendererSwitches(index: number, { rendererSwitch = [], texSwitch = [] }: PackExtras) {
    const [first] = rendererSwitch;
    if (first !== undefined && this.renderedMesh(index) !== undefined) {
      add(this.objects, index, 'RendererSwitch', {
        EventType: first.eventType,
        ActivateOn: first.activateOn,
        InitialOn: first.initialOn,
      });
    }
    for (const { eventType, defaultIndex, property, values } of texSwitch) {
      add(this.objects, index, 'TextureSwitch', {
        MpbController: this.propertyBlock(index, this.rendererObjects(index)),
        EventType: eventType,
        DefaultValue: defaultIndex,
        Property: property,
        Textures: values.map(({ tex, value }) => ({
          Value: value,
          Texture: this.pack.textures.findIndex(({ file }) => file === tex),
        })),
      });
    }
  }

  private addColorArray(index: number, { colorArray }: PackExtras) {
    if (colorArray === undefined) return;
    const [renderer] = this.rendererObjects(index);
    if (renderer === undefined) return;
    add(this.objects, index, 'ColorArrayLights', {
      MpbController: this.propertyBlock(index, [renderer]),
      Count: colorArray.count,
      Offset: colorArray.offset ?? 0,
      Lights: colorArray.entries.map(({ index: Slot, lightId }) => ({
        Slot,
        ID: lightId,
        LightSlot: this.colorArraySlot(index, lightId),
      })),
    });
  }

  /** A registration that listens to just these lights. */
  private registers(reg: number, lights: { lightId: number }[]) {
    const ids = this.lighting.registration.find((entry) => entry.reg === reg && !entry.cls.endsWith('GroupEntry'))?.ids;
    return ids?.length === lights.length && lights.every(({ lightId }, place) => ids[place] === lightId);
  }

  /** The array sits below the component that registers its lights. */
  private colorArraySlot(index: number, lightId: number) {
    for (let current = index; current >= 0; current = this.objects[current]?.parent ?? -1) {
      const reg = this.extras[current]?.lightRegs?.find((candidate) =>
        this.lighting.registration.some(
          (entry) => entry.reg === candidate && entry.cls === 'ColorArrayLightWithIds' && entry.ids.includes(lightId),
        ),
      );
      if (reg !== undefined) return this.lightSlot(lightId, `:${String(reg)}`);
    }
    return -1;
  }

  private collisionMask(index: number) {
    const extras = this.extras[index];
    const segments: { mask?: number }[] = [...(extras?.tubeCollision ?? []), ...(extras?.tubeReflection ?? [])];
    // Without a mask a light hits every layer
    return segments.reduce((mask, segment) => mask | (segment.mask ?? -1), 0);
  }

  private addColliders(index: number, extras: PackExtras, mask: number) {
    if (mask === 0) return;
    for (const collider of extras.collider ?? []) {
      const { layer = 0 } = collider;
      if ((mask & (1 << layer)) === 0) continue;
      add(this.objects, index, 'StageCollider', {
        Shape: collider.type,
        Layer: layer,
        // Colliders come with z negated already
        Center: collider.center ?? [0, 0, 0],
        Size: collider.size ?? [1, 1, 1],
        Radius: collider.radius ?? 0.5,
        Height: collider.height ?? 1,
        Direction: Math.min(collider.direction ?? 1, 2),
        Mesh: collider.mesh,
        Gate: extras.colliderFx?.value,
      });
    }
    // The links of a ring clone stay inside of it
    const root = this.cloneRoot(index);
    const find = (key: keyof PackExtras, id: number | undefined) =>
      id === undefined
        ? -1
        : this.extras.findIndex(
            (candidate, object) =>
              candidate?.[key] === id && !this.templates.has(object) && this.cloneRoot(object) === root,
          );
    const link = (key: keyof PackExtras, id: number | undefined): ObjectReference | undefined => {
      const obj = find(key, id);
      return obj < 0 ? undefined : { obj };
    };
    const lightFor = (segment: PackCollisionSegment): TubeCollisionLightData | undefined => {
      const tube = link('collisionTube', segment.tube);
      if (tube === undefined) return undefined;
      const node = link('collisionHitPoint', segment.hitPoint);
      const Light: ObjectReference = { ...tube, component: 'ParametricBloomFogLightController', componentIndex: 0 };
      if (segment.showHitPoint !== true || node === undefined) return { Light };
      return {
        Light,
        HitPoint: {
          Object: node,
          Transform: link('collisionHitPointT', segment.hitPointT) ?? node,
          Light: link('collisionHitLight', segment.hitLight),
          Curve: curve(
            segment.curve ?? [
              [0, 1, 0, 0],
              [1, 0, 0, 0],
            ],
          ),
        },
      };
    };
    for (const segment of extras.tubeCollision ?? []) {
      const light = lightFor(segment);
      if (light === undefined) continue;
      add(this.objects, index, 'TubeCollision', {
        LayerMask: segment.mask ?? -1,
        ScaleTransform: link('collisionScaleT', segment.scaleT),
        Lights: [light],
      });
    }
    for (const { mask: LayerMask = -1, segs } of extras.tubeReflection ?? []) {
      const Lights: TubeCollisionLightData[] = [];
      for (const segment of segs) {
        const light = lightFor(segment);
        if (light === undefined) break;
        Lights.push(light);
      }
      if (Lights.length >= 2) add(this.objects, index, 'TubeCollision', { LayerMask, Lights });
    }
  }

  private cloneRoot(index: number) {
    let root = -1;
    for (let current = index; this.clones.has(current); current = this.objects[current]?.parent ?? -1) root = current;
    return root;
  }

  private addSpectrum(index: number, { spec, specRow = [], specFlat }: PackExtras) {
    if (spec !== undefined) {
      add(this.objects, index, 'SpectrumTransform', {
        Band: spec.band,
        Axis: spec.axis === 0 ? 'x' : spec.axis === 2 ? 'z' : 'y',
        Min: spec.min,
        Max: spec.max,
      });
    }
    if (specRow.length === 0 && specFlat === undefined) return;
    const controller = this.propertyBlock(index, this.rendererObjects(index));
    for (const row of specRow) {
      add(this.objects, index, 'SpectrumRow', {
        MpbController: controller,
        Band: row.band,
        Property: row.property,
        Curve: curve(
          row.curve ?? [
            [0, 0, 1, 1],
            [1, 1, 1, 1],
          ],
        ),
        Multiplier: { value: row.multiplier ?? 5 },
      });
    }
    if (specFlat === undefined) return;
    add(this.objects, index, 'SpectrumRow', {
      MpbController: controller,
      Band: specFlat.band,
      Property: '_SpectrogramData',
      Multiplier: { value: 1 },
    });
  }

  private addFire(index: number, { fireEffect: fire }: PackExtras) {
    if (fire === undefined) return;
    const group = this.lighting.groups.find(({ groupId }) => groupId === fire.groupId);
    const burst = fire.type === 'burst';
    const useEmissionColor = fire.useEmissionColor === true;
    const parts = (role: NonNullable<PackExtras['fire']>[number]['role']) =>
      this.extras.flatMap((extras, node) =>
        !this.templates.has(node) && extras?.fire?.some((part) => part.id === fire.id && part.role === role) === true
          ? this.rendererObjects(node).map((obj) => ({ obj }))
          : [],
      );
    add(this.objects, index, 'FireEffect', {
      GroupLight: { Group: fire.groupId, ID: fire.elementId ?? 0 },
      LightId: group === undefined ? fire.lightId : group.startLightId + (fire.elementId ?? 0),
      Burst: burst,
      FadeInDuration: fire.fadeInDuration ?? 1,
      FadeOutDuration: fire.fadeOutDuration ?? 1,
      SustainDuration: fire.sustainDuration ?? 1,
      FlipbookCurve: curve(burst ? fire.flipbookFadeOutCurve : fire.flipbookSustainCurve),
      BloomCurve: curve(burst ? fire.bloomFadeOutCurve : fire.bloomSustainCurve),
      BloomIntensityMultiplier: fire.bloomIntensityMultiplier ?? 1,
      Color: fire.fireColor,
      // The serialized default is Color.yellow
      PointLightColor: fire.pointLightColor ?? [1, 0.921_568_6, 0.015_686_275, 1],
      UseEmissionColor: useEmissionColor,
      Flipbooks: parts('flipbook'),
      Blooms: parts('bloom'),
      Fixtures: parts(useEmissionColor ? 'emissionColor' : 'pointLight'),
    });
  }

  private addMotion(index: number, extras: PackExtras) {
    const { laserRot, hudRotation, rot = [], trans = [], legacyAnimation, copyPosition } = extras;
    const scene = !this.clones.has(index);
    const { groups, translationGroups, animationClips } = this.lighting;
    const count = (groupId: number) => groups.find((group) => group.groupId === groupId)?.count ?? 0;
    const clip = scene && legacyAnimation?.playAutomatically !== false && animationClips?.[legacyAnimation?.clip ?? ''];
    const motion: GameMotionData = {
      laserRot,
      chevron: extras.chevron === undefined ? undefined : this.chevronCopies.get(index),
      hudRotation,
      // The game's rings have none of these
      ...(scene && {
        smoothStep: extras.smoothStep,
        moveEvent: extras.moveEvent,
        sinMove: extras.sinMove,
        floating: extras.floating,
      }),
      start: laserRot === undefined && hudRotation === undefined ? [0, 0, 0, 1] : this.worldRotation(index),
      ringDepth: laserRot?.some(({ pair }) => pair?.useZOffset === true) === true ? this.ringDepth(index) : undefined,
      rotations: rot.length === 0 ? undefined : rot.map((tag) => ({ ...tag, count: count(tag.groupId) })),
      translations: trans.flatMap((tag) => {
        const group = translationGroups.find(({ groupId, axis }) => groupId === tag.groupId && axis === tag.axis);
        if (group === undefined) return [];
        const { translationLimits: limits, distributionLimits } = group;
        return [{ ...tag, count: count(tag.groupId), limits, distributionLimits }];
      }),
      animation: clip
        ? {
            clip,
            wrapMode: legacyAnimation?.wrapMode ?? 0,
            randomStart: legacyAnimation?.randomStart === true,
            gameObject: extras.goId ?? 0,
          }
        : undefined,
    };
    const { start: _, translations, ...others } = motion;
    if (translations?.length !== 0 || Object.values(others).some((value) => value !== undefined)) {
      add(this.objects, index, 'GameMotion', motion);
    }
    const source =
      copyPosition === undefined
        ? -1
        : this.extras.findIndex(
            (candidate, object) => candidate?.cpSource === copyPosition && !this.templates.has(object),
          );
    if (source < 0) return;
    add(this.objects, index, 'PositionConstraint', {
      m_Weight: 1,
      m_TranslationAtRest: [0, 0, 0],
      m_TranslationOffset: [0, 0, 0],
      m_AffectTranslationX: 1,
      m_AffectTranslationY: 1,
      m_AffectTranslationZ: 1,
      m_Active: 1,
      m_Sources: [{ sourceTransform: { obj: source }, weight: 1 }],
      enabled: true,
    });
  }

  /** The rotation of an object in the world of the game, before anything moves. */
  private worldRotation(index: number): Quat {
    let rotation: Quat = [0, 0, 0, 1];
    for (let object = this.objects[index]; object !== undefined; object = this.objects[object.parent]) {
      rotation = multiplyRotation(object.rotation, rotation);
    }
    return flipRotation(rotation);
  }

  /** How far the parent of an object is from the ring it belongs to. Rings under their manager do not count. */
  private ringDepth(index: number) {
    const root = this.cloneRoot(index);
    if (root < 0 || root === index || (this.objects[root]?.parent ?? -1) >= 0) return undefined;
    let point: Vec3 = [0, 0, 0];
    for (let current = this.objects[index]?.parent ?? root; current !== root;) {
      const object = this.objects[current];
      if (object === undefined) return undefined;
      point = multiplyMatrix(object.position, object.rotation, object.scale, point);
      current = object.parent;
    }
    return -point[2];
  }

  private motionPresets(): MotionPresetsData | undefined {
    const owner = this.extras.findIndex((extras, index) => extras?.tp3d !== undefined && !this.templates.has(index));
    const source = this.extras[owner]?.tp3d;
    if (source === undefined) return undefined;
    const { rows, cols: columns, depth, presets, activePreset = 0, inputTextures = [], inputData } = source;
    const anchors = new Map<number, number>();
    const elements: MotionPresetsData['elements'] = [];
    const drivers: (PackFx & { count: number })[] = [];
    this.extras.forEach((extras, index) => {
      if (extras === null || this.templates.has(index)) return;
      if (extras.gridAnchor !== undefined) anchors.set(extras.gridAnchor, index);
      for (const fx of extras.fx ?? []) {
        if (fx.type !== 'tpPreset' && fx.type !== 'tpParam') continue;
        drivers.push({ ...fx, count: this.lighting.groups.find(({ groupId }) => groupId === fx.groupId)?.count ?? 0 });
      }
    });
    this.extras.forEach((extras, index) => {
      if (extras?.gridElement === undefined || this.templates.has(index)) return;
      const { anchor, id } = extras.gridElement;
      elements.push({
        object: index,
        anchor: anchor === undefined ? undefined : anchors.get(anchor),
        cell: id[0] + id[1] * rows + id[2] * rows * columns,
      });
    });
    const driver = ({ groupId, elementId, count, min = 0, max = 1 }: (typeof drivers)[number]) => ({
      groupId,
      elementId,
      count,
      min,
      max,
    });
    const [preset] = drivers.filter(({ type }) => type === 'tpPreset').map(driver);
    return {
      rows,
      columns,
      depth,
      presets: presets.map(({ a, b, c, d }) =>
        [a, b, c, d].flatMap(({ kernel, tex, speed, scale, phase, p1, p2, off }) =>
          [kernel, tex, speed, scale, phase, p1, p2, off].map((value) => value ?? 0),
        ),
      ),
      activePreset,
      textures: inputTextures.map((_, index) => {
        const texture = inputData?.[index];
        if (texture === undefined) return null;
        const { width, height, red, filter = 0, wrapU, wrapV } = texture;
        return { width, height, red, bilinear: filter !== 0, clampU: wrapU === 1, clampV: wrapV === 1 };
      }),
      preset,
      parameters: drivers
        .filter(({ type }) => type === 'tpParam')
        .map((fx) => ({ ...driver(fx), channel: fx.channel ?? 0, parameter: fx.parameter ?? 0 })),
      elements,
    };
  }

  private addGroupFx() {
    const groups = new Map<number, Map<number, ObjectReference[]>>();
    const switches = new Map<string, { fx: PackFx; objects: { index: number; threshold: number }[] }>();
    const push = ({ groupId, elementId }: PackFx, reference: ObjectReference | undefined) => {
      if (reference === undefined) return;
      const elements = groups.get(groupId) ?? new Map<number, ObjectReference[]>();
      groups.set(groupId, elements);
      const targets = elements.get(elementId);
      if (targets === undefined) elements.set(elementId, [reference]);
      else targets.push(reference);
    };
    this.extras.forEach((extras, index) => {
      if (extras === null || this.templates.has(index)) return;
      for (const fx of extras.fx ?? []) {
        if (fx.type !== 'goSwitch' && fx.type !== 'goSwitchArray') {
          push(fx, this.fxTarget(index, fx));
          continue;
        }
        const object = this.objects[index];
        if (object !== undefined) object.active = true;
        const key = `${String(fx.groupId)}:${String(fx.elementId)}:${fx.type}:${JSON.stringify(fx.thresholds ?? null)}`;
        const entry = switches.get(key) ?? { fx, objects: [] };
        switches.set(key, entry);
        // A plain switch shows one object at 0 and the other one above it
        const threshold =
          fx.type === 'goSwitch' ? (fx.on0 === true ? 0 : Number.MIN_VALUE) : (fx.thresholds?.[fx.idx ?? 0] ?? 0);
        entry.objects.push({ index, threshold });
      }
    });
    if (groups.size === 0 && switches.size === 0) return;
    const owner = this.pushHelper('FxGroups');
    for (const { fx, objects } of switches.values()) {
      const byThreshold = new Map<number, number[]>();
      for (const { index, threshold } of objects) {
        byThreshold.set(threshold, [...(byThreshold.get(threshold) ?? []), index]);
      }
      const ordered = [...byThreshold].sort(([a], [b]) => a - b);
      const depth = Math.max(...ordered.map(([, indices]) => indices.length));
      // One switch per column, as several objects can share a threshold
      for (let column = 0; column < depth; column++) {
        push(
          fx,
          add(this.objects, owner, 'SwitchGameObjectArrayFx', {
            GameObjects: ordered.map(([Threshold, indices]) => ({
              Threshold,
              GameObject: { obj: indices[column] ?? owner },
            })),
            enabled: true,
          }),
        );
      }
    }
    add(this.objects, owner, 'FloatFxGroupEffectManager', {
      effectEntries: [...groups].map(([Group, elements]) => ({
        Group,
        Effect: add(this.objects, owner, 'FloatFxGroupEffect', {
          ID: Group,
          Count: this.lighting.groups.find(({ groupId }) => groupId === Group)?.count ?? 0,
          Trigger: 0,
          fxEntries: [...elements].map(([ID, Targets]) => ({ ID, Targets })),
          enabled: true,
        }),
      })),
      enabled: true,
    });
  }

  private fxTarget(index: number, fx: PackFx): ObjectReference | undefined {
    const bounds: [number, number] = [fx.min ?? Number.NEGATIVE_INFINITY, fx.max ?? Number.POSITIVE_INFINITY];
    switch (fx.type) {
      case 'matFloat':
      case 'matStep':
        return add(this.objects, index, 'MpbFx', {
          MpbController: this.propertyBlock(index, this.rendererObjects(index)),
          PropertyName: fx.property ?? '',
          ValueBounds: bounds,
          GranularityMultiplier: fx.granularity ?? 1,
          Step: fx.type === 'matStep' ? [fx.stepFactor || 1, fx.stepSize ?? 1] : undefined,
          enabled: true,
        });
      case 'specMul':
        return add(this.objects, index, 'SpectrumMultiplierFx', {
          Rows: (this.objects[index]?.components?.SpectrumRow ?? []).filter(({ Property }) => Property === fx.property),
        });
      case 'widthEnd': {
        const sprite = this.childNamed(index, this.extras[index]?.glowNode) ?? index;
        return add(this.objects, index, 'ParametricSliceEndWidthFx', {
          SpriteLight: { obj: sprite },
          ValueBounds: bounds,
          ValueMultiplier: fx.multiplier ?? 1,
          enabled: true,
        });
      }
      case 'scale':
        return add(this.objects, index, 'LocalScaleFx', {
          TargetTransforms: [{ obj: index }],
          Base: fx.base,
          ValueBounds: bounds,
          enabled: true,
        });
      case 'move': {
        const [x, y, z] = this.objects[index]?.position ?? [0, 0, 0];
        const [dx, dy, dz] = fx.dir ?? [0, 0, 0];
        return add(this.objects, index, 'MoveInDirectionFx', {
          TargetTransform: { obj: index },
          MoveOrigin: [x - dx, y - dy, -z - dz],
          MoveScale: fx.scale ?? 1,
          enabled: true,
        });
      }
      case 'matVec4':
        return add(this.objects, index, 'MaterialVectorFx', {
          MpbController: this.propertyBlock(index, this.rendererObjects(index)),
          Property: fx.property ?? '',
          Component: fx.component ?? 0,
          Default: fx.default ?? [0, 0, 0, 0],
        });
      case 'sdfRadius': {
        const point = this.extras[index]?.sdfPoint;
        if (point === undefined) return undefined;
        return add(this.objects, index, 'SdfPoint', { Point: point, ValueBounds: [fx.min ?? 1, fx.max ?? 10] });
      }
      case 'tpMatSwitch':
        return add(this.objects, index, 'MaterialSwitchFx', {
          MpbController: this.propertyBlock(index, this.rendererObjects(index)),
          Materials: (fx.materials ?? []).map((name) => this.namedMaterial(name)),
          ValueBounds: [fx.min ?? 0, fx.max ?? 1],
        });
      case 'displace':
        return add(this.objects, index, 'VertexDisplacementFx', {
          Ranges: fx.ranges ?? [0, 0, 0],
          XCurve: curve(fx.curves?.x),
          YCurve: curve(fx.curves?.y),
          ZCurve: curve(fx.curves?.z),
          enabled: true,
        });
      default:
        return undefined;
    }
  }

  private addBackground() {
    const { background, colorScheme } = this.lighting;
    const elements = background?.elements;
    if (background == null || elements === undefined || elements.length < 2) return;
    const colored = elements.map((element, index) => {
      const own = background.fromColorScheme?.[index];
      if (own === undefined) return { color: element.color, startT: element.startT, exp: element.exp };
      if (!own.loadFromColorScheme) return { color: own.color, startT: element.startT, exp: element.exp };
      const name = ['color0', 'color1', 'color0Boost', 'color1Boost'][own.environmentColor];
      const [r, g, b] = schemeColor(colorScheme, name);
      const color: Quat = [r * own.intensity, g * own.intensity, b * own.intensity, element.color[3]];
      return { color, startT: element.startT, exp: element.exp };
    });
    const owner = this.pushHelper('GradientBackground');
    const tint = background.tintColor ?? [1, 1, 1, 1];
    const [driver] = (background.tintDrivers ?? [])
      .filter(({ enabled, lightIds }) => enabled !== false && lightIds.length > 0)
      .sort((a, b) => (a.reg ?? 0) - (b.reg ?? 0));
    if (driver === undefined && (background.node !== CHROMA_HIDDEN_SKY || background.executionTimeType !== 2)) {
      add(this.objects, owner, 'BackgroundGradient', {
        ExecutionTime: background.executionTimeType ?? 2,
        TintColor: tint,
        Elements: colored,
        enabled: true,
      });
      return;
    }
    add(this.objects, owner, 'BackgroundGradientController', {
      ID: UNLISTED_LIGHT_ID,
      LightIntensity: 1,
      LightIntensityData: this.lightInputs(owner, driver?.lightIds ?? []),
      StageLight: this.stageTint(tint),
      Grayscale: driver?.useGrayscale === true ? Math.min(Math.max(driver.grayscaleFactor ?? 0, 0), 1) : undefined,
      Intensity: driver?.intensity ?? 1,
      MaxIntensity: driver?.maxIntensity ?? 1,
      MultiplyColorByAlpha: bit(driver?.direct !== true && (driver?.multiplyColorByAlpha ?? true)),
      MixType: driver?.mixType ?? 0,
      TintColor: tint,
      Elements: colored,
      enabled: true,
    });
  }

  private stageTint(tint: Quat): StageLightData {
    const drivers = (this.lighting.background?.tintDrivers ?? []).filter(
      ({ enabled, lightIds }) => enabled !== false && lightIds.length > 0,
    );
    return {
      kind: 'tint',
      ids: drivers.flatMap(({ lightIds }) => lightIds.map(({ lightId }) => lightId)),
      slots: drivers.flatMap(({ lightIds, reg }) => this.entrySlots(lightIds, reg)),
      drivers: drivers.map((driver) => {
        const obj = driver.node === undefined ? undefined : this.objectAt(driver.node);
        return {
          mix: this.stageMix(driver, driver.lightIds),
          direct: driver.direct === true,
          grayscale: driver.useGrayscale === true ? Math.min(Math.max(driver.grayscaleFactor ?? 0, 0), 1) : 0,
          node: obj === undefined ? undefined : { obj },
          order: driver.reg ?? Number.MAX_SAFE_INTEGER,
        };
      }),
      tint: rgb(tint),
      // Chroma turns off the object of this name before a map starts
      chromaHides: this.lighting.background?.node === CHROMA_HIDDEN_SKY,
    };
  }

  private objectAt(path: string) {
    let found = -1;
    for (const part of path.split('/')) {
      const parent: number = found;
      found = this.objects.findIndex(
        (object, index) => object.name === part && object.parent === parent && !this.templates.has(index),
      );
      if (found < 0) return undefined;
    }
    return found;
  }

  private reflectionProbe(): EnvironmentData['bakedReflectionProbe'] {
    const { reflectionProbe: probe, bakeLights } = this.lighting;
    if (probe === null || this.pack.extra.probeTextures === undefined) return undefined;
    const [x, y, z] = probe.position;
    const offset = probe.offset ?? [0, 0, 0];
    const input = (lightId: number, intensity: number, probeMult: number, stageLightSlot = -1) => ({
      lightId: this.lightEffects.get(lightId)?.[0]?.ID ?? -1,
      invertColorScheme: this.lightEffects.get(lightId)?.[0]?.InvertColorScheme === 1,
      groupLight: this.groupLight(lightId),
      stageLightId: lightId,
      stageLightSlot,
      intensity,
      probeHighlightsIntensityMultiplier: probeMult,
    });
    const noFaces: [string, string, string, string, string, string] = ['', '', '', '', '', ''];
    return {
      // The images come from the pack
      textures: [noFaces, noFaces],
      position: flipPosition([x + offset[0], y + offset[1], z + offset[2]]),
      size: probe.size,
      lights: bakeLights.flatMap((bake, index) => {
        const slots = this.entrySlots(bake.entries, bake.reg);
        if (bake.selfNormalized !== true) {
          return bake.bakeId === undefined
            ? []
            : [
                {
                  bakeId: bake.bakeId,
                  intensity: bake.intensity ?? 1,
                  probeIntensity: bake.probeIntensity ?? 1,
                  mixType: bake.mixType ?? 0,
                  inputs: bake.entries.map((entry, place) =>
                    input(entry.lightId, entry.intensity, entry.probeMult ?? 1, slots[place]),
                  ),
                },
              ];
        }
        return bake.entries.map((entry, place) => ({
          bakeId: entry.bakeId ?? 0,
          intensity: entry.intensity,
          // Their probe side of this kind of light leaves the entry's intensity out
          probeIntensity: 1,
          mixType: 1,
          inputs: [input(entry.lightId, 1, 1, slots[place])],
          normalized: { group: index, weight: entry.weight ?? 0, maxTotalIntensity: bake.maxTotalIntensity ?? 1 },
        }));
      }),
    };
  }

  private addChromaIds() {
    const scene = this.lighting.sceneName;
    const name = (index: number, id: string) => {
      add(this.objects, index, 'ChromaIDMarker', { ChromaID: id, enabled: true });
      (this.children[index] ?? []).forEach((child, sibling) => {
        name(child, `${id}.[${String(sibling)}]${this.objects[child]?.name ?? ''}`);
      });
    };
    let root = 0;
    // Chroma counts from 1 here: the first root of the scene is its own context
    let ring = 1;
    this.objects.forEach((object, index) => {
      const extras = this.extras[index];
      if (object.parent !== -1 || extras === null || extras === undefined || this.templates.has(index)) return;
      if (this.clones.has(index)) name(index, `${RING_CLONE_SCENE}.[${String(ring++)}]${object.name}`);
      else name(index, `${scene}.[${String(root++)}]${object.name}`);
    });
  }

  private addChromaPresets() {
    const textureByFile = new Map(this.pack.textures.map((texture, index) => [texture.file, index]));
    for (const [shader, entry] of Object.entries(this.pack.extra.chromaMaterials ?? {})) {
      const textures = Object.entries(entry.params ?? {}).flatMap(([name, value]) => {
        if (!name.startsWith('tex:') || value === null || typeof value !== 'object' || !('file' in value)) return [];
        const texture = textureByFile.get(String(value.file));
        return texture === undefined ? [] : [[name.slice(4), texture]];
      });
      const key = `${CHROMA_PRESET_PREFIX}${shader}`;
      this.materials[key] = gameMaterial(key, entry, Object.fromEntries(textures) as Record<string, number>, false);
    }
  }
}

export const meshKey = (index: number) => `mesh${String(index)}`;

function rgb(color: Quat): [number, number, number] {
  return [color[0], color[1], color[2]];
}

function doubleSided(entry: GameMaterialEntry): GameMaterialEntry {
  return { ...entry, params: { ...entry.params, _Cull: 0, _CullMode: 0 } };
}

function gameMaterial(
  name: string,
  entry: GameMaterialEntry,
  textures: Record<string, number>,
  tubeBox: boolean,
): EnvironmentMaterialData {
  return {
    name,
    shader: entry.shader ?? '',
    family: 'unknown',
    colors: {},
    floats: {},
    keywords: entry.keywords ?? [],
    game: { entry, textures, tubeBox },
  };
}

function nodeActive(extras: PackExtras) {
  // The planar reflection is always on in this look
  if (extras.inactive === true || extras.disableWhenMirror === true) return false;
  // Smoke, distortion and the post processing are on in this look
  if (extras.gfxActivator !== undefined) return !extras.gfxActivator.activateOnFalse;
  if (extras.condActivator !== undefined) return !extras.condActivator.activateOnFalse;
  return true;
}

export function convertGamePack(pack: GamePack, id: string, title: string): EnvironmentData {
  return new PackConverter(pack, id, title).convert();
}
