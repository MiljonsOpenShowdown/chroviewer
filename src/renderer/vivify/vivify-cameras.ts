// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/cameras/layers.rs, changed for WebGL2/three.js
import { HalfFloatType, NearestFilter, RedFormat, SRGBColorSpace, WebGLRenderTarget, type Texture } from 'three';

import { sampleVivifyCamera, type VivifyCameraEvent, type VivifyCameraProperties } from '../../core/vivify-camera';
import type { VivifyMap } from '../../core/vivify-data';

interface CameraTargets {
  color: WebGLRenderTarget;
  depth?: WebGLRenderTarget;
}

export interface VivifyCameraFrame extends CameraTargets {
  event: VivifyCameraEvent;
  settings: VivifyCameraProperties;
}

/** Additional cameras share the viewpoint of a view, with their own culling and screen outputs. */
export class VivifyCameras {
  private readonly targets = new Map<VivifyCameraEvent, CameraTargets>();
  readonly textures = new Map<string, Texture>();
  /** Blit looks cameras up by id; shader globals use their texture names. */
  readonly sources = new Map<string, Texture>();

  constructor(private readonly map: Pick<VivifyMap, 'cameras' | 'cameraWrites'>) {}

  mainSettings(time: number) {
    return sampleVivifyCamera(this.map.cameraWrites.get('_Main'), time);
  }

  update(time: number, width: number, height: number) {
    this.textures.clear();
    this.sources.clear();
    const live = this.map.cameras.filter(
      ({ time: start, destroyed, texture, depthTexture }) =>
        start <= time && time < (destroyed ?? Infinity) && (texture !== undefined || depthTexture !== undefined),
    );
    for (const [event, targets] of this.targets) {
      if (live.includes(event)) continue;
      targets.color.dispose();
      targets.depth?.dispose();
      this.targets.delete(event);
    }
    return live.map((event): VivifyCameraFrame => {
      let targets = this.targets.get(event);
      if (targets === undefined) {
        targets = { color: new WebGLRenderTarget(width, height, { colorSpace: SRGBColorSpace, depthBuffer: false }) };
        if (event.depthTexture !== undefined) {
          targets.depth = new WebGLRenderTarget(width, height, {
            format: RedFormat,
            type: HalfFloatType,
            minFilter: NearestFilter,
            magFilter: NearestFilter,
            depthBuffer: false,
          });
        }
        this.targets.set(event, targets);
      } else {
        targets.color.setSize(width, height);
        targets.depth?.setSize(width, height);
      }
      return {
        event,
        settings: sampleVivifyCamera(this.map.cameraWrites.get(event.id), time, event.properties),
        ...targets,
      };
    });
  }

  publish({ event, color, depth }: VivifyCameraFrame) {
    this.sources.set(event.id, color.texture);
    if (event.texture !== undefined) this.textures.set(event.texture, color.texture);
    if (event.depthTexture !== undefined && depth !== undefined) this.textures.set(event.depthTexture, depth.texture);
  }

  dispose() {
    for (const { color, depth } of this.targets.values()) {
      color.dispose();
      depth?.dispose();
    }
    this.targets.clear();
    this.textures.clear();
    this.sources.clear();
  }
}
