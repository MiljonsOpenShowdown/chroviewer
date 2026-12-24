// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/cameras/mod.rs and blits/capture.rs, changed for WebGL2/three.js
import { HalfFloatType, MathUtils, Quaternion, Vector3, type Matrix4, type PerspectiveCamera } from 'three';

import type { VivifyNode, VivifyPack } from './pack';
import type { PrefabAnimation } from './prefab-animation';
import { NO_PICTURE, type VivifyRenderTexture } from './vivify-textures';

/** A Camera component, as the pack has it. */
interface Camera {
  enabled: boolean;
  /** The RenderTexture in the pack's textures; null for the headset. */
  target: number | null;
  /** 1 skybox, 2 colour, 3 depth, 4 nothing */
  clear: number;
  /** In gamma space. */
  background: [number, number, number, number];
  culling_mask: number;
  orthographic: boolean;
  ortho_size: number;
  /** Vertical, in degrees. */
  fov: number;
  near: number;
  far: number;
  depth: number;
  /** x, y, width and height, from the bottom left. */
  rect: [number, number, number, number];
  rendering_path: number;
}

/** What the cameras need of an instance of a prefab. */
export interface VivifyCameraInstance {
  animation: Pick<PrefabAnimation, 'nodes' | 'active' | 'camera'>;
  worlds: Matrix4[];
  /** When it exists, in song seconds. */
  span: [start: number, end: number];
  /** Puts `animation` and `worlds` at a time; false where it does not exist. */
  sample: (time: number) => boolean;
}

export interface VivifyPrefabCamera extends Pick<Camera, 'clear' | 'background' | 'rect'> {
  instance: VivifyCameraInstance;
  node: number;
  camera: Camera;
  /** It draws a face of a reflection probe. */
  probe?: boolean;
  /** When it is on, in song seconds. */
  spans?: [start: number, end: number][];
}

/** A RenderTexture that has to be drawn, and the cameras that draw it at `time`. */
export interface VivifyPicture {
  time: number;
  texture: VivifyRenderTexture;
  cameras: VivifyPrefabCamera[];
}

/** Of the game's camera, which has the headset too. */
const MAIN_CAMERA_DEPTH = -1;

/** The last frame of a camera is this long before it stops. */
const LAST_FRAME = 1 / 120;

/** Two views in one frame can be this far apart and still share a picture. */
const SAME_TIME = 0.002;

/** The moments of the past that one frame draws at most. */
const PAST_TIMES = 4;

/** Pictures that nothing shows now are kept up to this size. */
const KEPT_BYTES = 128 * 1024 * 1024;

const MIN_SCAN_SECONDS = 2;
const MAX_SCAN_SECONDS = 600;

const position = new Vector3();
const rotation = new Quaternion();
const scale = new Vector3();

let uses = 0;

const cameraOf = (node: VivifyNode | undefined) => (node?.camera ?? null) as Camera | null;

export const hasVivifyCameras = (nodes: readonly VivifyNode[] = []) => nodes.some((node) => cameraOf(node) !== null);

/** What the cameras of prefabs ask for that is not drawn, for the console. */
export function unsupportedVivifyCameras(nodes: readonly VivifyNode[]) {
  const cameras = nodes.flatMap((node) => cameraOf(node) ?? []).filter(({ enabled }) => enabled);
  const count = (label: string, found: Camera[]) => (found.length > 0 ? [`${label} (${String(found.length)})`] : []);
  return [
    ...count(
      'prefab cameras that add to the picture of the headset',
      cameras.filter(({ target, clear, depth }) => target === null && clear > 2 && depth > MAIN_CAMERA_DEPTH),
    ),
    ...count(
      'the VertexLit rendering path of prefab cameras',
      cameras.filter(({ rendering_path: path }) => path === 0),
    ),
  ];
}

/** Whether an animator switches the node or one of its parents. */
function isSwitched(pack: VivifyPack, nodes: readonly VivifyNode[], node: number) {
  const chain = new Set<number>();
  for (let at: number | null = node; at !== null; at = nodes[at]?.parent ?? null) chain.add(at);
  return nodes.some(({ animator }) => {
    if (animator === null || !animator.enabled) return false;
    const paths = new Map(animator.paths);
    return pack.controllers[animator.controller ?? -1]?.layers.some(({ states }) =>
      states.some(({ clip }) =>
        pack.clips[clip ?? -1]?.curves.some(
          ({ target, path }) => target === 'Active' && chain.has(paths.get(path) ?? -1),
        ),
      ),
    );
  });
}

/** The time spans in [start, end) at which `on` holds. */
function vivifyActiveSpans(start: number, end: number, on: (time: number) => boolean) {
  const spans: [number, number][] = [];
  const stop = Math.min(end, start + MAX_SCAN_SECONDS);
  let open: number | undefined;
  let previous = start;
  for (let time = start; time < stop; time += time - start < MIN_SCAN_SECONDS ? 1 / 60 : 0.25) {
    if (on(time) !== (open !== undefined)) {
      let low = previous;
      let high = time;
      while (high - low > LAST_FRAME) {
        const middle = (low + high) / 2;
        if (on(middle) === (open === undefined)) high = middle;
        else low = middle;
      }
      if (open === undefined) open = high;
      else {
        spans.push([open, high]);
        open = undefined;
      }
    }
    previous = time;
  }
  if (open !== undefined) spans.push([open, end]);
  return spans;
}

/** Puts a three.js camera where a Camera component is. Unity takes no scale from the node. */
export function placeVivifyCamera(
  view: PerspectiveCamera,
  world: Matrix4,
  {
    orthographic,
    ortho_size: size,
    fov,
    near: ownNear,
    far: ownFar,
  }: Pick<Camera, 'orthographic' | 'ortho_size' | 'fov' | 'near' | 'far'>,
  aspect: number,
) {
  world.decompose(position, rotation, scale);
  // Unity's world has z the other way round
  view.position.set(position.x, position.y, -position.z);
  view.quaternion.set(-rotation.x, -rotation.y, rotation.z, rotation.w);
  view.updateMatrixWorld(true);
  const near = orthographic ? ownNear : Math.max(ownNear, 1e-4);
  const far = Math.max(ownFar, near + 1e-3);
  view.near = near;
  view.far = far;
  const top = orthographic ? Math.max(size, 1e-6) : near * Math.tan(MathUtils.degToRad(fov) / 2);
  if (orthographic) view.projectionMatrix.makeOrthographic(-top * aspect, top * aspect, top, -top, near, far);
  else view.projectionMatrix.makePerspective(-top * aspect, top * aspect, top, -top, near, far);
  view.projectionMatrixInverse.copy(view.projectionMatrix).invert();
}

/** The Camera components of the prefabs of a map, and what is in the RenderTextures they draw. */
export class VivifyPrefabCameras {
  private readonly byTarget = new Map<number | null, VivifyPrefabCamera[]>();
  private readonly pictures = new Set<VivifyRenderTexture>();

  constructor(
    private readonly pack: VivifyPack,
    instances: readonly VivifyCameraInstance[],
    /** The RenderTextures that a camera with this culling mask sees at a time; the main camera without one. */
    private readonly reads: (time: number, mask?: number) => ReadonlySet<VivifyRenderTexture>,
  ) {
    for (const instance of instances) {
      for (const [node, entry] of instance.animation.nodes.entries()) {
        const camera = cameraOf(entry);
        if (camera === null || !camera.enabled) continue;
        const { clear, background, rect, target } = camera;
        const list = this.byTarget.get(target) ?? [];
        this.byTarget.set(target, list);
        list.push({ instance, node, camera, clear, background, rect });
      }
    }
    for (const list of this.byTarget.values()) list.sort((a, b) => a.camera.depth - b.camera.depth);
  }

  private spans(entry: VivifyPrefabCamera) {
    if (entry.spans !== undefined) return entry.spans;
    const { instance, node } = entry;
    const { animation, span } = instance;
    const [start, end] = span;
    const on = (time: number) => instance.sample(time) && animation.active[node] === 1;
    entry.spans = isSwitched(this.pack, animation.nodes, node)
      ? vivifyActiveSpans(start, end, on)
      : end > start && on(start)
        ? [[start, end]]
        : [];
    return entry.spans;
  }

  private at(target: number | null, time: number) {
    return (this.byTarget.get(target) ?? []).filter((entry) =>
      this.spans(entry).some(([start, end]) => start <= time && time < end),
    );
  }

  /** The time of the picture that a RenderTexture holds at `time`: a camera that stops leaves its last frame. */
  private contentTime(target: number, time: number) {
    let content = NO_PICTURE;
    for (const entry of this.byTarget.get(target) ?? []) {
      for (const [start, end] of this.spans(entry)) {
        if (start <= time) content = Math.max(content, time < end ? time : Math.max(end - LAST_FRAME, start));
      }
    }
    return content;
  }

  /** What has to be drawn, in this order, before the main camera draws `time`. */
  plan(time: number) {
    const plan: VivifyPicture[] = [];
    const planned = new Map<VivifyRenderTexture, number>();
    const past = new Set<number>();
    const need = (at: number, mask: number | undefined, inside: VivifyRenderTexture[]) => {
      const reads = this.reads(at, mask);
      // the second round: a picture seen in a picture can need the same texture at another time
      for (let round = 0; round < 2; round++) {
        for (const texture of reads) {
          if (inside.includes(texture)) continue;
          texture.used = ++uses;
          const content = this.contentTime(texture.index, at);
          const held = planned.get(texture) ?? texture.content;
          // what is live is drawn again each frame, by one of the views
          const mine = content === time && texture.owner === this && !planned.has(texture);
          if (Math.abs(held - content) < SAME_TIME && !mine) continue;
          if (content !== time && content !== NO_PICTURE) {
            if (!past.has(content) && past.size >= PAST_TIMES) continue;
            past.add(content);
          }
          const cameras = this.at(texture.index, content);
          let sees = 0;
          for (const { camera } of cameras) sees |= camera.culling_mask;
          if (cameras.length > 0) need(content, sees, [...inside, texture]);
          plan.push({ time: content, texture, cameras });
          planned.set(texture, content);
        }
      }
    };
    need(time, undefined, []);
    return plan;
  }

  /** After a picture of the plan was drawn. */
  drawn({ time, texture }: VivifyPicture) {
    texture.content = time;
    texture.owner = this;
    this.pictures.add(texture);
  }

  /** Frees the pictures that were not needed for the longest time. Call after the plan is drawn. */
  trim(plan: readonly VivifyPicture[]) {
    const shown = new Set(plan.map(({ texture }) => texture));
    const bytes = ({ target }: VivifyRenderTexture) =>
      target.width * target.height * (target.texture.type === HalfFloatType ? 8 : 4);
    const kept = [...this.pictures].filter(({ content }) => content !== NO_PICTURE).sort((a, b) => a.used - b.used);
    let total = kept.reduce((sum, texture) => sum + bytes(texture), 0);
    for (const texture of kept) {
      if (total <= KEPT_BYTES) return;
      if (shown.has(texture)) continue;
      total -= bytes(texture);
      texture.target.dispose();
      texture.content = NO_PICTURE;
      this.pictures.delete(texture);
    }
  }

  /** Makes every picture again, for example when the environment has changed. */
  forget() {
    for (const texture of this.pictures) texture.content = Number.NaN;
  }

  /**
   * The cameras without a RenderTexture. Unity shows them in the headset, over the cameras with a lower depth and
   * without their rect. They start at the last one that clears the picture.
   */
  headset(time: number) {
    const cameras = this.at(null, time).filter(({ camera }) => camera.depth > MAIN_CAMERA_DEPTH);
    const first = cameras.findLastIndex(({ clear }) => clear <= 2);
    return first < 0 ? [] : cameras.slice(first).map((entry): VivifyPrefabCamera => ({ ...entry, rect: [0, 0, 1, 1] }));
  }
}
