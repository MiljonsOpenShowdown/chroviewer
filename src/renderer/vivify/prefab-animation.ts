// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/anim/ and instances/mod.rs, changed for WebGL2/three.js
import type { Matrix4 } from 'three';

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
import type { VivifyController, VivifyLight, VivifyNode, VivifyPack } from './pack';
import { BODY, HUMAN_VALUES, VivifyHumanoid, VivifyRootMotion } from './vivify-humanoid';

interface AnimatedMaterialProperty {
  node: number;
  name: string;
  /** A colour, in gamma space as Material.SetColor takes it. */
  color: boolean;
  value: Float32Array;
  /** Bit i set: value[i] is animated now; the other components stay the material's own. 0: not animated now. */
  mask: number;
}

interface AnimatedMaterialSlot {
  node: number;
  slot: number;
  /** The pack's material index, -1 for the renderer's own. */
  material: number;
}

interface Pose {
  position: Float32Array;
  rotation: Float32Array;
  scale: Float32Array;
  euler: Float32Array;
  eulerSet: Uint8Array;
  activeSelf: Uint8Array;
  /** -1 not animated, else the Renderer's enabled flag */
  rendererEnabled: Int8Array;
  materialValues: Float32Array[];
  materialMasks: Uint8Array;
  slots: Int32Array;
  /** LIGHT_CURVES per node; a mask bit per value that is animated now */
  lights: Float32Array;
  lightMasks: Uint8Array;
  /** CAMERA_CURVES per node, with masks as for the lights */
  cameras: Float32Array;
  cameraMasks: Uint8Array;
  /** The blend shape weights of all renderers */
  shapes: Float32Array;
  /** The human values of the animator that is applied now; the flag is 1 where a clip writes them. */
  human: Float32Array;
  humanSet: Uint8Array;
}

/** The position, rotation (x y z w) and scale of the prefab's root, to be set before the animators run. */
export type VivifyRootPlacement = (
  pose: { position: Float32Array; rotation: Float32Array; scale: Float32Array },
  time: number,
) => Matrix4 | undefined;

/** The animated Light properties, as the pack names them. */
const LIGHT_CURVES = [
  'm_Intensity',
  'm_Color.r',
  'm_Color.g',
  'm_Color.b',
  'm_Color.a',
  'm_Range',
  'm_SpotAngle',
  'm_Enabled',
];

/** The animated Camera properties, as the pack names them. */
const CAMERA_CURVES = ['orthographic size', 'field of view', 'near clip plane', 'far clip plane'];

interface CameraValues {
  ortho_size: number;
  fov: number;
  near: number;
  far: number;
}

const cameraValues = ({ ortho_size: size, fov, near, far }: CameraValues) => [size, fov, near, far];

type Kind =
  | 'camera'
  | 'position'
  | 'rotation'
  | 'scale'
  | 'euler'
  | 'active'
  | 'material'
  | 'slot'
  | 'renderer'
  | 'light'
  | 'shape'
  | 'human';

interface Binding {
  kind: Kind;
  node: number;
  component: number;
  /** material property, slot, blend shape or human value index */
  target: number;
  keys: Float32Array;
  pptr: (number | null)[];
}

interface AnimatorBinding {
  controller: VivifyController;
  plan: AnimatorPlan;
  /** by clip index */
  clips: Map<number, Binding[]>;
  humanoid: VivifyHumanoid | null;
  /** by clip index, of the clips that move the body */
  roots: Map<number, VivifyRootMotion>;
}

const DEGREES = 180 / Math.PI;

/** A typed array read at an index that is known to be in range. */
const at = (values: ArrayLike<number>, index: number) => values[index] ?? 0;

/** A value per material property. */
const vectors = (count: number) => Array.from({ length: count }, () => new Float32Array(4));

/** Unity's Quaternion.Euler (degrees, Z then X then Y) into out[at..at + 4]. */
function eulerToQuaternion(x: number, y: number, z: number, out: Float32Array, at: number) {
  const hx = x / DEGREES / 2;
  const hy = y / DEGREES / 2;
  const hz = z / DEGREES / 2;
  const sx = Math.sin(hx);
  const cx = Math.cos(hx);
  const sy = Math.sin(hy);
  const cy = Math.cos(hy);
  const sz = Math.sin(hz);
  const cz = Math.cos(hz);
  // qy * qx * qz
  out[at] = cy * sx * cz + sy * cx * sz;
  out[at + 1] = sy * cx * cz - cy * sx * sz;
  out[at + 2] = cy * cx * sz - sy * sx * cz;
  out[at + 3] = cy * cx * cz + sy * sx * sz;
}

/** Unity's Quaternion.eulerAngles of rotation[node] into euler[node]. */
function quaternionToEuler(pose: Pose, node: number) {
  const x = at(pose.rotation, node * 4);
  const y = at(pose.rotation, node * 4 + 1);
  const z = at(pose.rotation, node * 4 + 2);
  const w = at(pose.rotation, node * 4 + 3);
  // R = Ry Rx Rz: x = asin(-m21) with m21 = 2 (yz - wx)
  const sin = Math.min(Math.max(-2 * (y * z - w * x), -1), 1);
  const out = pose.euler;
  const i = node * 3;
  out[i] = Math.asin(sin) * DEGREES;
  if (Math.abs(sin) < 0.9999) {
    out[i + 1] = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) * DEGREES;
    out[i + 2] = Math.atan2(2 * (x * y + w * z), 1 - 2 * (x * x + z * z)) * DEGREES;
  } else {
    out[i + 1] = Math.atan2(-2 * (x * z - w * y), 1 - 2 * (y * y + z * z)) * DEGREES;
    out[i + 2] = 0;
  }
}

function normalize(rotation: Float32Array, node: number) {
  const i = node * 4;
  const length = Math.hypot(at(rotation, i), at(rotation, i + 1), at(rotation, i + 2), at(rotation, i + 3));
  if (length === 0) rotation[i + 3] = 1;
  else for (let c = 0; c < 4; c++) rotation[i + c] = at(rotation, i + c) / length;
}

/** The sign-aligned sum of the rotations at an index, not normalized. */
function blendRotation(
  out: Float32Array,
  a: Float32Array,
  b: Float32Array,
  index: number,
  weightA: number,
  weightB: number,
) {
  let dot = 0;
  for (let i = index; i < index + 4; i++) dot += at(a, i) * at(b, i);
  const signed = dot < 0 ? -weightB : weightB;
  for (let i = index; i < index + 4; i++) out[i] = at(a, i) * weightA + at(b, i) * signed;
}

function bakeEulers(pose: Pose) {
  for (let node = 0; node < pose.eulerSet.length; node++) {
    if (pose.eulerSet[node] === 0) continue;
    const { euler } = pose;
    eulerToQuaternion(at(euler, node * 3), at(euler, node * 3 + 1), at(euler, node * 3 + 2), pose.rotation, node * 4);
    pose.eulerSet[node] = 0;
  }
}

function createPose(nodes: number, materials: number, slots: number, shapes: number): Pose {
  return {
    position: new Float32Array(nodes * 3),
    rotation: new Float32Array(nodes * 4),
    scale: new Float32Array(nodes * 3),
    euler: new Float32Array(nodes * 3),
    eulerSet: new Uint8Array(nodes),
    activeSelf: new Uint8Array(nodes),
    rendererEnabled: new Int8Array(nodes),
    materialValues: vectors(materials),
    materialMasks: new Uint8Array(materials),
    slots: new Int32Array(slots),
    lights: new Float32Array(nodes * LIGHT_CURVES.length),
    lightMasks: new Uint8Array(nodes),
    shapes: new Float32Array(shapes),
    cameras: new Float32Array(nodes * CAMERA_CURVES.length),
    cameraMasks: new Uint8Array(nodes),
    human: new Float32Array(HUMAN_VALUES),
    humanSet: new Uint8Array(1),
  };
}

/** The channels of the blend shapes of a node's renderer. */
const blendShapes = (node: VivifyNode | undefined) =>
  node?.renderers.find(({ skinned }) => skinned?.shapes)?.skinned?.shapes?.channels ?? [];

function copyPose(to: Pose, from: Pose) {
  to.position.set(from.position);
  to.rotation.set(from.rotation);
  to.scale.set(from.scale);
  to.euler.set(from.euler);
  to.eulerSet.set(from.eulerSet);
  to.activeSelf.set(from.activeSelf);
  to.rendererEnabled.set(from.rendererEnabled);
  to.materialMasks.set(from.materialMasks);
  to.slots.set(from.slots);
  to.lights.set(from.lights);
  to.lightMasks.set(from.lightMasks);
  to.shapes.set(from.shapes);
  to.cameras.set(from.cameras);
  to.cameraMasks.set(from.cameraMasks);
  to.human.set(from.human);
  to.humanSet.set(from.humanSet);
  for (const [i, values] of from.materialValues.entries()) to.materialValues[i]?.set(values);
}

/**
 * One InstantiatePrefab instance. sample() gives the state at a song time, the same after a seek as after playing:
 * every call starts from the serialized values. Transforms are local and in Unity's space.
 */
export class PrefabAnimation {
  trackParent: Matrix4 | undefined;
  readonly nodes: VivifyNode[];
  /** 3 per node */
  readonly position: Float32Array;
  /** 4 per node, x y z w */
  readonly rotation: Float32Array;
  /** 3 per node */
  readonly scale: Float32Array;
  /** 1 where the node and all its parents are active */
  readonly active: Uint8Array;
  /** 1 where the node's renderers are enabled; -1 where no animation says so (each Renderer's own flag holds) */
  readonly rendererEnabled: Int8Array;
  readonly materials: AnimatedMaterialProperty[] = [];
  readonly materialSlots: AnimatedMaterialSlot[] = [];
  /** By node: the weights of the blend shapes of its renderer, one per channel */
  readonly shapeWeights: (Float32Array | undefined)[];

  private readonly rest: Pose;
  private readonly pose: Pose;
  private readonly fadeA: Pose;
  private readonly fadeB: Pose;
  private readonly treeBase: Pose;
  private readonly treeA: Pose;
  private readonly treeB: Pose;
  private readonly animators: AnimatorBinding[] = [];
  /** The materials' own values, for the blend of a cross-fade. */
  private readonly defaults: (readonly number[] | undefined)[] = [];
  private readonly motions: [Motion, Motion] = [
    { state: 0, normalized: 0, weight: 0 },
    { state: 0, normalized: 0, weight: 0 },
  ];
  private readonly start: number;
  private readonly end: number;
  /** Whether the pose is the one of a prefab without animators, which only its tracks move. */
  private steady = false;
  /** By node: where its blend shapes start in a pose. */
  private readonly shapeStarts: number[] = [];

  constructor(
    private readonly pack: VivifyPack,
    event: VivifyPrefabEvent,
    inputs: VivifyParamInput[] = [],
    private readonly placeRoot?: VivifyRootPlacement,
  ) {
    this.nodes = pack.prefabs[event.asset] ?? [];
    this.start = event.time;
    this.end = event.destroyed ?? Infinity;
    const horizon = Math.min(this.end - this.start, MAX_HORIZON);
    const materials = new Map<string, number>();
    const slots = new Map<string, number>();
    let shapes = 0;
    for (const node of this.nodes) {
      this.shapeStarts.push(shapes);
      shapes += blendShapes(node).length;
    }
    for (const [i, { animator }] of this.nodes.entries()) {
      if (animator === null || !animator.enabled || animator.controller === null) continue;
      const controller = pack.controllers[animator.controller];
      if (controller === undefined) continue;
      const paths = new Map(animator.paths);
      const avatar = animator.avatar === null ? undefined : pack.avatars[animator.avatar];
      const humanoid = avatar === undefined ? null : new VivifyHumanoid(avatar, this.nodes, i, paths);
      const clips = new Map<number, Binding[]>();
      const roots = new Map<number, VivifyRootMotion>();
      for (const clip of controller.layers.flatMap((layer) => layer.states.flatMap(animatorStateClips))) {
        if (clips.has(clip)) continue;
        const bindings = this.bind(clip, paths, materials, slots);
        clips.set(clip, bindings);
        if (humanoid !== null && bindings.some(({ kind, target }) => kind === 'human' && target < BODY + 7))
          roots.set(clip, this.rootMotion(clip, bindings, humanoid, animator.apply_root_motion ?? false));
      }
      const plan = new AnimatorPlan(controller, pack.clips, inputs, horizon);
      this.animators.push({ controller, clips, plan, humanoid, roots });
    }

    const count = this.nodes.length;
    const create = () => createPose(count, this.materials.length, this.materialSlots.length, shapes);
    this.rest = create();
    this.pose = create();
    this.fadeA = create();
    this.treeBase = create();
    this.treeA = create();
    this.treeB = create();
    this.fadeB = create();
    this.rest.rendererEnabled.fill(-1);
    this.rest.slots.fill(-1);
    this.nodes.forEach((node, i) => {
      this.rest.position.set(node.position, i * 3);
      this.rest.rotation.set(node.rotation, i * 4);
      normalize(this.rest.rotation, i);
      this.rest.scale.set(node.scale, i * 3);
      this.rest.activeSelf[i] = Number(node.active);
      const weights = node.renderers.find(({ skinned }) => skinned?.shapes)?.skinned?.shape_weights;
      this.rest.shapes.set(weights?.slice(0, blendShapes(node).length) ?? [], this.shapeStarts[i]);
    });
    this.shapeWeights = this.nodes.map((node, i) => {
      const { length } = blendShapes(node);
      const start = at(this.shapeStarts, i);
      return length === 0 ? undefined : this.pose.shapes.subarray(start, start + length);
    });
    // TransformData.Apply on the root (no parent: world = local)
    if (count > 0) {
      const position = event.localPosition ?? event.position;
      const rotation = event.localRotation ?? event.rotation;
      if (position !== undefined) this.rest.position.set(position);
      if (rotation !== undefined) eulerToQuaternion(...rotation, this.rest.rotation, 0);
      if (event.scale !== undefined) this.rest.scale.set(event.scale);
    }
    this.position = this.pose.position;
    this.rotation = this.pose.rotation;
    this.scale = this.pose.scale;
    this.rendererEnabled = this.pose.rendererEnabled;
    this.active = new Uint8Array(count);
  }

  /** False before the spawn and from DestroyObject on; the arrays then keep older values. */
  sample(songTime: number) {
    if (songTime < this.start || songTime >= this.end) return false;
    const { pose, rest } = this;
    if (this.steady) {
      if (this.placeRoot === undefined) return true;
      for (let i = 0; i < 4; i++) pose.rotation[i] = at(rest.rotation, i);
      for (let i = 0; i < 3; i++) {
        pose.position[i] = at(rest.position, i);
        pose.scale[i] = at(rest.scale, i);
      }
      this.trackParent = this.placeRoot(pose, songTime);
      normalize(pose.rotation, 0);
      return true;
    }
    copyPose(pose, rest);
    this.trackParent = this.placeRoot?.(pose, songTime);
    for (const animator of this.animators) this.apply(animator, songTime - this.start);
    bakeEulers(pose);
    for (let i = 0; i < this.nodes.length; i++) {
      const parent = this.nodes[i]?.parent ?? null;
      normalize(pose.rotation, i);
      this.active[i] = at(pose.activeSelf, i) & (parent === null ? 1 : at(this.active, parent));
    }
    // indexed loops: entries() would allocate on every frame
    for (let i = 0; i < this.materials.length; i++) {
      const property = this.materials[i];
      const value = pose.materialValues[i];
      if (property === undefined || value === undefined) continue;
      property.value.set(value);
      property.mask = at(pose.materialMasks, i);
    }
    for (let i = 0; i < this.materialSlots.length; i++) {
      const slot = this.materialSlots[i];
      if (slot !== undefined) slot.material = at(pose.slots, i);
    }
    this.steady = this.animators.length === 0;
    return true;
  }

  /** A Light of a node with what the animators write into it. */
  light(node: number, own: VivifyLight): VivifyLight {
    if (at(this.pose.lightMasks, node) === 0) return own;
    const value = (index: number, fallback: number) =>
      (at(this.pose.lightMasks, node) >> index) & 1
        ? at(this.pose.lights, node * LIGHT_CURVES.length + index)
        : fallback;
    const [r, g, b, a] = own.color;
    return {
      ...own,
      intensity: value(0, own.intensity),
      color: [value(1, r), value(2, g), value(3, b), value(4, a)],
      range: value(5, own.range),
      spot_angle: value(6, own.spot_angle),
      enabled: value(7, Number(own.enabled)) > 0.5,
    };
  }

  /** A Camera of a node with what the animators write into it. */
  camera<T extends CameraValues>(node: number, own: T): T {
    const mask = at(this.pose.cameraMasks, node);
    if (mask === 0) return own;
    const [size = 0, fov = 0, near = 0, far = 0] = cameraValues(own).map((value, i) =>
      (mask >> i) & 1 ? at(this.pose.cameras, node * CAMERA_CURVES.length + i) : value,
    );
    return { ...own, ortho_size: size, fov, near, far };
  }

  private bind(
    clipIndex: number,
    paths: Map<number, number>,
    materials: Map<string, number>,
    slots: Map<string, number>,
  ) {
    const clip = this.pack.clips[clipIndex];
    if (clip === undefined) return [];
    return clip.curves.flatMap((curve): Binding[] => {
      const node = paths.get(curve.path);
      if (node === undefined) return [];
      const { target, comp: component } = curve;
      const binding = (kind: Kind, index = 0): Binding[] => [
        { kind, node, component, target: index, keys: this.pack.floats(curve.keys), pptr: clip.pptr },
      ];
      if (typeof target === 'string') {
        if (target === 'Position') return component < 3 ? binding('position') : [];
        if (target === 'Scale') return component < 3 ? binding('scale') : [];
        if (target === 'Rotation') return component < 4 ? binding('rotation') : [];
        if (target === 'Euler') return component < 3 ? binding('euler') : [];
        if (target === 'Active') return binding('active');
        if (target === 'RendererEnabled') return binding('renderer');
        const key = `${String(node)}/${String(component)}`;
        let index = slots.get(key);
        if (index === undefined) {
          index = this.materialSlots.push({ node, slot: component, material: -1 }) - 1;
          slots.set(key, index);
        }
        return binding('slot', index);
      }
      if ('BlendShape' in target) {
        const index = blendShapes(this.nodes[node]).findIndex(({ hash }) => hash === target.BlendShape);
        return index < 0 ? [] : binding('shape', at(this.shapeStarts, node) + index);
      }
      const color = 'MaterialColor' in target;
      const name = 'MaterialColor' in target ? target.MaterialColor : 'Material' in target ? target.Material : null;
      if ('Light' in target) {
        const index = LIGHT_CURVES.indexOf(target.Light);
        return index < 0 || !this.nodes[node]?.lights?.length ? [] : binding('light', index);
      }
      // a clip's own root motion curves (below BODY) are not played
      if ('Human' in target)
        return target.Human >= BODY && target.Human < HUMAN_VALUES ? binding('human', target.Human) : [];
      if ('Camera' in target) {
        const index = CAMERA_CURVES.indexOf(target.Camera);
        return index < 0 || this.nodes[node]?.camera == null ? [] : binding('camera', index);
      }
      if (name === null || component >= 4) return [];
      const key = `${String(node)}/${name}`;
      let index = materials.get(key);
      if (index === undefined) {
        index = this.materials.push({ node, name, color, value: new Float32Array(4), mask: 0 }) - 1;
        materials.set(key, index);
        this.defaults.push(this.materialDefault(node, name, color));
      }
      return binding('material', index);
    });
  }

  private rootMotion(clipIndex: number, bindings: Binding[], humanoid: VivifyHumanoid, applied: boolean) {
    const clip = this.pack.clips[clipIndex];
    const valuesAt = (time: number) => {
      const values = humanoid.rest.slice();
      for (const { kind, target, keys } of bindings) if (kind === 'human') values[target] = evalCurve(keys, time);
      return values;
    };
    return new VivifyRootMotion(valuesAt(clip?.start ?? 0), valuesAt(clip?.stop ?? 0), applied, clip?.root_motion);
  }

  private materialDefault(node: number, name: string, color: boolean): readonly number[] | undefined {
    for (const renderer of this.nodes[node]?.renderers ?? []) {
      for (const index of renderer.materials) {
        const material = index === null ? undefined : this.pack.materials[index];
        if (material === undefined) continue;
        const value = color
          ? material.colors.find(([key]) => key === name)?.[1]
          : material.floats.find(([key]) => key === name)?.[1];
        if (value !== undefined) return typeof value === 'number' ? [value, 0, 0, 0] : value;
      }
    }
    return undefined;
  }

  private apply(animator: AnimatorBinding, elapsed: number) {
    const { controller, plan, humanoid } = animator;
    this.pose.humanSet[0] = 0;
    if (humanoid !== null) this.pose.human.set(humanoid.rest);
    for (let l = 0; l < controller.layers.length; l++) {
      const layer = controller.layers[l];
      if (layer === undefined || layer.weight <= 0) continue;
      const count = plan.motions(l, elapsed, this.motions);
      const a = this.motions[0];
      const b = this.motions[1];
      const first = count > 0 && a.weight > 0;
      const second = count > 1 && b.weight > 0;
      if (first && second) {
        bakeEulers(this.pose);
        copyPose(this.fadeA, this.pose);
        copyPose(this.fadeB, this.pose);
        this.applyMotion(animator, layer.states[a.state], a.normalized, this.fadeA, elapsed);
        this.applyMotion(animator, layer.states[b.state], b.normalized, this.fadeB, elapsed);
        bakeEulers(this.fadeA);
        bakeEulers(this.fadeB);
        this.blend(a.weight / (a.weight + b.weight), b.weight / (a.weight + b.weight));
      } else if (first || second) {
        const motion = first ? a : b;
        this.applyMotion(animator, layer.states[motion.state], motion.normalized, this.pose, elapsed);
      }
    }
    if (humanoid !== null && this.pose.humanSet[0] === 1) {
      bakeEulers(this.pose);
      humanoid.apply(this.pose.human, this.pose);
    }
  }

  private applyMotion(
    animator: AnimatorBinding,
    state: VivifyController['layers'][number]['states'][number] | undefined,
    normalized: number,
    pose: Pose,
    elapsed: number,
  ) {
    const { clips, roots, plan } = animator;
    if (state?.blend_tree != null) {
      const { treeBase: base, treeA: sum, treeB: next } = this;
      bakeEulers(pose);
      copyPose(base, pose);
      let total = 0;
      for (const { clip, weight } of plan.clips(state, elapsed)) {
        if (weight <= 0) continue;
        copyPose(next, base);
        this.applyMotion(animator, { ...state, clip, blend_tree: null }, normalized, next, elapsed);
        bakeEulers(next);
        if (total === 0) copyPose(sum, next);
        else this.blend(total / (total + weight), weight / (total + weight), sum, sum, next);
        total += weight;
      }
      if (total > 0) copyPose(pose, sum);
      return;
    }
    if (state === undefined || state.clip === null) return;
    const clip = this.pack.clips[state.clip];
    const bindings = clips.get(state.clip);
    if (clip === undefined || bindings === undefined) return;
    const time = clipTimeAtNormalized(clip, state, normalized);
    for (let i = 0; i < bindings.length; i++) {
      const binding = bindings[i];
      if (binding === undefined) continue;
      const { kind, node, component, target, keys, pptr } = binding;
      const value = evalCurve(keys, time);
      switch (kind) {
        case 'position':
          pose.position[node * 3 + component] = value;
          break;
        case 'scale':
          pose.scale[node * 3 + component] = value;
          break;
        case 'rotation':
          pose.rotation[node * 4 + component] = value;
          break;
        case 'euler':
          if (pose.eulerSet[node] === 0) {
            quaternionToEuler(pose, node);
            pose.eulerSet[node] = 1;
          }
          pose.euler[node * 3 + component] = value;
          break;
        case 'active':
          pose.activeSelf[node] = Number(value > 0.5);
          break;
        case 'renderer':
          pose.rendererEnabled[node] = Number(value > 0.5);
          break;
        case 'material': {
          const values = pose.materialValues[target];
          if (values !== undefined) values[component] = value;
          pose.materialMasks[target] = at(pose.materialMasks, target) | (1 << component);
          break;
        }
        case 'light':
          pose.lights[node * LIGHT_CURVES.length + target] = value;
          pose.lightMasks[node] = at(pose.lightMasks, node) | (1 << target);
          break;
        case 'camera':
          pose.cameras[node * CAMERA_CURVES.length + target] = value;
          pose.cameraMasks[node] = at(pose.cameraMasks, node) | (1 << target);
          break;
        case 'shape':
          pose.shapes[target] = value;
          break;
        case 'slot': {
          const material = pptr[Math.max(Math.round(value), 0)];
          if (material != null) pose.slots[target] = material;
          break;
        }
        case 'human':
          pose.human[target] = value;
          pose.humanSet[0] = 1;
      }
    }
    const looped = state.looped || clip.looped;
    roots.get(state.clip)?.apply(pose.human, looped ? Math.max(Math.floor(normalized + state.cycle_offset), 0) : 0);
  }

  /** Unity's blend of two states: weighted values, rotations as sign-aligned normalized sums. */
  private blend(weightA: number, weightB: number, pose = this.pose, a = this.fadeA, b = this.fadeB) {
    for (let i = 0; i < pose.position.length; i++) {
      pose.position[i] = at(a.position, i) * weightA + at(b.position, i) * weightB;
      pose.scale[i] = at(a.scale, i) * weightA + at(b.scale, i) * weightB;
    }
    for (let i = 0; i < this.nodes.length; i++) {
      blendRotation(pose.rotation, a.rotation, b.rotation, i * 4, weightA, weightB);
      normalize(pose.rotation, i);
      pose.activeSelf[i] = Number(at(a.activeSelf, i) * weightA + at(b.activeSelf, i) * weightB > 0.5);
      const enabledA = at(a.rendererEnabled, i);
      const enabledB = at(b.rendererEnabled, i);
      if (enabledA !== -1 || enabledB !== -1) {
        const own = Number(this.nodes[i]?.renderers[0]?.enabled ?? true);
        const on = (enabledA === -1 ? own : enabledA) * weightA + (enabledB === -1 ? own : enabledB) * weightB;
        pose.rendererEnabled[i] = Number(on > 0.5);
      }
    }
    for (let i = 0; i < this.materials.length; i++) {
      const fallback = this.defaults[i];
      const maskA = at(a.materialMasks, i);
      const maskB = at(b.materialMasks, i);
      const valuesA = a.materialValues[i];
      const valuesB = b.materialValues[i];
      const values = pose.materialValues[i];
      // a state that does not write the property counts with the material's own value
      const sum =
        (maskA !== 0 || fallback !== undefined ? weightA : 0) + (maskB !== 0 || fallback !== undefined ? weightB : 0);
      pose.materialMasks[i] = maskA | maskB;
      if (sum === 0 || values === undefined || valuesA === undefined || valuesB === undefined) continue;
      for (let c = 0; c < 4; c++) {
        const own = fallback?.[c] ?? 0;
        const valueA = (maskA >> c) & 1 ? at(valuesA, c) : own;
        const valueB = (maskB >> c) & 1 ? at(valuesB, c) : own;
        values[c] = (valueA * weightA + valueB * weightB) / sum;
      }
    }
    for (let node = 0; node < this.nodes.length; node++) {
      const maskA = at(a.lightMasks, node);
      const maskB = at(b.lightMasks, node);
      pose.lightMasks[node] = maskA | maskB;
      if ((maskA | maskB) === 0) continue;
      // one light per node; a state that does not write a value counts with the light's own
      const own = this.nodes[node]?.lights?.[0];
      const color = own?.color ?? [0, 0, 0, 0];
      const values = [own?.intensity ?? 0, ...color, 0, 0, Number(own?.enabled ?? true)];
      for (let c = 0; c < LIGHT_CURVES.length; c++) {
        const i = node * LIGHT_CURVES.length + c;
        const valueA = (maskA >> c) & 1 ? at(a.lights, i) : (values[c] ?? 0);
        const valueB = (maskB >> c) & 1 ? at(b.lights, i) : (values[c] ?? 0);
        pose.lights[i] = valueA * weightA + valueB * weightB;
      }
    }
    for (let node = 0; node < this.nodes.length; node++) {
      const maskA = at(a.cameraMasks, node);
      const maskB = at(b.cameraMasks, node);
      const own = this.nodes[node]?.camera;
      pose.cameraMasks[node] = maskA | maskB;
      if ((maskA | maskB) === 0 || own == null) continue;
      cameraValues(own as CameraValues).forEach((value, c) => {
        const i = node * CAMERA_CURVES.length + c;
        const valueA = (maskA >> c) & 1 ? at(a.cameras, i) : value;
        const valueB = (maskB >> c) & 1 ? at(b.cameras, i) : value;
        pose.cameras[i] = valueA * weightA + valueB * weightB;
      });
    }
    for (let i = 0; i < pose.shapes.length; i++) pose.shapes[i] = at(a.shapes, i) * weightA + at(b.shapes, i) * weightB;
    pose.humanSet[0] = at(a.humanSet, 0) | at(b.humanSet, 0);
    if (pose.humanSet[0] === 1) {
      for (let i = 0; i < HUMAN_VALUES; i++) pose.human[i] = at(a.human, i) * weightA + at(b.human, i) * weightB;
      blendRotation(pose.human, a.human, b.human, 3, weightA, weightB);
      blendRotation(pose.human, a.human, b.human, BODY + 3, weightA, weightB);
    }
    // the heavier state's material, where it sets one
    for (let i = 0; i < this.materialSlots.length; i++) {
      const heavy = at(weightB > weightA ? b.slots : a.slots, i);
      const light = at(weightB > weightA ? a.slots : b.slots, i);
      pose.slots[i] = heavy === -1 ? light : heavy;
    }
  }
}
