import { readFile } from 'node:fs/promises';

import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';
import { expect, test } from 'vite-plus/test';

import type { VivifyPack } from './pack';
import { PrefabAnimation, type VivifyRootPlacement } from './prefab-animation';
import { VivifyParticles } from './vivify-particles';

test('world-space particles use the track parent at birth, during playback and seeks', async () => {
  const module = await WebAssembly.compile(await readFile(new URL('./vivify-particles.wasm', import.meta.url)));
  const event = { time: 2, destroyed: 5, asset: 'fixture', tracks: ['emitter'] };
  const pack: VivifyPack = {
    glsl: [],
    programs: [],
    shaders: [],
    materials: [],
    materialNames: {},
    textureNames: {},
    meshes: [],
    textures: [],
    controllers: [],
    clips: [],
    log: [],
    bytes: () => new Uint8Array(),
    floats: () => new Float32Array(),
    prefabs: {
      fixture: [
        {
          name: 'Emitter',
          parent: null,
          active: true,
          position: [1, 2, 3],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          renderers: [],
          animator: null,
          layer: 0,
          position_only: false,
          particle: {
            meshes: [],
            tag: {
              lengthInSec: 5,
              looping: true,
              playOnAwake: true,
              moveWithTransform: 1,
              modules: {
                InitialModule: { maxNumParticles: 10, startLifetime: { m: 0, s: 2 }, startSize: { m: 0, s: 1 } },
                EmissionModule: { enabled: true, rateOverTime: { m: 0, s: 4 } },
              },
              renderer: { m_RenderMode: 0 },
            },
          },
        },
      ],
    },
  };
  const template = new BufferGeometry();
  template.setAttribute('_p2vs_location0', new BufferAttribute(new Float32Array(3), 3));
  const camera = new Matrix4().makeRotationY(Math.PI).setPosition(0, 2, -2);
  const placeRoot: VivifyRootPlacement = (_, time) => new Matrix4().makeTranslation(time, 0, 0);

  const makePlayer = async () => {
    const particles = await VivifyParticles.load(pack, module);
    const instance = particles.add(event, [], placeRoot);
    const animation = new PrefabAnimation(pack, event, [], placeRoot);
    const world = new Matrix4();
    const worlds = [world];
    const slot = particles.slot(instance, 0, false, template);
    if (slot === undefined) throw new Error('particle slot was not created');
    return {
      update(time: number) {
        const visible = animation.sample(time);
        world.makeTranslation(1, 2, 3);
        if (animation.trackParent !== undefined) world.premultiply(animation.trackParent);
        expect(particles.update(time, [{ instance, visible, animation, worlds }], camera.elements, 1)).toEqual([]);
        const position = slot.geometry.getAttribute('_p2vs_location0');
        const indices = (slot.geometry.getIndex()?.array ?? []).slice(0, slot.count);
        return {
          centers: particles.centers(slot),
          indices,
          vertices: Array.from(indices, (index) => [position.getX(index), position.getY(index), position.getZ(index)]),
        };
      },
      dispose: () => particles.dispose(),
    };
  };

  const stepped = await makePlayer();
  const direct = await makePlayer();
  try {
    expect(stepped.update(1.9).indices).toHaveLength(0);
    for (let time = 2; time < 3.125; time += 1 / 90) stepped.update(time);
    const expected = stepped.update(3.125);
    expect(expected.centers).toHaveLength(4);
    expect(expected.centers).toEqual([3.25, 3.5, 3.75, 4].map((x) => [x, 2, 3]));
    expect(expected.indices).toHaveLength(24);
    expect(direct.update(3.125)).toEqual(expected);
    expect(stepped.update(5).indices).toHaveLength(0);
    expect(stepped.update(3.125)).toEqual(expected);
  } finally {
    stepped.dispose();
    direct.dispose();
    template.dispose();
  }
});
