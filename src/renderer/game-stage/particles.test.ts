import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { Group, Mesh, type ShaderMaterial } from 'three';
import { expect, test } from 'vite-plus/test';

import { DEFAULT_COLORS } from '../../core/colors';
import { nodeFor } from '../environment/environment-geometry';
import { convertGamePack } from './convert-pack';
import type { GameStageMaterialContext } from './material-entry';
import { readGamePack } from './pack-format';
import { buildGameParticles } from './particles-scene';

const DIRECTORY = `${import.meta.dirname}/../../../public/game-assets/`;

function buildStage(stem: string) {
  const { packs } = JSON.parse(readFileSync(`${DIRECTORY}manifest.json`, 'utf8')) as { packs: Record<string, string> };
  const pack = Uint8Array.from(gunzipSync(readFileSync(DIRECTORY + packs[stem])));
  const data = convertGamePack(readGamePack(pack.buffer), stem, stem);
  const root = new Group();
  const nodes = data.objects.map(nodeFor);
  for (const [index, node] of nodes.entries()) (nodes[data.objects[index]?.parent ?? -1] ?? root).add(node);
  root.updateMatrixWorld(true);
  // SAFETY: the particle materials only read these fields when they are made
  const context = {
    fog: {},
    gameStage: { textures: [], geometries: new Map() },
  } as unknown as GameStageMaterialContext;
  const materials = data.objects.map((): ShaderMaterial[] => []);
  const particles = buildGameParticles(data, context, root, nodes, materials, new Map(), new Set());
  if (particles === undefined) throw new Error(`no particles in ${stem}`);
  const shown = () => root.children.filter((child): child is Mesh => child instanceof Mesh && child.visible);
  return {
    particles,
    shown: () => shown().map(({ name }) => name),
    at: (songTime: number) => {
      particles.update({ songTime, songBpm: 120, songSpeed: 1, events: () => undefined, colors: DEFAULT_COLORS });
      return Object.fromEntries(
        shown().map(({ name, geometry }) => {
          const record = geometry.getAttribute('particleA');
          const count = 'instanceCount' in geometry ? Number(geometry.instanceCount) : 0;
          return [name, { count, first: [record.getX(0), record.getY(0), record.getZ(0)] }];
        }),
      );
    },
  };
}

test.skipIf(!existsSync(`${DIRECTORY}manifest.json`))(
  'the particles of a pack are where BeatLeader has them, and each setting shows its own',
  () => {
    const { particles, shown, at } = buildStage('bigmirror');
    expect(particles.shown()).toBe(false);
    at(17.3);
    expect(shown()).toEqual([]);

    particles.setSmokeVisible(true);
    particles.setParticlesVisible(true);
    const first = at(17.3);
    // Records of its bsr-particles crate
    expect(first).toMatchObject({ 'BigSmokePS:particles': { count: 3 }, 'DustPS:particles': { count: 306 } });
    const reference = [0.59903, -1.84086, 2.09237];
    for (const [axis, value] of (first['DustPS:particles']?.first ?? []).entries()) {
      expect(value).toBeCloseTo(reference[axis] ?? Number.NaN, 4);
    }
    expect(at(60)).not.toEqual(first);
    expect(at(17.3)).toEqual(first);

    particles.setParticlesVisible(false);
    expect(shown()).toEqual(['BigSmokePS:particles']);
    particles.setSmokeVisible(false);
    particles.setParticlesVisible(true);
    at(17.3);
    expect(shown()).toEqual(['DustPS:particles']);
  },
);
