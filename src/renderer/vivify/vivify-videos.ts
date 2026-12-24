// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/video.rs and crates/bsr-app/src/app/vivify_video.rs, changed for WebGL2/three.js
import {
  Color,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  VideoTexture,
  type WebGLRenderer,
} from 'three';

import type { VivifyNode, VivifyPack } from './pack';
import type { VivifyCameraInstance } from './vivify-prefab-cameras';
import type { VivifyRenderTexture } from './vivify-textures';

/** VideoPlayerSyncController's drift before a seek while playing, seconds. */
const DRIFT = 0.2;
/** The song stands still when its time does not change for this long. */
const STILL_MS = 100;
const RATE_WINDOW_MS = 250;

interface VideoPlayer {
  video: number | null;
  enabled: boolean;
  play_on_awake: boolean;
  looping: boolean;
  /** VideoRenderMode: 2 RenderTexture, 3 MaterialOverride */
  render_mode: number;
  target_texture: number | null;
  /** VideoAspectRatio: 0 no scaling, 1 fit vertically, 2 fit horizontally, 3 fit inside, 4 fit outside, 5 stretch */
  aspect: number;
}

interface Player {
  instance: VivifyCameraInstance;
  node: number;
  settings: VideoPlayer;
  clip: number;
}

interface Element {
  video: HTMLVideoElement;
  picture: VideoTexture;
  url: string;
  seekStart: number;
  /** How long the last seek took, seconds: a seek during playback aims that far ahead. */
  seekSeconds: number;
}

const playerOf = ({ video }: VivifyNode) => video as VideoPlayer | null | undefined;

const mimeType = (container: string) => (container === 'webm' ? 'video/webm' : 'video/mp4');

function isDrawn(pack: VivifyPack, player: VideoPlayer) {
  const clip = pack.videos[player.video ?? -1];
  return (
    player.enabled &&
    player.play_on_awake &&
    (player.render_mode === 2 || player.render_mode === 3) &&
    player.target_texture !== null &&
    clip !== undefined &&
    clip.data.len > 0 &&
    ['webm', 'mp4', 'm4v', 'mov'].includes(clip.container) &&
    document.createElement('video').canPlayType(mimeType(clip.container)) !== ''
  );
}

export const hasVivifyVideos = (pack: VivifyPack, nodes: readonly VivifyNode[] = []) =>
  nodes.some((node) => {
    const player = playerOf(node);
    return player != null && isDrawn(pack, player);
  });

/** VideoPlayers that play in the game and not here; only those of spawned prefabs are drawn. */
export function unsupportedVivifyVideos(pack: VivifyPack, assets: readonly string[], spawned: ReadonlySet<string>) {
  let count = 0;
  for (const asset of assets)
    for (const node of pack.prefabs[asset] ?? []) {
      const player = playerOf(node);
      if (player?.enabled === true && !(spawned.has(asset) && isDrawn(pack, player))) count++;
    }
  return count > 0 ? [`videos (${String(count)})`] : [];
}

/** Draws the clips of the prefabs' VideoPlayers into their RenderTextures, on the song clock from the spawn. */
export class VivifyVideos {
  /** By RenderTexture, in the pack's textures. */
  private readonly targets = new Map<number, Player[]>();
  /** By RenderTexture and clip; null for one that failed. */
  private readonly elements = new Map<string, Element | null>();
  /** By RenderTexture: the version of the picture in it, 0 for cleared. */
  private readonly shown = new Map<number, number>();
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new Mesh(
    new PlaneGeometry(2, 2),
    new MeshBasicMaterial({ depthTest: false, depthWrite: false, toneMapped: false }),
  );
  private readonly clearColor = new Color();
  // The view gets no transport state, so the rate of the song is measured
  private time = Number.NaN;
  private movedAt = 0;
  private anchor = { time: 0, at: 0 };
  private songRate = 1;
  private rate = 0;

  constructor(
    private readonly pack: VivifyPack,
    instances: readonly VivifyCameraInstance[],
  ) {
    for (const instance of instances)
      instance.animation.nodes.forEach((node, index) => {
        const settings = playerOf(node);
        if (settings == null || !isDrawn(pack, settings)) return;
        const target = settings.target_texture ?? -1;
        const players = this.targets.get(target) ?? [];
        players.push({ instance, node: index, settings, clip: settings.video ?? -1 });
        this.targets.set(target, players);
      });
    this.scene.add(this.quad);
  }

  /** Call before the main view draws `time`. */
  update(renderer: WebGLRenderer, time: number, renderTexture: (index: number) => VivifyRenderTexture | undefined) {
    this.measure(time, performance.now());
    for (const [index, players] of this.targets) {
      const target = renderTexture(index);
      if (target === undefined) continue;
      let current: Player | undefined;
      for (const player of players) {
        const [start, end] = player.instance.span;
        // a RenderTexture keeps the last picture of a destroyed player
        const on = time >= end || (player.instance.sample(time) && player.instance.animation.active[player.node] === 1);
        if (time >= start && on && start >= (current?.instance.span[0] ?? -Infinity)) current = player;
      }
      let playing: Element | undefined;
      // every clip is opened here, so that it is ready before its spawn
      for (const player of players) {
        const element = this.element(index, player.clip, target);
        if (element === null) continue;
        if (player === current) playing = element;
        else if (player.clip !== current?.clip && !element.video.paused) element.video.pause();
      }
      if (current === undefined) this.draw(renderer, index, target, this);
      else if (playing !== undefined) {
        this.sync(playing, current, time);
        const { video, picture } = playing;
        // the last picture stays while a seek runs
        if (!video.seeking && video.readyState >= video.HAVE_CURRENT_DATA && picture.version > 0)
          this.draw(renderer, index, target, picture, current.settings.aspect);
      }
    }
  }

  private measure(time: number, now: number) {
    const step = time - this.time;
    if (step === 0) {
      if (now - this.movedAt > STILL_MS) this.rate = 0;
      return;
    }
    // a jump, or the first step after a stop
    if (!(step > 0 && step <= 0.5) || now - this.movedAt > STILL_MS) {
      this.rate = 0;
      this.anchor = { time, at: now };
    } else {
      if (now - this.anchor.at >= RATE_WINDOW_MS) {
        const measured = (time - this.anchor.time) / ((now - this.anchor.at) / 1000);
        if (Math.abs(measured / this.songRate - 1) > 0.05) this.songRate = Math.min(Math.max(measured, 0.0625), 16);
        this.anchor = { time, at: now };
      }
      this.rate = this.songRate;
    }
    this.time = time;
    this.movedAt = now;
  }

  private element(texture: number, clip: number, target: VivifyRenderTexture) {
    const key = `${String(texture)}/${String(clip)}`;
    let element = this.elements.get(key);
    if (element !== undefined) return element;
    element = null;
    try {
      const source = this.pack.videos[clip];
      if (source !== undefined) {
        const url = URL.createObjectURL(new Blob([this.pack.bytes(source.data)], { type: mimeType(source.container) }));
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.src = url;
        const picture = new VideoTexture(video);
        picture.colorSpace = target.target.texture.colorSpace;
        const made: Element = { video, picture, url, seekStart: 0, seekSeconds: 0 };
        video.addEventListener('seeked', () => {
          made.seekSeconds = Math.min((performance.now() - made.seekStart) / 1000, 1);
          picture.needsUpdate = true;
        });
        video.addEventListener('loadeddata', () => (picture.needsUpdate = true));
        video.addEventListener('error', () => {
          console.warn(`Vivify video ${source.name} cannot be played:`, video.error?.message);
        });
        element = made;
      }
    } catch (error) {
      console.warn('A Vivify video is not drawn:', error);
    }
    this.elements.set(key, element);
    return element;
  }

  private sync(element: Element, { instance, settings: { looping }, clip }: Player, time: number) {
    const { video } = element;
    if (video.readyState < video.HAVE_METADATA || video.seeking) return;
    const { frame_rate: fps = 0, frame_count: frames = 0 } = this.pack.videos[clip] ?? {};
    const length = fps > 0 && frames > 0 ? frames / fps : video.duration;
    const frame = fps > 0 ? 1 / fps : 1 / 30;
    const [start, end] = instance.span;
    const since = Math.min(time, end) - start;
    const running = this.rate > 0 && time < end && (looping || since < length);
    let at = looping ? since % length : Math.min(since, length - frame);
    // standing still: the middle of the frame, so that rounding cannot show its neighbour
    if (!running) at = (Math.floor(at / frame + 1e-3) + 0.5) * frame;
    video.loop = looping;
    if (running) {
      if (Math.abs(video.playbackRate - this.rate) > 0.02) video.playbackRate = this.rate;
      // rejected when a pause or a seek comes first
      if (video.paused) video.play().catch(() => undefined);
    } else if (!video.paused) video.pause();
    let drift = video.currentTime - at;
    // a WebM can lack its duration
    if (looping && Number.isFinite(length)) drift -= Math.round(drift / length) * length;
    if (Math.abs(drift) <= (running ? DRIFT : frame / 2)) return;
    element.seekStart = performance.now();
    const ahead = running ? at + element.seekSeconds * this.rate : at;
    video.currentTime = looping ? ahead % length : Math.min(ahead, length);
  }

  /** `picture` is this object for a RenderTexture that no player has drawn into yet: it is cleared. */
  private draw(
    renderer: WebGLRenderer,
    index: number,
    target: VivifyRenderTexture,
    picture: VideoTexture | this,
    aspect = 5,
  ) {
    const version = picture instanceof VideoTexture ? picture.version : 0;
    // other views of the same pack draw into the same RenderTexture
    if (target.owner === picture && this.shown.get(index) === version) return;
    target.owner = picture;
    this.shown.set(index, version);
    const previous = renderer.getRenderTarget();
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    renderer.setRenderTarget(target.target);
    renderer.setClearColor(0, 0);
    renderer.clear(true, false, false);
    if (picture instanceof VideoTexture) {
      const video = picture.image as HTMLVideoElement;
      const { width, height } = target.target;
      const wide = video.videoWidth / video.videoHeight / (width / height);
      // of the target's size: what the video covers
      let x = 1;
      let y = 1;
      if (aspect === 0) {
        x = video.videoWidth / width;
        y = video.videoHeight / height;
      } else if (aspect === 1 || (aspect === 3 && wide <= 1) || (aspect === 4 && wide > 1)) x = wide;
      else if (aspect === 2 || aspect === 3 || aspect === 4) y = 1 / wide;
      this.quad.scale.set(x, y, 1);
      const { material } = this.quad;
      // the decoding of sRGB video frames is compiled into the program
      if (material.map?.colorSpace !== picture.colorSpace) material.needsUpdate = true;
      material.map = picture;
      renderer.render(this.scene, this.camera);
    }
    renderer.setRenderTarget(previous);
    renderer.setClearColor(this.clearColor, alpha);
  }

  dispose() {
    for (const element of this.elements.values()) {
      if (element === null) continue;
      const { video, picture, url } = element;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      picture.dispose();
    }
    this.elements.clear();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
