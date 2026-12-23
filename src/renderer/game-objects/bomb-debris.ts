// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/objects/cut_sparks/{mod,settings}.rs, changed
// for three.js
import { Matrix4, Quaternion, Vector3, type ShaderMaterial } from 'three';

import type { Rgb } from '../../core/colors';
import type { ReplayNoteEvent } from '../../core/replay/types';
import type { FogUniforms } from '../bloomfog/pipeline';
import { InstancedGroup } from '../map/instanced-group';
import { createGameBombMaterial } from './object-materials';
import type { ObjectPack } from './object-pack';

const BOMB_CUT = 4;
const PIECES = 40;
const MAX_PIECES = 100;
const MAX_LIFE = 2;
const GRAVITY = -9.81;
const CONE_RADIUS = 0.02;
const CONE_ANGLE = (70 * Math.PI) / 180;
const CONE_PITCH = (30 * Math.PI) / 180;
const COLOR: Rgb = [0.2509804, 0.2509804, 0.2509804];

const xAxis = new Vector3(1, 0, 0);
const yAxis = new Vector3(0, 1, 0);

let randomState = 0;
function random() {
  // mulberry32
  randomState = (randomState + 0x6d2b79f5) | 0;
  let value = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
}

/** The pieces of cut bombs, as a pure function of song time. */
export class BombDebris {
  readonly group: InstancedGroup;

  private readonly material: ShaderMaterial;
  private readonly matrix = new Matrix4();
  private readonly position = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly turn = new Quaternion();
  private readonly scale = new Vector3();
  private bombs: ReplayNoteEvent[] = [];

  constructor(pack: ObjectPack, fog: FogUniforms) {
    this.material = createGameBombMaterial(fog, pack);
    this.group = new InstancedGroup(pack.geometry('bomb_debris'), this.material, MAX_PIECES);
    this.group.mesh.visible = false;
  }

  setNotes(notes: readonly ReplayNoteEvent[]) {
    this.bombs = notes.filter((note) => note.eventType === BOMB_CUT).sort((a, b) => a.time - b.time);
  }

  update(songTime: number, songSpeed: number) {
    let low = 0;
    let high = this.bombs.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((this.bombs[middle]?.time ?? 0) <= songTime) low = middle + 1;
      else high = middle;
    }
    this.group.begin();
    for (let index = low - 1; index >= 0; index--) {
      const bomb = this.bombs[index];
      if (bomb === undefined) break;
      const elapsed = (songTime - bomb.time) / songSpeed;
      if (elapsed >= MAX_LIFE) break;
      this.pushPieces(bomb, elapsed);
    }
    this.group.end();
    this.group.mesh.visible = this.group.mesh.count > 0;
  }

  private pushPieces(bomb: ReplayNoteEvent, elapsed: number) {
    randomState = Math.round(bomb.time * 1000);
    for (let piece = 0; piece < PIECES; piece++) {
      const angle = random() * Math.PI * 2;
      const radius = Math.sqrt(1 - 0.999 * random());
      const life = 1 + random();
      const speed = 6 + 6 * random();
      const size = 0.3 + 0.7 * random();
      const spin = Math.PI * (1 - random() / 2);
      if (elapsed >= life) continue;
      const discX = Math.cos(angle) * radius;
      const discY = Math.sin(angle) * radius;
      const coneY = Math.sin(CONE_ANGLE) * discY;
      const coneZ = Math.cos(CONE_ANGLE);
      // Unity's space, the cone pitched up
      let x = Math.sin(CONE_ANGLE) * discX;
      let y = coneY * Math.cos(CONE_PITCH) + coneZ * Math.sin(CONE_PITCH);
      let z = coneZ * Math.cos(CONE_PITCH) - coneY * Math.sin(CONE_PITCH);
      const length = Math.hypot(x, y, z);
      x /= length;
      y /= length;
      z /= length;
      const startY = CONE_RADIUS * discY;
      this.position.set(
        bomb.cutPoint.x + CONE_RADIUS * discX + x * speed * elapsed,
        bomb.cutPoint.y + startY * Math.cos(CONE_PITCH) + y * speed * elapsed + 0.5 * GRAVITY * elapsed * elapsed,
        -(bomb.cutPoint.z - startY * Math.sin(CONE_PITCH) + z * speed * elapsed),
      );
      this.rotation
        .setFromAxisAngle(yAxis, Math.atan2(x, -z))
        .multiply(this.turn.setFromAxisAngle(xAxis, spin * elapsed - Math.asin(y)));
      this.scale.setScalar(size * (1 - elapsed / life));
      this.group.push(this.matrix.compose(this.position, this.rotation, this.scale), COLOR);
    }
  }

  dispose() {
    this.group.dispose();
    this.material.dispose();
  }
}
