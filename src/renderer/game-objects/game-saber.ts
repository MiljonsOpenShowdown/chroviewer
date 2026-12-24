import { Color, Group, Mesh, type Object3D, type ShaderMaterial, Vector3 } from 'three';

import type { Rgb } from '../../core/colors';
import type { ReplayPose } from '../../core/replay/types';
import { DEFAULT_REPLAY_SABER_SETTINGS, type ReplaySaberSettings } from '../../core/viewer-settings';
import type { FogUniforms } from '../bloomfog/pipeline';
import { shaderColorUniform } from '../materials/shared';
import { AFTER_SCREEN_DISPLACEMENT_LAYER } from '../mirror/planar-mirror';
import { createGameSaberMaterial, createGameTrailMaterial, GAME_RENDER_ORDER } from './object-materials';
import type { ObjectPack } from './object-pack';
import { GameSaberTrail, type TrailRequest } from './saber-trail';

const PARTS = ['edges', 'blade', 'handle'] as const;
const HANDLE_TINT = 0.5019608;
const TRAIL_DURATION = 0.4;

/** One hand's saber and trail as in the game. `offset` holds the saber, `handTrack` is the space of the poses. */
export class GameSaber {
  readonly materials: ShaderMaterial[];

  private readonly root = new Group();
  private readonly trail: GameSaberTrail;
  private readonly color = new Color();
  private readonly bottom = new Vector3();
  private readonly top = new Vector3();
  private readonly trailRequest: TrailRequest;

  constructor(
    pack: ObjectPack,
    fog: FogUniforms,
    clock: { value: number },
    hand: 'leftHand' | 'rightHand',
    private readonly offset: Object3D,
    private readonly handTrack: Object3D,
  ) {
    this.materials = PARTS.map((part) => createGameSaberMaterial(fog, pack, part, clock));
    for (const [index, part] of PARTS.entries()) {
      this.root.add(new Mesh(pack.geometry(`saber_${part}`), this.materials[index]));
    }
    this.trail = new GameSaberTrail(createGameTrailMaterial(pack));
    this.trail.mesh.renderOrder = GAME_RENDER_ORDER.glow;
    this.trail.mesh.layers.set(AFTER_SCREEN_DISPLACEMENT_LAYER);
    this.trailRequest = {
      poses: [],
      hand,
      time: 0,
      songSpeed: 1,
      position: this.bottom,
      quaternion: offset.quaternion,
      bottom: this.bottom,
      top: this.top,
      duration: TRAIL_DURATION,
      color: this.color,
      opacity: 1,
    };
    offset.add(this.root);
    handTrack.add(this.trail.mesh);
  }

  setColor(color: Rgb) {
    this.color.setRGB(...color).convertSRGBToLinear();
    for (const material of this.materials) {
      shaderColorUniform(material, '_Color')?.copy(this.color);
      shaderColorUniform(material, '_HandleColor')
        ?.setRGB(color[0] * HANDLE_TINT, color[1] * HANDLE_TINT, color[2] * HANDLE_TINT)
        .convertSRGBToLinear();
    }
  }

  /** The settings keep their meaning relative to their defaults, which give the game's own saber and trail. */
  setSettings(settings: ReplaySaberSettings, visible: boolean) {
    const defaults = DEFAULT_REPLAY_SABER_SETTINGS;
    this.root.visible = visible && settings.showSabers;
    this.trail.mesh.visible = visible && settings.showSaberTrails;
    const width =
      settings.saberScale * settings.saberWidth * (settings.saberBladeThickness / defaults.saberBladeThickness);
    this.root.scale.set(width, width, settings.saberScale * (settings.saberBladeLength / defaults.saberBladeLength));

    const length = settings.saberBladeLength * settings.saberScale;
    const cover = Math.min(settings.replayTrailLength / defaults.replayTrailLength, 1);
    this.top.set(0, 0, -length).applyQuaternion(this.offset.quaternion).add(this.offset.position);
    this.bottom
      .set(0, 0, -length * (1 - cover))
      .applyQuaternion(this.offset.quaternion)
      .add(this.offset.position);
    this.trailRequest.duration = TRAIL_DURATION * (settings.replayTrailSamples / defaults.replayTrailSamples);
    this.trailRequest.opacity = settings.replayTrailOpacity;
  }

  updateTrail(poses: readonly ReplayPose[], time: number, songSpeed: number, hand: Object3D) {
    if (!this.trail.mesh.visible) return;
    const request = this.trailRequest;
    request.poses = poses;
    request.time = time;
    request.songSpeed = songSpeed;
    request.position = hand.position;
    request.quaternion = hand.quaternion;
    this.trail.update(request);
  }

  setBodyVisible(visible: boolean) {
    this.root.visible = visible;
  }

  setTrailVisible(visible: boolean) {
    this.trail.mesh.visible = visible;
  }

  dispose() {
    this.offset.remove(this.root);
    this.handTrack.remove(this.trail.mesh);
    for (const part of this.root.children) if (part instanceof Mesh) part.geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.trail.mesh.geometry.dispose();
    this.trail.mesh.material.dispose();
  }
}
