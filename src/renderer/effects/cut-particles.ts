import {
  AddEquation,
  CustomBlending,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OneFactor,
  ShaderMaterial,
  SrcAlphaFactor,
  Vector2,
  Vector3,
  ZeroFactor,
} from 'three';

import type { ColorScheme, Rgb } from '../../core/colors';
import { cutDirectionEuler } from '../../core/placement/grid';
import type { ReplayNoteEvent } from '../../core/replay/types';
import { GAME_RENDER_ORDER } from '../game-objects/object-materials';
import type { ObjectPack } from '../game-objects/object-pack';
import { AFTER_SCREEN_DISPLACEMENT_LAYER } from '../mirror/planar-mirror';
import { burstsBefore, type CutBurst } from './cut-index';
import { CUT_SPARKLE_FRAG, CUT_SPARKLE_VERT } from './cut-shaders';

export type CutParticleKind = 'explosion' | 'direction' | 'bomb';

interface CutParticleSystem {
  /** The system's particle limit in the game. */
  particleLimit: number;
  startAlpha: number;
  speedLimit: number;
  /** Unity's limit velocity dampen, applied 30 times a second. */
  dampen: number;
  drag: number;
  noiseStrength: number;
  size: number;
  lengthScale: number;
  fadeIn: readonly [number, number];
  speedAlpha: number;
}

const SYSTEMS: Record<CutParticleKind, CutParticleSystem> = {
  explosion: {
    particleLimit: 500,
    startAlpha: 0.5,
    speedLimit: 1,
    dampen: 0.5,
    drag: 1,
    noiseStrength: 0,
    size: 0.015,
    lengthScale: 3,
    fadeIn: [0.04118, 0.06764],
    speedAlpha: 0,
  },
  direction: {
    particleLimit: 500,
    startAlpha: 0.5,
    speedLimit: 1,
    dampen: 0.3,
    drag: 0,
    noiseStrength: 1,
    size: 0.015,
    lengthScale: 1,
    fadeIn: [0, 0.03],
    speedAlpha: 0,
  },
  bomb: {
    particleLimit: 200,
    startAlpha: 1,
    speedLimit: 0,
    dampen: 0.12,
    drag: 0,
    noiseStrength: 0.7,
    size: 0.013,
    lengthScale: 0.5,
    fadeIn: [0, 0.04118],
    speedAlpha: 0.1,
  },
};

const BOMB_SPARKLE_COLOR: Rgb = [1, 1, 1];

// u runs along the streak from its head, v across it
function sparkleGeometry() {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
  geometry.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = 0;
  return geometry;
}

let randomState = 0;

function random() {
  randomState = (randomState + 0x6d2b79f5) | 0;
  let value = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
}

function setRandomDirection(target: Vector3) {
  const y = random() * 2 - 1;
  const angle = random() * Math.PI * 2;
  const radius = Math.sqrt(1 - y * y);
  return target.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
}

const cutPoint = new Vector3();
const saberDirection = new Vector3();
const right = new Vector3();
const up = new Vector3();
const forward = new Vector3();
const position = new Vector3();
const direction = new Vector3();
const scatter = new Vector3();

/** Axes of the game's LookRotation(cutNormal, saberDir), in the scene's space (z negated). */
function setCutFrame(note: ReplayNoteEvent) {
  cutPoint.set(note.cutPoint.x, note.cutPoint.y, -note.cutPoint.z);
  forward.set(note.cutNormal.x, note.cutNormal.y, note.cutNormal.z).normalize();
  saberDirection.set(note.saberDirection.x, note.saberDirection.y, note.saberDirection.z).normalize();
  if (right.crossVectors(saberDirection, forward).lengthSq() < 1e-4) {
    // AI plays and converted legacy replays have no real cut plane: swing along the note's arrow
    const angle = (cutDirectionEuler(note.noteId.cutDirection) * Math.PI) / 180;
    saberDirection.set(Math.sin(angle), -Math.cos(angle), 0);
    forward.set(-saberDirection.y, saberDirection.x, 0);
    right.crossVectors(saberDirection, forward);
  }
  right.normalize();
  up.crossVectors(forward, right);
  for (const axis of [right, up, forward, saberDirection]) axis.z = -axis.z;
}

function emit(kind: CutParticleKind, burst: CutBurst, index: number) {
  switch (kind) {
    case 'explosion':
    case 'bomb': {
      const radius = kind === 'bomb' ? 0.5 : 0.25;
      setRandomDirection(direction);
      position.copy(cutPoint).addScaledVector(direction, radius * Math.cbrt(random()));
      return kind === 'bomb' ? 5 + 2 * random() : 8 + 2 * random();
    }
    case 'direction': {
      const angle = ((40 + (130 * index) / burst.count) * Math.PI) / 180;
      direction.copy(right).multiplyScalar(Math.cos(angle)).addScaledVector(up, Math.sin(angle));
      position
        .copy(cutPoint)
        .addScaledVector(saberDirection, -0.2)
        .addScaledVector(direction, 0.5 * Math.sqrt(random()));
      direction.lerp(setRandomDirection(scatter), 0.05).normalize();
      return 5 + 10 * random();
    }
  }
}

const instanceAttribute = (capacity: number, itemSize: number) =>
  new InstancedBufferAttribute(new Float32Array(capacity * itemSize), itemSize).setUsage(DynamicDrawUsage);

/** One particle system: the bursts alive at a song time, written to a fixed instance pool. */
export class CutParticles {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;

  private readonly capacity: number;
  private readonly origins: InstancedBufferAttribute;
  private readonly directions: InstancedBufferAttribute;
  private readonly colors: InstancedBufferAttribute;
  private readonly time = { value: 0 };
  private bursts: readonly CutBurst[] = [];
  // With `end` fixed, bursts only ever expire as time passes, so the two counts name the live set
  private end = -1;
  private live = -1;

  constructor(private readonly kind: CutParticleKind) {
    const system = SYSTEMS[kind];
    // A burst keeps its slots until its longest possible lifetime, so more than the limit can be in the pool
    this.capacity = system.particleLimit * 2;
    this.origins = instanceAttribute(this.capacity, 4);
    this.directions = instanceAttribute(this.capacity, 4);
    this.colors = instanceAttribute(this.capacity, 4);
    const geometry = sparkleGeometry();
    geometry.setAttribute('cutOrigin', this.origins);
    geometry.setAttribute('cutDirection', this.directions);
    geometry.setAttribute('cutColor', this.colors);
    const material = new ShaderMaterial({
      vertexShader: CUT_SPARKLE_VERT,
      fragmentShader: CUT_SPARKLE_FRAG,
      uniforms: {
        _Time: this.time,
        _StartAlpha: { value: system.startAlpha },
        _SpeedLimit: { value: system.speedLimit },
        _LimitRate: { value: -30 * Math.log(1 - system.dampen) },
        _Drag: { value: system.drag },
        _NoiseStrength: { value: system.noiseStrength },
        _Size: { value: system.size },
        _LengthScale: { value: system.lengthScale },
        _FadeIn: { value: new Vector2(...system.fadeIn) },
        _SpeedAlpha: { value: system.speedAlpha },
      },
      // Sparkles leave the target's alpha alone: they brighten themselves and do not bloom
      transparent: true,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: SrcAlphaFactor,
      blendDst: OneFactor,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
      depthWrite: false,
      side: DoubleSide,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    // After the shockwave, whose scene copy has no sparkles
    this.mesh.renderOrder = 1003;
    this.mesh.layers.set(AFTER_SCREEN_DISPLACEMENT_LAYER);
    this.mesh.userData.mirrorExcluded = true;
  }

  get count() {
    return this.mesh.geometry.instanceCount;
  }

  /** The game's streak texture and its white boost. */
  useGameObjects(pack: ObjectPack) {
    const { material } = this.mesh;
    material.defines.GAME_LOOK = '';
    material.uniforms._SparkleTex = { value: pack.texture('sparkle') };
    material.needsUpdate = true;
    this.mesh.renderOrder = GAME_RENDER_ORDER.sparkles;
  }

  setBursts(bursts: readonly CutBurst[]) {
    this.bursts = bursts;
    this.invalidate();
  }

  invalidate() {
    this.end = -1;
  }

  /** `time` is on the bursts' clock. */
  update(time: number, colors: ColorScheme) {
    this.time.value = time;
    const end = burstsBefore(this.bursts, time);
    let live = 0;
    for (let index = end - 1; index >= 0; index--) {
      const burst = this.bursts[index];
      // no burst lives longer than 2.4 s
      if (burst === undefined || time - burst.time > 2.4) break;
      if (time < burst.time + burst.maximumLifetime) live++;
    }
    if (end === this.end && live === this.live) return;
    this.end = end;
    this.live = live;
    this.write(time, colors);
  }

  private write(time: number, colors: ColorScheme) {
    let cursor = 0;
    let remaining = this.live;
    // Newest first: if the pool runs out, the oldest and faintest particles go
    for (let index = this.end - 1; index >= 0 && remaining > 0; index--) {
      const burst = this.bursts[index];
      if (burst === undefined || time >= burst.time + burst.maximumLifetime) continue;
      remaining--;
      cursor = this.writeBurst(burst, cursor, colors);
    }
    this.mesh.geometry.instanceCount = cursor;
    this.mesh.visible = cursor > 0;
    if (cursor === 0) return;
    for (const attribute of [this.origins, this.directions, this.colors]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, cursor * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }

  private writeBurst(burst: CutBurst, start: number, colors: ColorScheme) {
    const { note, minimumLifetime, maximumLifetime } = burst;
    const noteColor = note.noteId.colorType === 1 ? colors.rightNote : colors.leftNote;
    // Unity hands particle colours to the shader unconverted, so these stay sRGB values
    const color = this.kind === 'bomb' ? BOMB_SPARKLE_COLOR : noteColor;
    setCutFrame(note);
    randomState = burst.seed;
    let cursor = start;
    for (let index = 0; index < burst.count && cursor < this.capacity; index++) {
      const speed = emit(this.kind, burst, index);
      const lifetime = minimumLifetime + (maximumLifetime - minimumLifetime) * random();
      this.origins.setXYZW(cursor, position.x, position.y, position.z, burst.time);
      this.directions.setXYZW(cursor, direction.x, direction.y, direction.z, speed);
      this.colors.setXYZW(cursor, color[0], color[1], color[2], lifetime);
      cursor++;
    }
    return cursor;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
