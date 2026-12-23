import { readFileSync } from 'node:fs';

import {
  Group,
  Texture,
  TextureLoader,
  Vector2,
  type BufferGeometry,
  type InstancedBufferGeometry,
  type Material,
  type ShaderMaterial,
} from 'three';
import { expect, test, vi } from 'vite-plus/test';

import { GAME_FOG_PARAMS } from '../fog-math';
import {
  buildWorldParticleSystems,
  holdWorldParticleTextures,
  loadWorldParticles,
} from './environment-world-particles';
import type { EnvironmentMaterialContext } from './materials/material-context';
import type { EnvironmentWorldParticleData } from './types';

const file = JSON.parse(
  readFileSync(new URL('../../../public/environments/world-particles.json', import.meta.url), 'utf8'),
) as Record<string, EnvironmentWorldParticleData[]>;

function build(systems: EnvironmentWorldParticleData[]) {
  const texture = new Texture();
  const geometries = new Map<string, BufferGeometry>();
  const context: EnvironmentMaterialContext = {
    fog: {
      _BloomPrePassTexture: { value: texture },
      _CustomFogTextureToScreenRatio: { value: new Vector2(1, 1) },
      _CustomFogOffset: { value: GAME_FOG_PARAMS.offset },
      _CustomFogAttenuation: { value: GAME_FOG_PARAMS.attenuation },
      _CustomFogHeightFogStartY: { value: GAME_FOG_PARAMS.startY },
      _CustomFogHeightFogHeight: { value: GAME_FOG_PARAMS.height },
    },
    reflectionTexture: { value: texture },
    directionalLights: {
      directions: { value: [] },
      colors: { value: [] },
      positions: { value: [] },
      radii: { value: [] },
    },
  };
  const particles = buildWorldParticleSystems(systems, context, new Group(), geometries, new Set<Material>());
  return { particles, geometries: [...geometries.values()] as InstancedBufferGeometry[] };
}

test('builds one fixed, repeatable instance pool per system', () => {
  const systems = file.BigMirrorEnvironment ?? [];
  const first = build(systems);
  expect(first.particles.map(({ node }) => node.name)).toEqual(['BigSmokePS', 'DustPS']);
  expect(first.geometries.map((geometry) => geometry.instanceCount)).toEqual([5, 1000]);
  const origins = (built: typeof first) => built.geometries.map((g) => g.getAttribute('particleOrigin').array);
  expect(origins(build(systems))).toEqual(origins(first));
});

test('smoke takes its colour from the bloom fog', () => {
  const [smoke, dust] = build(file.BigMirrorEnvironment ?? []).particles.map(({ mesh }) => mesh.material);
  expect((smoke as ShaderMaterial).fragmentShader).toContain('chroFogColor(vScreenPos)');
  expect((dust as ShaderMaterial).fragmentShader).not.toContain('chroFogColor(vScreenPos)');
});

test('clean variants have no particles', () => {
  expect(file.CleaniderEnvironment).toBeUndefined();
  expect(file.MOSEnvironment).toBeUndefined();
});

test('a failed load gives no particles and is retried', async ({ onTestFinished }) => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(new Response(JSON.stringify(file)));
  vi.stubGlobal('fetch', fetch);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  expect(await loadWorldParticles('NiceEnvironment')).toEqual([]);
  expect(await loadWorldParticles('NiceEnvironment')).toHaveLength(2);
  expect(await loadWorldParticles('WeaveEnvironment')).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('a switch shows only its own systems and loads only their textures', async ({ onTestFinished }) => {
  const load = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockImplementation(() => Promise.resolve(new Texture()));
  onTestFinished(() => load.mockRestore());
  const systems = [file.BigMirrorEnvironment, file.GagaEnvironment, file.HalloweenEnvironment].flatMap((s) => s ?? []);
  const { particles } = build(systems);
  const visible = () => particles.filter(({ mesh }) => mesh.visible).map(({ node }) => node.name);
  const show = (kind: boolean, shown: boolean) =>
    Promise.all(particles.filter(({ smoke }) => smoke === kind).map(({ setVisible }) => setVisible(shown)));

  await Promise.all([show(true, false), show(false, false)]);
  expect(visible()).toEqual([]);
  expect(load).not.toHaveBeenCalled();

  await show(true, true);
  expect(new Set(visible())).toEqual(new Set(['BigSmokePS', 'SmokePSL', 'SmokePSR']));
  // Two of the three smoke systems have the same texture
  expect(load).toHaveBeenCalledTimes(2);

  await Promise.all([show(true, false), show(false, true)]);
  expect(new Set(visible())).toEqual(new Set(['DustPS', 'StarSkyPS', 'Bats']));
  for (const { mesh } of particles) mesh.material.dispose();
});

test('a system that goes away while its texture loads leaves nothing', async ({ onTestFinished }) => {
  const texture = new Texture<HTMLImageElement>();
  const dispose = vi.spyOn(texture, 'dispose');
  const { promise, resolve: arrive } = Promise.withResolvers<Texture<HTMLImageElement>>();
  const load = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockReturnValue(promise);
  onTestFinished(() => load.mockRestore());
  const pair = [0, 1].flatMap(() => build(file.BigMirrorEnvironment ?? []).particles.slice(0, 1));
  const [first, second] = pair;
  const shown = Promise.all(pair.map(({ setVisible }) => setVisible(true)));
  expect(load).toHaveBeenCalledTimes(1);
  first?.mesh.material.dispose();
  // Off again before the texture is there
  void second?.setVisible(false);
  arrive(texture);
  await shown;
  expect([first?.mesh.visible, second?.mesh.visible]).toEqual([false, false]);
  expect(first?.mesh.material.uniforms._MainTex?.value).toBeNull();
  expect(dispose).not.toHaveBeenCalled();
  second?.mesh.material.dispose();
  await Promise.resolve();
  expect(dispose).toHaveBeenCalledTimes(1);
});

test('the textures of the shown systems load with the stage', async ({ onTestFinished }) => {
  const load = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockImplementation(() => Promise.resolve(new Texture()));
  onTestFinished(() => load.mockRestore());
  const none = holdWorldParticleTextures('NiceEnvironment', () => false);
  await loadWorldParticles('NiceEnvironment');
  expect(load).not.toHaveBeenCalled();
  none();
  const release = holdWorldParticleTextures('NiceEnvironment', (smoke) => smoke);
  await loadWorldParticles('NiceEnvironment');
  expect(load.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual(['particle-smoke-particle.png']);
  release();
});
