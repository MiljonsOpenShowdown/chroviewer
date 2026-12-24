// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-particles/src/{scene/{mod,clock,frame,simulate,records},events}.rs and crates/bsr-engine/src/env/particles.rs, changed for WebGL2/three.js
import {
  BufferAttribute,
  Color,
  DynamicDrawUsage,
  Euler,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Matrix4,
  Mesh,
  Quaternion,
  ShaderMaterial,
  Vector3,
  Vector4,
  type BufferGeometry,
  type Group,
  type Material,
  type Object3D,
} from 'three';

import { songBpmTimeToSeconds } from '../../core/beatmap/bpm';
import type { BasicEvent } from '../../core/beatmap/types';
import type { ColorScheme, Rgb } from '../../core/colors';
import { decomposeTransform } from '../../core/noodle-runtime';
import type { EnvironmentData } from '../environment/types';
import { createGameStageMaterial } from './game-material';
import { param, type GameStageMaterialContext } from './material-entry';
import { colorByte } from './particles-curves';
import type { GameParticleSystemData, PackParticleMesh, PackParticleSystem } from './particles-data';
import { GameStreams } from './particles-random';
import { ParticleSim } from './particles-sim';

/** The play time of the stage at song time 0. */
const SCENE_LEAD = 0.476;
/** The systems start 0.45 s before the song, and the emission of this one keeps its place against the song. */
const PLAY_TIME = 0.45;
const ANCHOR_SYSTEM = 'BigSmokePS';
/** Stands in for Environment.TickCount, which the systems with a random seed share. */
const TICK_SEED = 0x2545_f491;
const MAX_CAPACITY = 4096;
const GRAVITY = 9.81;
/** Center, size, two axes. */
const RECORD = 16;
/** From here on a value is a packed color of old Chroma maps. */
const RGB_VALUE = 2_000_000_000;
const NO_EVENTS: readonly BasicEvent[] = [];

const xorshift32 = (value: number) => {
  value ^= value << 13;
  value ^= value >>> 17;
  return (value ^ (value << 5)) >>> 0;
};

const floatByte = (value: number) => colorByte(Math.fround(value));

const LINEAR_BYTES = Uint8Array.from({ length: 256 }, (_, value) => {
  const gamma = value / 255;
  return colorByte(gamma <= 0.04045 ? gamma / 12.92 : ((gamma + 0.055) / 1.055) ** 2.4);
});

const SCHEME_COLORS: Partial<Record<string, keyof ColorScheme>> = {
  color0: 'environmentLeft',
  color1: 'environmentRight',
  colorW: 'environmentWhite',
  color0Boost: 'environmentLeftBoost',
  color1Boost: 'environmentRightBoost',
  colorWBoost: 'environmentWhiteBoost',
};

export interface ParticleFrame {
  songTime: number;
  songBpm: number;
  /** Song seconds per game second. */
  songSpeed: number;
  /** In time order; the same list as long as the map is the same. */
  events: (type: number) => readonly BasicEvent[] | undefined;
  colors: ColorScheme;
}

export interface GameParticles {
  /** False when both settings are off: there is nothing to update then. */
  shown: () => boolean;
  /** After the world matrices of the stage. */
  update: (frame: ParticleFrame) => void;
  setSmokeVisible: (visible: boolean) => void;
  /** All but the smoke. */
  setParticlesVisible: (visible: boolean) => void;
}

/** Where a system is, in Unity space. */
class Placement {
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  readonly scale = new Vector3();
  /** Gravity in the frame of the system. */
  readonly gravity = new Vector3();
  sizeFactor = 1;
  private readonly matrix = new Matrix4();
  private readonly inverse = new Quaternion();

  update(node: Object3D, scalingMode: number) {
    const { elements } = this.matrix.copy(node.matrixWorld);
    // Unity's z is the other way round
    for (const index of [2, 6, 8, 9, 14]) elements[index] = -(elements[index] ?? 0);
    decomposeTransform(this.matrix, this.position, this.rotation, this.scale);
    if (scalingMode === 1) this.scale.copy(node.scale);
    const { x, y, z } = this.scale;
    this.sizeFactor = scalingMode === 2 ? 1 : (x + y + z) / 3;
    this.gravity.set(0, -GRAVITY, 0).applyQuaternion(this.inverse.copy(this.rotation).invert());
    this.gravity.set(this.gravity.x / (x || 1), this.gravity.y / (y || 1), this.gravity.z / (z || 1));
  }

  /** To the world, without the position. */
  turn(point: Vector3) {
    return point.multiply(this.scale).applyQuaternion(this.rotation);
  }
}

interface System {
  sim: ParticleSim;
  node: Object3D;
  placement: Placement;
}

interface DrawnSystem extends System {
  data: GameParticleSystemData;
  parent?: System;
  capacity: number;
  mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  records: InstancedInterleavedBuffer;
  colors: InstancedBufferAttribute;
  /** The events that the gate was made from. */
  gate?: readonly BasicEvent[];
  gateSpeed?: number;
}

const position = new Vector3();
const spawn = new Vector3();
const size = new Vector3();
const axis = new Vector3();
const columns = [new Vector3(), new Vector3(), new Vector3()] as const;
const turned = new Quaternion();
const euler = new Euler();
const basis = new Matrix4();

function visibleInHierarchy(node: Object3D) {
  for (let current: Object3D | null = node; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

function particleGeometry(mesh: PackParticleMesh | undefined, capacity: number) {
  const geometry = new InstancedBufferGeometry();
  const quad = { verts: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], uv: [0, 1, 1, 1, 1, 0, 0, 0], tris: [0, 2, 1, 0, 3, 2] };
  const { verts, uv, tris } = mesh ?? quad;
  // The other winding and z than Unity
  const indices = tris.map((_, index) => tris[index % 3 === 0 ? index : index % 3 === 1 ? index + 1 : index - 1] ?? 0);
  geometry.setIndex(indices);
  geometry.setAttribute(
    'position',
    new BufferAttribute(
      Float32Array.from(verts, (value, index) => (index % 3 === 2 ? -value : value)),
      3,
    ),
  );
  geometry.setAttribute(
    'uv',
    new BufferAttribute(
      Float32Array.from(uv, (value, index) => (index % 2 === 1 ? 1 - value : value)),
      2,
    ),
  );
  const records = new InstancedInterleavedBuffer(new Float32Array(capacity * RECORD), RECORD);
  records.setUsage(DynamicDrawUsage);
  ['particleA', 'particleB', 'particleC', 'particleD'].forEach((name, index) => {
    geometry.setAttribute(name, new InterleavedBufferAttribute(records, 4, index * 4));
  });
  const colors = new InstancedBufferAttribute(new Uint8Array(capacity * 4), 4, true);
  colors.setUsage(DynamicDrawUsage);
  geometry.setAttribute('particleColor', colors);
  geometry.instanceCount = 0;
  return { geometry, records, colors };
}

function rendererParams({ renderer, modules }: PackParticleSystem) {
  const { UVModule: sheet } = modules;
  return [
    new Vector4(
      renderer.m_RenderMode,
      renderer.m_RenderAlignment,
      renderer.m_MinParticleSize,
      renderer.m_MaxParticleSize,
    ),
    new Vector4(-renderer.m_Pivot[0], -renderer.m_Pivot[1], renderer.m_LengthScale, renderer.m_VelocityScale),
    new Vector4(Math.max(sheet?.tilesX ?? 1, 1), Math.max(sheet?.tilesY ?? 1, 1), 0, 0),
  ];
}

/** ParticleSystemEventEffect: a flash fades to nothing, 1 and 5 hold, 2 and 6 flash to the same color. */
function eventColor({ colorEvent }: GameParticleSystemData, { songTime, songBpm, events, colors }: ParticleFrame) {
  if (colorEvent === undefined) return null;
  let last: BasicEvent | undefined;
  let age = 0;
  for (const event of events(colorEvent.eventType) ?? NO_EVENTS) {
    const time = songBpmTimeToSeconds(event.songBpmTime, songBpm);
    if (time > songTime) break;
    if (event.value >= RGB_VALUE) continue;
    last = event;
    age = songTime - time;
  }
  const value = last?.value ?? 0;
  const slot = colorEvent.slots[[0, 1, 2, 3, -1].includes(value) ? 0 : 1];
  const color: Rgb = colors[SCHEME_COLORS[slot] ?? 'environmentLeft'];
  const fading = Math.exp(-2 * age);
  const alpha = value === 0 ? 0 : [1, 2, 5, 6].includes(value) ? 1 : fading < 1e-4 ? 0 : fading;
  return Uint8Array.from([...color, alpha], floatByte);
}

/** The start color that a light gives (ParticleSystemLightWithId), null without a light. */
function lightColor({ uniforms }: ShaderMaterial) {
  const color = uniforms._StartColor?.value as Color | undefined;
  const alpha = uniforms._StartColorAlpha?.value as number;
  return color === undefined || alpha < 0 ? null : Uint8Array.from([color.r, color.g, color.b, alpha], floatByte);
}

function writeParticle(system: DrawnSystem, slot: number, index: number, birth: number, age: number, life: number) {
  const { sim, placement, records, colors, parent } = system;
  const { renderer, scalingMode, modules } = sim.system;
  const particle = sim.particle(index, birth);
  const x = Math.min(age / life, 1);
  sim.positionAt(particle, age, life, placement.gravity, position);
  placement.turn(position).add(parent === undefined ? placement.position : spawn);
  sim.colorAt(particle, x, colors.array as Uint8Array, slot * 4);
  if (renderer.m_ApplyActiveColorSpace) {
    for (let channel = slot * 4; channel < slot * 4 + 3; channel++) {
      colors.array[channel] = LINEAR_BYTES[colors.array[channel] ?? 0] ?? 0;
    }
  }
  const array = records.array as Float32Array;
  const at = slot * RECORD;
  position.toArray(array, at);
  sim.sizeAt(particle, x, size);
  const rotation = sim.rotationAt(particle, age);
  const frame = sim.frameAt(particle, age, x);
  array[at + 7] = frame;
  if (renderer.m_RenderMode !== 4) {
    array[at + 4] = size.x * placement.sizeFactor;
    array[at + 5] = size.y * placement.sizeFactor;
    array[at + 6] = rotation;
    if (renderer.m_RenderMode !== 0 || renderer.m_RenderAlignment !== 1) return;
    if (sim.rotation3D) {
      turned.setFromEuler(euler.set(particle.rotation.x, particle.rotation.y, 0, 'YXZ'));
    } else if (modules.ShapeModule?.alignToDirection === true) {
      const [right, up, forward] = columns;
      forward.copy(particle.direction).applyQuaternion(placement.rotation).normalize();
      if (Math.abs(forward.y) > 0.999) up.set(1, 0, 0);
      else up.set(0, 1, 0);
      right.crossVectors(up, forward).normalize();
      turned.setFromRotationMatrix(basis.makeBasis(right, up.crossVectors(forward, right), forward));
    } else {
      turned.identity();
    }
    axis
      .set(1, 0, 0)
      .applyQuaternion(turned)
      .toArray(array, at + 8);
    axis
      .set(0, 1, 0)
      .applyQuaternion(turned)
      .toArray(array, at + 12);
    return;
  }
  const { x: directionX, y: directionY } = particle.direction;
  const across = Math.hypot(directionX, directionY);
  if (sim.rotation3D) turned.setFromEuler(euler.set(particle.rotation.x, particle.rotation.y, rotation, 'YXZ'));
  // Particle.axisOfRotation: across the direction
  else if (across > 1e-6) turned.setFromAxisAngle(axis.set(-directionY / across, directionX / across, 0), rotation);
  else turned.setFromAxisAngle(axis.set(0, 0, 1), rotation);
  const local = renderer.m_RenderAlignment === 2;
  const scaled = local && scalingMode !== 2;
  columns.forEach((column, index) => {
    column.set(0, 0, 0).setComponent(index, size.getComponent(index) * (scaled ? 1 : placement.sizeFactor));
    column.applyQuaternion(turned);
    if (scaled) column.multiply(placement.scale);
    if (local) column.applyQuaternion(placement.rotation);
    column.toArray(array, at + 4 + index * 4);
  });
}

function updateSystem(system: DrawnSystem, clock: number) {
  const { sim, node, placement, parent, capacity, mesh, records, colors } = system;
  placement.update(node, sim.system.scalingMode);
  const time = clock + (parent ?? system).sim.prewarmSpan;
  let count = 0;
  const write = (index: number, birth: number, life: number) => {
    if (count < capacity) writeParticle(system, count++, index, birth, time - birth, life);
  };
  if (parent === undefined) {
    sim.visitAlive(time, write);
  } else {
    parent.placement.update(parent.node, parent.sim.system.scalingMode);
    let parents = 0;
    parent.sim.visitBorn(time - parent.sim.lifeMax - sim.lifeMax, time, (parentIndex, parentBirth, parentLife) => {
      parents++;
      sim.visitChildren(time, parentIndex, parentBirth, parentLife, (index, birth, life) => {
        const from = parent.sim.particle(parentIndex, parentBirth);
        parent.sim.positionAt(from, birth - parentBirth, parentLife, parent.placement.gravity, spawn);
        parent.placement.turn(spawn).add(parent.placement.position);
        write(index, birth, life);
      });
    });
    parent.sim.endFrame(parents);
  }
  sim.endFrame(count);
  mesh.geometry.instanceCount = count;
  if (count === 0) return;
  records.clearUpdateRanges();
  records.addUpdateRange(0, count * RECORD);
  records.needsUpdate = true;
  colors.clearUpdateRanges();
  colors.addUpdateRange(0, count * 4);
  colors.needsUpdate = true;
}

/**
 * The particle systems of a stage of the game look. The meshes hang on the root, for their shader works in the world:
 * the node of a system only places it. Every system gets its own material, put with the materials of its object, so
 * that the lights of the stage find it.
 */
export function buildGameParticles(
  data: EnvironmentData,
  context: GameStageMaterialContext,
  root: Group,
  nodes: readonly Object3D[],
  objectShaderMaterials: ShaderMaterial[][],
  geometries: Map<string, BufferGeometry>,
  materials: Set<Material>,
): GameParticles | undefined {
  const streams = new GameStreams();
  const found = data.objects.flatMap(({ components }, index) =>
    (components?.ParticleSystem ?? []).map((particles) => ({ index, particles })),
  );
  if (found.length === 0) return undefined;
  const childLinks = new Set(
    found.flatMap(({ particles }) =>
      (particles.system.modules.SubModule?.subEmitters ?? []).flatMap(({ link }) => link ?? []),
    ),
  );
  let clockOffset = SCENE_LEAD;
  const systems = found.flatMap(({ index, particles }) => {
    const node = nodes[index];
    if (node === undefined) return [];
    const { link, seedScript, randomSeed } = particles.system;
    const fixed = seedScript?.enabled !== true || !seedScript.useRandom;
    const seed = fixed ? (seedScript?.enabled === true ? seedScript.seed : randomSeed) : xorshift32(TICK_SEED);
    const isChild = link !== undefined && childLinks.has(link);
    const sim = new ParticleSim(particles.system, { seed: seed >>> 0, fixed }, isChild, streams);
    if (node.name === ANCHOR_SYSTEM && sim.rate > 0) {
      clockOffset = PLAY_TIME + Math.floor((SCENE_LEAD - PLAY_TIME) * sim.rate + 0.5) / sim.rate;
    }
    return [{ index, particles, sim, node, placement: new Placement(), isChild }];
  });
  for (const { sim } of systems) sim.startSequence(PLAY_TIME, clockOffset);

  const drawn = systems.flatMap(({ index, particles, sim, node, placement, isChild }): DrawnSystem[] => {
    const { material: key, system } = particles;
    const game = key === null ? undefined : data.materials[key]?.game;
    const built = game === undefined ? null : createGameStageMaterial(game, context);
    if (game === undefined || built === null) return [];
    const parent = isChild
      ? systems.find((other) =>
          other.particles.system.modules.SubModule?.subEmitters.some(({ link }) => link === system.link),
        )
      : undefined;
    const { material } = built;
    material.defines.CP_PARTICLE = '1';
    material.uniforms._ParticleParams = { value: rendererParams(system) };
    // Not in the shader: a light writes them, the simulation reads them
    material.uniforms._StartColor = { value: new Color() };
    material.uniforms._StartColorAlpha = { value: -1 };
    objectShaderMaterials[index]?.push(material);
    materials.add(material);
    const capacity = Math.min(Math.max(sim.capacity(parent?.sim), 1), MAX_CAPACITY);
    const { geometry, records, colors } = particleGeometry(particles.mesh, capacity);
    geometries.set(`particles:${String(index)}`, geometry);
    const mesh = new Mesh(geometry, material);
    mesh.name = `${node.name}:particles`;
    mesh.userData.environmentLayer = data.objects[index]?.layer;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = built.renderOrder + 100_000 * Math.min(Math.max(system.renderer.m_SortingOrder, 0), 10);
    const softFactor = material.uniforms._SoftFactor;
    if (softFactor !== undefined) {
      const factor = param(game.entry, '_SoftFactor', 1);
      mesh.onBeforeRender = (renderer) => {
        softFactor.value = context.sceneDepth?.capture(renderer) === true ? factor : 0;
      };
    }
    root.add(mesh);
    return [{ data: particles, sim, node, placement, parent, capacity, mesh, records, colors }];
  });

  let smokeVisible = false;
  let particlesVisible = false;
  const isShown = ({ data: { smoke } }: DrawnSystem) => (smoke ? smokeVisible : particlesVisible);
  // An update shows the others
  const hideOthers = () => {
    for (const system of drawn) if (!isShown(system)) system.mesh.visible = false;
  };
  return {
    shown: () => drawn.some(isShown),
    update(frame) {
      const clock = frame.songTime / frame.songSpeed + clockOffset;
      for (const system of drawn) {
        const { mesh, node, sim, data: particles } = system;
        if (!isShown(system)) continue;
        mesh.visible = visibleInHierarchy(node);
        if (!mesh.visible) continue;
        if (particles.gateEventType !== undefined) {
          const events = frame.events(particles.gateEventType) ?? NO_EVENTS;
          if (system.gate !== events || system.gateSpeed !== frame.songSpeed) {
            const start = clockOffset + sim.prewarmSpan;
            sim.setGate(
              events
                .filter(({ value }) => value < RGB_VALUE)
                .map((event) => [
                  songBpmTimeToSeconds(event.songBpmTime, frame.songBpm) / frame.songSpeed + start,
                  event.value === 1,
                ]),
            );
            system.gate = events;
            system.gateSpeed = frame.songSpeed;
          }
        }
        sim.colorOverride = eventColor(particles, frame) ?? lightColor(mesh.material);
        updateSystem(system, clock);
      }
    },
    setSmokeVisible(visible) {
      smokeVisible = visible;
      hideOthers();
    },
    setParticlesVisible(visible) {
      particlesVisible = visible;
      hideOthers();
    },
  };
}
