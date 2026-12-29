import { Result } from 'better-result';
import {
  BufferAttribute,
  BufferGeometry,
  type Color,
  Group,
  Light,
  Mesh,
  type Object3D,
  PerspectiveCamera,
  Scene,
  Texture,
  Vector2,
  Vector3,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';

import { HeckBaseProviderRuntime, HeckWindowBaseProviders } from '../core/animation/base-provider';
import { secondsToSongBpmTime, songBpmTimeToSeconds } from '../core/beatmap/bpm';
import type { InfoColorScheme } from '../core/beatmap/info';
import type { ChromaEnvironmentData } from '../core/chroma-environment';
import type { CinemaMap } from '../core/cinema';
import type { SongAudio } from '../core/clock/song-clock';
import { DEFAULT_COLORS, resolveColorScheme, type ColorScheme, type Rgb } from '../core/colors';
import { isForcedLightshowMode, shouldShowMapObjects, type LightshowMode } from '../core/lighting/basic-light';
import { sampleNoodlePlayerTrack } from '../core/noodle-runtime';
import { applyReplayHeightEvents, applyReplayNoteEvents, type MapRenderData } from '../core/placement/map-render-data';
import type { PlayerColors } from '../core/player-colors';
import { DEFAULT_REPLAY_PLAYER_STYLE, playerSaberSettings, type ReplayPlayerStyle } from '../core/replay-player-style';
import type { HitScoreVisualizerConfig } from '../core/replay/hit-score-visualizer';
import type { Replay, ReplayHeightEvent, ReplayNoteEvent, ReplayVector3 } from '../core/replay/types';
import {
  DEFAULT_REPLAY_CAMERA_SETTINGS,
  type ReplayCameraSettings,
  type ReplaySaberSettings,
} from '../core/viewer-settings';
import type { VivifyCameraProperties, VivifyCulling } from '../core/vivify-camera';
import type { VivifyMap } from '../core/vivify-data';
import { takeLiveGradient } from './bloomfog/game-gradient';
import { BloomfogPipeline } from './bloomfog/pipeline';
import { fixedCameraPosition, GAMEPLAY_CAMERA_FAR, MAIN_MENU_CAMERA_DISTANCE } from './camera';
import type { CinemaPlayer } from './cinema/cinema-player';
import { CutEffects } from './effects/cut-effects';
import { NoteDebris } from './effects/note-debris';
import {
  EnvironmentLoadAborted,
  environmentLoadFailure,
  type EnvironmentLoadFailure,
} from './environment/environment-error';
import { loadEnvironment } from './environment/environment-loader';
import type { LoadedEnvironment } from './environment/environment-runtime';
import { holdWorldParticleTextures } from './environment/environment-world-particles';
import type { FogParams } from './fog-math';
import { mapCameraMotion, mapLaneMotion, type CameraMotion, type LaneMotion } from './game-stage/spawn-rotation';
import { replaySpeed, stageClockForReplay } from './game-stage/stage-clock';
import { gameStagePack } from './game-stage/stage-packs';
import { findVideoScreen, type MapCover, type VideoScreen } from './game-stage/video-screen';
import type { RendererLook } from './look';
import { EnvironmentLightRuntime } from './map/environment-light-runtime';
import { MapObjectRenderer } from './map/map-object-renderer';
import { NoodlePlayerTransform } from './map/noodle-player-transform';
import { createMirrorMaterial, createSkyboxMaterial } from './materials/scene-materials';
import { collectMirrorConsumers, hasVisibleMirrorConsumer, isMirrorConsumerInView } from './mirror/mirror-consumers';
import {
  AFTER_SCREEN_DISPLACEMENT_LAYER,
  FOG_AFTER_BLUR_LAYER,
  FOG_BEFORE_BLUR_LAYER,
  MAIN_ONLY_LAYER,
  PlanarMirror,
  SCREEN_DISPLACEMENT_LAYER,
} from './mirror/planar-mirror';
import { PostBloomPipeline } from './post-bloom/pipeline';
import { DEFAULT_QUALITY } from './quality';
import { DEFAULT_RENDER_PERFORMANCE, type RenderPerformanceOptions } from './render-performance';
import type { RenderView } from './renderer-lifecycle';
import { hudLayoutFor } from './replay/hud/hud-layouts';
import { hudTextSyncing } from './replay/hud/primitives';
import { ReplayOrthographicOverlay } from './replay/orthographic-overlay';
import { ReplayView } from './replay/replay-view';
import type { VivifyCameraFrame } from './vivify/vivify-cameras';
import type { VivifyPrefabCamera } from './vivify/vivify-prefab-cameras';
import type { VivifyScene } from './vivify/vivify-scene';
import type { VivifyRenderTexture } from './vivify/vivify-textures';
import { SceneWarmUp } from './warm-up';

const GAME_LOOK_CAMERA_FAR = 20000;

/** The layers of the game's objects in Unity. */
const UNITY_LAYERS = { hud: 5, notes: 8, debris: 9, sabers: 12, environment: 14, cutParticles: 16 };

/** One player of a multi-player scene (see MapView.setReplayPlayers). */
export interface ReplayPlayerView {
  replay: Replay;
  name: string;
  colors: PlayerColors;
}

function fullscreenTriangle() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return geometry;
}

function rgba([red, green, blue]: Rgb) {
  return [red, green, blue, 1];
}

const laneYaw = (degrees: number) => (-degrees * Math.PI) / 180;

function unionRegions<Region extends { minX: number; minY: number; maxX: number; maxY: number }>(
  first: Region | null,
  second: Region | null,
) {
  if (first === null || second === null) return first ?? second;
  first.minX = Math.min(first.minX, second.minX);
  first.minY = Math.min(first.minY, second.minY);
  first.maxX = Math.max(first.maxX, second.maxX);
  first.maxY = Math.max(first.maxY, second.maxY);
  return first;
}

export class MapView implements RenderView {
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(
    DEFAULT_REPLAY_CAMERA_SETTINGS.replayCameraFov,
    1,
    0.1,
    GAMEPLAY_CAMERA_FAR,
  );
  /** For the Camera components of Vivify prefabs. */
  private readonly prefabCamera = new PerspectiveCamera();
  /** A texture without an image, which is black. */
  private readonly noReflection = new Texture();
  private readonly projectedPoint = new Vector3();
  private readonly playerCameraRoot = new Group();
  private readonly playerCameraHead = new Group();
  private readonly noodlePlayerTransform = new NoodlePlayerTransform();
  private readonly mapRoot = new Group();
  private readonly baseProviders = new HeckBaseProviderRuntime(
    (name, beat) => this.baseProvider(name, beat),
    (beat) => songBpmTimeToSeconds(beat, this.data?.songBpm ?? 120),
  );

  // Reads any beat in any order, so .sN is worked out from a window and not from the state in baseProviders
  private readonly vivifyProviders = new HeckWindowBaseProviders(
    (name, beat) => this.baseProvider(name, beat),
    (beat) => songBpmTimeToSeconds(beat, this.data?.songBpm ?? 120),
    (seconds) => secondsToSongBpmTime(seconds, this.data?.songBpm ?? 120),
  );
  private samplingPlayerTracks = false;

  private readonly pipeline: BloomfogPipeline;
  private readonly postBloom: PostBloomPipeline;
  private readonly mirror: PlanarMirror;
  private readonly skybox: Mesh<ReturnType<typeof fullscreenTriangle>, ReturnType<typeof createSkyboxMaterial>>;
  private readonly replayView: ReplayView;
  // Multi-player scenes (setReplayPlayers): replayView shows the focused player, these render-only views the others.
  // renderOnlyPlayers[i] is the index in `players` that renderOnlyViews[i] shows.
  private readonly renderOnlyViews: ReplayView[] = [];
  private renderOnlyPlayers: number[] = [];
  private players: readonly ReplayPlayerView[] | null = null;
  // Per-player look by index in `players` (setReplayPlayerStyles); showPlayer applies it to whichever view shows them
  private playerStyles: readonly ReplayPlayerStyle[] = [];
  private focusedPlayer = 0;
  private replayCameraSettings: ReplayCameraSettings | null = null;
  private replaySaberSettings: ReplaySaberSettings | null = null;
  private readonly replayOrthographicOverlay = new ReplayOrthographicOverlay();
  // Battle Royale's ortho main camera (setMainOrthographic): the inset's camera, drawn over the whole canvas
  private mainOrthographic: ReplayOrthographicOverlay | null = null;
  private mainOrthographicZoom = 1;
  private mainOrthographicView: ReplayCameraSettings['orthoCameraView'] = 'back';
  private readonly mapObjects: MapObjectRenderer;
  // The focused player's cuts; the group hides them without touching each effect's own on/off state
  private readonly cutEffects: CutEffects;
  private readonly noteDebris: NoteDebris;
  private readonly effectsRoot = new Group();
  private readonly environmentLights = new EnvironmentLightRuntime();
  private environment: LoadedEnvironment | null = null;
  private environmentMirrorConsumers: Mesh[] = [];
  private environmentMeshes: { mesh: Mesh; layer: number }[] = [];
  private playerPlatformNodes: Array<{ node: Group; visible: boolean }> = [];
  private environmentRequest: {
    id: string;
    chromaEnvironment?: ChromaEnvironmentData;
    edited: boolean;
    controller: AbortController;
    result: Promise<Result<void, EnvironmentLoadFailure>>;
  } | null = null;

  private lightshowMode: LightshowMode = 'full';
  private gameplayObjectsVisible = true;
  private colors: ColorScheme = DEFAULT_COLORS;
  private songDuration = 0;
  private menuLightshowSeed: number | null = null;
  private orthoCameraEnabled = DEFAULT_REPLAY_CAMERA_SETTINGS.orthoCameraEnabled;
  private screenDisplacementEffects = false;
  private playerPlatformVisible = true;
  private worldSmoke = true;
  private worldParticles = false;

  private data: MapRenderData | null = null;
  // 90 and 360 degree maps: the lane with the HUD, and the camera, which also turns with the notes of other maps
  private laneMotion: LaneMotion | null = null;
  private cameraMotion: CameraMotion | null = null;
  private laneSpeed = 1;
  private cover: MapCover | null = null;
  // Game look: the screen of the stage that shows the cover
  private videoScreen: VideoScreen | null = null;
  private beatSource: () => number = () => 0;
  // Game look: the environment's light driven background, drawn into the fog
  private readGradientTint: (() => Color) | null = null;
  private fogParams: FogParams | null = null;
  private songAudioSource: ((wanted: boolean) => SongAudio | null) | null = null;
  private gameStageErrorListener: ((message: string) => void) | null = null;
  private songAudio: SongAudio | null = null;
  private stageReplay: Replay | null = null;
  private fogTransition = false;
  private fogTransitionBeat = Number.POSITIVE_INFINITY;
  private readonly drawingBufferSize = new Vector2();
  private vivify: VivifyScene | null = null;
  private readonly warmUp = new SceneWarmUp();

  private cinema: CinemaPlayer | null = null;
  private cinemaEnabled = true;
  /** The environment makes room for the video: only while there is one to show. */
  private cinemaEnvironment = false;
  /** What setEnvironment and setMap asked for last, for the change to and from the environment with the video. */
  private environmentChoice: { id: string; chromaEnvironment?: ChromaEnvironmentData } | null = null;
  private colorOverride: InfoColorScheme | undefined;
  private environmentEdited = false;
  private replacedEnvironment: LoadedEnvironment | null = null;

  constructor(
    quality = DEFAULT_QUALITY,
    private readonly onEnvironmentLoadSettled: () => void = () => undefined,
    performance: RenderPerformanceOptions = DEFAULT_RENDER_PERFORMANCE,
    private readonly orthoOverlayElement: () => HTMLElement | null = () => null,
    private readonly look: RendererLook = 'classic',
  ) {
    this.pipeline = new BloomfogPipeline(performance.bloomFogSize, look);
    this.postBloom = new PostBloomPipeline(
      performance.postBloomWidth,
      performance.msaaSamples,
      this.pipeline.gameFrame,
    );
    this.mirror = new PlanarMirror(
      quality,
      6,
      400,
      { resolution: performance.mirrorResolution, msaaSamples: this.mirrorSamples(performance) },
      look,
    );
    this.camera.position.set(...fixedCameraPosition(DEFAULT_REPLAY_CAMERA_SETTINGS.previewCameraDistance));
    this.scene.matrixAutoUpdate = false;
    this.scene.matrixWorldAutoUpdate = false;
    this.camera.layers.enable(MAIN_ONLY_LAYER);
    this.camera.layers.enable(SCREEN_DISPLACEMENT_LAYER);
    this.camera.layers.enable(AFTER_SCREEN_DISPLACEMENT_LAYER);
    this.prefabCamera.layers.enable(MAIN_ONLY_LAYER);
    this.prefabCamera.layers.enable(AFTER_SCREEN_DISPLACEMENT_LAYER);
    this.playerCameraHead.add(this.camera);
    this.playerCameraRoot.add(this.playerCameraHead);
    this.scene.add(this.playerCameraRoot);

    const fog = this.pipeline.fogUniforms;
    this.mapObjects = new MapObjectRenderer(
      this.mapRoot,
      fog,
      this.postBloom.screenDisplacementTexture,
      this.camera,
      look,
    );

    this.skybox = new Mesh(fullscreenTriangle(), createSkyboxMaterial(this.pipeline.fogUniforms, look));
    this.skybox.frustumCulled = false;
    // The game look has the game's queue here: the sky covers what additive floors drew before it
    this.skybox.renderOrder = look === 'game' ? 2100 : -1000;
    this.scene.add(this.skybox);

    this.mirror.mesh.material = createMirrorMaterial(
      fog,
      this.mirror.reflectionTexture,
      [1, 1, 1],
      0.5,
      undefined,
      undefined,
      look,
    );
    this.mirror.mesh.position.set(0, 0, -150);
    this.mirror.mesh.visible = false;
    this.scene.add(this.mirror.mesh);

    this.scene.add(this.mapRoot);
    this.replayView = new ReplayView(
      this.camera,
      fog,
      this.environmentLights.directionalLights,
      () => {
        this.mirror.updateMaterials(this.scene);
      },
      look,
    );
    this.replayView.hudRoot.traverse((object) => {
      object.layers.set(MAIN_ONLY_LAYER);
    });
    this.scene.add(this.replayView.hudRoot);
    this.scene.add(this.replayView.root);
    this.cutEffects = new CutEffects(
      this.postBloom.screenDisplacementTexture,
      this.postBloom.screenDisplacementDepth,
      look,
    );
    this.noteDebris = new NoteDebris(fog, look);
    this.noteDebris.setEnabled(false);
    this.effectsRoot.add(this.cutEffects.root, this.noteDebris.root);
    this.scene.add(this.effectsRoot);
    this.mirror.updateMaterials(this.scene);
  }

  setEnvironment(
    requestedId: string,
    chromaEnvironment?: ChromaEnvironmentData,
  ): Promise<Result<void, EnvironmentLoadFailure>> {
    this.environmentChoice = { id: requestedId, chromaEnvironment };
    // The environment of the next map is loaded before its setMap
    const cinema = this.cinemaEnvironment && chromaEnvironment === this.data?.chromaEnvironment ? this.cinema : null;
    const id = cinema?.environmentFor(requestedId) ?? requestedId;
    const edited = cinema !== null;
    if (
      this.environment?.data.id === id &&
      this.environment.chromaEnvironment === chromaEnvironment &&
      this.environmentEdited === edited
    ) {
      this.environmentRequest?.controller.abort();
      this.environmentRequest = null;
      this.reportGameStageError();
      return Promise.resolve(Result.ok(undefined));
    }
    if (
      this.environmentRequest?.id === id &&
      this.environmentRequest.chromaEnvironment === chromaEnvironment &&
      this.environmentRequest.edited === edited
    ) {
      return this.environmentRequest.result;
    }
    this.environmentRequest?.controller.abort();
    const controller = new AbortController();
    // The stage packs have their own particles
    const packed = this.look === 'game' && gameStagePack(id) !== undefined;
    const releaseTextures = holdWorldParticleTextures(
      id,
      (smoke) => !packed && (smoke ? this.worldSmoke : this.worldParticles),
    );
    const result = this.loadAndApplyEnvironment(id, controller, chromaEnvironment, cinema).finally(releaseTextures);
    this.environmentRequest = { id, chromaEnvironment, edited, controller, result };
    return result;
  }

  private async loadAndApplyEnvironment(
    id: string,
    controller: AbortController,
    chromaEnvironment: ChromaEnvironmentData | undefined,
    cinema: CinemaPlayer | null,
  ): Promise<Result<void, EnvironmentLoadFailure>> {
    const loadResult = await Result.tryPromise({
      try: () =>
        loadEnvironment(
          id,
          {
            fog: this.pipeline.fogUniforms,
            reflectionTexture: this.mirror.reflectionTexture,
            directionalLights: {
              directions: { value: this.environmentLights.directionalLights.directions },
              colors: { value: this.environmentLights.directionalLights.colors },
              positions: { value: this.environmentLights.directionalLights.positions },
              radii: { value: this.environmentLights.directionalLights.radii },
            },
            songTime: this.environmentLights.songTime,
            sceneDepth: this.postBloom.sceneDepth,
          },
          controller.signal,
          chromaEnvironment,
          this.look,
          cinema?.environmentEdit,
        ),
      catch: (cause) => environmentLoadFailure(id, cause),
    });
    if (loadResult.isErr()) {
      if (this.environmentRequest?.controller === controller) {
        this.environmentRequest = null;
        this.onEnvironmentLoadSettled();
      }
      return Result.err(loadResult.error);
    }

    const environment = loadResult.value;
    if (controller.signal.aborted || this.environmentRequest?.controller !== controller) {
      environment.dispose();
      return Result.err(
        new EnvironmentLoadAborted({
          environmentId: id,
          message: `environment ${id} load was cancelled`,
        }),
      );
    }
    if (this.environment !== null) {
      this.scene.remove(this.environment.root);
      this.videoScreen?.dispose();
      this.disposeReplacedEnvironment();
      // During the song, the next frame takes over the shader programs of the old one before they are freed
      if (cinema !== null || this.environmentEdited) this.replacedEnvironment = this.environment;
      else this.environment.dispose();
    }
    this.environment = environment;
    this.environmentEdited = cinema !== null;
    this.videoScreen = this.look === 'game' ? findVideoScreen(environment) : null;
    this.updateVideoScreen();
    this.environmentRequest = null;
    this.playerPlatformNodes = [];
    environment.root.traverse((node) => {
      if (node instanceof Group && /^PlayersPlace(?:\(Clone\))*$/.test(node.name)) {
        this.playerPlatformNodes.push({ node, visible: node.visible });
      }
    });
    this.applyPlayerPlatformVisibility();
    environment.setWorldSmokeVisible(this.worldSmoke);
    environment.setWorldParticlesVisible(this.worldParticles);
    this.environmentMirrorConsumers = collectMirrorConsumers(environment.root);
    this.environmentMeshes = [];
    environment.root.traverse((mesh) => {
      if (!(mesh instanceof Mesh)) return;
      const layer: unknown = mesh.userData.environmentLayer;
      this.environmentMeshes.push({ mesh, layer: typeof layer === 'number' ? layer : UNITY_LAYERS.environment });
    });
    this.vivify?.prefabCameras?.forget();
    this.vivify?.probes?.forget();
    this.scene.add(environment.root);
    this.warmUp.restart();
    this.environmentLights.setEnvironment(environment);
    this.replayView.setHudLayout(hudLayoutFor(id));
    this.mirror.updateMaterials(this.scene);
    this.fogParams = environment.data.fogParams;
    this.fogTransition = false;
    this.fogTransitionBeat = chromaEnvironment?.fogTrackEvents[0]?.songBpmTime ?? Number.POSITIVE_INFINITY;
    this.pipeline.setFogParams(this.fogParams);
    const hasCustomEnvironment =
      chromaEnvironment !== undefined &&
      (Object.keys(chromaEnvironment.materials).length > 0 ||
        chromaEnvironment.enhancements.length > 0 ||
        chromaEnvironment.animations.length > 0 ||
        chromaEnvironment.componentAnimations.length > 0 ||
        chromaEnvironment.fogTrackEvents.length > 0);
    if (this.look === 'game') this.applyGameEnvironment(environment);
    else this.pipeline.setBackgroundGradient(hasCustomEnvironment ? null : environment.backgroundGradient);
    this.reportGameStageError();
    this.onEnvironmentLoadSettled();
    return Result.ok(undefined);
  }

  /**
   * Game look: from the first AssignFogTrack on, Chroma's own fog replaces the environment's, which also takes the
   * environment's exposure limit away.
   */
  private updateFogParams(beat: number, fog: FogParams | undefined) {
    const transition = this.look === 'game' && beat >= this.fogTransitionBeat;
    if (fog === undefined && transition === this.fogTransition) return;
    this.fogTransition = transition;
    this.fogParams = fog ?? this.fogParams;
    if (this.fogParams === null) return;
    this.pipeline.setFogParams(
      transition ? { ...this.fogParams, autoExposureLimit: 1000, legacyAutoExposure: false } : this.fogParams,
    );
  }

  private applyGameEnvironment({ root, backgroundGradient }: LoadedEnvironment) {
    const live = takeLiveGradient(root);
    this.readGradientTint = live?.readTint ?? null;
    this.pipeline.setBackgroundGradient(live?.gradient ?? backgroundGradient);
    const fogLayers = (1 << FOG_BEFORE_BLUR_LAYER) | (1 << FOG_AFTER_BLUR_LAYER);
    let drawsIntoFog = false;
    root.traverse((object) => {
      drawsIntoFog ||= (object.layers.mask & fogLayers) !== 0;
    });
    this.pipeline.setFogScene(drawsIntoFog ? this.scene : null);
  }

  private mirrorSamples(performance: RenderPerformanceOptions) {
    return performance.mirrorMsaaSamples ?? (this.look === 'game' ? performance.msaaSamples : undefined);
  }

  setBeatSource(source: () => number) {
    this.beatSource = source;
  }

  /** Game look: called for every stage request that ends on the classic stage because the game's own failed. */
  setGameStageErrorListener(listener: (message: string) => void) {
    this.gameStageErrorListener = listener;
  }

  private reportGameStageError() {
    const message = this.environment?.gameStageError;
    if (message !== undefined) this.gameStageErrorListener?.(message);
  }

  /** Game look: read every frame, so a new, swapped or disposed clock needs no call. `wanted`: the stage uses it. */
  setSongAudioSource(source: (wanted: boolean) => SongAudio | null) {
    this.songAudioSource = source;
  }

  startMenuLightshow(seed: number) {
    const startedAt = performance.now();
    this.menuLightshowSeed = seed;
    this.beatSource = () => (performance.now() - startedAt) / 500;
    this.replayView.setPreviewCameraDistanceOverride(MAIN_MENU_CAMERA_DISTANCE);
    this.environmentLights.setMenuLightshow(seed);
  }

  setLightshowMode(mode: LightshowMode) {
    this.lightshowMode = mode;
    this.environmentLights.setLightshowMode(mode);
    this.updateMapRootVisibility();
    this.replayView.setLightshowMode(mode);
    for (const view of this.renderOnlyViews) view.setLightshowMode(mode);
    this.mapObjects.invalidate();
  }

  clear() {
    this.clearMap();
    this.cover = null;
    this.updateVideoScreen();
    this.setSongDuration(null);
    this.setReplay(null);
    if (this.menuLightshowSeed !== null) this.startMenuLightshow(this.menuLightshowSeed);
  }

  setReplay(replay: Replay | null, hitScoreVisualizer?: HitScoreVisualizerConfig | null) {
    this.clearReplayPlayers();
    this.replayView.setReplay(replay, hitScoreVisualizer);
    this.setEffectsReplay(replay);
    this.setStageReplay(replay);
    this.setLaneReplay(replay);
    this.baseProviders.reset();
    this.mapObjects.invalidate();
    this.warmUp.restart();
  }

  /**
   * Shows several players on the map at once. The focused player owns the camera, the gameplay HUD and the
   * Noodle/Chroma player tracks; the others only draw sabers, trails, headset and name label. Every replay must
   * already be right-handed (see mirrorLeftHandedReplay). `setReplay` returns the view to a single replay.
   */
  setReplayPlayers(
    players: readonly ReplayPlayerView[],
    focusedIndex: number,
    hitScoreVisualizer?: HitScoreVisualizerConfig | null,
  ) {
    this.clearReplayPlayers();
    this.setStageReplay(players[0]?.replay ?? null);
    this.setLaneReplay(players[0]?.replay ?? null);
    const focused = players[focusedIndex];
    if (focused === undefined) {
      this.replayView.setReplay(null);
      this.setEffectsReplay(null);
    } else {
      this.players = players;
      this.focusedPlayer = focusedIndex;
      for (const [index, player] of players.entries()) {
        if (index === focusedIndex) continue;
        const view = this.createRenderOnlyView();
        this.renderOnlyViews.push(view);
        this.renderOnlyPlayers.push(index);
        view.setReplay(player.replay);
        this.showPlayer(view, index, true);
      }
      this.replayView.setReplay(focused.replay, hitScoreVisualizer);
      this.setEffectsReplay(focused.replay);
      this.showPlayer(this.replayView, focusedIndex, true);
      this.mirror.updateMaterials(this.scene);
    }
    this.baseProviders.reset();
    this.mapObjects.invalidate();
    this.warmUp.restart();
  }

  /** Moves the camera, HUD and player tracks to another player of setReplayPlayers. */
  setFocusedPlayer(index: number, hitScoreVisualizer?: HitScoreVisualizerConfig | null) {
    const slot = this.renderOnlyPlayers.indexOf(index);
    const view = this.renderOnlyViews[slot];
    const player = this.players?.[index];
    const previous = this.players?.[this.focusedPlayer];
    if (view === undefined || player === undefined || previous === undefined) return;
    // Only the two swapped views reset; every other player keeps its view and trails
    this.renderOnlyPlayers[slot] = this.focusedPlayer;
    view.setReplay(previous.replay);
    this.showPlayer(view, this.focusedPlayer, true);
    this.focusedPlayer = index;
    this.replayView.setReplay(player.replay, hitScoreVisualizer);
    this.setEffectsReplay(player.replay);
    this.showPlayer(this.replayView, index, true);
    this.baseProviders.reset();
    this.mapObjects.invalidate();
  }

  /** Several players share the lasers and rings that the first one saw. */
  private setStageReplay(replay: Replay | null) {
    if (this.look !== 'game' || replay === this.stageReplay) return;
    this.stageReplay = replay;
    this.environmentLights.setStageClock(stageClockForReplay(replay));
    // The clock can change the number of lines on the floor
    if (this.data?.rotationMode === true) this.mirror.updateMaterials(this.scene);
  }

  /** The lane eases in game time. */
  private setLaneReplay(replay: Replay | null) {
    const speed = replay === null ? 1 : replaySpeed(replay);
    if (speed === this.laneSpeed) return;
    this.laneSpeed = speed;
    this.rebuildLane();
  }

  private rebuildLane() {
    const { data } = this;
    this.laneMotion = data === null ? null : mapLaneMotion(data, this.laneSpeed);
    this.cameraMotion = data === null ? null : mapCameraMotion(data, this.laneSpeed);
    this.replayView.setHeadTurns(data?.rotationMode === true);
    if (this.cameraMotion === null) this.updateLane(0);
  }

  private updateLane(seconds: number) {
    const { laneMotion, cameraMotion } = this;
    laneMotion?.advance(seconds);
    const lineYaw = laneYaw(cameraMotion?.angleAt(seconds) ?? 0);
    const cameraYaw = this.replayCameraSettings?.laneCamera === false ? 0 : lineYaw;
    this.mapObjects.setLaneYaw(lineYaw);
    this.replayView.setCameraLaneYaw(cameraYaw);
    this.replayOrthographicOverlay.setLaneYaw(cameraYaw);
    this.mainOrthographic?.setLaneYaw(cameraYaw);
    this.replayView.setHudLaneYaw(laneYaw(laneMotion?.hudAngle(0) ?? 0));
    const { gameFrame } = this.pipeline;
    if (gameFrame === null) return;
    const hasLane = this.environment?.data.spawnRotation !== undefined;
    gameFrame.uniforms._GameLaneYaw.value = hasLane ? laneYaw(laneMotion?.angle ?? 0) : 0;
  }

  private setEffectsReplay(replay: Replay | null) {
    this.cutEffects.setReplay(replay);
    this.noteDebris.setReplay(replay);
  }

  /** Colours of the player who owns the camera, and of the effects of their cuts. */
  private setFocusedColors(colors: ColorScheme) {
    this.replayView.setColors(colors);
    this.cutEffects.setColors(colors);
    this.noteDebris.setColors(colors);
  }

  /**
   * Overrides colours, saber look and visibility per player of setReplayPlayers, by index. The style follows the
   * player across setFocusedPlayer swaps; a player without one uses the global settings.
   */
  setReplayPlayerStyles(styles: readonly ReplayPlayerStyle[]) {
    if (this.players === null) return;
    this.playerStyles = styles;
    this.showAllPlayers(true);
  }

  /** Renames the players of setReplayPlayers in place, e.g. once their profiles have loaded. */
  setReplayPlayerNames(names: readonly string[]) {
    if (this.players === null) return;
    this.players = this.players.map((player, index) => ({ ...player, name: names[index] ?? player.name }));
    this.showAllPlayers(false);
  }

  private showAllPlayers(applySabers: boolean) {
    this.showPlayer(this.replayView, this.focusedPlayer, applySabers);
    for (const [slot, view] of this.renderOnlyViews.entries()) {
      const index = this.renderOnlyPlayers[slot];
      if (index !== undefined) this.showPlayer(view, index, applySabers);
    }
  }

  private createRenderOnlyView() {
    const directionalLights = this.environmentLights.directionalLights;
    const view = new ReplayView(
      null,
      this.pipeline.fogUniforms,
      {
        directions: directionalLights.directions,
        colors: directionalLights.colors,
        positions: directionalLights.positions,
        radii: directionalLights.radii,
      },
      () => {
        this.mirror.updateMaterials(this.scene);
      },
      this.look,
    );
    view.setLightshowMode(this.lightshowMode);
    if (this.replayCameraSettings !== null) view.setCameraSettings(this.replayCameraSettings);
    if (this.replaySaberSettings !== null) view.setSaberSettings(this.replaySaberSettings);
    view.setNoodleTrailLocalSpace(this.data?.noodle.localSpaceSaberTrail ?? false);
    this.scene.add(view.root);
    return view;
  }

  private playerStyle(index: number) {
    return this.playerStyles[index] ?? DEFAULT_REPLAY_PLAYER_STYLE;
  }

  private playerColors(index: number) {
    return this.playerStyle(index).colors ?? this.players?.[index]?.colors;
  }

  private playerColorScheme(index: number): ColorScheme {
    const colors = this.playerColors(index);
    return colors === undefined ? this.colors : { ...this.colors, leftNote: colors.left, rightNote: colors.right };
  }

  private showPlayer(view: ReplayView, index: number, applySabers: boolean) {
    const player = this.players?.[index];
    const colors = this.playerColors(index);
    if (player === undefined || colors === undefined) return;
    const style = this.playerStyle(index);
    if (view === this.replayView) this.setFocusedColors(this.playerColorScheme(index));
    else view.setColors(this.playerColorScheme(index));
    view.setHeadsetTint(colors.left);
    view.setNameLabel({ name: player.name, color: colors.left });
    view.setPlayerVisibility(style.showHeadset, style.showLabel);
    view.setSaberOpacity(style.saberOpacity);
    // Saber settings rebuild the sabers and clear trails, so renames and colour changes skip them
    if (applySabers && this.replaySaberSettings !== null) {
      view.setSaberSettings(playerSaberSettings(this.replaySaberSettings, style));
    }
  }

  private clearReplayPlayers() {
    for (const view of this.renderOnlyViews) {
      this.scene.remove(view.root);
      view.dispose();
    }
    this.renderOnlyViews.length = 0;
    this.renderOnlyPlayers = [];
    if (this.players === null) return;
    this.players = null;
    this.playerStyles = [];
    this.focusedPlayer = 0;
    this.setFocusedColors(this.colors);
    this.replayView.setHeadsetTint(null);
    this.replayView.setNameLabel(null);
    this.replayView.setPlayerVisibility(true, true);
    this.replayView.setSaberOpacity(1);
    if (this.replaySaberSettings !== null) this.replayView.setSaberSettings(this.replaySaberSettings);
    this.mirror.updateMaterials(this.scene);
  }

  setHitScoreVisualizer(hitScoreVisualizer: HitScoreVisualizerConfig | null) {
    this.replayView.setHitScoreVisualizer(hitScoreVisualizer);
  }

  setGameUIEnabled(enabled: boolean) {
    this.replayView.setGameUIEnabled(enabled);
  }

  setLightBrightness(brightness: number) {
    this.environmentLights.setLightBrightness(brightness);
  }

  setHitScoresOnly(hitScoresOnly: boolean) {
    this.replayView.setHitScoresOnly(hitScoresOnly);
  }

  setPlayerPlatformVisible(visible: boolean) {
    this.playerPlatformVisible = visible;
    this.applyPlayerPlatformVisibility();
  }

  private applyPlayerPlatformVisibility() {
    for (const platform of this.playerPlatformNodes) {
      platform.node.visible = this.playerPlatformVisible ? platform.visible : false;
    }
    if (this.playerPlatformVisible) this.environment?.enforceChromaRemoval();
  }

  setGameplayNotesVisible(visible: boolean) {
    this.gameplayObjectsVisible = visible;
    this.updateMapRootVisibility();
    this.mapObjects.setGameplayNotesVisible(visible);
  }

  private updateMapRootVisibility() {
    // A showcase hides gameplay objects inside MapObjectRenderer, but its fake
    // walls are part of the lightshow and must keep the map root rendered.
    this.mapRoot.visible = shouldShowMapObjects(this.lightshowMode, this.gameplayObjectsVisible);
    this.effectsRoot.visible = this.mapRoot.visible && this.gameplayObjectsVisible;
  }

  setSongDuration(duration: number | null) {
    this.songDuration = duration ?? 0;
    this.replayView.setSongDuration(duration);
  }

  appendReplayNoteEvents(events: ReplayNoteEvent[]) {
    if (this.data !== null && events.length > 0) {
      applyReplayNoteEvents(this.data, events);
      this.mapObjects.invalidate();
    }
    this.replayView.refreshTimeline();
    this.cutEffects.refresh();
    this.noteDebris.refresh();
  }

  appendReplayHeightEvents(events: ReplayHeightEvent[]) {
    if (this.data === null || events.length === 0) return;
    applyReplayHeightEvents(this.data, events);
    this.mapObjects.invalidate();
  }

  setReplayCameraSettings(settings: ReplayCameraSettings) {
    this.orthoCameraEnabled = settings.orthoCameraEnabled;
    this.replayOrthographicOverlay.setView(settings.orthoCameraView);
    this.replayView.setCameraSettings(settings);
    this.replayCameraSettings = settings;
    for (const view of this.renderOnlyViews) view.setCameraSettings(settings);
  }

  /**
   * Renders the whole view through an orthographic camera like the ortho inset's, at its own angle
   * (setMainOrthographicView), instead of the replay camera; the inset is not drawn meanwhile. Off restores the normal
   * camera.
   */
  setMainOrthographic(enabled: boolean) {
    if (enabled === (this.mainOrthographic !== null)) return;
    if (enabled) {
      this.mainOrthographic = new ReplayOrthographicOverlay(true);
      this.mainOrthographic.setView(this.mainOrthographicView);
      this.mainOrthographic.setZoom(this.mainOrthographicZoom);
    } else {
      this.mainOrthographic?.dispose();
      this.mainOrthographic = null;
    }
  }

  /** Angle of the ortho main camera (setMainOrthographic), apart from the inset's orthoCameraView. */
  setMainOrthographicView(view: ReplayCameraSettings['orthoCameraView']) {
    this.mainOrthographicView = view;
    this.mainOrthographic?.setView(view);
  }

  /** Zooms the ortho main camera (setMainOrthographic) around its view center; 1 is the inset's framing. */
  setMainOrthographicZoom(zoom: number) {
    this.mainOrthographicZoom = zoom;
    this.mainOrthographic?.setZoom(zoom);
  }

  setReplaySaberSettings(settings: ReplaySaberSettings) {
    this.replaySaberSettings = settings;
    if (this.players !== null) {
      // Each player merges their own saber style over these
      this.showAllPlayers(true);
      return;
    }
    this.replayView.setSaberSettings(settings);
  }

  setScreenDisplacementEffects(enabled: boolean) {
    this.screenDisplacementEffects = enabled;
    this.mapObjects.setScreenDisplacementEffects(enabled);
  }

  setShockwaves(enabled: boolean) {
    this.cutEffects.setShockwaveEnabled(enabled);
    this.warmUp.restart();
  }

  setCutEffects(enabled: boolean) {
    this.cutEffects.setSparklesEnabled(enabled);
    this.warmUp.restart();
  }

  setNoteSpawnLight(enabled: boolean) {
    this.mapObjects.setNoteSpawnLight(enabled);
  }

  setNoteDebris(enabled: boolean) {
    this.noteDebris.setEnabled(enabled);
    this.warmUp.restart();
  }

  setWorldSmoke(enabled: boolean) {
    this.worldSmoke = enabled;
    this.environment?.setWorldSmokeVisible(enabled);
  }

  setWorldParticles(enabled: boolean) {
    this.worldParticles = enabled;
    this.environment?.setWorldParticlesVisible(enabled);
  }

  setCinema(enabled: boolean) {
    if (enabled === this.cinemaEnabled) return;
    this.cinemaEnabled = enabled;
    if (!enabled) this.stopCinema();
    else if (this.data?.cinema !== undefined) void this.loadCinema(this.data, this.data.cinema);
  }

  setRenderPerformance(performance: RenderPerformanceOptions) {
    this.pipeline.setCaptureSize(performance.bloomFogSize);
    this.postBloom.setPerformance(performance.postBloomWidth, performance.msaaSamples);
    const mirrorChanged = this.mirror.setPerformance(performance.mirrorResolution, this.mirrorSamples(performance));
    if (mirrorChanged) this.mirror.updateMaterials(this.scene);
  }

  setPreviewNotesLookAtPlayer(enabled: boolean) {
    this.mapObjects.setPreviewNotesLookAtPlayer(enabled);
  }

  setPreviewHitNotes(enabled: boolean) {
    this.mapObjects.setPreviewHitNotes(enabled);
  }

  setShowHitboxes(enabled: boolean) {
    this.mapObjects.setShowHitboxes(enabled);
  }

  setPreviewHitLine(enabled: boolean) {
    this.mapObjects.setPreviewHitLine(enabled);
  }

  /** `onVivifyReport` gets what the Vivify part of the map asks for that is not drawn. */
  setMap(
    data: MapRenderData,
    override?: InfoColorScheme,
    cover: MapCover | null = null,
    onVivifyReport?: (messages: string[]) => void,
  ) {
    this.replayView.setPreviewCameraDistanceOverride(null);
    this.clearMap();
    this.data = data;
    this.replayView.setMapHasNotes(data.notes.length > 0);
    this.replayView.setNoodleTrailLocalSpace(data.noodle.localSpaceSaberTrail);
    for (const view of this.renderOnlyViews) view.setNoodleTrailLocalSpace(data.noodle.localSpaceSaberTrail);

    this.colorOverride = override;
    const colors = this.resolveMapColors(override);
    this.colors = colors;
    this.baseProviders.reset();
    this.environmentLights.setMap(data, colors);
    const { movementStateAt } = data;
    this.noteDebris.setJumpSpeed(
      data.variableNjs === true && movementStateAt !== undefined
        ? (songTime) => movementStateAt(secondsToSongBpmTime(songTime, data.songBpm)).noteJumpSpeed
        : (data.noteJumpSpeed ?? 16),
    );
    if (this.players === null) this.setFocusedColors(colors);
    else this.showAllPlayers(false);
    this.mapObjects.setMap(data, colors);
    this.rebuildLane();
    this.mirror.updateMaterials(this.scene);
    this.warmUp.restart();
    this.cover = cover;
    this.updateVideoScreen();
    if (data.vivify !== undefined) void this.loadVivify(data, data.vivify, onVivifyReport);
    if (data.cinema !== undefined && this.cinemaEnabled) void this.loadCinema(data, data.cinema);
  }

  private async loadCinema(data: MapRenderData, map: CinemaMap) {
    const module = await Result.tryPromise(() => import('./cinema/cinema-player'));
    if (module.isErr()) console.warn('Cinema is off for this map:', module.error);
    else if (this.data === data && this.cinemaEnabled && this.cinema === null) {
      this.cinema = new module.value.CinemaPlayer(map, this.pipeline.fogUniforms, this.look);
      this.scene.add(this.cinema.root);
    }
  }

  private stopCinema() {
    this.pipeline.setGlow(null);
    this.cinema?.dispose();
    this.cinema = null;
  }

  private updateCinema(songTime: number) {
    const { cinema, environmentChoice } = this;
    const ready = cinema?.ready === true;
    if (ready !== this.cinemaEnvironment && this.environmentRequest === null && environmentChoice !== null) {
      this.cinemaEnvironment = ready;
      void this.setEnvironment(environmentChoice.id, environmentChoice.chromaEnvironment).then(() => {
        this.refreshMapColors(this.colorOverride);
      });
    }
    if (cinema === null) return;
    const hasEnvironment = this.cinemaEnvironment && this.environmentRequest === null;
    cinema.update(songTime, hasEnvironment ? this.environment : null);
    this.pipeline.setGlow(cinema.glow);
  }

  private disposeReplacedEnvironment() {
    this.replacedEnvironment?.dispose();
    this.replacedEnvironment = null;
  }

  private async loadVivify(data: MapRenderData, map: VivifyMap, onReport?: (messages: string[]) => void) {
    const module = await Result.tryPromise(() => import('./vivify/vivify-scene'));
    if (module.isErr()) console.warn('Vivify is off for this map:', module.error);
    else if (this.data === data && this.vivify === null)
      this.vivify = new module.value.VivifyScene(map, this.vivifyProviders, this.pipeline.fogUniforms, onReport);
  }

  private updateVideoScreen() {
    this.videoScreen?.setMap(this.cover, this.data?.lightEvents ?? []);
  }

  refreshMapColors(override?: InfoColorScheme) {
    if (this.data === null) return;
    this.colorOverride = override;
    const colors = this.resolveMapColors(override);
    this.colors = colors;
    this.baseProviders.reset();
    this.environmentLights.setColors(colors);
    if (this.players === null) this.setFocusedColors(colors);
    else this.showAllPlayers(false);
    this.mapObjects.setColors(colors);
  }

  private resolveMapColors(override?: InfoColorScheme) {
    return this.environment === null ? DEFAULT_COLORS : resolveColorScheme(this.environment.data.colorScheme, override);
  }

  private clearMap() {
    this.mapObjects.clear();
    this.data = null;
    this.vivify?.dispose();
    this.vivify = null;
    this.stopCinema();
    // The next frame replaces an edited environment that the next map keeps
    this.cinemaEnvironment = this.environmentEdited;
    this.rebuildLane();
    this.replayView.setMapHasNotes(false);
    this.replayView.setNoodleTrailLocalSpace(false);
    for (const view of this.renderOnlyViews) view.setNoodleTrailLocalSpace(false);
    this.environmentLights.clearMap();
    this.mirror.updateMaterials(this.scene);
  }

  private baseProvider(name: string, beat: number): readonly number[] | undefined {
    const data = this.data;
    const colors = this.colors;
    // Map render data already swaps each note's colour index in left-handed
    // mode. Swapping the palette here as well cancelled that transformation.
    if (name === 'baseNote0Color') return rgba(colors.leftNote);
    if (name === 'baseNote1Color') return rgba(colors.rightNote);
    if (name === 'baseObstaclesColor') return rgba(colors.obstacle);
    if (name === 'baseSaberAColor') return rgba(colors.leftNote);
    if (name === 'baseSaberBColor') return rgba(colors.rightNote);
    if (name === 'baseEnvironmentColor0') return rgba(colors.environmentLeft);
    if (name === 'baseEnvironmentColor1') return rgba(colors.environmentRight);
    if (name === 'baseEnvironmentColorW') return rgba(colors.environmentWhite);
    if (name === 'baseEnvironmentColor0Boost') return rgba(colors.environmentLeftBoost);
    if (name === 'baseEnvironmentColor1Boost') return rgba(colors.environmentRightBoost);
    if (name === 'baseEnvironmentColorWBoost') return rgba(colors.environmentWhiteBoost);
    const seconds = songBpmTimeToSeconds(beat, data?.songBpm ?? 120);
    if (name === 'baseSongTime') return [seconds];
    if (name === 'baseSongLength') return [this.songDuration];
    if (name === 'basePlayerHeight') return [this.playerHeightAt(seconds)];
    if (data !== null) {
      const movement = data.movementStateAt?.(beat);
      if (name === 'baseNoteJumpMovementSpeed') return [movement?.noteJumpSpeed ?? data.noteJumpSpeed ?? 0];
      if (name === 'baseNoteJumpStartBeatOffset') return [data.noteStartBeatOffset ?? 0];
      if (name === 'baseJumpDistance') return [movement?.jumpDistance ?? 0];
    }
    return this.replayView.baseProvider(name, seconds, this.playerTracks(name, beat), data?.leftHanded);
  }

  /** The Noodle player tracks that carry the head or hand a base provider reads. */
  private playerTracks(name: string, beat: number) {
    const data = this.data;
    const hand = /^base(Head|LeftHand|RightHand)/.exec(name)?.[1];
    // a player track that reads the player gets the pose without the tracks
    if (data === null || hand === undefined || this.samplingPlayerTracks) return undefined;
    const track = (target: string) =>
      sampleNoodlePlayerTrack(data.noodle, target, beat, this.vivifyProviders, data.leftHanded);
    const part = hand === 'Head' ? 'head' : hand === 'LeftHand' ? 'leftHand' : 'rightHand';
    this.samplingPlayerTracks = true;
    try {
      return { root: track('Root'), [part]: track(hand) };
    } finally {
      this.samplingPlayerTracks = false;
    }
  }

  private playerHeightAt(time: number) {
    const data = this.data;
    if (data === null) return 1.8;
    let low = 0;
    let high = data.replayHeights.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((data.replayHeights[middle]?.time ?? Number.POSITIVE_INFINITY) <= time) low = middle + 1;
      else high = middle;
    }
    return data.replayHeights[low - 1]?.height ?? data.initialPlayerHeight;
  }

  /** `past`: another moment than the one on the screen, which leaves no trace in what runs with the playback. */
  private update(now: number, orthographic: boolean, culling?: VivifyCulling | null, past = false) {
    const data = this.data;
    const providers = past ? this.vivifyProviders : this.baseProviders;
    if (this.environment !== null) {
      const wanted = data !== null && (this.environment.spectrum !== undefined || this.vivify?.readsAudioLink === true);
      const songAudio = this.songAudioSource?.(wanted) ?? null;
      if (songAudio !== this.songAudio) {
        this.songAudio = songAudio;
        this.environmentLights.setSongAudio(songAudio?.samples ?? null, songAudio?.rate ?? 0);
      }
      const fog = this.environmentLights.update(now, providers);
      this.updateFogParams(now, fog);
      this.videoScreen?.setAlpha(this.environmentLights.lightAlpha(this.videoScreen.lightId));
      if (!this.playerPlatformVisible) this.applyPlayerPlatformVisibility();
    }
    if (data === null) return;
    const replayTime = songBpmTimeToSeconds(now, data.songBpm);
    if (!past) this.vivify?.updateAudioLink(this.songAudio, replayTime, this.colors);
    const vivifyObjects = this.vivify?.beginObjects(replayTime, culling);
    if (!shouldShowMapObjects(this.lightshowMode, this.gameplayObjectsVisible)) return;
    const objects = orthographic ? undefined : vivifyObjects;
    if (this.cameraMotion !== null) this.updateLane(replayTime);
    this.playerCameraRoot.position.set(0, 0, 0);
    this.playerCameraRoot.quaternion.identity();
    this.playerCameraRoot.scale.set(1, 1, 1);
    this.playerCameraHead.position.set(0, 0, 0);
    this.playerCameraHead.quaternion.identity();
    this.playerCameraHead.scale.set(1, 1, 1);
    const rootTrack = sampleNoodlePlayerTrack(data.noodle, 'Root', now, providers, data.leftHanded);
    const headTrack = sampleNoodlePlayerTrack(data.noodle, 'Head', now, providers, data.leftHanded);
    if (!this.replayView.hasReplay || this.replayView.cameraMode === 'static') {
      this.noodlePlayerTransform.apply(this.playerCameraRoot, rootTrack, data.leftHanded);
      this.noodlePlayerTransform.apply(this.playerCameraHead, headTrack, data.leftHanded);
    }
    const noodle =
      this.replayView.hasReplay && !past
        ? {
            root: rootTrack,
            head: headTrack,
            leftHand: sampleNoodlePlayerTrack(data.noodle, 'LeftHand', now, this.baseProviders, data.leftHanded),
            rightHand: sampleNoodlePlayerTrack(data.noodle, 'RightHand', now, this.baseProviders, data.leftHanded),
          }
        : undefined;
    // The trails of the replay grow with the playback, so a past moment is drawn without the players
    if (!past) {
      this.replayView.update(replayTime, noodle, data.leftHanded, objects);
      // Every player follows the same player tracks, sampled once above
      for (const view of this.renderOnlyViews) view.update(replayTime, noodle, data.leftHanded, objects);
    }
    this.mapObjects.update(now, this.replayView, providers, objects?.object, culling);
    if (!this.effectsRoot.visible) return;
    this.cutEffects.update(replayTime);
    this.noteDebris.update(replayTime, objects?.object, data.vivifyDebrisNotes);
  }

  /** Puts the scene at a beat, with the matrices and lights that every camera needs. */
  private prepareScene(now: number, orthographic: boolean, culling?: VivifyCulling | null, past = false) {
    this.update(now, orthographic, culling, past);
    if (this.look === 'game' && this.camera.far !== GAME_LOOK_CAMERA_FAR) {
      this.camera.far = GAME_LOOK_CAMERA_FAR;
      this.camera.updateProjectionMatrix();
    }
    this.scene.updateMatrixWorld();
    if (this.environment?.applyConstraints() === true) this.scene.updateMatrixWorld();
    this.environment?.syncInstancedMeshes();
    if (this.environment !== null) this.environmentLights.updateWorldLights(now);
    this.pipeline.gameFrame?.nextFrame(this.environmentLights.songTime.value);
    if (this.readGradientTint !== null) this.pipeline.setGradientTint(this.readGradientTint());
  }

  /** Draws the reflection probes and RenderTextures that show in this frame. The scene is at `now` before and after it. */
  private renderPrefabPictures(
    renderer: WebGLRenderer,
    vivify: VivifyScene,
    now: number,
    time: number,
    songBpm: number,
    mainCulling: VivifyCulling | null | undefined,
  ) {
    const { probes } = vivify;
    const probePlan = vivify.planProbes(time);
    const cameras = vivify.prefabCameras;
    const plan = cameras?.plan(time) ?? [];
    let at = time;
    let culling = mainCulling ?? null;
    const prepare = (next: number) => {
      if (next === at && culling === null) return;
      at = next;
      culling = null;
      this.prepareScene(at === time ? now : secondsToSongBpmTime(at, songBpm), false, null, at !== time);
    };
    for (const { probe, time: next } of probePlan) {
      const face = probe.target?.face;
      if (probes === null || face === undefined) continue;
      prepare(next);
      probes.cameras(probe, at).forEach((camera, index) => {
        this.renderPrefabCameras(renderer, vivify, at, [camera], face.target, at !== time, face);
        probes.store(renderer, probe, index, at);
      });
    }
    for (const picture of plan) {
      const { texture } = picture;
      if (picture.cameras.length > 0) prepare(picture.time);
      this.renderPrefabCameras(renderer, vivify, at, picture.cameras, texture.target, at !== time, texture);
      cameras?.drawn(picture);
    }
    if (plan.length > 0) cameras?.trim(plan);
    if (at !== time || culling !== (mainCulling ?? null)) this.prepareScene(now, false, mainCulling);
  }

  /** Draws Camera components as the game does: no sky, bloom fog, reflections or main effect. */
  private renderPrefabCameras(
    renderer: WebGLRenderer,
    vivify: VivifyScene,
    time: number,
    cameras: VivifyPrefabCamera[],
    { width, height }: Pick<WebGLRenderTarget, 'width' | 'height'>,
    past: boolean,
    texture?: VivifyRenderTexture,
    area?: Parameters<MapView['renderViewport']>[1],
  ) {
    const camera = this.prefabCamera;
    const reflection = this.mirror.reflectionTexture.value;
    this.mirror.reflectionTexture.value = this.noReflection;
    if (this.screenDisplacementEffects) this.mapObjects.setScreenDisplacementEffects(false);
    try {
      this.pipeline.withoutPrePass(() => {
        this.postBloom.renderCameras(
          renderer,
          cameras,
          {
            target: texture?.target,
            area,
            depthOnly: texture?.depthOnly,
            signedNormalized: texture?.signedNormalized,
            width,
            height,
          },
          (entry, viewWidth, viewHeight) => {
            const mask = entry.camera.culling_mask;
            const hidden = this.hideFromPrefabCamera(mask, past);
            try {
              vivify.placePrefabCamera(camera, entry, time, viewWidth / viewHeight, this.camera.fov);
              const view = { mask, texture, height, probe: entry.probe, vertexLit: entry.camera.rendering_path === 0 };
              vivify.attach(this.scene, renderer, camera, time, viewWidth, viewHeight, false, null, view);
              vivify.grabs?.beginPass();
              renderer.render(this.scene, camera);
            } finally {
              vivify.detach();
              for (const object of hidden) object.visible = true;
            }
          },
        );
      });
    } finally {
      if (this.screenDisplacementEffects) this.mapObjects.setScreenDisplacementEffects(true);
      this.mirror.reflectionTexture.value = reflection;
    }
  }

  private hideFromPrefabCamera(mask: number, past: boolean) {
    const sees = (layer: number) => ((mask >>> layer) & 1) === 1;
    const { hud, notes, debris, sabers, cutParticles } = UNITY_LAYERS;
    const hidden: Object3D[] = [this.skybox, this.mirror.mesh];
    for (const { mesh, layer } of this.environmentMeshes) if (!sees(layer)) hidden.push(mesh);
    if (!sees(hud) || past) hidden.push(this.replayView.hudRoot);
    if (!sees(sabers) || past)
      hidden.push(this.replayView.root, ...this.renderOnlyViews.map((replayView) => replayView.root));
    if (!sees(notes)) hidden.push(this.mapRoot);
    if (!sees(debris)) hidden.push(this.noteDebris.root);
    if (!sees(cutParticles)) hidden.push(this.cutEffects.root);
    const shown = hidden.filter(({ visible }) => visible);
    for (const object of shown) object.visible = false;
    return shown;
  }

  render(renderer: WebGLRenderer) {
    this.renderFrame(renderer);
    this.warmUpScene(renderer);
  }

  renderViewport(
    renderer: WebGLRenderer,
    output: { x: number; y: number; width: number; height: number; renderWidth?: number; renderHeight?: number },
  ) {
    this.renderFrame(renderer, output);
    this.warmUpScene(renderer);
  }

  private warmUpScene(renderer: WebGLRenderer) {
    if (this.data === null || this.warmUp.done) return;
    const mirrored =
      this.mirror.resolution > 0 && hasVisibleMirrorConsumer(this.environmentMirrorConsumers, this.camera);
    this.warmUp.run(renderer, this.scene, this.camera, this.environment, mirrored);
  }

  private renderFrame(
    renderer: WebGLRenderer,
    output?: { x: number; y: number; width: number; height: number; renderWidth?: number; renderHeight?: number },
    captureTime?: number,
  ) {
    const data = this.data;
    const vivify = this.vivify;
    const now =
      captureTime !== undefined && data !== null
        ? secondsToSongBpmTime(captureTime, data.songBpm)
        : this.environment === null && data === null
          ? 0
          : this.beatSource();
    const songTime = data === null ? 0 : (captureTime ?? songBpmTimeToSeconds(now, data.songBpm));
    if (captureTime === undefined && (this.cinema !== null || this.cinemaEnvironment)) this.updateCinema(songTime);
    let width = 0;
    let height = 0;
    if (vivify !== null && data !== null) {
      const { x, y } = renderer.getDrawingBufferSize(this.drawingBufferSize);
      width = Math.max(1, Math.floor(output?.renderWidth ?? x));
      height = Math.max(1, Math.floor(output?.renderHeight ?? y));
      if (captureTime === undefined) {
        const times = vivify.screenEffects?.captureTimes(songTime, width, height, renderer.capabilities.maxTextureSize);
        for (const time of times ?? []) this.renderFrame(renderer, output, time);
      }
    }
    const mainOrthographic =
      captureTime === undefined &&
      output === undefined &&
      this.replayView.hasReplay &&
      !isForcedLightshowMode(this.lightshowMode)
        ? this.mainOrthographic
        : null;
    const cameras = vivify?.cameras;
    const settings = cameras?.mainSettings(songTime);
    const mainCulling = mainOrthographic === null ? settings?.culling : undefined;
    this.prepareScene(now, mainOrthographic !== null, mainCulling);
    this.cinema?.bend();
    if (vivify !== null && data !== null && mainOrthographic === null)
      this.renderPrefabPictures(renderer, vivify, now, songTime, data.songBpm, mainCulling);
    const gameFrame = this.pipeline.gameFrame;
    if (mainOrthographic !== null) {
      if (gameFrame !== null) {
        const { x, y } = renderer.getDrawingBufferSize(this.drawingBufferSize);
        gameFrame.beginView(x, y);
      }
      this.renderOrthographic(now, false, (scene) => {
        mainOrthographic.renderFullscreen(renderer, scene);
      });
      return;
    }
    if (hasVisibleMirrorConsumer(this.environmentMirrorConsumers, this.camera)) {
      // Vivify cameras can read the reflection from other views
      if (vivify !== null || isMirrorConsumerInView(this.environmentMirrorConsumers, this.camera)) {
        this.mirror.render(renderer, this.scene, this.camera, (mirrorRenderer, mirrorCamera) => {
          this.pipeline.renderReflection(mirrorRenderer, mirrorCamera, this.environmentLights.lightSegments);
          gameFrame?.beginView(this.mirror.resolution, this.mirror.resolution);
        });
      } else if (this.mirror.resolution > 0) {
        // the fog of the game look reads the size of the view set last, as after a mirror pass
        gameFrame?.beginView(this.mirror.resolution, this.mirror.resolution);
      }
    }
    const extra = cameras?.update(songTime, width, height);
    if (settings?.bloomPrePass !== false || extra?.some((frame) => frame.settings.bloomPrePass !== false) === true) {
      this.pipeline.render(renderer, this.camera, this.environmentLights.lightSegments);
    }
    let culling = mainCulling;
    for (const frame of extra ?? []) {
      if (culling !== frame.settings.culling) {
        culling = frame.settings.culling;
        this.update(now, false, culling);
        this.scene.updateMatrixWorld();
      }
      this.renderCameraFrame(
        renderer,
        vivify,
        songTime,
        width,
        height,
        captureTime !== undefined,
        frame.settings,
        undefined,
        frame,
      );
      cameras?.publish(frame);
    }
    if (culling !== mainCulling) {
      this.update(now, false, mainCulling);
      this.scene.updateMatrixWorld();
    }
    this.renderCameraFrame(renderer, vivify, songTime, width, height, captureTime !== undefined, settings, output);
    if (captureTime !== undefined) return;
    this.disposeReplacedEnvironment();
    const headset = vivify?.prefabCameras?.headset(songTime) ?? [];
    if (vivify !== null && headset.length > 0) {
      if (mainCulling != null) this.prepareScene(now, false);
      this.renderPrefabCameras(renderer, vivify, songTime, headset, { width, height }, false, undefined, output);
    }
    if (this.orthoCameraEnabled && this.replayView.hasReplay && !isForcedLightshowMode(this.lightshowMode)) {
      const element = this.orthoOverlayElement();
      if (element !== null) {
        // From the side, players are told apart by their headsets, so the inset always draws them
        const sideView = (this.replayCameraSettings?.orthoCameraView ?? 'back') !== 'back';
        this.renderOrthographic(now, sideView, (scene) => {
          this.replayOrthographicOverlay.render(renderer, scene, element);
        });
      }
    }
  }

  private renderCameraFrame(
    renderer: WebGLRenderer,
    vivify: VivifyScene | null,
    time: number,
    width: number,
    height: number,
    capture: boolean,
    settings?: VivifyCameraProperties,
    output?: Parameters<MapView['renderViewport']>[1],
    extra?: VivifyCameraFrame,
  ) {
    const hideSky = settings?.clearFlags === 'SolidColor';
    const hud = this.replayView.hudRoot;
    const hidden =
      settings?.culling?.whitelist !== true && !hideSky && extra === undefined
        ? []
        : this.scene.children.filter(
            (child) =>
              child.visible &&
              ((settings?.culling?.whitelist === true && child !== this.mapRoot && !(child instanceof Light)) ||
                (hideSky && child === this.skybox) ||
                (extra !== undefined && child === hud)),
          );
    for (const child of hidden) child.visible = false;
    try {
      vivify?.attach(this.scene, renderer, this.camera, time, width, height, capture, settings?.culling);
      const render = () =>
        this.postBloom.render(
          renderer,
          this.scene,
          this.camera,
          unionRegions(
            this.mapRoot.visible ? this.mapObjects.wallDisplacementRegion(this.camera) : null,
            this.effectsRoot.visible ? this.cutEffects.displacementRegion(this.camera) : null,
          ),
          output,
          extra === undefined ? vivify?.screenEffects : null,
          hud,
          capture && extra === undefined,
          settings === undefined && vivify?.grabs === undefined
            ? undefined
            : { settings, target: extra?.color, depth: extra?.depth, grabs: vivify?.grabs },
        );
      if (settings?.bloomPrePass === false) this.pipeline.withoutPrePass(render);
      else render();
    } finally {
      vivify?.detach();
      for (const child of hidden) child.visible = true;
    }
  }

  // Shows the scene the way the orthographic camera draws it (no environment, sky, mirror, HUD or fog) during `draw`;
  // `forceHeadsets` draws every player's headset whatever the Show headset settings
  private renderOrthographic(beat: number, forceHeadsets: boolean, draw: (scene: Scene) => void) {
    const environmentRoot = this.environment?.root;
    const environmentVisible = environmentRoot?.visible ?? false;
    const skyboxVisible = this.skybox.visible;
    const mirrorVisible = this.mirror.mesh.visible;
    const hudVisible = this.replayView.hudRoot.visible;
    const effectsVisible = this.effectsRoot.visible;
    const cinemaRoot = this.cinema?.root;
    const cinemaVisible = cinemaRoot?.visible ?? false;
    const fog = this.pipeline.fogUniforms;
    const fogAttenuation = fog._CustomFogAttenuation.value;
    const fogHeight = fog._CustomFogHeightFogHeight.value;
    const fogStartY = fog._CustomFogHeightFogStartY.value;

    try {
      if (environmentRoot !== undefined) environmentRoot.visible = false;
      this.skybox.visible = false;
      this.mirror.mesh.visible = false;
      this.replayView.hudRoot.visible = false;
      this.effectsRoot.visible = false;
      if (cinemaRoot !== undefined) cinemaRoot.visible = false;
      this.replayView.setOrthographicOverlayRendering(true, forceHeadsets);
      for (const view of this.renderOnlyViews) view.setOrthographicOverlayRendering(true, forceHeadsets);
      fog._CustomFogAttenuation.value = 0;
      fog._CustomFogHeightFogHeight.value = 1;
      fog._CustomFogHeightFogStartY.value = -1_000_000;
      if (this.screenDisplacementEffects) this.mapObjects.setScreenDisplacementEffects(false);
      const halfJumpDistance = this.data?.movementStateAt?.(beat).halfJumpDistance;
      this.replayOrthographicOverlay.setHalfJumpDistance(halfJumpDistance);
      this.mainOrthographic?.setHalfJumpDistance(halfJumpDistance);
      draw(this.scene);
    } finally {
      if (this.screenDisplacementEffects) this.mapObjects.setScreenDisplacementEffects(true);
      fog._CustomFogAttenuation.value = fogAttenuation;
      fog._CustomFogHeightFogHeight.value = fogHeight;
      fog._CustomFogHeightFogStartY.value = fogStartY;
      this.replayView.setOrthographicOverlayRendering(false);
      for (const view of this.renderOnlyViews) view.setOrthographicOverlayRendering(false);
      this.effectsRoot.visible = effectsVisible;
      if (cinemaRoot !== undefined) cinemaRoot.visible = cinemaVisible;
      this.replayView.hudRoot.visible = hudVisible;
      this.mirror.mesh.visible = mirrorVisible;
      this.skybox.visible = skyboxVisible;
      if (environmentRoot !== undefined) environmentRoot.visible = environmentVisible;
    }
  }

  setStaticReplayCameraFocus(zoom: number, focus: ReplayVector3 | null) {
    this.replayView.setStaticCameraFocus(zoom, focus === null ? null : new Vector3(focus.x, focus.y, -focus.z));
  }

  get textSyncing() {
    return hudTextSyncing();
  }

  projectReplayPoint({ x, y, z }: ReplayVector3) {
    const point = this.projectedPoint.set(x, y, -z).project(this.camera);
    if (Math.abs(point.z) > 1) return null;
    return { x: (point.x + 1) / 2, y: (1 - point.y) / 2 };
  }

  contextRestored() {
    this.pipeline.invalidate();
    this.warmUp.restart();
    this.vivify?.contextRestored();
  }

  setSize(width: number, height: number) {
    this.replayView.setCameraAspect(width / Math.max(height, 1));
  }

  dispose() {
    this.environmentRequest?.controller.abort();
    this.environmentRequest = null;
    if (this.environment !== null) {
      this.scene.remove(this.environment.root);
      this.videoScreen?.dispose();
      this.environment.dispose();
    }
    this.disposeReplacedEnvironment();
    // A Vivify or Cinema module that is still loading compares it
    this.data = null;
    this.vivify?.dispose();
    this.vivify = null;
    this.stopCinema();
    this.mapObjects.dispose();
    this.clearReplayPlayers();
    this.replayView.dispose();
    this.cutEffects.dispose();
    this.noteDebris.dispose();
    this.replayOrthographicOverlay.dispose();
    this.mainOrthographic?.dispose();
    this.noReflection.dispose();
    this.skybox.material.dispose();
    this.mirror.mesh.material.dispose();
    this.skybox.geometry.dispose();
    this.mirror.dispose();
    this.pipeline.dispose();
    this.postBloom.dispose();
    this.warmUp.dispose();
  }
}
