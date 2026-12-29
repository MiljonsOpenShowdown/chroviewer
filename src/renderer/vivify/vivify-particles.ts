// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/{particles,instances,anim}/ and crates/bsr-vivify/src/runtime/clip.rs, changed for WebGL2/three.js
// ParticleSystems of prefabs. vivify-particles.wasm simulates them, vivify-particles-gpu.ts makes the vertices; the
// meshes, materials and shaders are those of the rest of the scene. Positions are in Unity's world space.
import { type BufferGeometry, Matrix4, Quaternion, Vector3, type WebGLRenderer } from 'three';

import type { VivifyPrefabEvent } from '../../core/vivify-data';
import {
  AnimatorPlan,
  animatorStateClips,
  clipTimeAtNormalized,
  evalCurve,
  MAX_HORIZON,
  type Motion,
  type VivifyParamInput,
} from './animator-plan';
import type { VivifyAnimatorState, VivifyClip, VivifyNode, VivifyPack } from './pack';
import { PrefabAnimation, type VivifyRootPlacement } from './prefab-animation';
import { VivifyDownloadError } from './vivify-assets';
import { vivifyMesh } from './vivify-geometry';
import { VivifyParticleGpu, type VivifyParticleShape, VivifyParticleSlot } from './vivify-particles-gpu';
import particlesUrl from './vivify-particles.wasm?url';

type MeshRef = VivifyPack['prefabs'][string][number]['renderers'][number]['mesh'];
/** MinMaxCurve: mode, constant or multiplier, lower constant. */
type Curve = { m?: number; s?: number; n?: number };
type ParticleModule = Record<string, unknown> & { enabled?: boolean };

/** The parts of the converter's ParticleSystem tag that are read here. */
interface ParticleTag {
  playOnAwake?: boolean;
  simulationSpeed?: number;
  scalingMode?: number;
  modules?: Record<string, ParticleModule>;
  renderer?: {
    m_RenderMode?: number;
    m_RenderAlignment?: number;
    m_SortMode?: number;
    m_Enabled?: boolean;
    m_Flip?: number[];
    meshes?: unknown[];
  };
}

interface Particle {
  tag: ParticleTag;
  meshes: MeshRef[];
}

interface Collider {
  class: number;
  enabled: boolean;
  trigger: boolean;
  center: number[];
  size: number[];
  radius: number;
  /** Of a capsule: its length with the caps, along the axis `direction`. */
  height: number;
  direction: number;
  mesh: { Data: { positions: Blob; triangles: Blob } } | { Builtin: number } | null;
  heightfield?: { resolution: number; spacing: number[]; heights: Blob } | null;
}

type Blob = Parameters<VivifyPack['bytes']>[0];

/** What a pack node holds beyond its pack.ts type. */
type ParticleNode = VivifyNode & {
  force_field?: { enabled: boolean; params: unknown } | null;
  colliders?: Collider[];
};

interface Exports {
  memory: WebAssembly.Memory;
  alloc: (length: number) => number;
  free: (pointer: number, length: number) => void;
  create: (pointer: number, length: number) => number;
  draw: (
    instance: number,
    node: number,
    trail: number,
    sort: number,
    meshes: number,
    x: number,
    y: number,
    z: number,
  ) => number;
  curve: (instance: number, node: number, kind: number, values: number, length: number, flags: number) => void;
  poses: (instance: number) => number;
  set_active: (instance: number, active: number) => void;
  set_start: (instance: number, start: number) => void;
  simulate: (time: number) => void;
  expand: (slot: number, camera: number) => void;
  slot_ptr: (slot: number, what: number) => number;
  slot_len: (slot: number, what: number) => number;
  records: (slot: number) => number;
  record_count: (slot: number) => number;
  record_stride: (slot: number) => number;
  output_ptr: () => number;
  output_len: () => number;
}

/** Floats per vertex: the pack's layout. */
const VERTEX_FLOATS = 46;
/** NODE_FLOATS of the WASM module. */
const NODE_FLOATS = 21;
const CAMERA_FLOATS = 13;
/** Past poses kept, by song time. */
const HISTORY_CACHE = 8192;

/** What bsr-particles simulates. */
const MODULES = new Set([
  'InitialModule',
  'EmissionModule',
  'ShapeModule',
  'VelocityModule',
  'ClampVelocityModule',
  'ForceModule',
  'ColorModule',
  'SizeModule',
  'RotationModule',
  'RotationBySpeedModule',
  'NoiseModule',
  'UVModule',
  'TrailModule',
  'SubModule',
  'CollisionModule',
  'ExternalForcesModule',
]);
/** Particle properties that an animator can drive, by the module's curve kind. */
const ANIMATED = [
  'EmissionModule.rateOverTime.scalar',
  'simulationSpeed',
  'ForceModule.x.scalar',
  'ForceModule.y.scalar',
  'ForceModule.z.scalar',
  'VelocityModule.x.minScalar',
  'VelocityModule.y.minScalar',
  'VelocityModule.z.minScalar',
  'VelocityModule.x.scalar',
  'VelocityModule.y.scalar',
  'VelocityModule.z.scalar',
  'InitialModule.gravityModifier.scalar',
  'InitialModule.startLifetime.scalar',
  'ShapeModule.angle',
];

export const hasVivifyParticles = (pack: VivifyPack, assets: readonly string[]) =>
  assets.some((asset) => pack.prefabs[asset]?.some((node) => node.particle != null));

/** What the particle systems of prefabs ask for that is not drawn, for the console. */
export function unsupportedVivifyParticles(nodes: readonly VivifyNode[], clips: readonly VivifyClip[]) {
  const found = new Set<string>();
  for (const node of nodes as readonly ParticleNode[]) {
    const field = node.force_field;
    if (field?.enabled) {
      const params = field.params as Record<string, unknown>;
      for (const [key, name] of [
        ['m_DirectionCurveX', 'direction'],
        ['m_DirectionCurveY', 'direction'],
        ['m_DirectionCurveZ', 'direction'],
        ['m_RotationSpeedCurve', 'rotation'],
        ['m_RotationAttractionCurve', 'rotation'],
        ['m_DragCurve', 'drag'],
      ] as const)
        if (((params[key] as { scalar?: number } | undefined)?.scalar ?? 0) !== 0) found.add(`force field ${name}`);
      if (params.vectorField === true) found.add('force field vector field');
    }
    const particle = node.particle as Particle | null | undefined;
    if (particle == null) continue;
    const { modules = {}, renderer = {} } = particle.tag;
    for (const name of Object.keys(modules)) if (!MODULES.has(name)) found.add(`particle ${name}`);
    const shape = modules.ShapeModule as { type?: number; mesh?: unknown } | undefined;
    if (shape?.type === 19 || shape?.type === 20) found.add('particle sprite emitter shapes');
    if ([6, 13, 14].includes(shape?.type ?? -1) && shape?.mesh == null)
      found.add('particle mesh emitter shapes without mesh data');
    const collision = modules.CollisionModule as
      | { collisionMode?: number; type?: number; quality?: number }
      | undefined;
    if (collision !== undefined && (collision.collisionMode ?? 0) !== 0) found.add('2D particle collisions');
    if (collision?.type === 1 && (collision.quality ?? 0) !== 0) found.add('medium and low collision quality');
    if ((renderer.m_SortMode ?? 0) > 1) found.add('particle sorting by age');
    const mode = renderer.m_RenderMode ?? 0;
    if (mode === 4 && particle.meshes.some((mesh) => mesh != null && 'Game' in mesh)) found.add('meshes of the game');
  }
  for (const { particle } of nodes as readonly ParticleNode[]) {
    const velocity = (particle as Particle | null | undefined)?.tag.modules?.VelocityModule as
      | Partial<Record<'x' | 'y' | 'z', Curve>>
      | undefined;
    // a curve over the lifetime cannot be replaced by the animated multiplier
    const driven = clips.some(({ curves }) =>
      curves.some(
        ({ target }) =>
          typeof target !== 'string' && 'Particle' in target && target.Particle.startsWith('VelocityModule.'),
      ),
    );
    if (driven && [velocity?.x, velocity?.y, velocity?.z].some((curve) => curve?.m === 1 || curve?.m === 2))
      found.add('animated velocity curves over lifetime');
  }
  for (const { target } of clips.flatMap(({ curves }) => curves))
    if (typeof target !== 'string' && 'Particle' in target && !ANIMATED.includes(target.Particle))
      found.add(`animated particle property ${target.Particle}`);
  return [...found];
}

/** Elapsed seconds at which a clip last switched its value from off to on, undefined while off or on from the start. */
function lastRise(clip: VivifyClip, state: VivifyAnimatorState, keys: Float32Array, elapsed: number) {
  const length = Math.max(clip.stop - clip.start, 1e-6);
  const { speed } = state;
  const looped = state.looped || clip.looped;
  const x = elapsed * speed + state.cycle_offset * length;
  const clipTime = clip.start + (looped ? ((x % length) + length) % length : Math.min(Math.max(x, 0), length));
  const on = (time: number) => evalCurve(keys, time) > 0.5;
  const count = keys.length / 5;
  if (count === 0 || elapsed < 0 || Math.abs(speed) <= 1e-6 || !on(clipTime)) return undefined;
  let cycle = looped ? Math.floor(x / length) : 0;
  const toElapsed = (time: number) => (time - clip.start + cycle * length - state.cycle_offset * length) / speed;
  let i = 0;
  while (i < count && (keys[i * 5] ?? 0) <= clipTime) i++;
  for (;;) {
    for (; i > 0; i--) {
      if ((keys[(i - 1) * 5 + 4] ?? 0) > 0.5) continue;
      if (i >= count) return undefined;
      const rise = toElapsed(Math.max(keys[i * 5] ?? 0, clip.start));
      return rise > 0 ? rise : undefined;
    }
    if (!looped || cycle <= 0 || !on(clip.stop - 1e-4)) {
      const wrap = toElapsed(clip.start);
      return looped && cycle > 0 && wrap > 0 ? wrap : undefined;
    }
    cycle -= 1;
    i = count;
  }
}

interface Switch {
  clip: VivifyClip;
  state: VivifyAnimatorState;
  keys: Float32Array;
}

/** The animator curves that switch the node or a parent on and off. */
function switches(pack: VivifyPack, nodes: readonly VivifyNode[], node: number) {
  const found: Switch[] = [];
  const parents = new Set<number>();
  for (let k: number | null = node; k !== null; k = nodes[k]?.parent ?? null) parents.add(k);
  for (const { animator } of nodes) {
    if (animator === null || !animator.enabled) continue;
    const paths = new Set(animator.paths.flatMap(([path, target]) => (parents.has(target) ? [path] : [])));
    if (paths.size === 0) continue;
    for (const layer of pack.controllers[animator.controller ?? -1]?.layers ?? []) {
      const state = layer.states[layer.default_state];
      const clip = pack.clips[state?.clip ?? -1];
      if (layer.weight <= 0 || state === undefined || clip === undefined) continue;
      for (const { path, target, keys } of clip.curves)
        if (target === 'Active' && paths.has(path)) found.push({ clip, state, keys: pack.floats(keys) });
    }
  }
  return found;
}

/** The animator time at which a node or a parent was last switched on; 0 for on from the spawn. */
const activation = (curves: readonly Switch[], elapsed: number) =>
  Math.max(0, ...curves.map(({ clip, state, keys }) => lastRise(clip, state, keys, elapsed) ?? 0));

/** One particle property of a node over the animator's time, or undefined where no curve drives it. */
function sampleProperty(
  pack: VivifyPack,
  nodes: readonly VivifyNode[],
  node: number,
  property: string,
  base: number,
  rate: number,
  horizon: number,
  inputs: VivifyParamInput[],
) {
  for (const { animator } of nodes) {
    if (animator === null || !animator.enabled) continue;
    const controller = pack.controllers[animator.controller ?? -1];
    if (controller === undefined) continue;
    const paths = new Map(animator.paths);
    const keys = new Map<number, Float32Array>();
    for (const clip of controller.layers.flatMap((layer) => layer.states.flatMap(animatorStateClips))) {
      const curve = pack.clips[clip]?.curves.find(
        ({ path, target }) =>
          paths.get(path) === node &&
          typeof target !== 'string' &&
          'Particle' in target &&
          target.Particle === property,
      );
      if (curve !== undefined) keys.set(clip, pack.floats(curve.keys));
    }
    if (keys.size === 0) continue;
    const plan = new AnimatorPlan(controller, pack.clips, inputs, horizon);
    const motions: [Motion, Motion] = [
      { state: 0, normalized: 0, weight: 0 },
      { state: 0, normalized: 0, weight: 0 },
    ];
    return Array.from({ length: Math.ceil(horizon * rate) + 1 }, (_, sample) => {
      let value = base;
      controller.layers.forEach((layer, index) => {
        if (layer.weight <= 0 || !layer.states.flatMap(animatorStateClips).some((clip) => keys.has(clip))) return;
        let sum = 0;
        let weight = 0;
        const count = plan.motions(index, sample / rate, motions);
        for (const motion of motions.slice(0, count)) {
          const state = layer.states[motion.state];
          if (state === undefined) continue;
          for (const leaf of plan.clips(state, sample / rate)) {
            const clip = pack.clips[leaf.clip];
            const curve = keys.get(leaf.clip);
            const own =
              clip === undefined || curve === undefined
                ? base
                : evalCurve(curve, clipTimeAtNormalized(clip, state, motion.normalized));
            sum += own * motion.weight * leaf.weight;
            weight += motion.weight * leaf.weight;
          }
        }
        if (weight > 0) value = sum / weight;
      });
      return value;
    });
  }
  return undefined;
}

/** PhysX has a capsule shape, bsr-particles has none: triangles stand in. `direction`: its axis, 0 x to 2 z. */
function capsule(center: number[], radius: number, height: number, direction: number) {
  const SIDES = 12;
  const ARCS = 3;
  const RINGS = 2 * ARCS + 2;
  const r = Math.abs(radius);
  const half = Math.max(Math.abs(height) / 2 - r, 0);
  const positions: number[] = [];
  const indices: number[] = [];
  for (let ring = 0; ring < RINGS; ring++) {
    // from the bottom pole to the top one, the equator twice
    const top = ring > ARCS;
    const angle = ((ring - Number(top)) / ARCS - 1) * (Math.PI / 2);
    for (let side = 0; side < SIDES; side++) {
      const around = (side / SIDES) * 2 * Math.PI;
      const point = [0, 0, 0];
      point[direction] = Math.sin(angle) * r + (top ? half : -half);
      point[(direction + 1) % 3] = Math.cos(angle) * Math.cos(around) * r;
      point[(direction + 2) % 3] = Math.cos(angle) * Math.sin(around) * r;
      positions.push(...point.map((value, axis) => value + (center[axis] ?? 0)));
      if (ring === RINGS - 1) continue;
      const here = ring * SIDES + side;
      const next = ring * SIDES + ((side + 1) % SIDES);
      // wound outwards
      indices.push(here, next, next + SIDES, here, next + SIDES, here + SIDES);
    }
  }
  return { kind: 'tris', positions, indices };
}

const position = new Vector3();
const rotation = new Quaternion();
const scale = new Vector3();

/** The world matrix of one node of a sampled prefab. */
function worldOf(animation: PrefabAnimation, index: number): Matrix4 {
  position.fromArray(animation.position, index * 3);
  rotation.fromArray(animation.rotation, index * 4);
  scale.fromArray(animation.scale, index * 3);
  const world = new Matrix4().compose(position, rotation, scale);
  const node = animation.nodes[index];
  const parent = node?.parent ?? null;
  if (parent !== null) world.premultiply(worldOf(animation, parent));
  else if (animation.trackParent !== undefined) world.premultiply(animation.trackParent);
  if (node?.position_only) world.makeTranslation(position.setFromMatrixPosition(world));
  return world;
}

function writePose(
  out: Float32Array,
  at: number,
  animation: PrefabAnimation,
  node: number,
  world: Matrix4,
  active: boolean,
) {
  out.set(world.elements, at);
  out.set(animation.scale.subarray(node * 3, node * 3 + 3), at + 16);
  out[at + 19] = Number(active);
}

interface ParticleInstance {
  handle: number;
  event: VivifyPrefabEvent;
  /** For the poses of past times. */
  past: PrefabAnimation;
  emitters: number[];
  /** By emitter. */
  switches: Switch[][];
  systems: { node: number; trail: boolean; rate: number }[];
  slots: Map<string, VivifyParticleSlot>;
  cache: Map<number, Float32Array | null>;
  /** A gameplay object's: `past` starts at 0, the start is that of the object that uses it now. */
  follow?: { parent?: (time: number) => Matrix4 | undefined };
}

/** An instance's state of this frame. */
export interface VivifyParticlePose {
  instance: number;
  visible: boolean;
  animation: PrefabAnimation;
  worlds: Matrix4[];
}

type ParticleRenderer = Pick<WebGLRenderer, 'getContext' | 'state'>;

let compiled: Promise<WebAssembly.Module> | undefined;

async function compile() {
  const bytes = await fetch(particlesUrl)
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.arrayBuffer();
    })
    .catch((cause: unknown) => {
      throw new VivifyDownloadError('the Vivify particle module failed to load', { cause });
    });
  return WebAssembly.compile(bytes);
}

/** The particle systems of one view. */
export class VivifyParticles {
  private readonly instances: ParticleInstance[] = [];
  private readonly slots: VivifyParticleSlot[] = [];
  private readonly shapes = new Map<string, VivifyParticleShape | undefined>();
  private readonly gpu: VivifyParticleGpu;
  private readonly camera: number;
  private readonly view = new Float32Array(CAMERA_FLOATS);
  private time = Number.NaN;
  private readonly reported = new Set<string>();

  static async load(pack: VivifyPack, renderer: ParticleRenderer, module?: WebAssembly.Module) {
    if (module === undefined) {
      compiled ??= compile().catch((error: unknown) => {
        compiled = undefined;
        throw error;
      });
    }
    let particles: VivifyParticles | undefined;
    const { exports } = await WebAssembly.instantiate(module ?? ((await compiled) as WebAssembly.Module), {
      env: {
        history: (instance: number, node: number, time: number, out: number) =>
          particles?.history(instance, node, time, out >>> 0) ?? 0,
      },
    });
    particles = new VivifyParticles(pack, renderer, exports as unknown as Exports);
    return particles;
  }

  private constructor(
    private readonly pack: VivifyPack,
    renderer: ParticleRenderer,
    private readonly wasm: Exports,
  ) {
    this.gpu = new VivifyParticleGpu(renderer);
    this.camera = wasm.alloc(CAMERA_FLOATS * 4) >>> 0;
  }

  /** Copies an array into the module for the time of one call. */
  private pass<T>(data: Uint8Array | Uint32Array | Float32Array | Float64Array, call: (pointer: number) => T) {
    const pointer = this.wasm.alloc(data.byteLength) >>> 0;
    // alloc can grow the memory, which detaches older views
    new Uint8Array(this.wasm.memory.buffer).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), pointer);
    const result = call(pointer);
    this.wasm.free(pointer, data.byteLength);
    return result;
  }

  private output(): unknown {
    const bytes = new Uint8Array(this.wasm.memory.buffer, this.wasm.output_ptr() >>> 0, this.wasm.output_len() >>> 0);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  /** The index of a new instance, or -1 for a prefab without particle systems, force fields and colliders. */
  add(
    event: VivifyPrefabEvent,
    inputs: VivifyParamInput[] = [],
    placeRoot?: VivifyRootPlacement,
    /** What the random seeds of systems with autoRandomSeed come from. */
    seed = `${event.asset}#${String(this.instances.length)}`,
  ) {
    const nodes = (this.pack.prefabs[event.asset] ?? []) as ParticleNode[];
    // the particles of every instance see the fields and colliders of all of them
    const takesPart = ({ particle, force_field: field, colliders = [] }: ParticleNode) =>
      particle != null || field?.enabled === true || colliders.some(({ enabled, trigger }) => enabled && !trigger);
    if (!nodes.some(takesPart)) return -1;
    const input = {
      seed,
      start: event.time,
      nodes: nodes.map((node) => ({
        name: node.name,
        parent: node.parent,
        layer: node.layer,
        particle: (node.particle as Particle | null | undefined)?.tag ?? null,
        field: node.force_field?.enabled ? node.force_field.params : null,
        colliders: (node.colliders ?? []).flatMap((collider) => this.collider(collider)),
      })),
    };
    const json = new TextEncoder().encode(JSON.stringify(input));
    const handle = this.pass(json, (pointer) => this.wasm.create(pointer, json.length));
    const systems = this.output() as ParticleInstance['systems'];
    const emitters = nodes.flatMap((node, i) => (node.particle == null ? [] : [i]));
    this.instances[handle] = {
      handle,
      event,
      past: new PrefabAnimation(this.pack, event, inputs, placeRoot),
      emitters,
      switches: emitters.map((node) => switches(this.pack, nodes, node)),
      systems,
      slots: new Map(),
      cache: new Map(),
    };
    this.animate(handle, nodes, event, systems, inputs);
    this.time = Number.NaN;
    return handle;
  }

  /** Before `update`: the next one simulates even at the same time, for objects that come and go. */
  invalidate() {
    this.time = Number.NaN;
  }

  /**
   * Gives an instance that was added at time 0 to a gameplay object with this spawn time. `parent`: the object's
   * matrix at a past time in Unity's space; without one, what a system left behind moves with the object.
   */
  follow(handle: number, start: number, parent?: (time: number) => Matrix4 | undefined) {
    const instance = this.instances[handle];
    if (instance === undefined) return;
    instance.follow = { parent };
    // the past belongs to this frame's object; the module keeps what it has read for its own window
    instance.cache.clear();
    if (instance.event.time === start) return;
    instance.event.time = start;
    this.wasm.set_start(handle, start);
  }

  private animate(
    handle: number,
    nodes: ParticleNode[],
    event: VivifyPrefabEvent,
    systems: ParticleInstance['systems'],
    inputs: VivifyParamInput[],
  ) {
    const horizon = Math.min((event.destroyed ?? Infinity) - event.time, MAX_HORIZON);
    for (const { node, rate } of systems) {
      const particle = nodes[node]?.particle as Particle | null | undefined;
      if (particle == null) continue;
      const { tag } = particle;
      const send = (kind: number, values: number[], flags = 0) => {
        const data = Float64Array.from(values);
        this.pass(data, (pointer) => this.wasm.curve(handle, node, kind, pointer, data.length, flags));
      };
      const sample = (property: number, base: number, step: number) =>
        sampleProperty(this.pack, nodes, node, ANIMATED[property] ?? '', base, step, horizon, inputs);
      const rates = sample(0, rate, 30);
      if (rates !== undefined) send(0, rates);
      const speeds = sample(1, tag.simulationSpeed ?? 1, 60);
      if (speeds !== undefined) send(1, speeds);
      const initial = tag.modules?.InitialModule as { gravityModifier?: Curve; startLifetime?: Curve } | undefined;
      const shape = tag.modules?.ShapeModule as { angle?: number } | undefined;
      for (const [property, kind, base] of [
        [11, 4, initial?.gravityModifier?.s ?? 0],
        [12, 5, initial?.startLifetime?.s ?? 5],
        [13, 6, shape?.angle ?? 0],
      ]) {
        const values = sample(property ?? 0, base ?? 0, 60);
        if (values !== undefined) send(kind ?? 0, values);
      }
      const force = tag.modules?.ForceModule as Partial<Record<'x' | 'y' | 'z', Curve>> | undefined;
      const base = [force?.x?.s ?? 0, force?.y?.s ?? 0, force?.z?.s ?? 0];
      const forces = base.map((value, axis) => sample(2 + axis, value, 60));
      const length = Math.max(0, ...forces.map((values) => values?.length ?? 0));
      if (length > 0)
        send(2, Array.from({ length }, (_, i) => base.map((value, axis) => forces[axis]?.[i] ?? value)).flat());

      const velocity = tag.modules?.VelocityModule as
        | (Partial<Record<'x' | 'y' | 'z', Curve>> & { inWorldSpace?: boolean })
        | undefined;
      // [min, max] of x, y, z: one value unless the curve is between two constants
      const ends = [false, true].flatMap((max) =>
        (['x', 'y', 'z'] as const).map((axis) => {
          const curve = velocity?.[axis];
          const two = curve?.m === 3;
          return {
            property: (max || !two ? 8 : 5) + 'xyz'.indexOf(axis),
            base: (two && !max ? curve.n : curve?.s) ?? 0,
          };
        }),
      );
      const changes = ends.map(({ property, base }) => sample(property, base, 60)?.map((value) => value - base));
      const count = Math.max(0, ...changes.map((values) => values?.length ?? 0));
      if (count > 0) {
        const speed = tag.simulationSpeed ?? 1;
        send(
          3,
          Array.from({ length: count }, (_, i) => [
            ...changes.map((values) => values?.[i] ?? 0),
            speeds?.[i] ?? speed,
          ]).flat(),
          ((tag.scalingMode ?? 0) & 3) | (velocity?.inWorldSpace === true ? 4 : 0),
        );
      }
    }
  }

  private collider(collider: Collider): object[] {
    const { class: kind, enabled, trigger, center, size, radius, height, direction, mesh, heightfield } = collider;
    // a trigger never stops particles
    if (!enabled || trigger) return [];
    if (kind === 65) return [{ kind: 'box', center, size }];
    if (kind === 135) return [{ kind: 'sphere', center, radius }];
    if (kind === 136) return [capsule(center, radius, height, direction)];
    if (kind === 154 && heightfield != null) {
      const { resolution, spacing, heights } = heightfield;
      return [{ kind: 'heights', resolution, spacing, heights: [...this.pack.floats(heights)] }];
    }
    if (kind !== 64 || mesh === null) return [];
    if ('Data' in mesh) {
      const bytes = this.pack.bytes(mesh.Data.triangles);
      const indices = new Uint32Array(bytes.slice().buffer);
      return [{ kind: 'tris', positions: [...this.pack.floats(mesh.Data.positions)], indices: [...indices] }];
    }
    const data = vivifyMesh(this.pack, mesh);
    if (data === undefined) return [];
    const floats = new Float32Array(data.vertices.buffer, data.vertices.byteOffset, data.vertexCount * VERTEX_FLOATS);
    const positions = Array.from({ length: data.vertexCount }, (_, i) => [
      ...floats.subarray(i * VERTEX_FLOATS, i * VERTEX_FLOATS + 3),
    ]).flat();
    return [{ kind: 'tris', positions, indices: [...data.indices] }];
  }

  /** A mesh for particles; undefined for one without triangles. */
  private particleMesh(ref: MeshRef | undefined) {
    if (ref === undefined) return undefined;
    const key = JSON.stringify(ref);
    if (this.shapes.has(key)) return this.shapes.get(key);
    const data = vivifyMesh(this.pack, ref);
    const submesh = data?.submeshes.find(([, count]) => count > 0);
    let shape: VivifyParticleShape | undefined;
    if (data !== undefined && submesh !== undefined) {
      const floats = new Float32Array(data.vertices.buffer, data.vertices.byteOffset, data.vertexCount * VERTEX_FLOATS);
      const vertices = new Float32Array(data.vertexCount * 8);
      for (let i = 0; i < data.vertexCount; i++) {
        const from = i * VERTEX_FLOATS;
        vertices.set(floats.subarray(from, from + 6), i * 8);
        vertices.set(floats.subarray(from + 14, from + 16), i * 8 + 6);
      }
      const [first, count, baseVertex] = submesh;
      shape = this.gpu.shape(
        vertices,
        data.indices.slice(first, first + count).map((index) => index + baseVertex),
      );
    }
    this.shapes.set(key, shape);
    return shape;
  }

  /**
   * The geometry of a node's particles or trails, for a shader with the attributes of `template`; undefined where the
   * renderer draws none.
   */
  slot(handle: number, node: number, trail: boolean, template: BufferGeometry) {
    const instance = this.instances[handle];
    const particle = (this.pack.prefabs[instance?.event.asset ?? '']?.[node]?.particle ?? undefined) as
      | Particle
      | undefined;
    const system = instance?.systems.find((entry) => entry.node === node);
    if (instance === undefined || particle === undefined || system === undefined) return undefined;
    const key = `${String(node)}/${String(trail)}`;
    let slot = instance.slots.get(key);
    if (slot === undefined) {
      const renderer = particle.tag.renderer ?? {};
      const mode = renderer.m_RenderMode ?? 0;
      const meshes =
        mode === 4 && !trail
          ? particle.meshes.map((ref) => this.particleMesh(ref)).filter((shape) => shape !== undefined)
          : [];
      if (trail ? !system.trail : mode === 5 || (mode === 4 && meshes.length === 0)) return undefined;
      const [x = 0, y = 0, z = 0] = renderer.m_Flip ?? [];
      const sort = Number(renderer.m_SortMode === 1);
      const id = this.wasm.draw(handle, node, Number(trail), sort, meshes.length, x, y, z);
      const shapes = trail ? [this.gpu.trail] : meshes.length > 0 ? meshes : [this.gpu.quad];
      slot = new VivifyParticleSlot(this.gpu.gl, id, node, shapes, this.output() as number[]);
      instance.slots.set(key, slot);
      this.slots[id] = slot;
      this.time = Number.NaN;
    }
    slot.addInputs(template);
    this.gpu.addStage(slot, template);
    return slot;
  }

  /** Makes the shaders after the last `slot`, so that the first frame does not wait for them. */
  prepare() {
    for (const slot of this.slots) this.gpu.prepare(slot);
  }

  private history(handle: number, node: number, time: number, out: number) {
    const instance = this.instances[handle];
    if (instance === undefined) return 0;
    const { cache, past, emitters, follow, event } = instance;
    let poses = cache.get(time);
    if (poses === undefined) {
      if (cache.size >= HISTORY_CACHE) cache.clear();
      poses = null;
      const parent = follow?.parent?.(time);
      // a gameplay object without a known past has none
      if ((follow === undefined || parent !== undefined) && past.sample(follow ? time - event.time : time)) {
        poses = new Float32Array(emitters.length * NODE_FLOATS);
        for (const [i, emitter] of emitters.entries()) {
          const world = worldOf(past, emitter);
          if (parent !== undefined) world.premultiply(parent);
          writePose(poses, i * NODE_FLOATS, past, emitter, world, past.active[emitter] === 1);
        }
      }
      cache.set(time, poses);
    }
    const index = emitters.indexOf(node);
    if (poses === null || index < 0) return 0;
    new Float32Array(this.wasm.memory.buffer, out, 20).set(
      poses.subarray(index * NODE_FLOATS, index * NODE_FLOATS + 20),
    );
    return 1;
  }

  /**
   * Simulates song time `time` and sets the camera of the next `show`: `cameraWorld` is its matrix in Unity's space
   * (right, up, back and position), `focalX` the projection's x scale. Returns warnings not seen before.
   */
  update(time: number, poses: readonly VivifyParticlePose[], cameraWorld: ArrayLike<number>, focalX: number) {
    const warnings: string[] = [];
    let changed = time !== this.time;
    // the simulation depends on the time alone, the geometry on the camera too
    if (time !== this.time) {
      this.time = time;
      for (const { instance, visible, animation, worlds } of poses) {
        const state = this.instances[instance];
        if (state === undefined) continue;
        this.wasm.set_active(instance, Number(visible));
        if (!visible) continue;
        const pointer = this.wasm.poses(instance) >>> 0;
        const out = new Float32Array(this.wasm.memory.buffer, pointer, animation.nodes.length * NODE_FLOATS);
        for (let node = 0; node < animation.nodes.length; node++) {
          const world = worlds[node];
          if (world === undefined) continue;
          const at = node * NODE_FLOATS;
          writePose(out, at, animation, node, world, animation.active[node] === 1);
          out[at + 20] = 0;
        }
        state.emitters.forEach((node, i) => {
          out[node * NODE_FLOATS + 20] = activation(state.switches[i] ?? [], time - state.event.time);
        });
      }
      this.wasm.simulate(time);
      for (const warning of this.output() as string[]) {
        if (!this.reported.has(warning)) warnings.push(warning);
        this.reported.add(warning);
      }
    }
    const next = new Float32Array(CAMERA_FLOATS);
    for (let i = 0; i < 3; i++) {
      next[i] = cameraWorld[i] ?? 0;
      next[3 + i] = cameraWorld[4 + i] ?? 0;
      next[6 + i] = -(cameraWorld[8 + i] ?? 0);
      next[9 + i] = cameraWorld[12 + i] ?? 0;
    }
    next[12] = focalX;
    if (next.some((value, i) => value !== this.view[i])) {
      changed = true;
      this.view.set(next);
      new Float32Array(this.wasm.memory.buffer, this.camera, CAMERA_FLOATS).set(next);
      this.gpu.setCamera(cameraWorld);
    }
    if (!changed) return warnings;
    for (const { event, slots } of this.instances) {
      const over = time < event.time || time >= (event.destroyed ?? Infinity);
      for (const slot of slots.values()) {
        slot.count = this.wasm.record_count(slot.slot);
        slot.shown = false;
        if (over) this.gpu.release(slot);
      }
    }
    return warnings;
  }

  /** Before `flush`, for each slot that is drawn after an `update`. */
  show(slot: VivifyParticleSlot) {
    if (slot.shown) return;
    slot.shown = true;
    this.wasm.expand(slot.slot, this.camera);
    slot.center.fromArray(new Float32Array(this.wasm.memory.buffer, this.wasm.slot_ptr(slot.slot, 3) >>> 0, 3));
    this.gpu.draw(slot);
  }

  /** Writes the vertices of the shown slots. */
  flush() {
    const { wasm } = this;
    this.gpu.flush(({ slot }) => {
      const at = (what: number) =>
        [wasm.memory.buffer, wasm.slot_ptr(slot, what) >>> 0, wasm.slot_len(slot, what) >>> 0] as const;
      return {
        floats: new Float32Array(...at(0)),
        counts: new Uint32Array(...at(1)),
        order: new Uint32Array(...at(2)),
      };
    });
  }

  /** The live particles of a slot after `update`: each particle's center. */
  centers({ slot }: VivifyParticleSlot) {
    const count = this.wasm.record_count(slot);
    if (count === 0) return [];
    const stride = this.wasm.record_stride(slot) * 4;
    const records = new Float32Array(this.wasm.memory.buffer, this.wasm.records(slot) >>> 0, count * stride);
    return Array.from({ length: count }, (_, i) => [...records.subarray(i * stride, i * stride + 3)]);
  }

  dispose() {
    this.gpu.dispose(this.slots);
  }
}
