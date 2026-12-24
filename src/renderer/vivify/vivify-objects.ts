// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/{vivify/skins/objects.rs,objects/ext_input.rs}, changed for WebGL2/three.js
import { BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Matrix4, Vector3 } from 'three';

import type { Rgb } from '../../core/colors';
import type { VivifyObjectSlot, VivifyTrail } from '../../core/vivify-assign';
import { buildSaberTrail, saberTrailIndices, type TrailRequest } from '../game-objects/saber-trail';
import type { VivifyPropertySource } from './vivify-uniforms';

export interface VivifyObjectPose {
  slot: VivifyObjectSlot;
  tracks?: readonly string[];
  /** Three.js matrices. The prefab's local transform is applied after both. */
  root?: Matrix4;
  matrix: Matrix4;
  /** Song seconds at spawn or cut. Sabers use the assignment time. */
  start?: number;
  color: Rgb;
  dissolve?: number;
  seed?: number;
  cutPlane?: readonly [number, number, number, number];
}

/** Returns whether the assignment replaces the game's own object. */
export type DrawVivifyObject = (pose: VivifyObjectPose) => boolean;

export interface VivifyTrailPose extends Pick<
  TrailRequest,
  'hand' | 'poses' | 'position' | 'quaternion' | 'songSpeed' | 'opacity'
> {
  root?: Matrix4;
  color: Rgb;
}

export interface DrawVivifyGameplay {
  object: DrawVivifyObject;
  trail: (pose: VivifyTrailPose) => boolean;
}

const handedness = new Matrix4().makeScale(1, 1, -1);

export function vivifyObjectParent(out: Matrix4, matrix: Matrix4, root?: Matrix4) {
  out.copy(matrix);
  if (root !== undefined) out.premultiply(root);
  return out.premultiply(handedness).multiply(handedness);
}

export const VIVIFY_OBJECT_PROPERTIES = ['_Color', '_Cutout', '_CutoutTexOffset', '_CutPlane'] as const;

function value(color = false): VivifyPropertySource {
  return { value: new Float32Array(4), mask: 0, color };
}

/** MaterialPropertyBlock values of one object, shared by its material passes. */
export class VivifyObjectProperties {
  private readonly color = value(true);
  private readonly cutout = value();
  private readonly offset = value();
  private readonly plane = value();
  readonly sources = [
    ['_Color', this.color],
    ['_Cutout', this.cutout],
    ['_CutoutTexOffset', this.offset],
    ['_CutPlane', this.plane],
  ] as const;

  update({ color, dissolve, seed = 0, cutPlane }: VivifyObjectPose) {
    this.setColor(color, 1);
    this.cutout.mask = this.offset.mask = dissolve === undefined ? 0 : 15;
    this.cutout.value[0] = 1 - (dissolve ?? 1);
    const z = 2 * random(seed) - 1;
    const radius = Math.sqrt(Math.max(0, 1 - z * z)) * 10;
    const angle = 2 * Math.PI * random(seed ^ 0x5bd1e995);
    this.offset.value.set([radius * Math.cos(angle), radius * Math.sin(angle), 10 * z, 0]);
    this.plane.mask = cutPlane === undefined ? 0 : 15;
    if (cutPlane !== undefined) this.plane.value.set(cutPlane);
  }

  setColor(color: Rgb, alpha: number) {
    this.color.value.set(color);
    this.color.value[3] = alpha;
    this.color.mask = 15;
  }
}

/** Stable stand-in for the random direction assigned when a cutout component is created. */
function random(seed: number) {
  let x = Math.imul(seed, 0x9e3779b9) ^ 0x85ebca6b;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return ((x ^ (x >>> 16)) >>> 8) / 0x1000000;
}

const trailVertex = new Vector3();
const trailColor = new Color();

/** The followed trail in Unity world space, laid out for the attributes of its map shader. */
export class VivifyTrailGeometry {
  readonly geometry = new BufferGeometry();
  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;
  private readonly colors: Float32Array;
  private readonly position: BufferAttribute | undefined;
  private readonly uv: BufferAttribute | undefined;
  private readonly color: BufferAttribute | undefined;

  constructor(rows: number, templates: Iterable<BufferGeometry>) {
    const vertices = rows * 3;
    this.positions = new Float32Array(vertices * 3);
    this.uvs = new Float32Array(vertices * 2);
    this.colors = new Float32Array(vertices * 4);
    for (const { attributes } of templates) {
      for (const [name, attribute] of Object.entries(attributes)) {
        if (this.geometry.hasAttribute(name)) continue;
        const values = new Float32Array(vertices * attribute.itemSize);
        const next = new BufferAttribute(values, attribute.itemSize).setUsage(DynamicDrawUsage);
        if (name === '_p2vs_location2' || (name.startsWith('_p2vs_location') && Number(name.slice(14)) >= 4)) {
          for (let vertex = 0; vertex < vertices; vertex++) {
            if (attribute.itemSize > 3) next.setW(vertex, 1);
            if (name === '_p2vs_location2') next.setX(vertex, 1);
          }
        }
        this.geometry.setAttribute(name, next);
      }
    }
    this.position = this.geometry.getAttribute('_p2vs_location0') as BufferAttribute | undefined;
    this.color = this.geometry.getAttribute('_p2vs_location3') as BufferAttribute | undefined;
    this.uv = this.geometry.getAttribute('_p2vs_location4') as BufferAttribute | undefined;
    this.geometry.setIndex(saberTrailIndices(rows));
  }

  update(time: number, { bottom, top, duration, samplingFrequency }: VivifyTrail, pose: VivifyTrailPose) {
    if (bottom === top) return false;
    trailColor.setRGB(...pose.color).convertSRGBToLinear();
    const built = buildSaberTrail(
      {
        ...pose,
        time,
        duration,
        samplingFrequency,
        whiteSection: 0.1,
        color: trailColor,
        bottom: { x: 0, y: 0, z: -bottom },
        top: { x: 0, y: 0, z: -top },
      },
      this.positions,
      this.uvs,
      this.colors,
    );
    if (!built) return false;
    for (let vertex = 0; vertex < this.positions.length / 3; vertex++) {
      trailVertex.fromArray(this.positions, vertex * 3);
      if (pose.root !== undefined) trailVertex.applyMatrix4(pose.root);
      this.position?.setXYZ(vertex, trailVertex.x, trailVertex.y, -trailVertex.z);
      this.color?.setXYZW(
        vertex,
        this.colors[vertex * 4] ?? 0,
        this.colors[vertex * 4 + 1] ?? 0,
        this.colors[vertex * 4 + 2] ?? 0,
        this.colors[vertex * 4 + 3] ?? 0,
      );
      this.uv?.setXY(vertex, this.uvs[vertex * 2] ?? 0, this.uvs[vertex * 2 + 1] ?? 0);
    }
    for (const attribute of [this.position, this.uv, this.color])
      if (attribute !== undefined) attribute.needsUpdate = true;
    return true;
  }
}
