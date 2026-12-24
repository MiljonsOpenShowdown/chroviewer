// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/{vivify/skins/objects.rs,objects/ext_input.rs}, changed for WebGL2/three.js
import { BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Matrix4, Vector3, type WebGLRenderer } from 'three';

import type { Rgb } from '../../core/colors';
import type { VivifyObjectSlot, VivifyTrail } from '../../core/vivify-assign';
import { buildSaberTrail, saberTrailIndices, type TrailRequest } from '../game-objects/saber-trail';
import { setVivifyPlaces, VivifyPulledTriangles, vivifyStageInputs } from './vivify-pulled-vertices';
import type { VivifyPropertySource } from './vivify-uniforms';

export interface VivifyObjectPose {
  slot: VivifyObjectSlot;
  tracks?: readonly string[];
  /** Three.js matrices. The prefab's local transform is applied after both. */
  root?: Matrix4;
  matrix: Matrix4;
  /** Song seconds at spawn or cut. Sabers use the assignment time. */
  start?: number;
  /** `matrix` at an earlier song time, for particles that stay behind; undefined where it is not known. */
  past?: (time: number) => Matrix4 | undefined;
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

/** Floats per vertex for a geometry stage, and its inputs by location. */
const STAGE_STRIDE = 9;
const STAGE_INPUTS = new Map([
  [0, { offset: 0, stride: STAGE_STRIDE, size: 3 }],
  [4, { offset: 3, stride: STAGE_STRIDE, size: 2 }],
  [3, { offset: 5, stride: STAGE_STRIDE, size: 4 }],
]);

/** The followed trail in Unity world space, laid out for the attributes of its map shader. */
export class VivifyTrailGeometry {
  readonly geometry = new BufferGeometry();
  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;
  private readonly colors: Float32Array;
  private readonly position: BufferAttribute | undefined;
  private readonly uv: BufferAttribute | undefined;
  private readonly color: BufferAttribute | undefined;
  /** The same for the shaders with a geometry stage: position, uv and colour per vertex. */
  private readonly stage: { triangles: VivifyPulledTriangles; vertices: Float32Array; count: number } | undefined;

  constructor(
    rows: number,
    templates: readonly BufferGeometry[],
    renderer?: Pick<WebGLRenderer, 'getContext' | 'state'>,
  ) {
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
    const indices = saberTrailIndices(rows);
    this.geometry.setIndex(indices);
    if (renderer === undefined || !templates.some((template) => vivifyStageInputs.has(template))) return;
    const triangles = new VivifyPulledTriangles(renderer);
    triangles.setIndices(Uint32Array.from(indices), indices.length);
    setVivifyPlaces(
      triangles.places,
      (location) => STAGE_INPUTS.get(location),
      (location) => (location === 2 ? [1, 0, 0, 1] : undefined),
    );
    this.stage = { triangles, vertices: new Float32Array(vertices * STAGE_STRIDE), count: indices.length / 3 };
  }

  /** The geometry for a shader that `template` is for. */
  geometryFor(template: BufferGeometry) {
    return this.stage?.triangles.geometry(template) ?? this.geometry;
  }

  dispose() {
    this.geometry.dispose();
    this.stage?.triangles.dispose();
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
      this.stage?.vertices.set(
        [
          trailVertex.x,
          trailVertex.y,
          -trailVertex.z,
          ...this.uvs.subarray(vertex * 2, vertex * 2 + 2),
          ...this.colors.subarray(vertex * 4, vertex * 4 + 4),
        ],
        vertex * STAGE_STRIDE,
      );
    }
    if (this.stage !== undefined) {
      const { triangles, vertices, count } = this.stage;
      triangles.setVertices(new Uint32Array(vertices.buffer), vertices.length, count);
    }
    for (const attribute of [this.position, this.uv, this.color])
      if (attribute !== undefined) attribute.needsUpdate = true;
    return true;
  }
}
