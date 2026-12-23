// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/physics.rs, changed for WebGL2/three.js
import { Matrix4, Vector3, type Object3D } from 'three';

import type { StageColliderData, StageColliderMeshData } from '../environment/types';

const LEAF_TRIANGLES = 8;
const HIT_EPSILON = 1e-5;

/** Triangles as a corner and two edges, in a tree of boxes. */
interface MeshTree {
  triangles: Float64Array;
  /** Six per node: the lowest corner, then the highest. */
  bounds: Float64Array;
  /** Three per node: a leaf has its first triangle, their count and 0, others have -1 in the middle of their children. */
  links: Int32Array;
}

interface StageCollider {
  data: StageColliderData;
  node: Object3D;
  tree?: MeshTree;
  /** Of the shape, in the space of the node. */
  localBounds: Float64Array;
  active: boolean;
  world: Matrix4;
  inverse: Matrix4;
  worldBounds: Float64Array;
  segmentStart: Vector3;
  segmentEnd: Vector3;
  radius: number;
}

export interface StageHit {
  /** Below 0 without a hit. */
  distance: number;
  normal: Vector3;
  /** The hit collider lets a reflecting light go on. */
  reflects: boolean;
}

const trees = new WeakMap<StageColliderMeshData, MeshTree>();

function buildMeshTree({ verts, tris }: StageColliderMeshData): MeshTree {
  const count = Math.floor(tris.length / 3);
  const corner = (triangle: number, vertex: number, axis: number) =>
    verts[(tris[triangle * 3 + vertex] ?? 0) * 3 + axis] ?? 0;
  const center = (triangle: number, axis: number) =>
    corner(triangle, 0, axis) + corner(triangle, 1, axis) + corner(triangle, 2, axis);
  const order = Array.from({ length: count }, (_, index) => index);
  const bounds: number[] = [];
  const links: number[] = [];
  function split(start: number, size: number): number {
    const node = links.length / 3;
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const triangle of order.slice(start, start + size)) {
      for (let vertex = 0; vertex < 3; vertex++) {
        for (let axis = 0; axis < 3; axis++) {
          const value = corner(triangle, vertex, axis);
          low[axis] = Math.min(low[axis] ?? value, value);
          high[axis] = Math.max(high[axis] ?? value, value);
        }
      }
    }
    bounds.push(...low, ...high);
    links.push(start, size, 0);
    if (size <= LEAF_TRIANGLES) return node;
    const extents = low.map((value, axis) => (high[axis] ?? value) - value);
    const [x = 0, y = 0, z = 0] = extents;
    const axis = x > y && x > z ? 0 : y > z ? 1 : 2;
    const sorted = order.slice(start, start + size).sort((a, b) => center(a, axis) - center(b, axis));
    sorted.forEach((triangle, index) => (order[start + index] = triangle));
    const half = Math.floor(size / 2);
    links[node * 3] = split(start, half);
    links[node * 3 + 1] = -1;
    links[node * 3 + 2] = split(start + half, size - half);
    return node;
  }
  split(0, count);
  const triangles = new Float64Array(count * 9);
  order.forEach((triangle, index) => {
    for (let axis = 0; axis < 3; axis++) {
      const origin = corner(triangle, 0, axis);
      triangles[index * 9 + axis] = origin;
      // The mirrored space turns the front faces around: the edges swap
      triangles[index * 9 + 3 + axis] = corner(triangle, 2, axis) - origin;
      triangles[index * 9 + 6 + axis] = corner(triangle, 1, axis) - origin;
    }
  });
  return { triangles, bounds: new Float64Array(bounds), links: new Int32Array(links) };
}

function meshTree(mesh: StageColliderMeshData) {
  let tree = trees.get(mesh);
  if (tree === undefined) {
    tree = buildMeshTree(mesh);
    trees.set(mesh, tree);
  }
  return tree;
}

let faceAxis = -1;
let faceSide = 0;

/** The distance to the box at `offset` in `bounds`, below 0 without a hit. Leaves the hit face in faceAxis and faceSide. */
function rayBounds(origin: Vector3, direction: Vector3, bounds: Float64Array, offset: number, maximum: number) {
  let near = 0;
  let far = maximum;
  faceAxis = -1;
  faceSide = 0;
  for (let axis = 0; axis < 3; axis++) {
    const o = axis === 0 ? origin.x : axis === 1 ? origin.y : origin.z;
    const d = axis === 0 ? direction.x : axis === 1 ? direction.y : direction.z;
    const low = bounds[offset + axis] ?? 0;
    const high = bounds[offset + axis + 3] ?? 0;
    if (Math.abs(d) < 1e-12) {
      if (o < low || o > high) return -1;
      continue;
    }
    const towardHigh = d > 0;
    const enter = ((towardHigh ? low : high) - o) / d;
    const leave = ((towardHigh ? high : low) - o) / d;
    if (enter > near) {
      near = enter;
      faceAxis = axis;
      faceSide = towardHigh ? -1 : 1;
    }
    far = Math.min(far, leave);
    if (near > far) return -1;
  }
  return near;
}

const stack: number[] = [];

function rayMesh(tree: MeshTree, origin: Vector3, direction: Vector3, maximum: number, normal: Vector3) {
  const { triangles, bounds, links } = tree;
  const { x: dx, y: dy, z: dz } = direction;
  let best = -1;
  let limit = maximum;
  stack.length = 0;
  stack.push(0);
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (rayBounds(origin, direction, bounds, node * 6, limit) < 0) continue;
    const first = links[node * 3] ?? 0;
    const count = links[node * 3 + 1] ?? 0;
    if (count < 0) {
      stack.push(links[node * 3 + 2] ?? 0, first);
      continue;
    }
    for (let offset = first * 9; offset < (first + count) * 9; offset += 9) {
      const ax = triangles[offset + 3] ?? 0;
      const ay = triangles[offset + 4] ?? 0;
      const az = triangles[offset + 5] ?? 0;
      const bx = triangles[offset + 6] ?? 0;
      const by = triangles[offset + 7] ?? 0;
      const bz = triangles[offset + 8] ?? 0;
      const px = dy * bz - dz * by;
      const py = dz * bx - dx * bz;
      const pz = dx * by - dy * bx;
      const determinant = ax * px + ay * py + az * pz;
      if (determinant <= 1e-12) continue;
      const sx = origin.x - (triangles[offset] ?? 0);
      const sy = origin.y - (triangles[offset + 1] ?? 0);
      const sz = origin.z - (triangles[offset + 2] ?? 0);
      const u = (sx * px + sy * py + sz * pz) / determinant;
      if (u < 0 || u > 1) continue;
      const qx = sy * az - sz * ay;
      const qy = sz * ax - sx * az;
      const qz = sx * ay - sy * ax;
      const v = (dx * qx + dy * qy + dz * qz) / determinant;
      if (v < 0 || u + v > 1) continue;
      const distance = (bx * qx + by * qy + bz * qz) / determinant;
      if (distance <= HIT_EPSILON || distance >= limit) continue;
      best = distance;
      limit = distance;
      normal.set(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    }
  }
  return best;
}

const axisVector = new Vector3();
const fromStart = new Vector3();
const scratch = new Vector3();

function raySphere(center: Vector3, radius: number, origin: Vector3, direction: Vector3) {
  scratch.subVectors(origin, center);
  const b = scratch.dot(direction);
  const h = b * b - (scratch.lengthSq() - radius * radius);
  return h < 0 ? -1 : -b - Math.sqrt(h);
}

function rayCapsule(
  { segmentStart, segmentEnd, radius }: StageCollider,
  origin: Vector3,
  direction: Vector3,
  maximum: number,
  normal: Vector3,
) {
  axisVector.subVectors(segmentEnd, segmentStart);
  fromStart.subVectors(origin, segmentStart);
  const axisSq = axisVector.lengthSq();
  const along = axisVector.dot(fromStart);
  const nearest = axisSq > 0 ? Math.min(Math.max(along / axisSq, 0), 1) : 0;
  // A ray that starts inside does not hit
  if (scratch.copy(fromStart).addScaledVector(axisVector, -nearest).lengthSq() <= radius * radius) return -1;
  let best = Infinity;
  if (axisSq > 1e-12) {
    const axisDirection = axisVector.dot(direction);
    const a = axisSq - axisDirection * axisDirection;
    if (a > 1e-12) {
      const b = axisSq * direction.dot(fromStart) - along * axisDirection;
      const c = axisSq * fromStart.lengthSq() - along * along - radius * radius * axisSq;
      const h = b * b - a * c;
      if (h >= 0) {
        const distance = (-b - Math.sqrt(h)) / a;
        const y = along + distance * axisDirection;
        if (distance > HIT_EPSILON && y > 0 && y < axisSq) best = distance;
      }
    }
  }
  const start = raySphere(segmentStart, radius, origin, direction);
  if (start > HIT_EPSILON && start < best) best = start;
  const end = raySphere(segmentEnd, radius, origin, direction);
  if (end > HIT_EPSILON && end < best) best = end;
  if (best > maximum) return -1;
  normal.copy(fromStart).addScaledVector(direction, best);
  const foot = axisSq > 0 ? Math.min(Math.max(normal.dot(axisVector) / axisSq, 0), 1) : 0;
  normal.addScaledVector(axisVector, -foot);
  return best;
}

function visibleInHierarchy(node: Object3D) {
  for (let current: Object3D | null = node; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

const cornerPoint = new Vector3();
const roundCenter = new Vector3();

function updateBounds(collider: StageCollider) {
  const { data, world, localBounds, worldBounds, segmentStart, segmentEnd } = collider;
  if (data.Shape === 'box' || data.Shape === 'mesh') {
    worldBounds.fill(Infinity, 0, 3).fill(-Infinity, 3, 6);
    for (let corner = 0; corner < 8; corner++) {
      cornerPoint
        .set(
          localBounds[(corner & 1) === 0 ? 0 : 3] ?? 0,
          localBounds[(corner & 2) === 0 ? 1 : 4] ?? 0,
          localBounds[(corner & 4) === 0 ? 2 : 5] ?? 0,
        )
        .applyMatrix4(world);
      for (let axis = 0; axis < 3; axis++) {
        const value = cornerPoint.getComponent(axis);
        worldBounds[axis] = Math.min(worldBounds[axis] ?? value, value);
        worldBounds[axis + 3] = Math.max(worldBounds[axis + 3] ?? value, value);
      }
    }
    return;
  }
  const scale = (axis: number) => axisVector.setFromMatrixColumn(world, axis % 3).length();
  roundCenter.fromArray(data.Center).applyMatrix4(world);
  segmentStart.copy(roundCenter);
  segmentEnd.copy(roundCenter);
  if (data.Shape === 'sphere') {
    collider.radius = data.Radius * Math.max(scale(0), scale(1), scale(2));
  } else {
    collider.radius = data.Radius * Math.max(scale(data.Direction + 1), scale(data.Direction + 2));
    const along = scale(data.Direction);
    const half = Math.max(data.Height * along * 0.5 - collider.radius, 0);
    if (along > 1e-12) axisVector.divideScalar(along);
    else axisVector.set(0, 1, 0);
    segmentStart.addScaledVector(axisVector, -half);
    segmentEnd.addScaledVector(axisVector, half);
  }
  for (let axis = 0; axis < 3; axis++) {
    const start = segmentStart.getComponent(axis);
    const end = segmentEnd.getComponent(axis);
    worldBounds[axis] = Math.min(start, end) - collider.radius;
    worldBounds[axis + 3] = Math.max(start, end) + collider.radius;
  }
}

/** What Physics.Raycast sees of a stage. */
export class StageColliders {
  /** Grows when a collider moves, appears or goes. */
  version = 0;
  private readonly colliders: StageCollider[] = [];
  private readonly localOrigin = new Vector3();
  private readonly localDirection = new Vector3();
  private readonly normal = new Vector3();

  add(data: StageColliderData, node: Object3D, mesh: StageColliderMeshData | undefined) {
    if (data.Shape === 'mesh' && (mesh === undefined || mesh.tris.length < 3)) return;
    const tree = data.Shape === 'mesh' && mesh !== undefined ? meshTree(mesh) : undefined;
    const box = [-0.5, 0.5].flatMap((side) => data.Center.map((value, axis) => value + side * (data.Size[axis] ?? 1)));
    this.colliders.push({
      data,
      node,
      tree,
      localBounds: tree === undefined ? new Float64Array(box) : tree.bounds.slice(0, 6),
      active: false,
      world: new Matrix4().multiplyScalar(Number.NaN),
      inverse: new Matrix4(),
      worldBounds: new Float64Array(6),
      segmentStart: new Vector3(),
      segmentEnd: new Vector3(),
      radius: 0,
    });
  }

  /** Follows the nodes, whose world matrices must be up to date. */
  update() {
    let changed = false;
    for (const collider of this.colliders) {
      const active = visibleInHierarchy(collider.node);
      if (active !== collider.active) {
        collider.active = active;
        changed = true;
      }
      if (collider.world.equals(collider.node.matrixWorld)) continue;
      collider.world.copy(collider.node.matrixWorld);
      collider.inverse.copy(collider.world).invert();
      updateBounds(collider);
      changed = true;
    }
    if (changed) this.version += 1;
  }

  raycast(origin: Vector3, direction: Vector3, maximum: number, mask: number, hit: StageHit) {
    hit.distance = -1;
    hit.reflects = false;
    let limit = maximum;
    for (const collider of this.colliders) {
      if (!collider.active || ((mask >>> Math.min(collider.data.Layer, 31)) & 1) === 0) continue;
      if (rayBounds(origin, direction, collider.worldBounds, 0, limit) < 0) continue;
      const distance = this.rayCollider(collider, origin, direction, limit);
      if (distance < 0 || distance > limit) continue;
      limit = distance;
      hit.distance = distance;
      hit.normal.copy(this.normal).normalize();
      if (hit.normal.dot(direction) > 0) hit.normal.negate();
      hit.reflects = (collider.data.Gate ?? 0) > 0;
    }
  }

  private rayCollider(collider: StageCollider, origin: Vector3, direction: Vector3, limit: number) {
    if (collider.data.Shape === 'sphere' || collider.data.Shape === 'capsule') {
      return rayCapsule(collider, origin, direction, limit, this.normal);
    }
    // The local direction keeps its length, so distances stay in world units
    const { elements: e } = collider.inverse;
    const { x, y, z } = direction;
    const localOrigin = this.localOrigin.copy(origin).applyMatrix4(collider.inverse);
    const localDirection = this.localDirection.set(
      e[0] * x + e[4] * y + e[8] * z,
      e[1] * x + e[5] * y + e[9] * z,
      e[2] * x + e[6] * y + e[10] * z,
    );
    let distance: number;
    if (collider.tree === undefined) {
      distance = rayBounds(localOrigin, localDirection, collider.localBounds, 0, limit);
      if (distance <= HIT_EPSILON || faceAxis < 0) return -1;
      this.normal.set(0, 0, 0).setComponent(faceAxis, faceSide);
    } else {
      distance = rayMesh(collider.tree, localOrigin, localDirection, limit, this.normal);
      if (distance < 0) return -1;
    }
    const { x: nx, y: ny, z: nz } = this.normal;
    this.normal.set(
      e[0] * nx + e[1] * ny + e[2] * nz,
      e[4] * nx + e[5] * ny + e[6] * nz,
      e[8] * nx + e[9] * ny + e[10] * nz,
    );
    return distance;
  }
}
