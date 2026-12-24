import type { ChromaEnvironmentData } from '../../core/chroma-environment';
import { BeatLineObjects } from '../game-stage/beat-lines';
import { collectFireEffects } from '../game-stage/fire-effects';
import { collectGameMotion } from '../game-stage/game-motion';
import { collectMotionPresets } from '../game-stage/motion-presets';
import { buildSdfPoints } from '../game-stage/sdf-points';
import { collectSpectrumEffects } from '../game-stage/spectrum-effects';
import { loadGameStageAssets } from '../game-stage/stage-assets';
import { gameStagePack } from '../game-stage/stage-packs';
import { buildStageSwitches, collectColorArrays, materialSwitchTarget } from '../game-stage/stage-switches';
import { buildTubeCollisions } from '../game-stage/tube-collisions';
import type { RendererLook } from '../look';
import { buildChromaEnvironmentVariant, type CinemaScreenPlacement } from './chroma-environment';
import { CHROMA_MATERIAL_SUPPORT_ID, mergeChromaMaterialPresets } from './chroma-material-assets';
import { loadEnvironmentAssets, type LoadedEnvironmentAssets } from './environment-assets';
import { resolveEnvironmentId } from './environment-catalog';
import { buildEnvironmentGlsColors } from './environment-gls-color';
import { buildEnvironmentGlsFxGroups } from './environment-gls-fx';
import { buildEnvironmentLighting } from './environment-lighting';
import { buildEnvironmentMotion } from './environment-motion';
import { buildEnvironmentReflections } from './environment-reflections';
import type { LoadedEnvironment } from './environment-runtime';
import { buildEnvironmentScene } from './environment-scene-builder';
import type { EnvironmentMaterialContext } from './materials/material-context';
import type { EnvironmentData } from './types';

interface EnvironmentEdit {
  /** Cinema's screen, which Chroma's changes can move and copy. */
  screenPlacement: (environmentId: string) => CinemaScreenPlacement;
  /** Returns a changed copy; runs after Chroma's changes. */
  apply: (data: EnvironmentData) => EnvironmentData;
}

export function buildEnvironment(
  data: EnvironmentData,
  materialContext: EnvironmentMaterialContext,
  chromaEnvironment?: ChromaEnvironmentData,
  edit?: EnvironmentEdit,
): LoadedEnvironment {
  const variant =
    chromaEnvironment === undefined
      ? {
          data,
          tracks: new Map<string, number[]>(),
          materialTracks: new Map<string, string[]>(),
          fogTracks: new Set<string>(),
          tubeTracks: new Map<string, number[]>(),
          source: undefined,
        }
      : buildChromaEnvironmentVariant(data, chromaEnvironment, edit?.screenPlacement(data.id));
  if (edit !== undefined) variant.data = edit.apply(variant.data);
  const scene = buildEnvironmentScene(variant.data, materialContext, chromaEnvironment !== undefined);
  const lighting = buildEnvironmentLighting(variant.data, materialContext, scene);
  const reflections = (materialContext.gameStage === undefined ? buildEnvironmentReflections : buildTubeCollisions)(
    variant.data,
    scene,
    lighting,
  );
  const motion = buildEnvironmentMotion(variant.data, scene.nodes);
  const gameMotion =
    materialContext.gameStage === undefined
      ? undefined
      : collectGameMotion(variant.data, scene.nodes, motion.ringGroups);
  const glsColorGroups = buildEnvironmentGlsColors(
    variant.data,
    scene,
    lighting,
    materialContext.gameStage !== undefined,
  );
  const sdfPoints = materialContext.gameStage === undefined ? undefined : buildSdfPoints(variant.data, scene);
  const glsFxGroups = buildEnvironmentGlsFxGroups(
    variant.data,
    scene.objectShaderMaterials,
    scene.nodes,
    (fx) => materialSwitchTarget(variant.data, scene, materialContext, lighting.materialLights, fx),
    sdfPoints?.radiusTarget,
  );
  scene.root.traverse((node) => {
    node.updateMatrix();
    node.matrixAutoUpdate = false;
  });
  scene.root.updateMatrixWorld(true);
  const beatLineData = variant.data.spawnRotation?.beatLines;
  const beatLines =
    beatLineData &&
    new BeatLineObjects(variant.data, beatLineData, materialContext, {
      root: scene.root,
      lightSegments: lighting.lightSegments,
      materialLights: lighting.materialLights,
    });

  return {
    root: scene.root,
    lightSegments: lighting.lightSegments,
    materialLights: lighting.materialLights,
    backgroundGradient: lighting.backgroundGradient,
    rotations: gameMotion?.menuRotations ?? motion.rotations,
    ringGroups: motion.ringGroups,
    glsColorGroups,
    glsRotationGroups: motion.glsRotationGroups,
    glsTranslationGroups: motion.glsTranslationGroups,
    glsFxGroups,
    eventSwitches:
      materialContext.gameStage === undefined
        ? scene.eventSwitches
        : [...scene.eventSwitches, ...buildStageSwitches(variant.data, scene, materialContext.gameStage.textures)],
    boostSwitches: scene.boostSwitches,
    directionalLights: lighting.directionalLights,
    fires: collectFireEffects(variant.data, scene),
    colorArrays: materialContext.gameStage === undefined ? undefined : collectColorArrays(variant.data, scene),
    beatLines,
    gameMotion,
    motionPresets: collectMotionPresets(variant.data.motionPresets, scene),
    spectrum:
      materialContext.gameStage === undefined
        ? undefined
        : collectSpectrumEffects(variant.data, scene, materialContext.gameStage.spectrum.value),
    bakedReflectionProbe: materialContext.bakedReflectionProbe,
    data: variant.data,
    chromaEnvironment: variant.source,
    chromaOnlyNodes: variant.data.objects.flatMap(({ chromaOnly, active }, index) =>
      chromaOnly === true && active ? (scene.nodes[index] ?? []) : [],
    ),
    chromaTracks: new Map(
      [...variant.tracks].map(([track, indices]) => [track, indices.flatMap((index) => scene.nodes[index] ?? [])]),
    ),
    cinemaScreens: variant.data.objects.flatMap(({ cinemaScreen }, index) =>
      cinemaScreen === true ? (scene.nodes[index] ?? []) : [],
    ),
    chromaMaterialTracks: new Map(
      [...variant.materialTracks].map(([track, names]) => [
        track,
        [
          ...new Set(
            variant.data.objects.flatMap((object, index) =>
              object.materials?.some((name) => name !== null && names.includes(name))
                ? (scene.objectShaderMaterials[index] ?? [])
                : [],
            ),
          ),
        ],
      ]),
    ),
    chromaFogTracks: variant.fogTracks,
    chromaTubeTracks: new Map(
      [...variant.tubeTracks].map(([track, indices]) => [
        track,
        indices.flatMap((index) => {
          const prefix = `${String(index)}:ParametricBloomFogLightController:`;
          const parametric = [...lighting.parametricTargets]
            .filter(([key]) => key.startsWith(prefix))
            .map(([, target]) => target);
          const segments = [...new Set(parametric.flatMap((target) => target.segments))];
          const parametricMaterialLights = parametric.flatMap((target) => target.materialLights);
          const materialLights = [
            ...new Set([
              ...parametricMaterialLights,
              ...lighting.materialLights.filter((light) => light.node === scene.nodes[index]),
            ]),
          ];
          return segments.length === 0 && materialLights.length === 0 ? [] : [{ segments, materialLights }];
        }),
      ]),
    ),
    applyChromaRemoval: scene.applyChromaRemoval,
    enforceChromaRemoval: scene.enforceChromaRemoval,
    setWorldSmokeVisible: scene.setWorldSmokeVisible,
    setWorldParticlesVisible: scene.setWorldParticlesVisible,
    particles: scene.particles,
    applyConstraints: scene.applyConstraints,
    syncInstancedMeshes: scene.syncInstancedMeshes,
    applyReflections:
      sdfPoints === undefined
        ? reflections.apply
        : (segments) => {
            sdfPoints.update();
            reflections.apply(segments);
          },
    dispose() {
      reflections.dispose();
      beatLines?.dispose();
      scene.disposeInstancedMeshes();
      for (const [name, geometry] of scene.geometries) {
        if (variant.data.meshes[name]?.shared !== true) geometry.dispose();
      }
      for (const material of scene.materialInstances) material.dispose();
    },
  };
}

async function loadGameStage(
  id: string,
  materialContext: EnvironmentMaterialContext,
  signal?: AbortSignal,
  chromaEnvironment?: ChromaEnvironmentData,
  edit?: EnvironmentEdit,
) {
  const { data, textures, bakedReflectionProbe, gameStage, dispose } = await loadGameStageAssets(id, signal);
  try {
    const environment = buildEnvironment(
      data,
      {
        ...materialContext,
        textures,
        bakedReflectionProbe,
        // Views that share the assets can play different songs
        gameStage: { ...gameStage, spectrum: { value: new Float32Array(64) } },
      },
      chromaEnvironment,
      edit,
    );
    const disposeEnvironment = environment.dispose;
    environment.dispose = () => {
      disposeEnvironment();
      dispose();
    };
    return environment;
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function loadEnvironment(
  id: string,
  materialContext: EnvironmentMaterialContext,
  signal?: AbortSignal,
  chromaEnvironment?: ChromaEnvironmentData,
  look: RendererLook = 'classic',
  edit?: EnvironmentEdit,
) {
  let gameStageError: string | undefined;
  if (look === 'game') {
    if (gameStagePack(id) !== undefined) {
      try {
        return await loadGameStage(id, materialContext, signal, chromaEnvironment, edit);
      } catch (error) {
        signal?.throwIfAborted();
        gameStageError = `the game stage of ${id} did not load (${error instanceof Error ? error.message : String(error)}), the classic stage is shown`;
        console.warn(`The game stage of ${id} did not load, the classic stage is used instead`, error);
      }
    }
    id = resolveEnvironmentId(id);
  }
  const assets = await loadEnvironmentAssets(id, signal);
  let supportAssets: LoadedEnvironmentAssets | undefined;
  try {
    if (chromaEnvironment?.enhancements.some((enhancement) => enhancement.geometry !== undefined)) {
      supportAssets = await loadEnvironmentAssets(CHROMA_MATERIAL_SUPPORT_ID, signal);
    }
    const environment = buildEnvironment(
      supportAssets === undefined ? assets.data : mergeChromaMaterialPresets(assets.data, supportAssets.data),
      {
        ...materialContext,
        textures:
          supportAssets === undefined ? assets.textures : new Map([...assets.textures, ...supportAssets.textures]),
        reflectionProbe: assets.reflectionProbe,
        bakedReflectionProbe: assets.bakedReflectionProbe,
      },
      chromaEnvironment,
      edit,
    );
    const disposeEnvironment = environment.dispose;
    function dispose() {
      disposeEnvironment();
      assets.dispose();
      supportAssets?.dispose();
    }
    environment.dispose = dispose;
    environment.gameStageError = gameStageError;
    return environment;
  } catch (error) {
    assets.dispose();
    supportAssets?.dispose();
    throw error;
  }
}
