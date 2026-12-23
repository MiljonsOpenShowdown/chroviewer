import { InstancedMesh, Matrix4, ShaderMaterial } from 'three';
import { describe, expect, test } from 'vite-plus/test';

import type { Replay, ReplayNoteEvent } from '../../core/replay/types';
import type { FogUniforms } from '../bloomfog/pipeline';
import { NoteDebris } from './note-debris';

function cut(time: number, overrides: Partial<ReplayNoteEvent> = {}): ReplayNoteEvent {
  return {
    noteId: { time, lineLayer: 0, lineIndex: 1, colorType: 0, cutDirection: 1 },
    eventType: 1,
    cutPoint: { x: -0.3, y: 1, z: 1 },
    cutNormal: { x: -1, y: 0, z: 0 },
    saberDirection: { x: 0, y: -1, z: 0 },
    saberType: 0,
    directionOk: true,
    saberSpeed: 10,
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

function create(notes: ReplayNoteEvent[]) {
  const debris = new NoteDebris({} as FogUniforms);
  debris.setReplay({ metadata: {}, notes } as unknown as Replay);
  const meshes = debris.root.children as InstancedMesh[];
  const matrices = () =>
    meshes.flatMap((mesh) =>
      Array.from({ length: mesh.count }, (_, index) => {
        const matrix = new Matrix4();
        mesh.getMatrixAt(index, matrix);
        return matrix.elements;
      }),
    );
  return { debris, meshes, matrices };
}

describe('note debris', () => {
  test('shows two halves only while the cut is alive', () => {
    const { debris, meshes, matrices } = create([cut(5), cut(6, { eventType: 3 })]);
    debris.update(4.9);
    expect(matrices()).toHaveLength(0);
    expect(meshes.every((mesh) => !mesh.visible)).toBe(true);
    debris.update(5.1);
    expect(matrices()).toHaveLength(2);
    // next note of the colour is 1 s later
    debris.update(6.1);
    expect(matrices()).toHaveLength(0);
  });

  test('is the same after seeking back', () => {
    const { debris, matrices } = create([cut(5), cut(5.5)]);
    debris.update(5.7);
    const first = matrices();
    debris.update(20);
    debris.update(5.2);
    debris.update(5.7);
    expect(matrices()).toEqual(first);
  });

  test('keeps the pool limit and picks the mesh by note kind', () => {
    const notes = Array.from({ length: 100 }, (_, index) => cut(5 + index * 0.001));
    notes.push(cut(9, { noteId: { ...cut(9).noteId, scoringType: 5 } }));
    const { debris, meshes } = create(notes);
    debris.update(5.2);
    expect(meshes.map((mesh) => mesh.count)).toEqual([128, 0]);
    debris.update(9.1);
    expect(meshes.map((mesh) => mesh.count)).toEqual([0, 2]);
  });

  test('stays finite on degenerate cut data', () => {
    const zero = { x: 0, y: 0, z: 0 };
    const { debris, matrices } = create([
      cut(5, { cutNormal: zero, saberDirection: zero, cutPoint: zero, saberSpeed: 0 }),
      cut(5, { cutNormal: { x: 0, y: 0, z: 1 }, saberDirection: { x: 0, y: 0, z: 1 } }),
    ]);
    debris.update(5.1);
    expect(matrices()).toHaveLength(4);
    expect(matrices().flat().every(Number.isFinite)).toBe(true);
  });

  test('moves the halves with the jump speed', () => {
    const { debris, matrices } = create([cut(5)]);
    const depth = () => matrices()[0]?.[14] ?? 0;
    debris.update(5.5);
    const atDefault = depth();
    debris.setJumpSpeed(20);
    debris.update(5.5);
    // half the jump speed is inherited, towards +z
    expect(depth() - atDefault).toBeCloseTo((20 - 16) * 0.5 * 0.5, 5);
  });

  test('catches up with the replay when enabled again', () => {
    const { debris, matrices } = create([]);
    const notes: ReplayNoteEvent[] = [];
    debris.setEnabled(false);
    debris.setReplay({ metadata: {}, notes } as unknown as Replay);
    notes.push(cut(5));
    debris.refresh();
    debris.setEnabled(true);
    debris.update(5.1);
    expect(matrices()).toHaveLength(2);
  });

  test('extends the note shader', () => {
    const material = (create([]).meshes[0] as InstancedMesh).material as ShaderMaterial;
    expect(material.fragmentShader).toContain('max(applyNativeCutoutDissolve(), debrisCutEdge)');
    expect(material.fragmentShader).toContain('void noteMain()');
    expect(material.vertexShader).toContain('void objectMain()');
  });
});
