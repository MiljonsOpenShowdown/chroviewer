import { InstancedBufferGeometry, Mesh, PerspectiveCamera, Texture } from 'three';
import { describe, expect, test } from 'vite-plus/test';

import type { Replay, ReplayNoteEvent } from '../../core/replay/types';
import { CutEffects } from './cut-effects';
import { buildCutIndex } from './cut-index';

function cut(time: number, overrides: Partial<ReplayNoteEvent> = {}): ReplayNoteEvent {
  return {
    noteId: { time, lineLayer: 0, lineIndex: 1, colorType: 0, cutDirection: 1 },
    eventType: 1,
    cutPoint: { x: -0.3, y: 1, z: 1 },
    cutNormal: { x: 1, y: 0, z: 0 },
    saberDirection: { x: 0, y: -1, z: 0 },
    saberType: 0,
    directionOk: true,
    saberSpeed: 20,
    cutAngle: 0,
    cutDistanceToCenter: 0,
    cutDirectionDeviation: 0,
    beforeCutRating: 1,
    afterCutRating: 1,
    time,
    unityTimescale: 1,
    timeSyncTimescale: 1,
    ...overrides,
  };
}

const bomb = (time: number) =>
  cut(time, { eventType: 4, noteId: { time, lineLayer: 0, lineIndex: 1, colorType: 3, cutDirection: 0 } });

// SAFETY: the effects only read notes and metadata.songSpeed
const replayOf = (notes: ReplayNoteEvent[]) => ({ notes, metadata: {} }) as unknown as Replay;

function visibleMeshes(effects: CutEffects) {
  const meshes: Mesh[] = [];
  effects.root.traverseVisible((child) => {
    if (child instanceof Mesh) meshes.push(child);
  });
  return meshes;
}

/** Every live instance, to compare two moments exactly. */
function snapshot(effects: CutEffects) {
  return visibleMeshes(effects).map(({ geometry }) => {
    if (!(geometry instanceof InstancedBufferGeometry)) return 'shockwave';
    const count = geometry.instanceCount;
    return ['cutOrigin', 'cutDirection', 'cutColor'].map((name) => {
      const attribute = geometry.getAttribute(name);
      return Array.from(attribute.array.slice(0, count * attribute.itemSize));
    });
  });
}

function enabledEffects(replay: Replay | null) {
  const effects = new CutEffects({ value: new Texture() }, { value: new Texture() });
  effects.setReplay(replay);
  effects.setSparklesEnabled(true);
  effects.setShockwaveEnabled(true);
  return effects;
}

describe('CutEffects', () => {
  test('draws nothing without a replay, before a cut and after its effects end', () => {
    const preview = enabledEffects(null);
    preview.update(1);
    expect(visibleMeshes(preview)).toHaveLength(0);
    expect(preview.displacementRegion(new PerspectiveCamera())).toBeNull();

    const effects = enabledEffects(replayOf([cut(1)]));
    effects.update(0.99);
    expect(visibleMeshes(effects)).toHaveLength(0);
    effects.update(1.1);
    expect(visibleMeshes(effects)).toHaveLength(3);
    effects.setShockwaveEnabled(false);
    expect(visibleMeshes(effects)).toHaveLength(2);
    expect(effects.displacementRegion(new PerspectiveCamera())).toBeNull();
    effects.update(3.5);
    expect(visibleMeshes(effects)).toHaveLength(0);
  });

  test('a seek gives the same particles as playing there', () => {
    const effects = enabledEffects(replayOf([cut(1), cut(1.3), bomb(1.35), cut(1.8)]));
    effects.update(1.4);
    const first = snapshot(effects);
    effects.update(1.9);
    expect(snapshot(effects)).not.toEqual(first);
    effects.update(1.4);
    expect(snapshot(effects)).toEqual(first);
  });

  test('refresh picks up appended notes only while enabled', () => {
    const replay = replayOf([cut(1)]);
    const effects = enabledEffects(replay);
    effects.setSparklesEnabled(false);
    effects.setShockwaveEnabled(false);
    replay.notes.push(cut(5));
    effects.refresh();
    effects.update(5.1);
    expect(effects.displacementRegion(new PerspectiveCamera())).toBeNull();
    // The shockwave does not need the sparkles
    effects.setShockwaveEnabled(true);
    effects.update(5.1);
    expect(visibleMeshes(effects)).toHaveLength(1);
    effects.setSparklesEnabled(true);
    effects.update(5.1);
    expect(visibleMeshes(effects)).toHaveLength(3);
  });

  test('the displacement region stays on screen with part of the wave behind the camera', () => {
    const effects = enabledEffects(replayOf([cut(1)]));
    effects.update(1.4);
    const camera = new PerspectiveCamera(80, 1.6, 0.1, 100);
    camera.position.set(0, 1.7, 2);
    camera.updateMatrixWorld();
    const region = effects.displacementRegion(camera);
    expect(region?.minX).toBeLessThanOrEqual(0);
    expect(region?.minY).toBeLessThanOrEqual(0);
    // the wave lies on the floor, so its area ends near the horizon
    expect(region?.maxY).toBeGreaterThan(0.3);
    expect(region?.maxY).toBeLessThan(0.6);
    camera.lookAt(0, 20, 2);
    camera.updateMatrixWorld();
    expect(effects.displacementRegion(camera)).toBeNull();
  });
});

describe('buildCutIndex', () => {
  test('bad cuts and misses emit nothing, bombs only sparkle', () => {
    const index = buildCutIndex(replayOf([cut(1, { eventType: 2 }), cut(2, { eventType: 3 }), bomb(3)]));
    expect([index.explosion, index.direction].flat()).toHaveLength(0);
    expect(index.bomb.map((burst) => burst.count)).toEqual([70]);
    expect(index.shockwaves).toHaveLength(1);
  });

  test('keeps the particle limits and the shockwave interval of the game', () => {
    const notes = Array.from({ length: 40 }, (_, index) => cut(1 + index * 0.05));
    const index = buildCutIndex(replayOf(notes));
    const alive = index.direction.filter((burst) => burst.time <= 1.3 && burst.time + burst.minimumLifetime > 1.3);
    expect(alive.reduce((sum, burst) => sum + burst.count, 0)).toBeLessThanOrEqual(500);
    expect(index.shockwaves).toHaveLength(20);
  });

  test('direction sparkles live until just after the next note of the colour', () => {
    const [first, last] = buildCutIndex(replayOf([cut(1), cut(1.9)])).direction;
    expect(first?.maximumLifetime).toBeCloseTo(1.2);
    expect(last?.maximumLifetime).toBeCloseTo(2.4);
  });
});
