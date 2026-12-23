import {
  ClampToEdgeWrapping,
  CubeTextureLoader,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  Vector4,
  type CubeTexture,
  type Texture,
} from 'three';

import type { EnvironmentBakedReflectionProbe } from './environment-runtime';
import { loadEnvironmentData } from './environment-worker-client';
import { loadWorldParticles } from './environment-world-particles';
import { PARAMETRIC_FAKE_GLOW_TEXTURE, PARAMETRIC_SLICE_TEXTURE } from './materials/light-environment-material';
import type { EnvironmentData } from './types';

export interface LoadedEnvironmentAssets {
  data: EnvironmentData;
  textures: ReadonlyMap<string, Texture>;
  reflectionProbe?: CubeTexture;
  bakedReflectionProbe?: EnvironmentBakedReflectionProbe;
  dispose: () => void;
}

type EnvironmentDataLoader = (id: string, signal?: AbortSignal) => Promise<EnvironmentData>;

interface CachedEnvironmentAssets {
  refs: number;
  assets?: LoadedEnvironmentAssets;
  promise: Promise<LoadedEnvironmentAssets>;
}

const environmentAssetsCache = new Map<string, CachedEnvironmentAssets>();

const LINEAR_TEXTURE_PROPERTIES = [
  '_NormalTex',
  '_MaskTex',
  '_Mask2Tex',
  '_DisplacementTex',
  '_NoiseTex',
  '_DistortTex',
  '_MetalSmoothnessTex',
  '_DirtDetailTex',
  '_EmissionTex',
  '_EmissionMask',
  '_SecondaryEmissionMask',
  '_NormalTexture',
];

async function loadEnvironmentAssetsUncached(
  id: string,
  signal?: AbortSignal,
  loadData: EnvironmentDataLoader = loadEnvironmentData,
): Promise<LoadedEnvironmentAssets> {
  const [environmentData, worldParticles] = await Promise.all([loadData(id, signal), loadWorldParticles(id)]);
  const data = worldParticles.length === 0 ? environmentData : { ...environmentData, worldParticles };
  const { assets, clampedAssets, linearAssets } = collectTextureAssets(data);

  const textureLoader = new TextureLoader();
  const textures = new Map<string, Texture>();
  let reflectionProbe: CubeTexture | undefined;
  let bakedReflectionProbe: EnvironmentBakedReflectionProbe | undefined;
  function dispose() {
    for (const texture of textures.values()) texture.dispose();
    reflectionProbe?.dispose();
    for (const texture of bakedReflectionProbe?.textures ?? []) texture.dispose();
  }

  try {
    // settle all concurrent texture loads before disposing so nothing leaks after rejection
    let textureFailure: { cause: unknown } | undefined;
    await Promise.all(
      [...assets].map(async (asset) => {
        try {
          const texture = await textureLoader.loadAsync(`${import.meta.env.BASE_URL}environments/${asset}`);
          texture.colorSpace = linearAssets.has(asset) ? NoColorSpace : SRGBColorSpace;
          texture.wrapS = clampedAssets.has(asset) ? ClampToEdgeWrapping : RepeatWrapping;
          texture.wrapT = clampedAssets.has(asset) ? ClampToEdgeWrapping : RepeatWrapping;
          textures.set(asset, texture);
        } catch (cause) {
          textureFailure ??= { cause };
        }
      }),
    );
    if (textureFailure !== undefined) throw textureFailure.cause;
    signal?.throwIfAborted();
    reflectionProbe =
      data.reflectionProbe === undefined
        ? undefined
        : await new CubeTextureLoader().loadAsync(
            data.reflectionProbe.map((asset) => `${import.meta.env.BASE_URL}environments/${asset}`),
          );
    if (reflectionProbe !== undefined) reflectionProbe.colorSpace = SRGBColorSpace;
    if (data.bakedReflectionProbe !== undefined) {
      const [first, second] = data.bakedReflectionProbe.textures;
      const probeTextures: [CubeTexture, CubeTexture] = await Promise.all([
        new CubeTextureLoader().loadAsync(first.map((asset) => `${import.meta.env.BASE_URL}environments/${asset}`)),
        new CubeTextureLoader().loadAsync(second.map((asset) => `${import.meta.env.BASE_URL}environments/${asset}`)),
      ]);
      for (const texture of probeTextures) texture.colorSpace = SRGBColorSpace;
      const position = new Vector3(...data.bakedReflectionProbe.position);
      const halfSize = new Vector3(...data.bakedReflectionProbe.size).multiplyScalar(0.5);
      bakedReflectionProbe = {
        textures: probeTextures,
        position,
        boxMin: position.clone().sub(halfSize),
        boxMax: position.clone().add(halfSize),
        lightColors: Array.from({ length: 6 }, () => new Vector4()),
        lights: data.bakedReflectionProbe.lights,
      };
    }
    signal?.throwIfAborted();
    return { data, textures, reflectionProbe, bakedReflectionProbe, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

function collectTextureAssets(data: EnvironmentData) {
  const assets = new Set<string>();
  const clampedAssets = new Set<string>();
  const linearAssets = new Set<string>();

  for (const material of Object.values(data.materials)) {
    if (material.shader === 'ChroMapper/Parametric Box Fake Glow') assets.add(PARAMETRIC_FAKE_GLOW_TEXTURE);
    if (material.shader === 'ChroMapper/Parametric Slice Billboard') {
      assets.add(PARAMETRIC_SLICE_TEXTURE);
      clampedAssets.add(material.textures?._MainTex?.asset ?? PARAMETRIC_SLICE_TEXTURE);
    }
    const materialTextures = material.textures;
    if (materialTextures === undefined) continue;
    for (const texture of Object.values(materialTextures)) assets.add(texture.asset);
    for (const property of LINEAR_TEXTURE_PROPERTIES) {
      const asset = materialTextures[property]?.asset;
      if (asset !== undefined) linearAssets.add(asset);
    }
    const main = materialTextures._MainTex;
    if (
      main !== undefined &&
      material.keywords.includes('_ALPHACHANNEL_RED') &&
      !material.keywords.includes('TEXTURE_COLOR')
    ) {
      linearAssets.add(main.asset);
    }
  }

  for (const system of data.particleSystems ?? []) {
    assets.add(system.texture);
    clampedAssets.add(system.texture);
    if (system.alphaChannelRed) linearAssets.add(system.texture);
  }

  return { assets, clampedAssets, linearAssets };
}

function cloneBakedReflectionProbe(probe: EnvironmentBakedReflectionProbe | undefined) {
  if (probe === undefined) return undefined;
  return {
    ...probe,
    textures: probe.textures,
    position: probe.position.clone(),
    boxMin: probe.boxMin.clone(),
    boxMax: probe.boxMax.clone(),
    lightColors: probe.lightColors.map((color) => color.clone()),
  };
}

function releaseCachedAssets(id: string, entry: CachedEnvironmentAssets) {
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs !== 0 || entry.assets === undefined) return;
  if (environmentAssetsCache.get(id) === entry) environmentAssetsCache.delete(id);
  entry.assets.dispose();
}

export async function loadEnvironmentAssets(
  id: string,
  signal?: AbortSignal,
  loadData: EnvironmentDataLoader = loadEnvironmentData,
): Promise<LoadedEnvironmentAssets> {
  // Injected loaders are predominantly used by isolated callers/tests and may
  // return mutable fixture data, so only production assets participate in the
  // cross-view cache.
  if (loadData !== loadEnvironmentData) return loadEnvironmentAssetsUncached(id, signal, loadData);

  let entry = environmentAssetsCache.get(id);
  if (entry === undefined) {
    const promise = loadEnvironmentAssetsUncached(id, undefined, loadEnvironmentData);
    entry = { refs: 0, promise };
    environmentAssetsCache.set(id, entry);
    const created = entry;
    void promise
      .then((assets) => {
        created.assets = assets;
        if (created.refs === 0) {
          if (environmentAssetsCache.get(id) === created) environmentAssetsCache.delete(id);
          assets.dispose();
        }
      })
      .catch(() => {
        if (environmentAssetsCache.get(id) === created) environmentAssetsCache.delete(id);
      });
  }

  entry.refs++;
  try {
    const assets = await entry.promise;
    signal?.throwIfAborted();
    let disposed = false;
    return {
      data: assets.data,
      textures: assets.textures,
      reflectionProbe: assets.reflectionProbe,
      bakedReflectionProbe: cloneBakedReflectionProbe(assets.bakedReflectionProbe),
      dispose() {
        if (disposed) return;
        disposed = true;
        releaseCachedAssets(id, entry);
      },
    };
  } catch (error) {
    releaseCachedAssets(id, entry);
    throw error;
  }
}
