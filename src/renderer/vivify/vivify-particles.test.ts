import { readFile } from 'node:fs/promises';

import { BufferAttribute, BufferGeometry, Matrix4, type WebGLRenderer } from 'three';
import { expect, test } from 'vite-plus/test';

import type { VivifyPack } from './pack';
import { PrefabAnimation, type VivifyRootPlacement } from './prefab-animation';
import { VivifyParticles } from './vivify-particles';
import { VivifyParticleGpu, vivifyParticleShader, VivifyParticleSlot } from './vivify-particles-gpu';

/** A GL that keeps what is uploaded, and the corners that the feedback shader makes of it. */
function fakeRenderer() {
  const shapes: Float32Array[] = [];
  let records = new Float32Array();
  let indices = new Uint32Array();
  const outputs: { offset: number; bytes: number; particles: number }[] = [];
  let range = { offset: 0, bytes: 0 };
  const calls: Record<string, unknown> = {
    ARRAY_BUFFER: 1,
    ELEMENT_ARRAY_BUFFER: 2,
    getProgramParameter: () => true,
    bufferData: (_: number, data: unknown, __: number, ___?: number, length?: number) => {
      if (data instanceof Float32Array) shapes.push(data);
      if (data instanceof Uint32Array) indices = data.slice(0, length);
    },
    bufferSubData: (_: number, __: number, data: Float32Array) => {
      records = data.slice();
    },
    bindBufferRange: (_: number, __: number, ___: unknown, offset: number, bytes: number) => {
      range = { offset, bytes };
    },
    drawArraysInstanced: (_: number, __: number, ___: number, particles: number) => {
      outputs.push({ ...range, particles });
    },
  };
  // every other call makes an object; the other constants do not matter
  const gl = new Proxy(calls, {
    get: (target, name: string) => target[name] ?? (/^[A-Z]/.test(name) ? 0 : () => ({})),
  });
  const renderer = { getContext: () => gl, state: { useProgram: () => true } } as unknown as WebGLRenderer;
  return {
    renderer,
    outputs,
    indices: (count: number) => Array.from(indices.subarray(0, count)),
    /** As the shader does: the record's rows times the position, and u in the tile. */
    corner(index: number) {
      const shape = shapes.at(-1) ?? new Float32Array();
      const count = shape.length / 8;
      const at = (index % count) * 8;
      const record = records.subarray(Math.floor(index / count) * 17);
      const value = (source: ArrayLike<number>, i: number) => source[i] ?? Number.NaN;
      const position = [0, 4, 8].map(
        (row) =>
          value(record, row) * value(shape, at) +
          value(record, row + 1) * value(shape, at + 1) +
          value(record, row + 2) * value(shape, at + 2) +
          value(record, row + 3),
      );
      return { position, u: value(record, 13) + value(shape, at + 6) * value(record, 15) };
    },
  };
}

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
    avatars: [],
    videos: [],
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
    const gl = fakeRenderer();
    const particles = await VivifyParticles.load(pack, gl.renderer, module);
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
        if (slot.count > 0) particles.show(slot);
        particles.flush();
        const indices = slot.count === 0 ? [] : gl.indices(slot.geometry.drawRange.count);
        return {
          centers: particles.centers(slot),
          indices,
          vertices: indices.map((index) => gl.corner(index).position),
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

/** The corners of one particle that flies along +x from an emitter at the origin, born 0.25 s after the spawn. */
async function quadOfOneParticle(renderer: object, initial: object = {}, animated?: number) {
  const module = await WebAssembly.compile(await readFile(new URL('./vivify-particles.wasm', import.meta.url)));
  const event = { time: 0, destroyed: 9, asset: 'one', tracks: [] };
  const node = {
    name: 'Emitter',
    parent: null,
    active: true,
    position: [0, 0, 0],
    // 90 degrees around y: the emitter's forward is +x
    rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
    scale: [1, 1, 1],
    renderers: [],
    animator: animated === undefined ? null : { controller: 0, enabled: true, paths: [[7, 0]], avatar: null },
    layer: 0,
    position_only: false,
    particle: {
      meshes: [{ Builtin: 10210 }],
      tag: {
        lengthInSec: 5,
        looping: true,
        playOnAwake: true,
        modules: {
          InitialModule: {
            maxNumParticles: 1,
            startLifetime: { m: 0, s: 8 },
            startSize: { m: 0, s: 1 },
            startSpeed: { m: 0, s: 1 },
            ...initial,
          },
          EmissionModule: { enabled: true, rateOverTime: { m: 0, s: 4 } },
          VelocityModule: { enabled: true },
        },
        renderer,
      },
    },
  };
  // one state whose clip holds VelocityOverLifetime's z at `animated`
  const curve = { path: 7, target: { Particle: 'VelocityModule.z.scalar' }, keys: {} };
  const state = { clip: 0, speed: 1, cycle_offset: 0, looped: false, transitions: [], speed_param: null };
  const pack = {
    prefabs: { one: [node] },
    controllers: [{ name: '', layers: [{ default_state: 0, states: [state], weight: 1, any_state: [] }], params: [] }],
    clips: [{ name: '', start: 0, stop: 9, looped: false, curves: [curve], pptr: [] }],
    materials: [],
    meshes: [],
    floats: () => Float32Array.of(-1e9, 0, 0, 0, animated ?? 0),
  } as unknown as VivifyPack;
  const gl = fakeRenderer();
  const particles = await VivifyParticles.load(pack, gl.renderer, module);
  const instance = particles.add(event);
  const animation = new PrefabAnimation(pack, event, []);
  const world = new Matrix4().makeRotationY(Math.PI / 2);
  const template = new BufferGeometry();
  template.setAttribute('_p2vs_location0', new BufferAttribute(new Float32Array(3), 3));
  template.setAttribute('_p2vs_location4', new BufferAttribute(new Float32Array(4), 4));
  const slot = particles.slot(instance, 0, false, template);
  if (slot === undefined) throw new Error('particle slot was not created');
  animation.sample(1.25);
  // the camera looks along +z in Unity's space, 5 behind and 5 left of the particle
  const camera = new Matrix4().makeScale(1, 1, -1).setPosition(-4, 0, -5);
  particles.update(1.25, [{ instance, visible: true, animation, worlds: [world] }], camera.elements, 1);
  particles.show(slot);
  particles.flush();
  const round = (value: number) => Math.round(value * 1000) / 1000 + 0;
  const vertices = [0, 1, 2, 3].map((i) => gl.corner(i).position.map(round));
  const u = [0, 1, 2, 3].map((i) => gl.corner(i).u);
  const centers = particles.centers(slot).map((center) => center.map(round));
  particles.dispose();
  template.dispose();
  return { centers, vertices, u };
}

test('billboard and mesh alignment, 3D rotation, pivot and flip turn a particle as Unity does', async () => {
  const billboard = async (align: number) => (await quadOfOneParticle({ m_RenderAlignment: align })).vertices;
  // View: the camera's right and up. World: the world's, which are the same here
  const flat = [
    [0.5, -0.5, 0],
    [1.5, -0.5, 0],
    [1.5, 0.5, 0],
    [0.5, 0.5, 0],
  ];
  // the plane across the x axis: right is -z
  const sideways = [
    [1, -0.5, 0.5],
    [1, -0.5, -0.5],
    [1, 0.5, -0.5],
    [1, 0.5, 0.5],
  ];
  expect((await quadOfOneParticle({})).centers).toEqual([[1, 0, 0]]);
  expect(await billboard(0)).toEqual(flat);
  expect(await billboard(1)).toEqual(flat);
  expect(await billboard(2)).toEqual(sideways);
  // Facing: across the line from the eye, (1, 0, 1) / sqrt(2)
  expect(await billboard(3)).toEqual([
    [0.646, -0.5, 0.354],
    [1.354, -0.5, -0.354],
    [1.354, 0.5, -0.354],
    [0.646, 0.5, 0.354],
  ]);
  expect(await billboard(4)).toEqual(sideways);

  // 90 degrees around x lays the quad flat; the pivot moves it by -0.5 of its size; flip mirrors u
  const turned = await quadOfOneParticle(
    { m_Pivot: [0.5, 0, 0], m_Flip: [1, 0, 0] },
    { rotation3D: true, startRotationX: { m: 0, s: Math.PI / 2 }, startRotation: { m: 0, s: 0 } },
  );
  expect(turned.vertices).toEqual([
    [0, 0, -0.5],
    [1, 0, -0.5],
    [1, 0, 0.5],
    [0, 0, 0.5],
  ]);
  expect(turned.u).toEqual([1, 0, 0, 1]);

  // 4 more along the emitter's forward, from the particle's birth 1 s ago, on top of its own 1
  expect((await quadOfOneParticle({}, {}, 4)).centers).toEqual([[5, 0, 0]]);

  // Unity's Quad as a mesh particle, forward along the velocity
  const mesh = await quadOfOneParticle({ m_RenderMode: 4, m_RenderAlignment: 4 });
  expect(mesh.vertices.map(String).sort()).toEqual(sideways.map(String).sort());
});

test('particles of several meshes are written by mesh and drawn in their order, mirrored ones with turned faces', () => {
  const { renderer, outputs, indices } = fakeRenderer();
  const gpu = new VivifyParticleGpu(renderer);
  const triangle = gpu.shape(new Float32Array(3 * 8), Uint32Array.of(0, 1, 2));
  const quad = gpu.shape(new Float32Array(4 * 8), Uint32Array.of(0, 1, 2, 0, 2, 3));
  const slot = new VivifyParticleSlot(gpu.gl, 0, 0, [triangle, quad], []);
  // a quad, a mirrored triangle, a triangle
  const order = Uint32Array.of(2, 1, 0);
  gpu.draw(slot);
  gpu.flush(() => ({ floats: new Float32Array(3 * 17), counts: Uint32Array.of(2, 1), order }));
  // only the position: 12 bytes per vertex, the two triangles first
  expect(outputs).toEqual([
    { offset: 0, bytes: 72, particles: 2 },
    { offset: 72, bytes: 48, particles: 1 },
  ]);
  expect(indices(slot.geometry.drawRange.count)).toEqual([6, 7, 8, 6, 8, 9, 0, 2, 1, 3, 4, 5]);
  gpu.dispose([slot]);
});

test('the feedback shader takes custom streams from the tiles, the vertex and the record', () => {
  const { vertex, varyings, inputs } = vivifyParticleShader([0, 4, 5], [1, 2, 3, 4, 5, 0, 0, 0]);
  expect(varyings).toEqual(['outPosition', 'outTexcoord0', 'outTexcoord1']);
  expect(vertex).toContain(
    'vec4(tile.x + uv.x * tile.z, tile.y + uv.y * tile.w, nextTile.x + uv.x * nextTile.z, nextTile.y + uv.y * nextTile.w)',
  );
  expect(vertex).toContain('vec4(float(gl_VertexID), stream1.y, stream1.z, stream1.w)');
  // after 21 floats and the first vector of coordinates
  expect(inputs.at(-1)).toMatchObject({ name: 'stream1', offset: 100 });
});
