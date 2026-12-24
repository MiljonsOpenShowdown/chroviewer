import {
  Group,
  Object3D,
  PerspectiveCamera,
  Quaternion,
  ShaderMaterial,
  Vector3,
  type BufferGeometry,
  type IUniform,
} from 'three';

import { eulerFromQuaternion } from '../../core/animation/point-definition';
import { DEFAULT_COLORS, type ColorScheme, type Rgb } from '../../core/colors';
import { isForcedLightshowMode, type LightshowMode } from '../../core/lighting/basic-light';
import type { NoodleTransform } from '../../core/noodle-runtime';
import type { HitScoreVisualizerConfig } from '../../core/replay/hit-score-visualizer';
import { sampleReplayFrames } from '../../core/replay/sampling';
import type { Replay, ReplayTransform } from '../../core/replay/types';
import {
  DEFAULT_REPLAY_CAMERA_SETTINGS,
  DEFAULT_REPLAY_SABER_SETTINGS,
  type ReplayCameraSettings,
  type ReplaySaberModelId,
  type ReplaySaberSettings,
} from '../../core/viewer-settings';
import type { FogUniforms } from '../bloomfog/pipeline';
import { GameSaber } from '../game-objects/game-saber';
import { GAME_RENDER_ORDER } from '../game-objects/object-materials';
import { acquireObjectPack, type ObjectPack } from '../game-objects/object-pack';
import { saberAttractionPoint } from '../game-objects/saber-attraction';
import type { RendererLook } from '../look';
import { NoodlePlayerTransform } from '../map/noodle-player-transform';
import {
  createSaberCoreMaterial,
  createSaberGlowMaterial,
  createSaberTrailMaterial,
} from '../materials/map-object-materials';
import { shaderUniformValue } from '../materials/shared';
import { SCREEN_DISPLACEMENT_LAYER } from '../mirror/planar-mirror';
import type { DrawVivifyGameplay } from '../vivify/vivify-objects';
import {
  applyCustomSaberBrightness,
  createCustomSaberInstance,
  customSaberTrailPoints,
  isCustomSaberModel,
  loadCustomSaberTrailTexture,
  type CustomSaberBrightnessBinding,
  type CustomSaberColorBinding,
  type CustomSaberInstance,
} from './custom-saber';
import { ReplayGameplayHud } from './hud/gameplay-hud';
import type { HudLayout } from './hud/hud-layouts';
import { PlayerNameLabel } from './player-name-label';
import { ReplayCameraController, type ReplayCameraMode } from './replay-camera';
import {
  createReplaySurfaceMaterial,
  ReplayHeadset,
  SABER_GRIP_SURFACE,
  SABER_METAL_SURFACE,
  type ReplayDirectionalLights,
} from './replay-headset';
import {
  clearReplaySaberTrail,
  createReplaySaber,
  createReplaySaberTrail,
  setReplaySaberSettings,
  setReplaySaberTrailMaterial,
  setReplaySaberTrailSettings,
  updateReplaySaberTrail,
  type ReplaySaberModel,
  type ReplaySaberTrail,
} from './saber';
import { setSaberMaterialOpacity } from './saber-opacity';

function saberCoreColor([red, green, blue]: Rgb): Rgb {
  return [0.55 + red * 0.45, 0.55 + green * 0.45, 0.55 + blue * 0.45];
}

function setCustomSaberMaterialColor(material: ShaderMaterial, color: Rgb) {
  const customColor = shaderUniformValue(material, '_Color');
  customColor?.setRGB(...color).convertSRGBToLinear();
  const customCoreColor = shaderUniformValue(material, '_CoreColor');
  customCoreColor?.setRGB(...saberCoreColor(color)).convertSRGBToLinear();
  const emissionColor = shaderUniformValue(material, '_EmissionTexColor');
  emissionColor?.setRGB(...color).convertSRGBToLinear();
}

// Height of a player's name label above the headset, in metres
const nameLabelHeight = 0.3;

// The player without a replay
const RESTING_HAND: ReplayTransform = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
const RESTING_HEAD: ReplayTransform = { ...RESTING_HAND, position: { x: 0, y: 1.7, z: 0 } };

/** The Noodle player tracks at one time. */
type PlayerTracks = Record<'root' | 'head' | 'leftHand' | 'rightHand', NoodleTransform>;

function resetTransform(object: Object3D) {
  object.position.set(0, 0, 0);
  object.quaternion.identity();
  object.scale.set(1, 1, 1);
}

export class ReplayView {
  readonly root = new Group();
  readonly hudRoot: Group;

  private readonly replayPlayerRoot = new Object3D();
  private readonly replayHeadTrack = new Object3D();
  private readonly replayLeftHandTrack = new Object3D();
  private readonly replayRightHandTrack = new Object3D();
  private readonly posePlayerRoot = new Object3D();
  private readonly poseHeadTrack = new Object3D();
  private readonly poseHead = new Object3D();
  private readonly replayLeftHand = new Object3D();
  private readonly replayRightHand = new Object3D();
  private readonly pastHand = new Object3D();
  private readonly replayLeftOffset = new Object3D();
  private readonly replayRightOffset = new Object3D();
  private readonly replayLeftTip = new Object3D();
  private readonly replayRightTip = new Object3D();
  private readonly replayLeftTrailBase = new Object3D();
  private readonly replayRightTrailBase = new Object3D();
  // Both are null in a render-only view (see the constructor)
  private readonly gameplayHud: ReplayGameplayHud | null;
  private readonly replayHeadset: ReplayHeadset;
  private readonly cameraController: ReplayCameraController | null;
  private nameLabel: PlayerNameLabel | null = null;
  private readonly replayPosition = new Vector3();
  private readonly replayQuaternion = new Quaternion();
  private readonly position = new Vector3();
  private readonly worldHeadPosition = new Vector3();
  private readonly noodlePlayerTransform = new NoodlePlayerTransform();
  private readonly replayGeometries: BufferGeometry[] = [];
  private readonly replayMaterials: ShaderMaterial[] = [];
  private readonly replaySabers: ReplaySaberModel[] = [];
  private readonly customSaberRoots = [new Group(), new Group()];
  private readonly customSaberMaterials: ShaderMaterial[] = [];
  private readonly customSaberColorBindings: CustomSaberColorBinding[][] = [[], []];
  private readonly customSaberBrightnessBindings: CustomSaberBrightnessBinding[] = [];
  private readonly replayTrails: ReplaySaberTrail[] = [];
  private readonly defaultReplayTrailMaterials: ShaderMaterial[] = [];
  private readonly replaySaberColorMaterials: { blade: ShaderMaterial; core: ShaderMaterial }[] = [];
  // Blade, core and hilt of the built-in sabers, faded by setSaberOpacity
  private readonly saberBodyMaterials: ShaderMaterial[] = [];
  private saberOpacity = 1;
  private readonly vivifySaberHidden = [false, false];
  private readonly vivifyTrailHidden = [false, false];
  private builtInSabersVisible = true;
  private saberColors: [Rgb, Rgb] = [[...DEFAULT_COLORS.leftNote], [...DEFAULT_COLORS.rightNote]];
  private customSaberLoadGeneration = 0;
  private loadedCustomSaberModel: ReplaySaberModelId = 'default';
  private disposed = false;
  private replayTrailTime = Number.NEGATIVE_INFINITY;
  private localSpaceSaberTrail = false;
  private showHeadset = DEFAULT_REPLAY_CAMERA_SETTINGS.showHeadset;
  private playerHeadsetVisible = true;
  private playerLabelVisible = true;
  private orthographicOverlayRendering = false;
  private forceHeadset = false;
  private saberSettings = DEFAULT_REPLAY_SABER_SETTINGS;
  private replay: Replay | null = null;
  private hasSampledReplayPose = false;
  private sampledTime = Number.NaN;
  private lightshowMode: LightshowMode = 'full';
  private gameUIEnabled = true;
  // Game look only: empty until the game's objects are there, the classic sabers are drawn so long
  private gameSabers: GameSaber[] = [];
  private readonly gameClock = { value: 0 };
  private readonly releasePack: (() => void) | null = null;

  /**
   * `camera` null makes a render-only view, for the other players of a multi-player scene: it draws sabers, trails,
   * headset and name label, but owns no camera controller and no gameplay HUD (its `hudRoot` stays empty).
   */
  constructor(
    camera: PerspectiveCamera | null,
    private readonly fog: FogUniforms,
    private readonly directionalLights: ReplayDirectionalLights,
    private readonly refreshMirrorMaterials: () => void,
    private readonly look: RendererLook = 'classic',
  ) {
    this.gameplayHud = camera === null ? null : new ReplayGameplayHud();
    this.hudRoot = this.gameplayHud?.root ?? new Group();
    this.cameraController = camera === null ? null : new ReplayCameraController(camera);
    this.replayHeadset = new ReplayHeadset(fog, directionalLights, refreshMirrorMaterials, look);
    const metalMaterial = createReplaySurfaceMaterial(fog, directionalLights, SABER_METAL_SURFACE);
    const gripMaterial = createReplaySurfaceMaterial(fog, directionalLights, SABER_GRIP_SURFACE);
    const sabers = [
      {
        color: DEFAULT_COLORS.leftNote,
        offset: this.replayLeftOffset,
        tip: this.replayLeftTip,
        trailBase: this.replayLeftTrailBase,
      },
      {
        color: DEFAULT_COLORS.rightNote,
        offset: this.replayRightOffset,
        tip: this.replayRightTip,
        trailBase: this.replayRightTrailBase,
      },
    ];
    for (const [index, { color, offset, tip, trailBase }] of sabers.entries()) {
      const bladeMaterial = createSaberGlowMaterial(fog, color, saberCoreColor(color));
      const coreMaterial = createSaberCoreMaterial(fog, saberCoreColor(color));
      const saber = createReplaySaber({
        blade: bladeMaterial,
        core: coreMaterial,
        metal: metalMaterial,
        grip: gripMaterial,
      });
      trailBase.position.copy(saber.trailBase.position);
      tip.position.copy(saber.tip.position);
      saber.root.remove(saber.trailBase, saber.tip);
      saber.trailBase = trailBase;
      saber.tip = tip;
      setReplaySaberSettings(saber, this.saberSettings);
      offset.add(saber.root, this.customSaberRoots[index] ?? new Group(), trailBase, tip);
      this.replaySabers.push(saber);
      this.replayGeometries.push(...saber.geometries);
      this.replayMaterials.push(bladeMaterial, coreMaterial);
      this.replaySaberColorMaterials.push({ blade: bladeMaterial, core: coreMaterial });
      this.saberBodyMaterials.push(bladeMaterial, coreMaterial);
      const trailMaterial = createSaberTrailMaterial(color);
      this.defaultReplayTrailMaterials.push(trailMaterial);
      const trail = createReplaySaberTrail(trailMaterial);
      this.root.add(trail.mesh);
      this.replayGeometries.push(trail.mesh.geometry);
      this.replayMaterials.push(trailMaterial);
      this.replayTrails.push(trail);
    }
    this.replayMaterials.push(metalMaterial, gripMaterial);
    this.saberBodyMaterials.push(metalMaterial, gripMaterial);
    this.replayLeftHand.add(this.replayLeftOffset);
    this.replayRightHand.add(this.replayRightOffset);
    this.replayHeadTrack.add(this.replayHeadset.root);
    this.replayLeftHandTrack.add(this.replayLeftHand);
    this.replayRightHandTrack.add(this.replayRightHand);
    this.replayPlayerRoot.add(this.replayHeadTrack, this.replayLeftHandTrack, this.replayRightHandTrack);
    this.root.add(this.replayPlayerRoot);
    this.poseHeadTrack.add(this.poseHead);
    this.posePlayerRoot.add(this.poseHeadTrack);
    this.root.visible = false;
    void this.replayHeadset.load();
    this.applySaberModel();
    if (look === 'game') this.releasePack = acquireObjectPack((pack) => this.createGameSabers(pack));
  }

  private createGameSabers(pack: ObjectPack) {
    this.gameSabers = [
      new GameSaber(pack, this.fog, this.gameClock, 'leftHand', this.replayLeftOffset, this.replayLeftHandTrack),
      new GameSaber(pack, this.fog, this.gameClock, 'rightHand', this.replayRightOffset, this.replayRightHandTrack),
    ];
    for (const [index, saber] of this.gameSabers.entries()) {
      saber.setColor(this.saberColors[index] ?? DEFAULT_COLORS.leftNote);
      this.saberBodyMaterials.push(...saber.materials);
    }
    this.setSaberOpacity(this.saberOpacity);
    this.applySaberModel();
  }

  get headPosition() {
    this.replayHeadset.root.updateWorldMatrix(true, false);
    return this.replayHeadset.root.getWorldPosition(this.worldHeadPosition);
  }

  headPositionForPose(
    transform: ReplayTransform,
    target: Vector3,
    noodle?: { root: NoodleTransform; head: NoodleTransform },
    leftHanded = false,
  ) {
    this.applyTransform(this.poseHead, transform);
    this.placePose(noodle?.root, noodle?.head, leftHanded);
    return this.poseHead.getWorldPosition(target);
  }

  /** Puts `poseHead`, which holds any tracked pose, under the player tracks. */
  private placePose(root: NoodleTransform | undefined, track: NoodleTransform | undefined, leftHanded: boolean) {
    resetTransform(this.posePlayerRoot);
    resetTransform(this.poseHeadTrack);
    if (root !== undefined) this.noodlePlayerTransform.apply(this.posePlayerRoot, root, leftHanded);
    this.posePlayerRoot.updateWorldMatrix(true, false);
    if (track !== undefined) this.noodlePlayerTransform.apply(this.poseHeadTrack, track, leftHanded);
    this.poseHead.updateWorldMatrix(true, false);
  }

  get trackedHeadZ() {
    return this.replayHeadset.root.position.z;
  }

  get hasReplay() {
    return this.replay !== null;
  }

  /** A render-only view has no camera, so it reports 'static'. */
  get cameraMode() {
    return this.cameraController?.cameraMode ?? 'static';
  }

  get hasPoses() {
    return this.replay !== null && this.replay.poses.length > 0;
  }

  get songSpeed() {
    return this.replay?.metadata.songSpeed || 1;
  }

  /** World position of the point on the saber that pulls the arcs at `time` (song seconds), false without poses. */
  saberAttractionPoint(hand: number, time: number, target: Vector3) {
    const name = hand === 0 ? 'leftHand' : 'rightHand';
    if (!saberAttractionPoint(target, this.poseFrames, name, time, this.songSpeed)) return false;
    (hand === 0 ? this.replayLeftHandTrack : this.replayRightHandTrack).localToWorld(target);
    return true;
  }

  get poseFrames() {
    return this.replay?.poses ?? [];
  }

  setLightshowMode(mode: LightshowMode) {
    this.lightshowMode = mode;
    const forced = isForcedLightshowMode(mode);
    this.updateRootVisibility();
    this.gameplayHud?.setEnabled(this.gameUIEnabled && !forced);
    if (forced) this.clearTrails();
    this.cameraController?.setForced(forced, this.hasReplay);
    this.updateHeadsetVisibility();
  }

  setReplay(replay: Replay | null, hitScoreVisualizer?: HitScoreVisualizerConfig | null) {
    this.replay = replay;
    this.hasSampledReplayPose = false;
    this.gameplayHud?.setReplay(replay, hitScoreVisualizer);
    this.gameplayHud?.setEnabled(this.gameUIEnabled && !isForcedLightshowMode(this.lightshowMode));
    this.clearTrails();
    this.cameraController?.reset();
    this.updateRootVisibility();
    this.applySaberOffsets();
    this.cameraController?.setReplayPresence(this.hasReplay);
    this.updateHeadsetVisibility();
  }

  setHitScoreVisualizer(hitScoreVisualizer: HitScoreVisualizerConfig | null) {
    this.gameplayHud?.setHitScoreVisualizer(hitScoreVisualizer);
  }

  setHitScoresOnly(hitScoresOnly: boolean) {
    this.gameplayHud?.setHitScoresOnly(hitScoresOnly);
  }

  setGameUIEnabled(enabled: boolean) {
    this.gameUIEnabled = enabled;
    this.gameplayHud?.setEnabled(enabled && !isForcedLightshowMode(this.lightshowMode));
  }

  setHudLayout(layout: HudLayout) {
    this.gameplayHud?.setLayout(layout);
  }

  setMapHasNotes(hasMapNotes: boolean) {
    this.cameraController?.setMapHasNotes(hasMapNotes);
  }

  setPreviewCameraDistanceOverride(distance: number | null) {
    this.cameraController?.setPreviewCameraDistanceOverride(distance);
  }

  setStaticCameraFocus(zoom: number, focus: Vector3 | null) {
    this.cameraController?.setStaticFocus(zoom, focus);
  }

  setCameraMode(mode: ReplayCameraMode) {
    this.cameraController?.setMode(mode);
    this.updateHeadsetVisibility();
  }

  setCameraLaneYaw(yaw: number) {
    this.cameraController?.setLaneYaw(yaw);
  }

  setHudLaneYaw(yaw: number) {
    this.gameplayHud?.setLaneYaw(yaw);
  }

  setHeadTurns(headTurns: boolean) {
    this.cameraController?.setHeadTurns(headTurns);
  }

  refreshTimeline() {
    this.gameplayHud?.refreshTimeline();
    this.updateRootVisibility();
  }

  setSongDuration(duration: number | null) {
    this.gameplayHud?.setSongDuration(duration);
  }

  setCameraSettings(settings: ReplayCameraSettings) {
    this.showHeadset = settings.showHeadset;
    this.cameraController?.setSettings(settings, isForcedLightshowMode(this.lightshowMode), this.hasReplay);
    this.updateHeadsetVisibility();
  }

  private updateRootVisibility() {
    this.root.visible = !isForcedLightshowMode(this.lightshowMode) && this.hasPoses;
  }

  private updateHeadsetVisibility() {
    // Neither shows in the player's own first-person view; the label goes with the headset setting
    const visible =
      this.showHeadset && (this.orthographicOverlayRendering || this.cameraController?.cameraMode !== 'first-person');
    this.replayHeadset.root.visible = this.forceHeadset || (visible && this.playerHeadsetVisible);
    if (this.nameLabel !== null) this.nameLabel.sprite.visible = visible && this.playerLabelVisible;
  }

  /** Hides this player's headset or name label on top of the global Show headset setting (Battle Royale). */
  setPlayerVisibility(headset: boolean, label: boolean) {
    this.playerHeadsetVisible = headset;
    this.playerLabelVisible = label;
    this.updateHeadsetVisibility();
  }

  /** Colours the headset to tell players apart, or restores it with null. */
  setHeadsetTint(tint: Rgb | null) {
    this.replayHeadset.setTint(tint);
  }

  /** Shows `name` above the headset with a `color` swatch, or removes the label with null. */
  setNameLabel(label: { name: string; color: Rgb } | null) {
    if (label === null) {
      if (this.nameLabel === null) return;
      this.replayHeadTrack.remove(this.nameLabel.sprite);
      this.nameLabel.dispose();
      this.nameLabel = null;
      return;
    }
    if (this.nameLabel === null) {
      this.nameLabel = new PlayerNameLabel();
      this.replayHeadTrack.add(this.nameLabel.sprite);
    }
    this.nameLabel.setText(label.name, label.color);
    this.updateHeadsetVisibility();
  }

  /** `forceHeadset` draws the headset whatever the Show headset settings (ortho inset from the side). */
  setOrthographicOverlayRendering(rendering: boolean, forceHeadset = false) {
    this.orthographicOverlayRendering = rendering;
    this.forceHeadset = rendering && forceHeadset;
    this.updateHeadsetVisibility();
  }

  /** Fades this player's sabers, built-in or custom, to `opacity` (0-1); trails fade through replayTrailOpacity. */
  setSaberOpacity(opacity: number) {
    this.saberOpacity = opacity;
    for (const material of [...this.saberBodyMaterials, ...this.customSaberMaterials]) {
      setSaberMaterialOpacity(material, opacity);
    }
  }

  setSaberSettings(settings: ReplaySaberSettings) {
    this.clearTrails();
    const previousModel = this.saberSettings.saberModel;
    if (settings.saberModel !== previousModel) {
      this.customSaberLoadGeneration++;
      this.clearCustomSabers();
    }
    this.saberSettings = { ...settings };
    for (const saber of this.replaySabers) setReplaySaberSettings(saber, settings);
    for (const trail of this.replayTrails) setReplaySaberTrailSettings(trail, settings);
    this.applySaberOffsets();
    this.applySaberModel();
    if (isCustomSaberModel(settings.saberModel) && settings.saberModel !== previousModel) {
      void this.loadCustomSaberModel(settings.saberModel);
    }
  }

  setNoodleTrailLocalSpace(enabled: boolean) {
    if (enabled === this.localSpaceSaberTrail) return;
    this.localSpaceSaberTrail = enabled;
    this.clearTrails();
    for (const trail of this.replayTrails) {
      (enabled ? this.replayPlayerRoot : this.root).add(trail.mesh);
    }
  }

  setCameraAspect(aspect: number) {
    this.cameraController?.setAspect(aspect);
  }

  setColors(colors: ColorScheme) {
    this.saberColors = [[...colors.leftNote], [...colors.rightNote]];
    [colors.leftNote, colors.rightNote].forEach((color, index) => {
      const materials = this.replaySaberColorMaterials[index];
      const bladeColor = shaderUniformValue(materials?.blade, '_Color');
      bladeColor?.setRGB(...color).convertSRGBToLinear();
      const shellCoreColor = shaderUniformValue(materials?.blade, '_CoreColor');
      shellCoreColor?.setRGB(...saberCoreColor(color)).convertSRGBToLinear();
      const coreColor = shaderUniformValue(materials?.core, '_Color');
      coreColor?.setRGB(...saberCoreColor(color)).convertSRGBToLinear();
      const trail = this.replayTrails[index];
      const trailColor = shaderUniformValue(trail?.material, '_Color');
      trailColor?.setRGB(...color).convertSRGBToLinear();
      this.gameSabers[index]?.setColor(color);
      for (const binding of this.customSaberColorBindings[index] ?? []) {
        const bindingColor = this.saberColors[binding.colorIndex];
        setCustomSaberMaterialColor(binding.material, bindingColor);
      }
    });
  }

  /** `noodle`: the player tracks at `time`, used for a time other than the one shown. */
  baseProvider(
    name: string,
    time: number,
    noodle?: Partial<PlayerTracks>,
    leftHanded = false,
  ): readonly number[] | undefined {
    const replay = this.replay;
    const pose = replay === null ? null : sampleReplayFrames(replay.poses, time);
    const transformName = /^(baseHead|baseLeftHand|baseRightHand)(Local)?(Position|Rotation|Scale)$/.exec(name);
    if (transformName !== null) {
      const target = transformName[1];
      const local = transformName[2] !== undefined;
      const property = transformName[3];
      if (property === 'Scale' && !local) return undefined;
      const part = target === 'baseHead' ? 'head' : target === 'baseLeftHand' ? 'leftHand' : 'rightHand';
      let object: Object3D =
        part === 'head' ? this.replayHeadset.root : part === 'leftHand' ? this.replayLeftHand : this.replayRightHand;
      // the objects in the scene hold the time shown; another time is built from the frames
      if (!this.hasSampledReplayPose || Math.abs(time - this.sampledTime) > 1e-6) {
        if (property === 'Scale') return [1, 1, 1];
        if (pose === null) this.applyTransform(this.poseHead, part === 'head' ? RESTING_HEAD : RESTING_HAND);
        else this.sampleTransform(this.poseHead, pose.from[part], pose.to[part], pose.amount);
        this.placePose(noodle?.root, noodle?.[part], leftHanded);
        object = this.poseHead;
      }
      if (property === 'Scale') return object.scale.toArray();
      if (property === 'Position') {
        if (local) this.position.copy(object.position);
        else object.getWorldPosition(this.position);
        return [this.position.x, this.position.y, -this.position.z];
      }
      if (local) this.replayQuaternion.copy(object.quaternion);
      else object.getWorldQuaternion(this.replayQuaternion);
      return eulerFromQuaternion([
        -this.replayQuaternion.x,
        -this.replayQuaternion.y,
        this.replayQuaternion.z,
        this.replayQuaternion.w,
      ]);
    }
    if (replay === null) {
      if (name === 'baseMultiplier') return [1];
      if (name === 'baseEnergy') return [0.5];
      return name.startsWith('base') ? [0] : undefined;
    }
    const score = latestAt(replay.scores, time);
    if (name === 'baseCombo') return [latestAt(replay.combos, time)?.combo ?? 0];
    if (name === 'baseMultiplier') return [latestAt(replay.multipliers, time)?.multiplier ?? 1];
    if (name === 'baseEnergy') return [latestAt(replay.energies, time)?.energy ?? 0.5];
    if (name === 'baseMultipliedScore' || name === 'baseModifiedScore') return [score?.score ?? 0];
    if (name === 'baseImmediateMaxPossibleMultipliedScore' || name === 'baseImmediateMaxPossibleModifiedScore') {
      return [score?.immediateMaxPossibleScore ?? 0];
    }
    if (name === 'baseRelativeScore') {
      const maximum = score?.immediateMaxPossibleScore ?? 0;
      return [maximum === 0 ? 0 : (score?.score ?? 0) / maximum];
    }
    return undefined;
  }

  update(time: number, noodle?: PlayerTracks, leftHanded = false, vivify?: DrawVivifyGameplay) {
    if (this.replay === null) return;
    this.gameClock.value = time;
    this.gameplayHud?.update(time);
    if (this.look === 'game') this.orderFlyingScores();
    const sample = sampleReplayFrames(this.replay.poses, time);
    if (sample === null) return;
    resetTransform(this.replayPlayerRoot);
    resetTransform(this.replayHeadTrack);
    resetTransform(this.replayLeftHandTrack);
    resetTransform(this.replayRightHandTrack);
    this.sampleTransform(this.replayHeadset.root, sample.from.head, sample.to.head, sample.amount);
    this.sampleTransform(this.replayLeftHand, sample.from.leftHand, sample.to.leftHand, sample.amount);
    this.sampleTransform(this.replayRightHand, sample.from.rightHand, sample.to.rightHand, sample.amount);
    if (noodle !== undefined) {
      this.noodlePlayerTransform.apply(this.replayPlayerRoot, noodle.root, leftHanded);
      // a world position on the other tracks goes through this matrix
      this.replayPlayerRoot.updateWorldMatrix(true, false);
      this.noodlePlayerTransform.apply(this.replayHeadTrack, noodle.head, leftHanded);
      this.noodlePlayerTransform.apply(this.replayLeftHandTrack, noodle.leftHand, leftHanded);
      this.noodlePlayerTransform.apply(this.replayRightHandTrack, noodle.rightHand, leftHanded);
    }
    if (this.nameLabel !== null) {
      const head = this.replayHeadset.root.position;
      this.nameLabel.sprite.position.set(head.x, head.y + nameLabelHeight, head.z);
    }
    this.hasSampledReplayPose = true;
    this.sampledTime = time;
    this.updateVivifySabers(vivify);
    this.updateTrails(time);
    this.cameraController?.update(this.replayHeadset.root, time);
  }

  // The game draws the scores over the shockwave. Here they would also be in the copy that the wave bends, which showed
  // a second, dim score, so they go after both
  private orderFlyingScores() {
    // The HUD's children are its panels and the flying scores
    for (const score of this.hudRoot.children[1]?.children ?? []) {
      if (score.layers.mask === 1 << SCREEN_DISPLACEMENT_LAYER) continue;
      score.traverse((object) => {
        object.layers.set(SCREEN_DISPLACEMENT_LAYER);
        object.renderOrder = GAME_RENDER_ORDER.flyingScore + (object.renderOrder > 1000 ? 1 : 0);
      });
    }
  }

  private applyTransform(target: Object3D, transform: ReplayTransform) {
    target.position.set(transform.position.x, transform.position.y, -transform.position.z);
    target.quaternion.set(-transform.rotation.x, -transform.rotation.y, transform.rotation.z, transform.rotation.w);
    target.scale.set(1, 1, 1);
  }

  private sampleTransform(target: Object3D, from: ReplayTransform, to: ReplayTransform, amount: number) {
    this.applyTransform(target, from);
    this.replayPosition.set(to.position.x, to.position.y, -to.position.z);
    target.position.lerp(this.replayPosition, amount);
    this.replayQuaternion.set(-to.rotation.x, -to.rotation.y, to.rotation.z, to.rotation.w);
    const sign = target.quaternion.dot(this.replayQuaternion) < 0 ? -1 : 1;
    target.quaternion
      .set(
        target.quaternion.x + (this.replayQuaternion.x * sign - target.quaternion.x) * amount,
        target.quaternion.y + (this.replayQuaternion.y * sign - target.quaternion.y) * amount,
        target.quaternion.z + (this.replayQuaternion.z * sign - target.quaternion.z) * amount,
        target.quaternion.w + (this.replayQuaternion.w * sign - target.quaternion.w) * amount,
      )
      .normalize();
  }

  private clearTrails() {
    this.replayTrailTime = Number.NEGATIVE_INFINITY;
    for (const trail of this.replayTrails) clearReplaySaberTrail(trail);
  }

  private applySaberOffsets() {
    const settings = this.saberSettings;
    const custom = isCustomSaberModel(settings.saberModel);
    for (const offset of [this.replayLeftOffset, this.replayRightOffset]) {
      offset.position.set(
        custom ? 0 : settings.saberXOffset,
        custom ? 0 : settings.saberYOffset,
        custom ? 0 : settings.saberZOffset,
      );
      offset.rotation.set(
        custom ? 0 : (settings.saberXRotation * Math.PI) / 180,
        custom ? 0 : (settings.saberYRotation * Math.PI) / 180,
        custom ? 0 : (settings.saberZRotation * Math.PI) / 180,
      );
    }
  }

  private applySaberModel() {
    const settings = this.saberSettings;
    const custom = isCustomSaberModel(settings.saberModel);
    this.showBuiltInSabers(!custom);
    for (const [index, root] of this.customSaberRoots.entries()) {
      root.visible =
        settings.showSabers &&
        custom &&
        this.loadedCustomSaberModel === settings.saberModel &&
        this.vivifySaberHidden[index] !== true;
      root.scale.set(settings.saberWidth, settings.saberWidth, 1);
    }
    applyCustomSaberBrightness(this.customSaberBrightnessBindings, settings.mosSaberBrightness);

    const customTrail = isCustomSaberModel(settings.saberModel) ? customSaberTrailPoints(settings.saberModel) : null;
    const tipDistance = customTrail?.tip ?? settings.saberBladeLength;
    const nativeCustomTrailLength = customTrail === null ? 0 : customTrail.tip - customTrail.base;
    const trailLength =
      customTrail === null
        ? settings.replayTrailLength
        : nativeCustomTrailLength * (settings.replayTrailLength / DEFAULT_REPLAY_SABER_SETTINGS.replayTrailLength);
    const baseDistance = tipDistance - trailLength;
    const scale = custom ? 1 : settings.saberScale;
    for (const [tip, trailBase] of [
      [this.replayLeftTip, this.replayLeftTrailBase],
      [this.replayRightTip, this.replayRightTrailBase],
    ] as const) {
      tip.position.set(0, 0, -tipDistance * scale);
      trailBase.position.set(0, 0, -baseDistance * scale);
    }
  }

  private showBuiltInSabers(visible: boolean) {
    this.builtInSabersVisible = visible;
    const game = this.gameSabers.length > 0;
    for (const [index, saber] of this.replaySabers.entries())
      saber.root.visible = this.saberSettings.showSabers && visible && !game && this.vivifySaberHidden[index] !== true;
    for (const saber of this.gameSabers) saber.setSettings(this.saberSettings, visible);
    for (const [index, saber] of this.gameSabers.entries()) {
      if (this.vivifySaberHidden[index] === true) saber.setBodyVisible(false);
      if (this.vivifyTrailHidden[index] === true) saber.setTrailVisible(false);
    }
    // A custom saber keeps its own trail
    for (const [index, trail] of this.replayTrails.entries())
      trail.mesh.visible =
        this.saberSettings.showSaberTrails && (!game || !visible) && this.vivifyTrailHidden[index] !== true;
  }

  /** A hand's matrixWorld at an earlier song time, under the player track of now. */
  private saberMatrixAt(index: 0 | 1, time: number) {
    const sample = this.replay && sampleReplayFrames(this.replay.poses, time);
    const parent = (index === 0 ? this.replayLeftHand : this.replayRightHand).parent;
    if (!sample || parent === null) return undefined;
    const part = index === 0 ? 'leftHand' : 'rightHand';
    this.sampleTransform(this.pastHand, sample.from[part], sample.to[part], sample.amount);
    this.pastHand.updateMatrix();
    return this.pastHand.matrix.premultiply(parent.matrixWorld);
  }

  private updateVivifySabers(draw: DrawVivifyGameplay | undefined) {
    for (const index of [0, 1] as const) {
      const hand = index === 0 ? this.replayLeftHand : this.replayRightHand;
      if (draw !== undefined) hand.updateWorldMatrix(true, false);
      const hidden =
        this.root.visible &&
        this.saberSettings.showSabers &&
        draw?.object({
          slot: index === 0 ? 'leftSaber' : 'rightSaber',
          matrix: hand.matrixWorld,
          past: (time) => this.saberMatrixAt(index, time),
          color: this.saberColors[index],
        }) === true;
      if (hidden !== this.vivifySaberHidden[index]) {
        this.vivifySaberHidden[index] = hidden;
        const visible = this.saberSettings.showSabers && this.builtInSabersVisible && !hidden;
        const classic = this.replaySabers[index];
        if (classic !== undefined) classic.root.visible = visible && this.gameSabers.length === 0;
        this.gameSabers[index]?.setBodyVisible(visible);
        const custom = this.customSaberRoots[index];
        if (custom !== undefined) {
          const model = this.saberSettings.saberModel;
          custom.visible =
            this.saberSettings.showSabers &&
            !hidden &&
            isCustomSaberModel(model) &&
            this.loadedCustomSaberModel === model;
        }
      }
      const trailHidden =
        this.root.visible &&
        this.saberSettings.showSaberTrails &&
        draw?.trail({
          hand: index === 0 ? 'leftHand' : 'rightHand',
          poses: this.poseFrames,
          songSpeed: this.songSpeed,
          root: hand.parent?.matrixWorld,
          position: hand.position,
          quaternion: hand.quaternion,
          color: this.saberColors[index],
          opacity: this.saberSettings.replayTrailOpacity,
        }) === true;
      if (trailHidden !== this.vivifyTrailHidden[index]) {
        this.vivifyTrailHidden[index] = trailHidden;
        const visible = this.saberSettings.showSaberTrails && !trailHidden;
        this.gameSabers[index]?.setTrailVisible(visible && this.builtInSabersVisible);
        const classic = this.replayTrails[index];
        if (classic !== undefined)
          classic.mesh.visible = visible && (this.gameSabers.length === 0 || !this.builtInSabersVisible);
      }
    }
  }

  private clearCustomSabers() {
    for (const root of this.customSaberRoots) root.clear();
    for (const material of this.customSaberMaterials) material.dispose();
    this.customSaberMaterials.length = 0;
    this.customSaberColorBindings[0] = [];
    this.customSaberColorBindings[1] = [];
    this.customSaberBrightnessBindings.length = 0;
    for (const [index, trail] of this.replayTrails.entries()) {
      const material = this.defaultReplayTrailMaterials[index];
      if (material !== undefined) setReplaySaberTrailMaterial(trail, material);
    }
    this.loadedCustomSaberModel = 'default';
  }

  private async loadCustomSaberModel(model: Exclude<ReplaySaberModelId, 'default'>) {
    const generation = ++this.customSaberLoadGeneration;
    try {
      const [instances, trailTexture] = await Promise.all([
        Promise.all([
          createCustomSaberInstance(model, 0, this.saberColors, this.fog, this.directionalLights),
          createCustomSaberInstance(model, 1, this.saberColors, this.fog, this.directionalLights),
        ] satisfies Promise<CustomSaberInstance>[]),
        loadCustomSaberTrailTexture(model),
      ]);
      if (this.disposed || generation !== this.customSaberLoadGeneration || this.saberSettings.saberModel !== model) {
        for (const instance of instances) for (const material of instance.materials) material.dispose();
        return;
      }
      this.clearCustomSabers();
      for (const [index, instance] of instances.entries()) {
        this.customSaberRoots[index]?.add(instance.root);
        this.customSaberMaterials.push(...instance.materials);
        for (const material of instance.materials) setSaberMaterialOpacity(material, this.saberOpacity);
        this.customSaberColorBindings[index] = instance.colorBindings;
        this.customSaberBrightnessBindings.push(...instance.brightnessBindings);
        for (const binding of instance.colorBindings) {
          setCustomSaberMaterialColor(binding.material, this.saberColors[binding.colorIndex]);
        }
        const trail = this.replayTrails[index];
        const color = this.saberColors[index] ?? DEFAULT_COLORS.leftNote;
        if (trail === undefined) continue;
        const trailMaterial = createSaberTrailMaterial(color, trailTexture);
        setReplaySaberTrailMaterial(trail, trailMaterial);
        this.customSaberMaterials.push(trailMaterial);
      }
      this.loadedCustomSaberModel = model;
      this.applySaberModel();
      this.refreshMirrorMaterials();
    } catch (error) {
      if (generation !== this.customSaberLoadGeneration) return;
      console.error(`Unable to load custom saber model ${model}`, error);
      this.loadedCustomSaberModel = 'default';
      this.showBuiltInSabers(true);
    }
  }

  private updateTrails(time: number) {
    if (this.gameSabers.length > 0 && !this.replayTrails.some((trail) => trail.mesh.visible)) {
      for (const [index, saber] of this.gameSabers.entries()) {
        const hand = index === 0 ? this.replayLeftHand : this.replayRightHand;
        saber.updateTrail(this.poseFrames, time, this.songSpeed, hand);
      }
      this.root.updateMatrixWorld(true);
      return;
    }
    for (const trail of this.replayTrails) {
      const timeUniform: IUniform<number> | undefined = trail.material.uniforms._Time;
      if (timeUniform !== undefined) timeUniform.value = time;
    }
    if (time < this.replayTrailTime || time - this.replayTrailTime > 0.25) this.clearTrails();
    if (time === this.replayTrailTime) return;
    this.root.updateMatrixWorld(true);
    for (let index = 0; index < 2; index++) {
      const base = index === 0 ? this.replayLeftTrailBase : this.replayRightTrailBase;
      const tip = index === 0 ? this.replayLeftTip : this.replayRightTip;
      const trail = this.replayTrails[index];
      if (trail === undefined) continue;
      base.getWorldPosition(this.position);
      tip.getWorldPosition(this.replayPosition);
      if (this.localSpaceSaberTrail) {
        this.replayPlayerRoot.worldToLocal(this.position);
        this.replayPlayerRoot.worldToLocal(this.replayPosition);
      }
      updateReplaySaberTrail(trail, this.position, this.replayPosition);
    }
    this.replayTrailTime = time;
  }

  dispose() {
    this.disposed = true;
    this.customSaberLoadGeneration++;
    this.clearCustomSabers();
    for (const saber of this.gameSabers) saber.dispose();
    this.releasePack?.();
    this.replayHeadset.dispose();
    this.nameLabel?.dispose();
    this.gameplayHud?.dispose();
    for (const geometry of this.replayGeometries) geometry.dispose();
    for (const material of this.replayMaterials) material.dispose();
  }
}

function latestAt<T extends { time: number }>(events: readonly T[], time: number) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((events[middle]?.time ?? Number.POSITIVE_INFINITY) <= time) low = middle + 1;
    else high = middle;
  }
  return events[low - 1];
}
