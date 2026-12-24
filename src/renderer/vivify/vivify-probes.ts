// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/probes/, changed for WebGL2/three.js
import {
  Box3,
  HalfFloatType,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  ShaderMaterial,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  WebGLCubeRenderTarget,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';

import { POST_BLOOM_COPY_FRAG, POST_BLOOM_VERT } from '../post-bloom/shaders';
import { compileFor } from '../warm-up';
import type { VivifyNode } from './pack';
import type { VivifyCameraInstance, VivifyPrefabCamera } from './vivify-prefab-cameras';
import { NO_PICTURE, type VivifyRenderTexture } from './vivify-textures';

/** A ReflectionProbe component, as the pack has it. */
interface ReflectionProbe {
  enabled: boolean;
  /** 0 baked, 1 realtime, 2 custom */
  mode: number;
  /** 0 on awake, 1 every frame, 2 via scripting */
  refresh: number;
  resolution: number;
  box_size: [number, number, number];
  box_offset: [number, number, number];
  near: number;
  far: number;
  /** In gamma space. */
  background: [number, number, number, number];
  culling_mask: number;
  intensity: number;
  hdr: boolean;
  box_projection: boolean;
  importance: number;
  /** The cubemap in the pack's textures. */
  custom: number | null;
}

export interface VivifyProbe {
  instance: VivifyCameraInstance;
  node: number;
  settings: ReflectionProbe;
  /** Of the node, and its box in the world, at the time of the last `update`. */
  position: Vector3;
  box: Box3;
  /** What the materials read. */
  texture: Texture;
  /** Of a realtime probe: what holds its faces, and one face as it is drawn. */
  target?: { cube: WebGLCubeRenderTarget; face: VivifyRenderTexture };
  /** The song time of the faces, NO_PICTURE for none. */
  content: number;
}

/** The faces in the order of a cubemap: forward and up of the camera that sees each, in Unity's space. */
const FACES = [
  [new Vector3(1, 0, 0), new Vector3(0, 1, 0)],
  [new Vector3(-1, 0, 0), new Vector3(0, 1, 0)],
  [new Vector3(0, 1, 0), new Vector3(0, 0, -1)],
  [new Vector3(0, -1, 0), new Vector3(0, 0, 1)],
  [new Vector3(0, 0, 1), new Vector3(0, 1, 0)],
  [new Vector3(0, 0, -1), new Vector3(0, 1, 0)],
] as const;

const REALTIME = 1;
const EVERY_FRAME = 1;

const center = new Vector3();
const size = new Vector3();
const position = new Vector3();
const overlap = new Box3();

const probeOf = (node: VivifyNode) => (node.probe ?? null) as ReflectionProbe | null;

export const hasVivifyProbes = (nodes: readonly VivifyNode[] = []) => nodes.some((node) => probeOf(node) !== null);

/** What the probes of prefabs ask for that is not drawn, for the console. */
export function unsupportedVivifyProbes(nodes: readonly VivifyNode[]) {
  const lost = nodes.filter((node) => {
    const probe = probeOf(node);
    return probe !== null && probe.enabled && probe.mode !== REALTIME && probe.custom === null;
  });
  return lost.length > 0 ? [`reflection probes without a cubemap in the bundle (${String(lost.length)})`] : [];
}

const volume = (box: Box3) => {
  box.getSize(size);
  return size.x * size.y * size.z;
};

/** Unity's choice for a renderer: the importance, then the larger common part, then the smaller box. */
export function pickVivifyProbe<Probe extends { box: Box3; settings: Pick<ReflectionProbe, 'importance'> }>(
  probes: readonly Probe[],
  bounds: Box3,
) {
  let best: Probe | undefined;
  let bestRank: number[] = [];
  for (const probe of probes) {
    if (!probe.box.intersectsBox(bounds)) continue;
    const rank = [probe.settings.importance, volume(overlap.copy(probe.box).intersect(bounds)), -volume(probe.box)];
    const differs = rank.findIndex((value, i) => value !== bestRank[i]);
    if (best !== undefined && (differs < 0 || (rank[differs] ?? 0) < (bestRank[differs] ?? 0))) continue;
    best = probe;
    bestRank = rank;
  }
  return best;
}

/** The world matrix, in Unity's space, of the camera that sees a face. */
export function vivifyProbeFace(face: number, position: Vector3) {
  const [forward, up] = FACES[face] ?? FACES[0];
  return new Matrix4().makeBasis(new Vector3().crossVectors(up, forward), up, forward).setPosition(position);
}

function createTargets({ resolution, hdr }: ReflectionProbe) {
  const type = hdr ? HalfFloatType : UnsignedByteType;
  const colorSpace = hdr ? NoColorSpace : SRGBColorSpace;
  const target = new WebGLRenderTarget(resolution, resolution, { type, colorSpace, depthBuffer: false });
  const cube = new WebGLCubeRenderTarget(resolution, {
    type,
    colorSpace,
    minFilter: LinearMipmapLinearFilter,
    depthBuffer: false,
  });
  return { cube, face: { index: -1, target, depthOnly: false, content: NO_PICTURE, used: 0 } };
}

/** The ReflectionProbe components of the prefabs of a map, for one view. */
export class VivifyProbes {
  private readonly probes: VivifyProbe[] = [];
  private live: VivifyProbe[] = [];
  private time = 0;
  /** A cubemap has the top row first. */
  private readonly quad = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      vertexShader: POST_BLOOM_VERT.replace('vUv = uv;', 'vUv = vec2(uv.x, 1.0 - uv.y);'),
      fragmentShader: POST_BLOOM_COPY_FRAG,
      uniforms: { _SourceTex: { value: null }, _MinAlpha: { value: 0 }, _ReverseDepth: { value: false } },
      depthTest: false,
      depthWrite: false,
    }),
  );
  private readonly quadCamera = new OrthographicCamera();

  constructor(
    instances: readonly VivifyCameraInstance[],
    cubemap: (texture: number) => Texture | undefined,
    /** QualitySettings.realtimeReflectionProbes, which the game has off. */
    private readonly realtime: (time: number) => boolean,
  ) {
    this.quad.frustumCulled = false;
    for (const instance of instances) {
      for (const [node, entry] of instance.animation.nodes.entries()) {
        const settings = probeOf(entry);
        if (settings === null || !settings.enabled) continue;
        const place = { instance, node, settings, position: new Vector3(), box: new Box3(), content: NO_PICTURE };
        if (settings.mode === REALTIME) {
          // nothing calls RenderProbe for the ones via scripting
          if (settings.refresh > EVERY_FRAME) continue;
          const target = createTargets(settings);
          this.probes.push({ ...place, target, texture: target.cube.texture });
        } else {
          const texture = settings.custom === null ? undefined : cubemap(settings.custom);
          if (texture !== undefined) this.probes.push({ ...place, texture });
        }
      }
    }
  }

  /** For the probes that are drawn here. */
  compile(renderer: WebGLRenderer) {
    const drawn = this.probes.find(({ target }) => target !== undefined)?.target;
    if (drawn !== undefined) compileFor(renderer, drawn.cube, this.quad, this.quadCamera);
  }

  /** Finds the probes that are on at a time. */
  update(time: number) {
    this.time = time;
    const realtime = this.realtime(time);
    this.live = this.probes.filter(({ instance, node, settings, position, box }) => {
      if (settings.mode === REALTIME && !realtime) return false;
      if (!instance.sample(time) || instance.animation.active[node] !== 1) return false;
      position.setFromMatrixPosition(instance.worlds[node] ?? new Matrix4());
      size.fromArray(settings.box_size);
      box.setFromCenterAndSize(center.fromArray(settings.box_offset).add(position), size);
      return true;
    });
    return this.live.length > 0;
  }

  /** After `update`: the probe of a renderer. */
  pick(bounds: Box3) {
    return pickVivifyProbe(this.live, bounds);
  }

  /** The time that the faces of a probe show: one that is not drawn each frame has the start of its prefab. */
  contentTime({ instance, settings }: VivifyProbe) {
    return settings.refresh === EVERY_FRAME ? this.time : instance.span[0];
  }

  /** Whether the texture holds what it has to hold at the time of the last `update`. */
  isDrawn(probe: VivifyProbe) {
    return probe.target === undefined || probe.content === this.contentTime(probe);
  }

  /** What has to be drawn of these. What is live is drawn again each frame. */
  plan(seen: Iterable<VivifyProbe>) {
    return [...seen]
      .filter((probe) => probe.target !== undefined && (probe.settings.refresh === EVERY_FRAME || !this.isDrawn(probe)))
      .map((probe) => ({ probe, time: this.contentTime(probe) }));
  }

  /** The cameras of the six faces at `time`. */
  cameras({ instance, node, settings }: VivifyProbe, time: number) {
    instance.sample(time);
    position.setFromMatrixPosition(instance.worlds[node] ?? new Matrix4());
    const { culling_mask, near, far } = settings;
    const [r, g, b] = settings.background;
    // three.js multiplies the clear colour by its alpha, which is 0 in Unity's default
    const background: ReflectionProbe['background'] = [r, g, b, 1];
    return FACES.map((_, face): VivifyPrefabCamera => {
      const camera: VivifyPrefabCamera['camera'] = {
        enabled: true,
        target: -1,
        clear: 2,
        background,
        culling_mask,
        orthographic: false,
        ortho_size: 0,
        fov: 90,
        near,
        far,
        depth: 0,
        rect: [0, 0, 1, 1],
        rendering_path: -1,
      };
      return {
        instance: {
          animation: { nodes: [], active: instance.animation.active, camera: (_node, own) => own },
          worlds: [vivifyProbeFace(face, position)],
          span: instance.span,
          sample: () => true,
        },
        node: 0,
        camera,
        clear: camera.clear,
        background,
        rect: camera.rect,
        probe: true,
      };
    });
  }

  /** Puts the face that was drawn into the cubemap. */
  store(renderer: WebGLRenderer, probe: VivifyProbe, face: number, time: number) {
    if (probe.target === undefined) return;
    const { cube, face: picture } = probe.target;
    const uniform = this.quad.material.uniforms._SourceTex;
    if (uniform !== undefined) uniform.value = picture.target.texture;
    const previousTarget = renderer.getRenderTarget();
    // once, with the last face
    cube.texture.generateMipmaps = face === FACES.length - 1;
    renderer.setRenderTarget(cube, face);
    renderer.render(this.quad, this.quadCamera);
    renderer.setRenderTarget(previousTarget);
    if (face === FACES.length - 1) probe.content = time;
  }

  /** Draws every probe again, for example when the environment has changed. */
  forget() {
    for (const probe of this.probes) probe.content = NO_PICTURE;
  }

  dispose() {
    for (const { target } of this.probes) {
      target?.cube.dispose();
      target?.face.target.dispose();
    }
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
