import {
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  Matrix4,
  type BufferGeometry,
  type CubeTexture,
  type ShaderMaterial,
} from 'three';

import { DEFAULT_COLORS, type ColorScheme } from '../../core/colors';
import type { MapRenderData } from '../../core/placement/map-render-data';
import type { Replay } from '../../core/replay/types';
import type { FogUniforms } from '../bloomfog/pipeline';
import { BombDebris } from '../game-objects/bomb-debris';
import { createGameDebrisMaterial } from '../game-objects/object-materials';
import { acquireObjectPack, type ObjectPack } from '../game-objects/object-pack';
import type { RendererLook } from '../look';
import { InstancedGroup } from '../map/instanced-group';
import { createNoteMaterial } from '../materials/map-object-materials';
import { writeScoreOccluderStencil } from '../materials/score-occluder-stencil';
import { MirrorPassMaterial } from '../mirror/mirror-pass-material';
import { createNoteReflection } from '../note-reflection';
import { chainLinkGeometry, noteBodyGeometry } from '../object-geometry';
import { OBJECT_VERT } from '../shaders/chunks';
import { NOTE_FRAG } from '../shaders/map-object-shaders';
import type { DrawVivifyObject } from '../vivify/vivify-objects';
import {
  computeDebrisCut,
  createDebrisCut,
  debrisEntries,
  debrisMatrix,
  HEAD_MIN_Y,
  isChainHead,
  isChainLink,
  MAX_LIFE,
  type DebrisEntry,
} from './note-debris-motion';

const MAX_CUTS = 64;
const DEFAULT_JUMP_SPEED = 16;
// A missed note keeps its speed from here
const MISSED_TIME = 0.15;
const CUT_EDGE_WIDTH = 0.02;

const DEBRIS_VERT = /* glsl */ `
attribute vec4 instancePlane;
attribute float instanceMinY;
varying vec3 vDebrisLocal;
varying vec4 vDebrisPlane;
varying float vDebrisMinY;
${OBJECT_VERT.replace('void main()', 'void objectMain()')}
void main() {
  objectMain();
  vDebrisLocal = position;
  vDebrisPlane = instancePlane;
  vDebrisMinY = instanceMinY;
  // the dissolve pattern turns with the piece
  vCutoutPos = position + noodleCutoutOffset(instanceCutoutSeed);
}
`;

const DEBRIS_FRAG = /* glsl */ `
varying vec3 vDebrisLocal;
varying vec4 vDebrisPlane;
varying float vDebrisMinY;
float debrisCutEdge = 0.0;
${NOTE_FRAG.replace('void main()', 'void noteMain()').replace(
  'float dissolveEdge = applyNativeCutoutDissolve();',
  'float dissolveEdge = max(applyNativeCutoutDissolve(), debrisCutEdge);',
)}
void main() {
  float planeDistance = dot(vDebrisPlane.xyz, vDebrisLocal) + vDebrisPlane.w;
  if (planeDistance < 0.0 || vDebrisLocal.y < vDebrisMinY) discard;
  debrisCutEdge = step(planeDistance, ${CUT_EDGE_WIDTH});
  noteMain();
}
`;

let sharedReflection: CubeTexture | undefined;

// Like a note, but two sided: the back faces close the cut, as the game's note shader does.
function createDebrisMaterial(fog: FogUniforms) {
  sharedReflection ??= createNoteReflection();
  const note = createNoteMaterial(fog, DEFAULT_COLORS.leftNote, sharedReflection);
  const material = new MirrorPassMaterial({
    defines: { ...note.defines, MIRROR_FACE_CORRECTION: '' },
    uniforms: { ...note.uniforms, _MirrorPass: { value: 0 } },
    vertexShader: DEBRIS_VERT,
    fragmentShader: DEBRIS_FRAG,
    side: DoubleSide,
  });
  note.dispose();
  return writeScoreOccluderStencil(material);
}

/** In m/s: one for the map, or one for each song time in seconds. */
type JumpSpeed = number | ((songTime: number) => number);

class DebrisGroup {
  readonly group: InstancedGroup;
  readonly vertices: ArrayLike<number>;
  private readonly planes = new InstancedBufferAttribute(new Float32Array(MAX_CUTS * 8), 4);
  private readonly minY = new InstancedBufferAttribute(new Float32Array(MAX_CUTS * 2), 1);
  private count = 0;

  constructor(geometry: BufferGeometry, material: ShaderMaterial) {
    this.group = new InstancedGroup(geometry, material, MAX_CUTS * 2);
    this.vertices = geometry.getAttribute('position').array;
    this.planes.setUsage(DynamicDrawUsage);
    this.minY.setUsage(DynamicDrawUsage);
    geometry.setAttribute('instancePlane', this.planes);
    geometry.setAttribute('instanceMinY', this.minY);
    this.group.mesh.visible = false;
  }

  begin() {
    this.count = 0;
    this.group.begin();
  }

  push(...[matrix, color, dissolve, seed]: Parameters<InstancedGroup['push']>) {
    this.group.push(matrix, color, dissolve, seed);
    this.count++;
  }

  setClip(x: number, y: number, z: number, w: number, minY: number) {
    this.planes.setXYZW(this.count, x, y, z, w);
    this.minY.setX(this.count, minY);
  }

  end() {
    this.group.end();
    this.group.mesh.visible = this.count > 0;
    if (this.count === 0) return;
    for (const attribute of [this.planes, this.minY]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, this.count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }
}

/** The two halves of each cut note, as a pure function of song time. */
export class NoteDebris {
  readonly root = new Group();

  private material: ShaderMaterial;
  private bodies: DebrisGroup;
  private heads: DebrisGroup;
  private links: DebrisGroup;
  private bombs: BombDebris | null = null;
  private readonly releasePack: (() => void) | null = null;
  private readonly cache = Array.from({ length: MAX_CUTS }, () => ({
    entry: undefined as DebrisEntry | undefined,
    cut: createDebrisCut(),
  }));
  private readonly matrix = new Matrix4();
  private replay: Replay | null = null;
  private entries: DebrisEntry[] = [];
  private jumpSpeed: JumpSpeed = DEFAULT_JUMP_SPEED;
  private stale = false;
  private colors: ColorScheme = DEFAULT_COLORS;

  constructor(fog: FogUniforms, look: RendererLook = 'classic') {
    this.material = createDebrisMaterial(fog);
    this.bodies = new DebrisGroup(noteBodyGeometry(), this.material);
    // A classic chain head is a note body that the shader cuts off
    this.heads = this.bodies;
    this.links = new DebrisGroup(chainLinkGeometry(), this.material);
    this.root.add(this.bodies.group.mesh, this.links.group.mesh);
    if (look === 'game') {
      this.releasePack = acquireObjectPack((pack) => {
        this.useGameObjects(pack, fog);
      });
    }
  }

  private useGameObjects(pack: ObjectPack, fog: FogUniforms) {
    this.root.remove(this.bodies.group.mesh, this.links.group.mesh);
    this.disposeGroups();
    this.material = createGameDebrisMaterial(fog, pack);
    this.bodies = new DebrisGroup(pack.geometry('note_cube'), this.material);
    this.heads = new DebrisGroup(pack.geometry('chain_head'), this.material);
    this.links = new DebrisGroup(pack.geometry('chain_link'), this.material);
    this.bombs = new BombDebris(pack, fog);
    this.root.add(this.bodies.group.mesh, this.heads.group.mesh, this.links.group.mesh, this.bombs.group.mesh);
    this.clearCuts();
    this.refresh();
  }

  setReplay(replay: Replay | null) {
    this.replay = replay;
    this.entries = [];
    this.clearCuts();
    this.refresh();
    this.update(Number.NEGATIVE_INFINITY);
  }

  refresh() {
    this.stale = true;
    if (this.root.visible) this.rebuild();
  }

  /** The map's note jump speed, which the halves inherit. */
  setJumpSpeed(speed: JumpSpeed) {
    if (speed === this.jumpSpeed) return;
    this.jumpSpeed = speed;
    this.clearCuts();
  }

  private rebuild() {
    this.entries = this.replay === null ? [] : debrisEntries(this.replay.notes);
    this.bombs?.setNotes(this.replay?.notes ?? []);
    this.stale = false;
  }

  private clearCuts() {
    for (const slot of this.cache) slot.entry = undefined;
  }

  setColors(colors: ColorScheme) {
    this.colors = colors;
  }

  setEnabled(enabled: boolean) {
    this.root.visible = enabled;
    if (enabled && this.stale) this.rebuild();
  }

  update(songTime: number, vivify?: DrawVivifyObject, notes?: MapRenderData['vivifyDebrisNotes']) {
    if (!this.root.visible) return;
    this.bodies.begin();
    if (this.heads !== this.bodies) this.heads.begin();
    this.links.begin();
    const songSpeed = this.replay?.metadata.songSpeed || 1;
    let low = 0;
    let high = this.entries.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.entries[middle]?.time ?? 0) <= songTime) low = middle + 1;
      else high = middle;
    }
    let active = 0;
    for (let index = low - 1; index >= 0 && active < MAX_CUTS; index--) {
      const entry = this.entries[index];
      const slot = this.cache[index % MAX_CUTS];
      if (entry === undefined || slot === undefined) break;
      const elapsed = (songTime - entry.time) / songSpeed;
      if (elapsed >= MAX_LIFE) break;
      if (elapsed >= entry.life) continue;
      active++;

      const body = isChainHead(entry.note) ? this.heads : this.bodies;
      const target = isChainLink(entry.note) ? this.links : body;
      // entries are new objects after a refresh, the cut itself only changes with its note or lifetime
      if (slot.entry?.note !== entry.note || slot.entry.life !== entry.life) {
        const { jumpSpeed } = this;
        const speed =
          typeof jumpSpeed === 'number'
            ? jumpSpeed
            : jumpSpeed(Math.min(entry.time, entry.note.noteId.time + MISSED_TIME));
        computeDebrisCut(slot.cut, entry, speed, target.vertices);
        slot.entry = entry;
      }
      const color = entry.note.noteId.colorType === 1 ? this.colors.rightNote : this.colors.leftNote;
      const dissolve = 1 - (elapsed / entry.life) ** 2;
      const minY = isChainHead(entry.note) ? HEAD_MIN_Y : -1;
      const object = notes?.get(entry.note);
      for (const half of slot.cut.halves) {
        const matrix = debrisMatrix(this.matrix, slot.cut, half, elapsed);
        if (
          object !== undefined &&
          vivify?.({
            slot: isChainLink(entry.note)
              ? 'chainLinkDebris'
              : isChainHead(entry.note)
                ? 'chainHeadDebris'
                : 'noteDebris',
            tracks: object.noodle?.tracks,
            matrix,
            start: entry.time,
            color: object.customColor ?? color,
            dissolve,
            seed: Math.round(half.cutoutSeed * 1000),
            cutPlane: [half.normal.x, half.normal.y, -half.normal.z, half.w],
          })
        )
          continue;
        target.setClip(half.normal.x, half.normal.y, half.normal.z, half.w, minY);
        target.push(matrix, color, dissolve, half.cutoutSeed);
      }
    }
    this.bodies.end();
    if (this.heads !== this.bodies) this.heads.end();
    this.links.end();
    this.bombs?.update(songTime, songSpeed);
  }

  private disposeGroups() {
    this.bodies.group.dispose();
    if (this.heads !== this.bodies) this.heads.group.dispose();
    this.links.group.dispose();
    this.bombs?.group.mesh.removeFromParent();
    this.bombs?.dispose();
    this.material.dispose();
  }

  dispose() {
    this.disposeGroups();
    this.releasePack?.();
  }
}
