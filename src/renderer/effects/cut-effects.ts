import { Group, type Camera, type Texture } from 'three';

import { DEFAULT_COLORS, type ColorScheme } from '../../core/colors';
import type { Replay, ReplayNoteEvent } from '../../core/replay/types';
import { acquireObjectPack } from '../game-objects/object-pack';
import type { RendererLook } from '../look';
import { buildCutIndex, clockScale, createCutIndex } from './cut-index';
import { CutParticles, type CutParticleKind } from './cut-particles';
import { ShockwaveEffect } from './shockwave-effect';

const PARTICLE_KINDS: readonly CutParticleKind[] = ['explosion', 'direction', 'bomb'];

/** Sparkles and floor shockwave of good and bomb cuts, as a pure function of song time. Both start disabled. */
export class CutEffects {
  readonly root = new Group();

  private readonly sparkles = new Group();
  private readonly particles = PARTICLE_KINDS.map((kind) => ({
    kind,
    system: new CutParticles(kind),
  }));
  private readonly shockwave: ShockwaveEffect;
  private replay: Replay | null = null;
  private index = createCutIndex();
  private stale = false;
  private indexedCount = 0;
  private indexedFirst: ReplayNoteEvent | undefined;
  private indexedLast: ReplayNoteEvent | undefined;
  private colors: ColorScheme = DEFAULT_COLORS;
  private readonly releasePack: (() => void) | null = null;

  constructor(sceneTexture: { value: Texture }, sceneDepth: { value: Texture }, look: RendererLook = 'classic') {
    this.shockwave = new ShockwaveEffect(sceneTexture, sceneDepth);
    this.sparkles.visible = false;
    this.root.add(this.sparkles);
    for (const { system } of this.particles) this.sparkles.add(system.mesh);
    if (look === 'game') {
      this.releasePack = acquireObjectPack((pack) => {
        this.shockwave.useGameObjects(pack);
        for (const { system } of this.particles) system.useGameObjects(pack);
      });
    }
  }

  setReplay(replay: Replay | null) {
    this.replay = replay;
    this.indexedCount = -1;
    this.stale = true;
    this.update(Number.NEGATIVE_INFINITY);
  }

  /** replay.notes has grown. */
  refresh() {
    this.stale = true;
  }

  setColors(colors: ColorScheme) {
    this.colors = colors;
    for (const { system } of this.particles) system.invalidate();
  }

  setSparklesEnabled(enabled: boolean) {
    this.sparkles.visible = enabled;
  }

  setShockwaveEnabled(enabled: boolean) {
    this.shockwave.mesh.parent?.remove(this.shockwave.mesh);
    if (enabled) this.root.add(this.shockwave.mesh);
  }

  private get shockwaveEnabled() {
    return this.shockwave.mesh.parent !== null;
  }

  private rebuildIndex() {
    this.stale = false;
    const notes = this.replay?.notes ?? [];
    const first = notes[0];
    const last = notes.at(-1);
    // Live chunks without notes also call refresh
    if (notes.length === this.indexedCount && first === this.indexedFirst && last === this.indexedLast) return;
    this.indexedCount = notes.length;
    this.indexedFirst = first;
    this.indexedLast = last;
    this.index = this.replay === null ? createCutIndex() : buildCutIndex(this.replay);
    for (const { kind, system } of this.particles) system.setBursts(this.index[kind]);
  }

  /** `songTime` in seconds. */
  update(songTime: number) {
    if (!this.sparkles.visible && !this.shockwaveEnabled) return;
    if (this.stale) this.rebuildIndex();
    const time = this.replay === null ? songTime : songTime * clockScale(this.replay);
    if (this.sparkles.visible) for (const { system } of this.particles) system.update(time, this.colors);
    if (this.shockwaveEnabled) this.shockwave.update(time, this.index.shockwaves);
  }

  /** Screen area that needs the displacement pass for the shockwave, or null when there is none. */
  displacementRegion(camera: Camera) {
    return this.shockwaveEnabled ? this.shockwave.screenRegion(camera) : null;
  }

  dispose() {
    for (const { system } of this.particles) system.dispose();
    this.shockwave.dispose();
    this.releasePack?.();
  }
}
