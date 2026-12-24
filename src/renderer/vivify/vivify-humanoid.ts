// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-vivify/src/runtime/humanoid.rs, changed for WebGL2/three.js
// (the hips follow the centre of mass of the pose, the twists are split between two bones, and clips have root motion)
import { Matrix4, Quaternion, Vector3 } from 'three';

import type { VivifyAvatar, VivifyNode, VivifyRootMotionSettings } from './pack';

/**
 * Human values: 0-6 where the clip moves the Animator's transform (position, rotation), 7-13 the body's position (in
 * units of the avatar's scale) and rotation, 14-41 the foot and hand goals, 42-136 the muscles in the order of
 * HumanTrait.MuscleName. The goals only move limbs where a state has Foot IK or a script calls SetIKPosition.
 */
export const HUMAN_VALUES = 137;
export const BODY = 7;
const LEFT_FOOT = 14;
const RIGHT_FOOT = 21;
const MUSCLES = 42;

const [HIPS, LEFT_UPPER_LEG, RIGHT_UPPER_LEG, SPINE, LEFT_UPPER_ARM, RIGHT_UPPER_ARM] = [0, 1, 2, 7, 14, 15];

/** Per body bone the muscles on its x (twist), y and z axes, -1: none. */
const BODY_MUSCLES = [
  [-1, -1, -1], // Hips
  [23, 22, 21], // LeftUpperLeg
  [31, 30, 29], // RightUpperLeg
  [25, -1, 24], // LeftLowerLeg
  [33, -1, 32], // RightLowerLeg
  [-1, 27, 26], // LeftFoot
  [-1, 35, 34], // RightFoot
  [2, 1, 0], // Spine
  [5, 4, 3], // Chest
  [8, 7, 6], // UpperChest
  [11, 10, 9], // Neck
  [14, 13, 12], // Head
  [-1, 38, 37], // LeftShoulder
  [-1, 47, 46], // RightShoulder
  [41, 40, 39], // LeftUpperArm
  [50, 49, 48], // RightUpperArm
  [43, -1, 42], // LeftLowerArm
  [52, -1, 51], // RightLowerArm
  [-1, 45, 44], // LeftHand
  [-1, 54, 53], // RightHand
  [-1, -1, 28], // LeftToes
  [-1, -1, 36], // RightToes
  [-1, 16, 15], // LeftEye
  [-1, 18, 17], // RightEye
  [-1, 20, 19], // Jaw
] as const;

/** Unity's mass per body bone up to the toes. The mass of a bone that the avatar lacks goes to its parent. */
const MASSES = [12, 10, 10, 4, 4, 0.8, 0.8, 2.5, 12, 12, 1, 4, 0.5, 0.5, 2, 2, 1.5, 1.5, 0.5, 0.5, 0.2, 0.2];
const TOTAL_MASS = 82.5;
const PARENTS = [-1, 0, 0, 1, 2, 3, 4, 0, 7, 8, 9, 10, 9, 9, 12, 13, 14, 15, 16, 17, 5, 6];

/** The joints whose middle is the centre of a bone, where that is not the joint itself. */
const CENTERS = new Map([
  [HIPS, [1, 2, 7]],
  [1, [1, 3]],
  [2, [2, 4]],
  [3, [3, 5]],
  [4, [4, 6]],
  [10, [10, 11]],
  [12, [12, 14]],
  [13, [13, 15]],
  [14, [14, 16]],
  [15, [15, 17]],
  // not the elbow: only so the avatars' own body positions come out
  [16, [14, 18]],
  [17, [17, 19]],
]);

/** A bone and the one below it that takes TWIST_SHARE of its twist. */
const TWISTS = new Map([
  [1, 3],
  [2, 4],
  [3, 5],
  [4, 6],
  [14, 16],
  [15, 17],
  [16, 18],
  [17, 19],
]);
/** The avatar's Upper Arm, Lower Arm, Upper Leg and Lower Leg Twist, by default. The pack has no other value. */
const TWIST_SHARE = 0.5;

interface Twist {
  /** The avatar node that takes a share of the twist. */
  node: number;
  /** From the axes of the twist to the space of that bone. */
  axes: Quaternion;
}

interface Bone {
  node: number;
  muscles: readonly [number, number, number];
  pre: Quaternion;
  post: Quaternion;
  /** The angle at 1 and at -1 per axis, in radians. */
  max: readonly number[];
  min: readonly number[];
  twist: Twist | null;
}

interface Placement {
  position: Vector3;
  rotation: Quaternion;
}

interface LocalPose {
  position: Float32Array;
  rotation: Float32Array;
  scale: Float32Array;
}

const placement = (): Placement => ({ position: new Vector3(), rotation: new Quaternion() });

const work = placement();
const inverse = new Quaternion();
const taken = new Quaternion();
const [side, up, front] = [new Vector3(), new Vector3(), new Vector3()];
const basis = new Matrix4();

/** The turn around y: Unity's projection of a rotation on the ground plane. */
const heading = (out: Quaternion, rotation: Quaternion) => out.set(0, rotation.y, 0, rotation.w).normalize();

function readPlacement(values: ArrayLike<number>, at: number, out: Placement) {
  out.position.fromArray(values, at);
  out.rotation.fromArray(values, at + 3).normalize();
}

/** What a clip without settings gets: the character starts at its Animator, on its feet, and that does not move. */
const DEFAULT_SETTINGS: VivifyRootMotionSettings = {
  bake_orientation: true,
  bake_position_y: true,
  bake_position_xz: true,
  keep_original_orientation: false,
  keep_original_position_y: false,
  keep_original_position_xz: false,
  height_from_feet: true,
};

/** Splits the body of a clip in the part that moves the Animator's transform and the pose relative to it. */
export class VivifyRootMotion {
  /** What the import settings take as the Animator's place at the clip's start. */
  private readonly origin = placement();
  private readonly start = placement();
  private readonly loop = placement();
  private readonly body = placement();
  private readonly motion = placement();
  private readonly y: number;
  private readonly xz: number;

  /** first and last: the human values at the clip's start and stop. */
  constructor(
    first: ArrayLike<number>,
    last: ArrayLike<number>,
    private readonly applied: boolean,
    private readonly settings: VivifyRootMotionSettings = DEFAULT_SETTINGS,
  ) {
    this.y = settings.bake_position_y ? 0 : 1;
    this.xz = settings.bake_position_xz ? 0 : 1;
    const { origin, body, start } = this;
    readPlacement(first, BODY, body);
    if (!settings.keep_original_orientation) heading(origin.rotation, body.rotation);
    if (!settings.keep_original_position_xz) origin.position.set(body.position.x, 0, body.position.z);
    if (settings.height_from_feet) {
      const foot = (at: number) => side.fromArray(first, at).applyQuaternion(body.rotation).y;
      origin.position.y = body.position.y + Math.min(foot(LEFT_FOOT), foot(RIGHT_FOOT));
    } else if (!settings.keep_original_position_y) origin.position.y = body.position.y;
    this.place(first);
    start.position.copy(body.position);
    heading(start.rotation, body.rotation).invert();
    this.place(last);
    this.move();
    this.loop.position.copy(this.motion.position);
    this.loop.rotation.copy(this.motion.rotation);
  }

  /** Changes the root and body values of a pose of the clip that has played some whole loops before. */
  apply(values: Float32Array, loops: number) {
    const { body, motion, loop } = this;
    this.place(values);
    this.move();
    inverse.copy(motion.rotation).invert();
    body.position.sub(motion.position).applyQuaternion(inverse).toArray(values, BODY);
    body.rotation.premultiply(inverse).toArray(values, BODY + 3);
    if (!this.applied) {
      motion.position.set(0, 0, 0);
      motion.rotation.identity();
    } else {
      for (let i = 0; i < loops; i++) {
        motion.position.applyQuaternion(loop.rotation).add(loop.position);
        motion.rotation.premultiply(loop.rotation);
      }
    }
    motion.position.toArray(values, 0);
    motion.rotation.toArray(values, 3);
  }

  /** The body relative to the origin. */
  private place(values: ArrayLike<number>) {
    const { body, origin } = this;
    readPlacement(values, BODY, body);
    inverse.copy(origin.rotation).invert();
    body.position.sub(origin.position).applyQuaternion(inverse);
    body.rotation.premultiply(inverse);
  }

  /** How far the body has moved the Animator since the start. */
  private move() {
    const { body, motion, start, y, xz } = this;
    if (this.settings.bake_orientation) motion.rotation.identity();
    else heading(motion.rotation, body.rotation).multiply(start.rotation);
    motion.position
      .set(-start.position.x * xz, -start.position.y * y, -start.position.z * xz)
      .applyQuaternion(motion.rotation);
    motion.position.x += body.position.x * xz;
    motion.position.y += body.position.y * y;
    motion.position.z += body.position.z * xz;
  }
}

/** The bones of one Animator with a humanoid avatar. */
export class VivifyHumanoid {
  /** Muscles at 0 and the body where the avatar has it. */
  readonly rest = new Float32Array(HUMAN_VALUES);
  private readonly bones: Bone[] = [];
  /** By avatar node: the prefab's node, -1 where it has none. */
  private readonly targets: number[];
  private readonly locals: Quaternion[];
  private readonly globals: (Placement & { scale: Vector3 })[];
  /** The avatar nodes that the centre of mass needs, parents first. */
  private readonly placed: number[];
  /** By avatar node: its share of the centre of mass. */
  private readonly weights: number[];
  /** The upmost bone of the spine and, in its space, what the model of the masses lacks to the avatar's own centre. */
  private readonly chest: number;
  private readonly offset = new Vector3();
  /** The prefab's nodes between the Animator and the hips, from the top. */
  private readonly above: number[] = [];
  private readonly mass = placement();
  private readonly body = placement();

  constructor(
    private readonly avatar: VivifyAvatar,
    nodes: readonly VivifyNode[],
    private readonly node: number,
    paths: ReadonlyMap<number, number>,
  ) {
    const { body } = avatar;
    this.targets = avatar.nodes.map(({ path }) => paths.get(path) ?? -1);
    this.locals = avatar.nodes.map(({ q }) => new Quaternion(...q));
    this.globals = avatar.nodes.map(() => ({ ...placement(), scale: new Vector3(1, 1, 1) }));
    this.rest[6] = 1;
    this.rest.set(
      avatar.root_t.map((value) => value / avatar.scale),
      BODY,
    );
    this.rest.set(avatar.root_q, BODY + 3);

    BODY_MUSCLES.forEach((muscles, bone) => {
      if (bone !== HIPS) this.addBone(body[bone], muscles, body[TWISTS.get(bone) ?? -1]);
    });
    avatar.hands.forEach((hand, right) => {
      for (let finger = 0; finger < 5; finger++) {
        // per finger: 1 Stretched, Spread, 2 Stretched, 3 Stretched
        const first = 55 + 20 * right + 4 * finger;
        this.addBone(hand[finger * 3], [-1, first + 1, first]);
        this.addBone(hand[finger * 3 + 1], [-1, -1, first + 2]);
        this.addBone(hand[finger * 3 + 2], [-1, -1, first + 3]);
      }
    });

    this.weights = this.shareMasses();
    const needed = new Set<number>();
    this.weights.forEach((weight, k) => {
      for (let own = weight > 0 ? k : -1; own >= 0; own = avatar.nodes[own]?.parent ?? -1) needed.add(own);
    });
    this.placed = [...needed].sort((a, b) => a - b);
    this.chest = [9, 8].map((bone) => body[bone] ?? -1).find((k) => k >= 0) ?? body[SPINE] ?? 0;
    this.placeSkeleton();
    this.offset.set(...avatar.root_t).sub(this.mass.position);
    const chest = this.globals[this.chest];
    if (chest !== undefined) this.offset.applyQuaternion(inverse.copy(chest.rotation).invert());

    const hips = this.targets[body[HIPS] ?? -1] ?? -1;
    for (let k = nodes[hips]?.parent ?? null; k !== null && k !== node; k = nodes[k]?.parent ?? null)
      this.above.unshift(k);
  }

  /** Writes the local transforms of the bones, and the Animator's own where the clip moves it. */
  apply(values: Float32Array, pose: LocalPose) {
    const { avatar, bones, locals, targets, node, mass, body } = this;
    this.pose(values);
    for (let i = 0; i < bones.length; i++) {
      const k = bones[i]?.node ?? -1;
      const target = targets[k] ?? -1;
      if (target >= 0) locals[k]?.toArray(pose.rotation, target * 4);
    }

    readPlacement(values, 0, body);
    work.rotation.fromArray(pose.rotation, node * 4);
    body.position.multiplyScalar(avatar.scale).multiply(side.fromArray(pose.scale, node * 3));
    body.position
      .applyQuaternion(work.rotation)
      .add(side.fromArray(pose.position, node * 3))
      .toArray(pose.position, node * 3);
    work.rotation.multiply(body.rotation).toArray(pose.rotation, node * 4);

    const hips = avatar.body[HIPS] ?? -1;
    const target = targets[hips] ?? -1;
    const global = this.globals[hips];
    if (target < 0 || global === undefined) return;
    this.placeSkeleton();
    readPlacement(values, BODY, body);
    // the hips keep their place in the body, and the body goes to the clip's
    body.rotation.multiply(inverse.copy(mass.rotation).invert());
    work.position
      .copy(global.position)
      .sub(mass.position)
      .applyQuaternion(body.rotation)
      .addScaledVector(body.position, avatar.scale);
    work.rotation.multiplyQuaternions(body.rotation, global.rotation);
    for (let i = 0; i < this.above.length; i++) {
      const k = this.above[i] ?? 0;
      inverse
        .fromArray(pose.rotation, k * 4)
        .normalize()
        .invert();
      work.position
        .sub(side.fromArray(pose.position, k * 3))
        .applyQuaternion(inverse)
        .divide(side.fromArray(pose.scale, k * 3));
      work.rotation.premultiply(inverse);
    }
    work.position.toArray(pose.position, target * 3);
    work.rotation.toArray(pose.rotation, target * 4);
  }

  private addBone(node = -1, muscles: readonly [number, number, number], below = -1) {
    const { avatar } = this;
    const axes = avatar.axes[avatar.nodes[node]?.axes ?? -1];
    if (axes === undefined) return;
    const post = new Quaternion(...axes.post);
    let twist: Twist | null = null;
    // pose() sets the bone below anew each time only where it has axes too
    if (avatar.axes[avatar.nodes[below]?.axes ?? -1] !== undefined) {
      const between = new Quaternion();
      for (let k = avatar.nodes[below]?.parent ?? -1; k >= 0 && k !== node; k = avatar.nodes[k]?.parent ?? -1)
        between.premultiply(this.locals[k] ?? inverse.identity());
      twist = { node: below, axes: between.invert().multiply(post) };
    }
    this.bones.push({
      node,
      muscles,
      pre: new Quaternion(...axes.pre),
      post: post.clone().invert(),
      max: axes.max.map((limit, k) => limit * (axes.sgn[k] ?? 1)),
      min: axes.min.map((limit, k) => limit * (axes.sgn[k] ?? 1)),
      twist,
    });
  }

  private shareMasses() {
    const { body, nodes } = this.avatar;
    const has = (bone: number) => (body[bone] ?? -1) >= 0;
    const masses = [...MASSES];
    for (let bone = masses.length - 1; bone > 0; bone--) {
      if (has(bone)) continue;
      const parent = PARENTS[bone] ?? 0;
      masses[parent] = (masses[parent] ?? 0) + (masses[bone] ?? 0);
      masses[bone] = 0;
    }
    const spine = [SPINE, 8, 9].filter(has);
    const weights = nodes.map(() => 0);
    masses.forEach((mass, bone) => {
      if (mass === 0) return;
      const place = spine.indexOf(bone);
      let joints = CENTERS.get(bone) ?? [bone];
      if (place >= 0) joints = place < spine.length - 1 ? [bone, spine[place + 1] ?? bone] : [bone, 10, 12, 13];
      joints = joints.filter(has);
      for (const joint of joints) {
        const k = body[joint] ?? 0;
        weights[k] = (weights[k] ?? 0) + mass / joints.length / TOTAL_MASS;
      }
    });
    return weights;
  }

  /** The local rotations for the muscles. */
  private pose(values: Float32Array) {
    const { bones, locals } = this;
    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i];
      const local = locals[bone?.node ?? -1];
      if (bone === undefined || local === undefined) continue;
      const angle = angleOf(values, bone, 0);
      const x = Math.tan((bone.twist === null ? angle : angle * (1 - TWIST_SHARE)) / 2);
      const y = Math.tan(angleOf(values, bone, 1) / 2);
      const z = Math.tan(angleOf(values, bone, 2) / 2);
      // the swing around y and z after the twist around x
      local.set(x, y + x * z, z - x * y, 1).normalize();
      local.premultiply(bone.pre).multiply(bone.post);
    }
    // the rest of a twist turns the bone below, so that the hands and feet get all of it
    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i];
      const twist = bone?.twist;
      if (bone === undefined || twist == null) continue;
      const half = (angleOf(values, bone, 0) * TWIST_SHARE) / 2;
      taken
        .set(Math.sin(half), 0, 0, Math.cos(half))
        .premultiply(twist.axes)
        .multiply(inverse.copy(twist.axes).invert());
      locals[twist.node]?.premultiply(taken);
    }
  }

  /** The placements of the avatar's nodes, with the hips where the avatar has them, and the body of that pose. */
  private placeSkeleton() {
    const { avatar, placed, globals, locals, weights, mass, offset } = this;
    mass.position.set(0, 0, 0);
    for (let i = 0; i < placed.length; i++) {
      const k = placed[i] ?? 0;
      const own = avatar.nodes[k];
      const global = globals[k];
      const local = locals[k];
      if (own === undefined || global === undefined || local === undefined) continue;
      const parent = globals[own.parent];
      global.position.fromArray(own.t);
      global.scale.fromArray(own.s);
      global.rotation.copy(local);
      if (parent !== undefined) {
        global.position.multiply(parent.scale).applyQuaternion(parent.rotation).add(parent.position);
        global.scale.multiply(parent.scale);
        global.rotation.premultiply(parent.rotation);
      }
      mass.position.addScaledVector(global.position, weights[k] ?? 0);
    }
    const chest = globals[this.chest];
    if (chest !== undefined) mass.position.add(side.copy(offset).applyQuaternion(chest.rotation));

    const leftLeg = this.joint(LEFT_UPPER_LEG);
    const rightLeg = this.joint(RIGHT_UPPER_LEG);
    const leftArm = this.joint(LEFT_UPPER_ARM);
    const rightArm = this.joint(RIGHT_UPPER_ARM);
    up.copy(leftArm).add(rightArm).sub(leftLeg).sub(rightLeg).normalize();
    side.copy(rightLeg).sub(leftLeg).add(rightArm).sub(leftArm);
    front.crossVectors(side, up).normalize();
    side.crossVectors(up, front);
    mass.rotation.setFromRotationMatrix(basis.makeBasis(side, up, front));
  }

  private joint(bone: number) {
    return this.globals[this.avatar.body[bone] ?? -1]?.position ?? work.position;
  }
}

function angleOf(values: Float32Array, bone: Bone, axis: 0 | 1 | 2) {
  const muscle = bone.muscles[axis];
  if (muscle < 0) return 0;
  const value = values[MUSCLES + muscle] ?? 0;
  return value >= 0 ? value * (bone.max[axis] ?? 0) : -value * (bone.min[axis] ?? 0);
}
