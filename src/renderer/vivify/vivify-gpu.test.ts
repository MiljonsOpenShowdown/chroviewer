import { Texture, type WebGLRenderer } from 'three';
import { afterEach, expect, test, vi } from 'vite-plus/test';

import type { FogUniforms } from '../bloomfog/pipeline';
import type { VivifyPack } from './pack';
import { acquireVivifyGpu } from './vivify-gpu';

afterEach(() => vi.unstubAllGlobals());

const slot = (name: string, binding: number) => ({
  name,
  dim: 'D2',
  shadow: false,
  texture_binding: binding,
  sampler_binding: binding,
  kind: 'f',
});

test('names what a shader misses, and reads the fog and the depth texture of the view that draws', async () => {
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0));
  const member = { name: '_SongTime', offset: 0, kind: 'f', components: 4, count: 1, stride: 0 };
  const pack = {
    glsl: [
      {
        vertex: '',
        fragment: '',
        blocks: [{ name: 'b', binding: 0, stage: 'vertex' }],
        textures: ['_BloomPrePassTexture', '_LightMap1', '_Screen', '_CameraDepthTexture'].map((name, i) => ({
          name,
          texture: i,
          sampler: i,
        })),
      },
    ],
    programs: [
      {
        shader: 'Map/Fog',
        reflection: {
          blocks: [{ name: 'b', binding: 0, size: 16, members: [member], vertex: true, fragment: false }],
          textures: [
            slot('_BloomPrePassTexture', 0),
            slot('_LightMap1', 1),
            slot('_Screen', 2),
            slot('_CameraDepthTexture', 3),
          ],
          inputs: [],
          samplers: [],
          d3d: true,
          geometry: null,
        },
      },
    ],
    shaders: [{ name: 'Map/Fog', props: [] }],
    materials: [
      {
        name: 'Glass',
        shader: 0,
        queue: 2000,
        passes: [
          {
            program: 0,
            state: { blend: null, color_mask: 15, zwrite: true, offset: [0, 0], stencil: null },
            variants: [],
          },
        ],
        textures: [],
        floats: [],
        colors: [],
        keywords: [],
        problem: 'pass 1: no DXBC',
      },
    ],
    materialNames: { 'glass.mat': 0 },
    textureNames: {},
    prefabs: {},
    meshes: [],
    textures: [],
    controllers: [],
    clips: [],
    log: ['Map/Fog pass 1: no DXBC', 'texture 7: bad format', 'text "Title": no glyph for "x"'],
  } as unknown as VivifyPack;
  const gl = { isContextLost: () => true };
  const renderer = { getContext: () => gl, initTexture: vi.fn() } as unknown as WebGLRenderer;
  const written = { names: new Set<string>(), textures: [] };
  const blits = [{ asset: 'glass.mat', numbers: [], textures: [] }];
  const { gpu } = acquireVivifyGpu(renderer, pack, [], blits, written, false, [], ['_Screen']);
  await gpu.ready;
  const uniform = gpu.blits.get('glass.mat')?.[0]?.shader.material.uniforms._BloomPrePassTexture;
  expect(uniform?.value).toBeInstanceOf(Texture);

  const fog = Object.fromEntries(
    [
      '_CustomFogTextureToScreenRatio',
      '_CustomFogOffset',
      '_CustomFogAttenuation',
      '_CustomFogHeightFogStartY',
      '_CustomFogHeightFogHeight',
    ].map((name, i) => [name, { value: i === 0 ? { toArray: () => [1, 1] } : 0 }]),
  );
  const prepass = { value: new Texture() };
  gpu.setFog({ ...fog, _BloomPrePassTexture: prepass } as unknown as FogUniforms);
  expect(uniform?.value).toBe(prepass.value);
  prepass.value = new Texture();
  expect(uniform?.value).toBe(prepass.value);

  const [glass] = gpu.blits.get('glass.mat') ?? [];
  gpu.depthTexture = new Texture();
  expect(glass?.shader.readsDepth).toBe(true);
  expect(glass?.shader.material.uniforms._CameraDepthTexture?.value).toBe(gpu.depthTexture);

  expect([...gpu.problems]).toEqual([
    'materials with a pass that is not converted: Glass (pass 1: no DXBC)',
    'converter: texture 7: bad format, text "Title": no glyph for "x"',
    'shader values that are 0 here: _SongTime',
    'shader textures that are empty here: _LightMap1',
  ]);
});
