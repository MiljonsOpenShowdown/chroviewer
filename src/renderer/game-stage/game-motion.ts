// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/{frame,node_effects,scene_setup}.rs,
// changed for WebGL2/three.js: what moves the objects of a stage of the game look. The math stays in the game's space,
// where z points away
import { Euler, Quaternion, Vector3, type Object3D } from 'three';

import type { BasicEvent } from '../../core/beatmap/types';
import type { MapRenderData } from '../../core/placement/map-render-data';
import type { EnvironmentRingGroup, EnvironmentRotation } from '../environment/environment-runtime';
import type { EnvironmentData } from '../environment/types';
import { Floating, Movement, SinMove, SmoothStep, timedEvents } from './game-effects';
import type { GameGroups } from './game-groups';
import { laserAngle, pairLaserSpin, singleLaserSpin, type LaserEvents } from './game-lasers';
import { GameRings } from './game-rings';
import {
  applyLegacyAnimation,
  collectLegacyAnimations,
  type LegacyAnimation,
  type LegacyAnimationData,
} from './legacy-animation';
import type { PackExtras, PackGroupTransform, Quat } from './pack-format';
import { mapLaneMotion, type ChevronSlots, type LaneMotion } from './spawn-rotation';
import { frameBefore, type StageClock } from './stage-clock';

export interface GameMotionData extends Pick<
  PackExtras,
  'laserRot' | 'smoothStep' | 'moveEvent' | 'sinMove' | 'floating'
> {
  /** The rotation in the world that a laser starts from. */
  start: Quat;
  /** How far the parent of the object is from its ring along z, for an object of a ring of the scene. */
  ringDepth?: number;
  rotations?: (PackGroupTransform & { count: number })[];
  translations?: (PackGroupTransform & {
    count: number;
    limits: [number, number];
    distributionLimits: [number, number];
  })[];
  animation?: LegacyAnimationData;
  /** The copy of the chevron that it is. */
  chevron?: number;
  /** Turns in the world with the HUD. */
  hudRotation?: { smooth: number };
}

interface MotionNode {
  target: Object3D;
  data: GameMotionData | null;
  /** Where the object rests, in the game's space. */
  position: Vector3;
  rotation: Quaternion;
  /** The ring that the object is or belongs to. */
  ring?: { group: number; index: number; root: boolean };
}

export interface GameMotion {
  nodes: MotionNode[];
  ringGroups: EnvironmentRingGroup[];
  animations: LegacyAnimation[];
  chevrons: { target: Object3D; copy: number }[];
  /** The lasers for the menu, where no events move them. */
  menuRotations: EnvironmentRotation[];
}

interface Pose {
  position: Vector3;
  rotation: Quaternion;
}

type MotionStep = (pose: Pose, seconds: number) => void;

interface DrivenNode {
  node: MotionNode;
  steps: MotionStep[];
  moves: boolean;
  turns: boolean;
}

const AXES = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) };
const AXIS_INDEX = { x: 0, y: 1, z: 2 } as const;
const DEG_TO_RAD = Math.PI / 180;
/** How long after the last event a laser can still ask for the depth of its ring. */
const HISTORY_TAIL = 10;

export function collectGameMotion(
  data: EnvironmentData,
  nodes: readonly Object3D[],
  ringGroups: EnvironmentRingGroup[],
): GameMotion {
  const ringOf = new Map<Object3D, { group: number; index: number }>();
  ringGroups.forEach(({ rings }, group) => {
    rings.forEach(({ target }, index) => ringOf.set(target, { group, index }));
  });
  const menuRotations: EnvironmentRotation[] = [];
  const motionNodes = data.objects.flatMap((object, objectIndex): MotionNode[] => {
    const target = nodes[objectIndex];
    const motion = object.components?.GameMotion?.[0];
    if (target === undefined || (motion === undefined && !ringOf.has(target))) return [];
    let ring: MotionNode['ring'];
    for (let index = objectIndex; index >= 0 && ring === undefined; index = data.objects[index]?.parent ?? -1) {
      const node = nodes[index];
      const found = node === undefined ? undefined : ringOf.get(node);
      if (found !== undefined) ring = { ...found, root: index === objectIndex };
    }
    for (const { rotId, eventType, axis, speedMult, startAngle, randomSign, pair } of motion?.laserRot ?? []) {
      menuRotations.push({
        target,
        eventType,
        startRotation: target.quaternion.toArray(),
        axis: [-axis[0], -axis[1], axis[2]],
        speedMultiplier: speedMult,
        seed: rotId,
        pair: pair == null ? undefined : { mirrored: randomSign === -1, startAngle },
      });
    }
    const { x, y, z } = target.position;
    const { x: qx, y: qy, z: qz, w } = target.quaternion;
    return [
      {
        target,
        data: motion ?? null,
        position: new Vector3(x, y, -z),
        rotation: new Quaternion(-qx, -qy, qz, w),
        ring,
      },
    ];
  });
  return {
    nodes: motionNodes,
    ringGroups,
    animations: collectLegacyAnimations(data, nodes),
    chevrons: motionNodes.flatMap(({ target, data: motion }) =>
      motion?.chevron === undefined ? [] : [{ target, copy: motion.chevron }],
    ),
    menuRotations,
  };
}

export interface MotionSource {
  data: MapRenderData;
  groups: GameGroups;
  eventSeconds: (event: BasicEvent) => number;
  eventsForType: (eventType: number) => readonly BasicEvent[];
  clock: StageClock;
  chevrons?: ChevronSlots;
  lane?: { ahead: number; smooth: number };
}

/** Moves a stage as a function of the song time alone. */
export class GameMotionRuntime {
  private readonly rings: GameRings[];
  private readonly driven: DrivenNode[];
  private readonly pose: Pose = { position: new Vector3(), rotation: new Quaternion() };
  private readonly turn = new Quaternion();
  private readonly angles = new Euler();
  private readonly offset = new Vector3();
  private readonly lane: LaneMotion | null;

  constructor(
    private readonly motion: GameMotion,
    private readonly source: MotionSource,
  ) {
    const { data, eventSeconds, eventsForType, clock } = source;
    const chroma = data.lightEvents.some(({ customData }) => customData !== undefined);
    this.rings = motion.ringGroups.map(
      (group) =>
        new GameRings(
          group,
          group.rings.map((ring) => (movedByChroma(ring) ? ring.positionOffset[2] : ring.initialPosition)),
          { forType: eventsForType, seconds: eventSeconds, speed: clock.speed, chroma },
        ),
    );
    const lasers: LaserEvents = { forType: eventsForType, seconds: eventSeconds, clock, chroma };
    const hudSmooth = motion.nodes.flatMap(({ data: node }) => node?.hudRotation?.smooth ?? []);
    this.lane =
      source.lane === undefined || hudSmooth.length === 0
        ? null
        : mapLaneMotion(data, clock.speed, { ...source.lane, hudSmooth });
    this.driven = this.driveNodes(lasers);
  }

  update(seconds: number) {
    for (const rings of this.rings) rings.advance(seconds);
    this.lane?.advance(seconds);
    const { position, rotation } = this.pose;
    for (const { node, steps, moves, turns } of this.driven) {
      const { target } = node;
      position.copy(node.position);
      rotation.copy(node.rotation);
      for (const step of steps) step(this.pose, seconds);
      let changed = false;
      if (moves) {
        const depth = -position.z;
        changed = target.position.x !== position.x || target.position.y !== position.y || target.position.z !== depth;
        if (changed) target.position.set(position.x, position.y, depth);
      }
      if (turns) {
        const { quaternion } = target;
        const { x, y, z, w } = rotation;
        if (quaternion.x !== -x || quaternion.y !== -y || quaternion.z !== z || quaternion.w !== w) {
          quaternion.set(-x, -y, z, w);
          changed = true;
        }
      }
      if (changed) target.updateMatrix();
    }
    for (const { target, copy } of this.motion.chevrons) {
      target.visible = (this.source.chevrons?.amounts[copy] ?? 0) > 0;
      if (!target.visible) continue;
      target.quaternion.setFromAxisAngle(AXES.y, -(this.source.chevrons?.rotations[copy] ?? 0) * DEG_TO_RAD);
      target.updateMatrix();
    }
    for (const animation of this.motion.animations) {
      applyLegacyAnimation(animation, seconds, this.source.clock.speed);
    }
  }

  private driveNodes(lasers: LaserEvents) {
    const { data, groups, eventSeconds, eventsForType, clock } = this.source;
    const timed = new Map<number, ReturnType<typeof timedEvents>>();
    const eventsOf = (type: number) => {
      const events = timed.get(type) ?? timedEvents(eventsForType(type), eventSeconds);
      timed.set(type, events);
      return events;
    };
    const smoothSteps = new Map<number, SmoothStep>();
    const movements = new Map<number, Movement>();
    const pairTypes = new Map<number, Set<number>>();
    for (const { rotId, eventType, pair } of this.motion.nodes.flatMap((node) => node.data?.laserRot ?? [])) {
      if (pair != null) pairTypes.set(rotId, (pairTypes.get(rotId) ?? new Set()).add(eventType));
    }
    let hudNodes = 0;
    const depthHistories = new Map<GameRings, Float32Array>();
    const lastEvent = data.lightEvents[data.lightEvents.length - 1];
    const historyEnd = (lastEvent === undefined ? 0 : eventSeconds(lastEvent)) + HISTORY_TAIL;
    const effectDepth = ({ ring, data: motion }: MotionNode, fallback: number) => {
      const rings = ring === undefined ? undefined : this.rings[ring.group];
      const ringDepth = motion?.ringDepth;
      if (ring === undefined || rings === undefined || ringDepth === undefined) return () => fallback;
      const history = depthHistories.get(rings) ?? rings.depthHistory(historyEnd);
      depthHistories.set(rings, history);
      return (seconds: number) =>
        Math.fround(rings.depthAt(history, ring.index, frameBefore(clock, seconds)) + ringDepth);
    };

    return this.motion.nodes.flatMap((node): DrivenNode[] => {
      const { data: motion, ring } = node;
      const driven: DrivenNode = { node, steps: [], moves: false, turns: false };
      const move = (step: MotionStep) => {
        driven.steps.push(step);
        driven.moves = true;
      };
      const turn = (step: MotionStep) => {
        driven.steps.push(step);
        driven.turns = true;
      };
      if (ring?.root === true) {
        const step = this.ringStep(ring.group, ring.index);
        if (step !== undefined) {
          move(step);
          driven.turns = true;
        }
      }
      if (motion === null) return driven.steps.length === 0 ? [] : [driven];
      const start = new Quaternion(...motion.start);
      for (const laser of motion.laserRot ?? []) {
        const axis = new Vector3(...laser.axis);
        const { pair } = laser;
        if (pair == null) {
          const spin = singleLaserSpin(laser, lasers);
          axis.normalize();
          turn(({ rotation }, seconds) => {
            if (seconds >= spin.firstReset) rotation.copy(start);
            rotation.multiply(this.turn.setFromAxisAngle(axis, laserAngle(spin, seconds) * DEG_TO_RAD));
          });
          continue;
        }
        const types = pairTypes.get(laser.rotId) ?? [];
        const spin = pairLaserSpin(laser, pair, types, lasers, effectDepth(node, pair.effectZ));
        turn(({ rotation }, seconds) => {
          const angle = laserAngle(spin, seconds) * DEG_TO_RAD;
          this.angles.set(axis.x * angle, axis.y * angle, axis.z * angle, 'YXZ');
          rotation.copy(start).multiply(this.turn.setFromEuler(this.angles));
        });
      }
      const { lane } = this;
      if (motion.hudRotation !== undefined && lane !== null) {
        const hudNode = hudNodes++;
        const parentInverse = node.rotation.clone().multiply(start.clone().invert());
        turn(({ rotation }) => {
          this.turn.setFromAxisAngle(AXES.y, lane.hudAngle(hudNode) * DEG_TO_RAD);
          rotation.copy(parentInverse).multiply(this.turn);
        });
      }
      for (const tag of motion.smoothStep ?? []) {
        const effect = smoothSteps.get(tag.effectId) ?? new SmoothStep(tag, eventsOf(tag.eventType));
        smoothSteps.set(tag.effectId, effect);
        move(({ position }, seconds) => effect.apply(seconds, tag.index ?? 0, node.position, position));
      }
      for (const tag of motion.moveEvent ?? []) {
        const effect = movements.get(tag.moveId) ?? new Movement(tag, eventsOf(tag.eventType));
        movements.set(tag.moveId, effect);
        move(({ position }, seconds) => effect.addTo(position.copy(node.position), seconds));
      }
      const [swing] = motion.sinMove ?? [];
      if (swing !== undefined) {
        const switches = (swing.switchEvent ?? -1) < 0 ? [] : eventsOf(swing.switchEvent ?? -1);
        const effect = new SinMove(swing, eventsOf(swing.eventType), switches, clock);
        move(({ position }, seconds) => effect.addTo(position.copy(node.position), seconds));
      }
      if (motion.floating !== undefined) {
        const effect = new Floating(motion.floating, clock.speed);
        move(({ position, rotation }, seconds) => {
          position.copy(node.position).add(effect.offset(seconds, this.offset).applyQuaternion(rotation));
        });
      }
      motion.rotations?.forEach(({ groupId, count, axis, elementId, mirror }, index) => {
        const timeline = groups.rotation(groupId, count, AXIS_INDEX[axis], elementId);
        const factor = mirror ? -DEG_TO_RAD : DEG_TO_RAD;
        turn(({ rotation }, seconds) => {
          this.turn.setFromAxisAngle(AXES[axis], timeline.at(seconds) * factor);
          if (index === 0) rotation.copy(this.turn);
          else rotation.multiply(this.turn);
        });
      });
      motion.translations?.forEach((tag, index) => {
        const { groupId, count, axis, elementId, mirror, limits, distributionLimits } = tag;
        const axisIndex = AXIS_INDEX[axis];
        const timeline = groups.translation(groupId, count, axisIndex, elementId, mirror, limits, distributionLimits);
        move(({ position }, seconds) => {
          if (index === 0) position.set(0, 0, 0);
          position[axis] = timeline.at(seconds);
        });
      });
      return driven.steps.length === 0 ? [] : [driven];
    });
  }

  private ringStep(group: number, index: number): MotionStep | undefined {
    const rings = this.rings[group];
    const ring = this.motion.ringGroups[group]?.rings[index];
    if (rings === undefined || ring === undefined) return undefined;
    const [x, y, z] = ring.positionOffset;
    const moved = movedByChroma(ring);
    const turned = ring.turnedByChroma === true;
    return ({ position, rotation }) => {
      this.turn.setFromAxisAngle(AXES.z, rings.rotation(index) * DEG_TO_RAD);
      // Chroma's own place for a ring stays, and the ring moves and turns from there
      if (!turned) rotation.identity();
      if (moved) position.add(this.offset.set(0, 0, rings.depth(index) - z).applyQuaternion(rotation));
      else if (turned)
        position
          .set(0, 0, rings.depth(index) - z)
          .applyQuaternion(rotation)
          .add(this.offset.set(x, y, z));
      else position.set(x, y, rings.depth(index));
      rotation.multiply(this.turn);
    };
  }
}

const movedByChroma = (ring: EnvironmentRingGroup['rings'][number]) => ring.movedByChroma === true;
