import { type Matrix4, Vector3 } from 'three';

import type { VivifyLodGroup, VivifyNode } from './pack';

/** QualitySettings.lodBias of the game; its maximumLODLevel is 0. */
const LOD_BIAS = 2;

const center = new Vector3();

/** The LODGroups of one instance. */
export class VivifyLods {
  /** 1 for each node whose renderers the last update hides. */
  readonly hidden: Uint8Array;
  private readonly groups: { node: number; group: VivifyLodGroup }[];

  constructor(nodes: readonly VivifyNode[]) {
    this.hidden = new Uint8Array(nodes.length);
    this.groups = nodes.flatMap(({ lod }, node) => (lod?.enabled ? [{ node, group: lod }] : []));
  }

  /** `eye`: the camera's position in Unity's space. */
  update(worlds: readonly Matrix4[], active: ArrayLike<number>, eye: Vector3, { elements }: Matrix4) {
    if (this.groups.length === 0) return;
    this.hidden.fill(0);
    // 1 / tan of half the vertical field of view, or 1 / half the height of an orthographic view
    const zoom = elements[5] ?? 1;
    const orthographic = elements[15] === 1;
    for (const { node, group } of this.groups) {
      const world = worlds[node];
      // an inactive group leaves all levels on
      if (world === undefined || active[node] !== 1) continue;
      const size = group.size * world.getMaxScaleOnAxis();
      const distance = orthographic ? 1 : center.fromArray(group.center).applyMatrix4(world).distanceTo(eye);
      const height = ((size * 0.5 * zoom) / distance) * LOD_BIAS;
      const shown = group.levels.find((level) => height >= level.height);
      for (const { nodes } of group.levels) for (const own of nodes) this.hidden[own] = 1;
      for (const own of shown?.nodes ?? []) this.hidden[own] = 0;
    }
  }
}

/** Unity's class ids: components that are drawn or reported elsewhere, or draw and move nothing by themselves. */
const SILENT = new Set([
  20, 114, 137, 154, 198, 199, 205, 215, 218, 222, 223, 225, 328, 330,
  // physics
  50, 54, 57, 58, 59, 60, 61, 62, 64, 65, 66, 68, 70, 75, 135, 136, 138, 143, 144, 145, 146, 153, 229, 231, 232, 233,
  234, 235, 247, 249, 250, 251, 252, 253, 254, 255, 256, 257, 19719996,
  // sound, navigation, occlusion, and what only marks a camera
  41, 81, 82, 92, 124, 164, 165, 166, 167, 168, 169, 170, 191, 192, 195, 208,
]);

const NAMES = new Map([
  [96, 'TrailRenderer'],
  [102, 'TextMesh'],
  [111, 'Animation'],
  [119, 'Projector'],
  [120, 'LineRenderer'],
  [122, 'Halo'],
  [123, 'LensFlare'],
  [182, 'WindZone'],
  [183, 'Cloth'],
  [210, 'SortingGroup'],
  [212, 'SpriteRenderer'],
  [220, 'LightProbeGroup'],
  [227, 'BillboardRenderer'],
  [259, 'LightProbeProxyVolume'],
  [320, 'PlayableDirector'],
  [331, 'SpriteMask'],
  [73398921, 'VFXRenderer'],
  [483693784, 'TilemapRenderer'],
  [895512359, 'AimConstraint'],
  [1183024399, 'LookAtConstraint'],
  [1773428102, 'ParentConstraint'],
  [1818360608, 'PositionConstraint'],
  [1818360609, 'RotationConstraint'],
  [1818360610, 'ScaleConstraint'],
  [1971053207, 'SpriteShapeRenderer'],
  [2083052967, 'VisualEffect'],
]);

/** The class ids in `other` of what shows in the game: renderers, Halo and Projector. */
const DRAWING = new Set([96, 102, 119, 120, 122, 212, 227, 73398921, 483693784, 1971053207, 2083052967]);

/** Whether a prefab can show or light anything: one of only cameras or empty objects does neither in the game. */
export const vivifyPrefabDraws = (nodes: readonly VivifyNode[]) =>
  nodes.some(
    ({ renderers, lights, particle, graphic, other }) =>
      renderers.length > 0 ||
      (lights?.length ?? 0) > 0 ||
      particle != null ||
      graphic !== undefined ||
      other?.some((id) => DRAWING.has(id)),
  );

/** The components that are not drawn and that nothing else names. */
export function unsupportedVivifyComponents(nodes: readonly VivifyNode[]) {
  const counts = new Map<string, number>();
  const add = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  // only a camera with a FlareLayer (124) draws lens flares, and the game's cameras have none
  const flares = nodes.some(({ other }) => other?.includes(124));
  for (const { other, graphic, lod, projector } of nodes) {
    for (const id of other ?? [])
      if (!SILENT.has(id) && (id !== 123 || flares) && (id !== 119 || projector == null))
        add(NAMES.get(id) ?? `Unity component ${String(id)}`);
    if (projector?.enabled === true && projector.material === null) add('Projector without a drawable material');
    if (graphic !== undefined) add(`UI ${graphic}`);
    if (lod?.fades === true) add('LOD cross-fades');
  }
  return [...counts].map(([name, count]) => `${name} (${String(count)})`);
}
