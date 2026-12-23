// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/video.rs and crates/bsr-player/src/cinema.rs, changed for WebGL2/three.js
import { Result } from 'better-result';
import {
  LinearFilter,
  LinearMipmapNearestFilter,
  Mesh,
  RepeatWrapping,
  ShaderMaterial,
  SRGBColorSpace,
  Texture,
} from 'three';

import type { MapRenderData } from '../../core/placement/map-render-data';
import type { LoadedEnvironment } from '../environment/environment-runtime';
import { setRuntimeMainTexture } from './custom-particles-material';
import type { GameMaterialEntry } from './material-entry';
import { gameStageVideo } from './stage-assets';
import type { StageVideoData } from './stage-data';

/** The cover file of a map. */
export interface MapCover {
  data: ArrayBuffer;
  type: string;
}

/** The video screen of a stage (Pyro). It shows the cover of a map that picks no clip; the clips are not drawn. */
export class VideoScreen {
  private cover: MapCover | null = null;
  private texture: Texture<ImageBitmap> | null = null;

  constructor(
    private readonly material: ShaderMaterial,
    private readonly entry: GameMaterialEntry,
    private readonly data: StageVideoData,
  ) {}

  /** The light id that dims the screen. */
  get lightId() {
    return this.data.lightId;
  }

  setMap(cover: MapCover | null, lightEvents: MapRenderData['lightEvents']) {
    // VideoProjectionEffect: the first event of its type picks a clip
    const shown = lightEvents.some(({ type }) => type === this.data.eventType) ? null : cover;
    if (shown === this.cover) return;
    this.cover = shown;
    this.show(null);
    if (shown !== null) void this.decode(shown);
  }

  /** SongTimeSyncedVideoPlayer.ColorWasSet: white, only the alpha of the light counts. */
  setAlpha(alpha: number) {
    const { _Color: color, _ColorAlpha: colorAlpha } = this.material.uniforms;
    color?.value.setRGB(1, 1, 1);
    if (colorAlpha !== undefined) colorAlpha.value = alpha;
  }

  dispose() {
    this.cover = null;
    this.show(null);
  }

  private async decode(cover: MapCover) {
    const decoded = await Result.tryPromise(() =>
      // As stored, without a color conversion. WebGL wants the bottom row first and ignores flipY for a bitmap
      createImageBitmap(new Blob([cover.data], { type: cover.type }), {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none',
        imageOrientation: 'flipY',
      }),
    );
    if (decoded.isErr()) {
      console.warn('The map cover could not be read, the video screen stays empty', decoded.error);
      return;
    }
    if (this.cover === cover) this.show(decoded.value);
    else decoded.value.close();
  }

  private show(image: ImageBitmap | null) {
    if (image === null && this.texture === null) return;
    this.texture?.dispose();
    this.texture?.image.close();
    this.texture = null;
    if (image !== null) {
      this.texture = new Texture(
        image,
        undefined,
        RepeatWrapping,
        RepeatWrapping,
        LinearFilter,
        LinearMipmapNearestFilter,
      );
      this.texture.colorSpace = SRGBColorSpace;
      this.texture.flipY = false;
      this.texture.needsUpdate = true;
    }
    setRuntimeMainTexture(this.material, this.entry, this.texture);
  }
}

/** Null for a stage without a video screen. */
export function findVideoScreen({ root, data }: LoadedEnvironment): VideoScreen | null {
  const video = gameStageVideo(data.id);
  if (video === undefined) return null;
  const materialName = data.objects.find(({ name }) => name === video.node)?.materials?.[0];
  const entry = materialName == null ? undefined : data.materials[materialName]?.game?.entry;
  const mesh = root.getObjectByName(`${video.node}:renderer`);
  if (entry === undefined || !(mesh instanceof Mesh) || !(mesh.material instanceof ShaderMaterial)) return null;
  return new VideoScreen(mesh.material, entry, video);
}
