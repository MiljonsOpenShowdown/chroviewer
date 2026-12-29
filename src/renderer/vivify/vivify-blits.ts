// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/blits/, changed for WebGL2/three.js
import {
  HalfFloatType,
  LinearFilter,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  RedFormat,
  RGFormat,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  UnsignedByteType,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';

import {
  sampleVivifySetting,
  type VivifyProviders,
  type VivifyBlitEvent,
  type VivifyBlitOrder,
  type VivifyMap,
  type VivifyPropertyWrites,
  type VivifyScreenTexture,
} from '../../core/vivify-data';
import type { VivifyPack } from './pack';
import { BLIT_PROPERTIES, type VivifyBlitMaterial, type VivifyGpu, type VivifyShader } from './vivify-gpu';
import type { VivifyGrabs } from './vivify-grabs';
import { vivifyMaterialWrites, vivifySaves } from './vivify-property-values';
import { vivifyBlockProperties, type VivifyPropertySource, type VivifyValues } from './vivify-uniforms';

/** The mod shows a Blit without a duration for one frame. */
const FRAME_SECONDS = 1 / 60;

const GAMMA = 32;

/** The events that show at `time`, in drawing order. */
export function activeVivifyBlits<T extends { blit: Pick<VivifyBlitEvent, 'time' | 'duration'> }>(
  blits: readonly T[],
  time: number,
) {
  return blits.filter(({ blit }) => {
    const elapsed = time - blit.time;
    return elapsed >= 0 && elapsed < (blit.duration > 0 ? blit.duration : FRAME_SECONDS);
  });
}

/** What the Blits of a map need from its pack. */
export function vivifyBlitMaterials(map: VivifyMap): VivifyBlitMaterial[] {
  const assets = map.blits.flatMap(({ asset }) => (asset === null ? [] : [asset]));
  return [...new Set(assets)].sort().map((asset) => {
    // the pack is not here yet: a superset of the globals
    const writes = [...vivifyMaterialWrites(map, asset)];
    return {
      asset,
      numbers: writes.filter(([, { values }]) => values.length > 0).map(([name]) => name),
      textures: writes.flatMap(([name, { textures }]) =>
        [...new Set(textures.map((write) => write.name))].map((texture): [string, string] => [name, texture]),
      ),
    };
  });
}

/** Whether a pass needs the depth and the normals of the camera, which are not drawn. */
export function readsMissingScreen(pack: VivifyPack) {
  return ({ program }: { program: number }) =>
    pack.programs[program]?.reflection.textures.some(({ name }) => name === '_CameraDepthNormalsTexture') === true;
}

/** One pass of a Blit material. */
interface BlitPass {
  pass: number;
  draw: { shader: VivifyShader };
  animated: ReturnType<typeof vivifyBlockProperties>;
  textures: VivifyShader['textures'];
  update: (time: number, width: number, height: number) => void;
  updateTextures: (time: number) => void;
}

interface FramePass extends BlitPass {
  offsets: Uint32Array;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
}

interface FrameBlit {
  order: VivifyBlitOrder;
  source?: NamedTarget;
  externalSource?: Texture;
  destination?: NamedTarget;
  passes: FramePass[];
}

interface NamedTarget {
  event: VivifyScreenTexture;
  target: WebGLRenderTarget;
  scratch?: WebGLRenderTarget;
  cleared: boolean;
  content?: number;
}

interface DrawHooks {
  begin: (renderer: WebGLRenderer, pass: FramePass) => void;
  end: (renderer: WebGLRenderer, pass: FramePass) => void;
}

interface BlitShaders {
  pack: VivifyPack;
  gpu: VivifyGpu;
  hooks: DrawHooks;
  grabs?: VivifyGrabs;
  grabNames?: ReadonlySet<string>;
  providers?: VivifyProviders;
}

const targetFormats = new Map([
  ['Default', [RGBAFormat, UnsignedByteType] as const],
  ['ARGB32', [RGBAFormat, UnsignedByteType] as const],
  ['ARGBHalf', [RGBAFormat, HalfFloatType] as const],
  ['DefaultHDR', [RGBAFormat, HalfFloatType] as const],
  ['ARGBFloat', [RGBAFormat, HalfFloatType] as const],
  ['R8', [RedFormat, UnsignedByteType] as const],
  ['RHalf', [RedFormat, HalfFloatType] as const],
  ['RFloat', [RedFormat, HalfFloatType] as const],
  ['RGHalf', [RGFormat, HalfFloatType] as const],
  ['RGFloat', [RGFormat, HalfFloatType] as const],
]);

export function unsupportedVivifyScreenTextures(map: VivifyMap) {
  return map.namedTextures.flatMap(({ id, colorFormat }) =>
    colorFormat !== undefined && !targetFormats.has(colorFormat)
      ? [`screen texture ${id} with format ${colorFormat}`]
      : [],
  );
}

function renderTarget(event: VivifyScreenTexture, width: number, height: number) {
  const [format, type] = targetFormats.get(event.colorFormat ?? 'Default') ?? [RGBAFormat, UnsignedByteType];
  const filter = event.filterMode === 'Point' ? NearestFilter : LinearFilter;
  return new WebGLRenderTarget(width, height, {
    format,
    type,
    colorSpace: format === RGBAFormat && type === UnsignedByteType ? SRGBColorSpace : undefined,
    minFilter: filter,
    magFilter: filter,
    depthBuffer: false,
  });
}

function textureSize(explicit: number | undefined, viewSize: number, ratio: number, limit: number) {
  return Math.min(limit, Math.max(1, Math.floor((explicit ?? viewSize) / Math.max(ratio, 1e-3))));
}

/** The events' numbers for one material; the first two are BLIT_PROPERTIES. */
function propertySources(
  pack: VivifyPack,
  asset: string,
  writes: ReadonlyMap<string, VivifyPropertyWrites>,
  providers: VivifyProviders | undefined,
) {
  const texelSize = { value: new Float32Array(4), mask: 15, color: false };
  const tiling = { value: new Float32Array([1, 1, 0, 0]), mask: 15, color: false };
  const sources: [string, VivifyPropertySource][] = [
    [BLIT_PROPERTIES[0], texelSize],
    [BLIT_PROPERTIES[1], tiling],
  ];
  const props = pack.shaders[pack.materials[pack.materialNames[asset] ?? -1]?.shader ?? -1]?.props;
  const events: { source: VivifyPropertySource; writes: VivifyPropertyWrites }[] = [];
  for (const [name, entry] of writes) {
    if (entry.values.length === 0) continue;
    const property = props?.find((candidate) => candidate.name === name);
    // Unity converts a [Gamma] float or vector like a colour
    const gamma = property !== undefined && property.kind > 0 && property.kind < 4 && (property.flags & GAMMA) !== 0;
    const source = { value: new Float32Array(4), mask: 0, color: entry.type === 'Color' || gamma };
    sources.push([name, source]);
    events.push({ source, writes: entry });
  }
  const update = (time: number, width: number, height: number) => {
    texelSize.value.set([1 / width, 1 / height, width, height]);
    for (const { source, writes: entry } of events) {
      const value = sampleVivifySetting(entry.values, time, providers);
      source.mask = value === undefined ? 0 : entry.type === 'Float' ? 1 : 15;
      if (value !== undefined) source.value.set(value);
    }
  };
  return { sources, update };
}

/** The Blits of a Vivify map in one view. Each draws the screen again with a material. */
export class VivifyBlits {
  private readonly scene = new Scene();
  // the shaders have their own matrices
  private readonly camera = new OrthographicCamera();
  private readonly mesh: Mesh;
  private readonly targets = [0, 1].map(
    () => new WebGLRenderTarget(1, 1, { colorSpace: SRGBColorSpace, depthBuffer: false }),
  ) as [WebGLRenderTarget, WebGLRenderTarget];
  private readonly blits: { blit: VivifyBlitEvent; passes: BlitPass[] }[];
  private readonly named = new Map<string, NamedTarget>();
  private readonly stored = new Map<VivifyScreenTexture, NamedTarget>();
  private readonly declarations: VivifyScreenTexture[];
  private readonly names: Set<string>;
  private readonly cameraNames: Set<string>;
  private readonly grabs: VivifyGrabs | undefined;
  private readonly grabNames: ReadonlySet<string> | undefined;
  private external: ReadonlyMap<string, Texture> = new Map();
  private cameraSources: ReadonlyMap<string, Texture> = new Map();
  private active: FrameBlit[] = [];
  private current: FramePass | undefined;
  private time = 0;
  private readonly ownsGeometry: boolean;

  constructor(map: VivifyMap, shaders?: BlitShaders) {
    this.declarations = map.namedTextures;
    this.grabs = shaders?.grabs;
    this.grabNames = shaders?.grabNames;
    this.cameraNames = new Set([...map.screenTextures, ...map.cameras.map(({ id }) => id)]);
    this.names = new Set([...this.declarations.map(({ id }) => id), ...map.screenTextures, ...(this.grabNames ?? [])]);
    this.ownsGeometry = shaders === undefined;
    this.mesh = new Mesh(shaders?.gpu.blitQuad);
    this.scene.add(this.mesh);
    if (shaders === undefined) {
      this.blits = map.blits.flatMap((blit) => (blit.asset === null ? [{ blit, passes: [] }] : []));
      return;
    }
    const { gpu, pack, hooks, providers } = shaders;
    this.mesh.frustumCulled = false;
    // clockwise front faces, as VivifyScene does it
    this.scene.matrixWorldAutoUpdate = false;
    this.mesh.matrixWorld.elements[10] = -1;
    this.mesh.onBeforeRender = (renderer) => {
      if (this.current !== undefined) hooks.begin(renderer, this.current);
    };
    this.mesh.onAfterRender = (renderer) => {
      if (this.current !== undefined) hooks.end(renderer, this.current);
    };
    const materials = new Map<string, BlitPass[]>();
    for (const [asset, shaders] of gpu.blits) {
      const entry = pack.materials[pack.materialNames[asset] ?? -1];
      const writes = vivifyMaterialWrites(map, asset, (name) => vivifySaves(entry, name));
      const { sources, update } = propertySources(pack, asset, writes, providers);
      materials.set(
        asset,
        shaders.map(({ pass, shader }): BlitPass => {
          const textures = shader.textures.flatMap(({ name, uniform, own, written }) => {
            const events = written.size > 0 ? writes.get(name)?.textures : undefined;
            return events === undefined ? [] : [{ uniform, own, written, events }];
          });
          return {
            pass,
            draw: { shader },
            animated: vivifyBlockProperties(shader.blocks, gpu.plans, sources),
            textures: shader.textures,
            update,
            updateTextures: (time) => {
              for (const { uniform, written, events, own } of textures) {
                const name = events.findLast((event) => event.time <= time)?.name ?? '';
                uniform.value = written.get(name) ?? own;
              }
            },
          };
        }),
      );
    }
    const incomplete = readsMissingScreen(pack);
    this.blits = map.blits.flatMap((blit) => {
      if (blit.asset === null) return [{ blit, passes: [] }];
      const chosen = (pass: number) => blit.pass === -1 || blit.pass === pass;
      const passes = (materials.get(blit.asset) ?? []).filter(({ pass }) => chosen(pass));
      // it would replace the whole screen with a wrong picture
      const { passes: all = [] } = pack.materials[pack.materialNames[blit.asset] ?? -1] ?? {};
      if (all.some((pass, i) => chosen(i) && incomplete(pass))) return [];
      return passes.length > 0 ? [{ blit, passes }] : [];
    });
  }

  /** Chooses the Blits of `time`; the uniform blocks of the passes it returns must be written before `run`. */
  update(time: number, width: number, height: number, maxTextureSize: number, capture = false) {
    this.time = time;
    this.named.clear();
    const live = this.atTime(time);
    if (!capture) {
      for (const [event, entry] of this.stored) {
        if (live.includes(event)) continue;
        entry.target.dispose();
        entry.scratch?.dispose();
        this.stored.delete(event);
      }
    }
    for (const event of live) {
      const w = textureSize(event.width, width, event.xRatio, maxTextureSize);
      const h = textureSize(event.height, height, event.yRatio, maxTextureSize);
      const entry = this.stored.get(event) ?? { event, target: renderTarget(event, w, h), cleared: false };
      if (entry.target.width !== w || entry.target.height !== h) {
        entry.target.setSize(w, h);
        entry.scratch?.setSize(w, h);
        entry.cleared = false;
        entry.content = undefined;
      }
      if (entry.content !== undefined && entry.content > time) {
        entry.cleared = false;
        entry.content = undefined;
      }
      this.stored.set(event, entry);
      this.named.set(event.id, entry);
    }
    this.active = activeVivifyBlits(this.blits, time).flatMap(({ blit, passes }) => {
      const source = this.named.get(blit.source);
      const externalSource = this.cameraSources.get(blit.source) ?? this.external.get(blit.source);
      if (source === undefined && externalSource === undefined && blit.source !== '_Main') return [];
      return blit.destinations.flatMap((name): FrameBlit[] => {
        const destination = this.named.get(name);
        if (destination === undefined && name !== '_Main') return [];
        // A stored single-frame capture always uses the event's exact song time.
        if (destination !== undefined && blit.duration <= 0 && blit.time !== time) return [];
        return [
          {
            order: blit.order,
            source,
            externalSource,
            destination,
            passes: passes.map((pass) => ({
              ...pass,
              offsets: new Uint32Array(pass.draw.shader.blocks.length),
              sourceWidth: source?.target.width ?? width,
              sourceHeight: source?.target.height ?? height,
              width: destination?.target.width ?? width,
              height: destination?.target.height ?? height,
            })),
          },
        ];
      });
    });
    return this.active.flatMap(({ passes }) => passes);
  }

  /** The textures of the materials that draw at `time`. */
  texturesAt(time: number) {
    return activeVivifyBlits(this.blits, time).flatMap(({ passes }) =>
      passes.flatMap((pass) => {
        pass.updateTextures(time);
        return pass.textures.map(({ uniform }) => uniform.value);
      }),
    );
  }

  private atTime(time: number) {
    return this.declarations.filter((event) => event.time <= time && time < (event.destroyed ?? Infinity));
  }

  /** Earlier frames needed by stored textures, in chronological order. */
  captureTimes(time: number, width: number, height: number, maxTextureSize: number) {
    if (this.declarations.length === 0) return [];
    const capturesAt = (at: number) =>
      this.atTime(at).flatMap((event) => {
        let last = -Infinity;
        for (const { blit } of this.blits) {
          if (blit.time > at || !blit.destinations.includes(event.id)) continue;
          const end = blit.time + blit.duration;
          if (blit.duration > 0 && end > at) continue;
          const sample = blit.duration > 0 ? Math.max(blit.time, end - FRAME_SECONDS) : blit.time;
          if (sample < event.time || sample >= at || sample <= last) continue;
          if (
            blit.source !== '_Main' &&
            !this.cameraNames.has(blit.source) &&
            !this.atTime(sample).some(({ id }) => id === blit.source)
          )
            continue;
          last = sample;
        }
        return Number.isFinite(last) ? [{ event, time: last }] : [];
      });
    const initial = capturesAt(time);
    const isCurrent = ({ event, time }: (typeof initial)[number]) => {
      const entry = this.stored.get(event);
      const w = textureSize(event.width, width, event.xRatio, maxTextureSize);
      const h = textureSize(event.height, height, event.yRatio, maxTextureSize);
      return entry?.content === time && entry.target.width === w && entry.target.height === h;
    };
    if (initial.every(isCurrent)) return [];

    const candidates = new Set<number>();
    let firstMissing = Infinity;
    const pending = [...initial];
    for (let capture = pending.pop(); capture !== undefined; capture = pending.pop()) {
      if (!isCurrent(capture)) firstMissing = Math.min(firstMissing, capture.time);
      if (!candidates.has(capture.time)) {
        candidates.add(capture.time);
        pending.push(...capturesAt(capture.time));
      }
    }
    // Earlier renders can overwrite cached results at later times.
    return [...candidates].filter((at) => at >= firstMissing).sort((a, b) => a - b);
  }

  /** Whether the map has a Blit at any time. */
  get hasBlits() {
    return this.blits.length > 0;
  }

  has(order: VivifyBlitOrder, mainOnly = false) {
    return this.active.some((step) => step.order === order && (!mainOnly || step.destination === undefined));
  }

  /** A target to draw into while `source` is read: 8 bit sRGB like the game's, so the shaders read and write linear. */
  target(source: Texture, width: number, height: number) {
    const target = this.targets[0].texture === source ? this.targets[1] : this.targets[0];
    target.setSize(width, height);
    return target;
  }

  /** Draws the Blits of `order` over `source` and returns the result. Changes the target and the clear colour. */
  run(
    order: VivifyBlitOrder,
    renderer: WebGLRenderer,
    source: Texture,
    width: number,
    height: number,
    copy: (renderer: WebGLRenderer, texture: Texture) => void,
  ) {
    let texture = source;
    this.clearNamed(renderer);
    for (const step of this.active) {
      if (step.order !== order) continue;
      const { source: namedSource, destination, passes } = step;
      const input = namedSource?.target.texture ?? step.externalSource ?? texture;
      const selfSource = namedSource !== undefined && namedSource === destination;
      const selfSample =
        destination !== undefined &&
        passes.some(({ textures }) => textures.some(({ name, is2D }) => is2D && name === destination.event.id));
      const temporary = destination !== undefined && (selfSource || selfSample);
      const target =
        destination === undefined
          ? this.target(texture, width, height)
          : temporary
            ? (destination.scratch ??= renderTarget(
                destination.event,
                destination.target.width,
                destination.target.height,
              ))
            : destination.target;
      renderer.setRenderTarget(target);
      if (passes.length === 0) {
        copy(renderer, input);
      } else if (temporary && !selfSource) {
        copy(renderer, destination.target.texture);
      } else if (destination === undefined || temporary) {
        renderer.setClearColor(0x000000, 1);
        renderer.clear(true, false, false);
      }
      // every pass reads the same source
      for (const pass of passes) {
        this.current = pass;
        pass.updateTextures(this.time);
        for (const { name, is2D, uniform, own, written } of pass.textures) {
          if (!is2D) continue;
          if (name === '_MainTex') uniform.value = input;
          else if (this.names.has(name)) {
            const named = this.texture(name);
            if (named !== undefined) uniform.value = named;
            else if (written.size === 0) uniform.value = own;
          }
        }
        const clamp = pass.draw.shader.clampOutput;
        if (clamp !== undefined) clamp.value = target.texture.type === UnsignedByteType;
        this.mesh.material = pass.draw.shader.material;
        renderer.render(this.scene, this.camera);
      }
      if (destination === undefined) texture = target.texture;
      else if (temporary) {
        destination.scratch = destination.target;
        destination.target = target;
      }
      if (destination !== undefined) destination.content = this.time;
    }
    return texture;
  }

  clearNamed(renderer: WebGLRenderer) {
    for (const entry of this.named.values()) {
      if (entry.cleared) continue;
      renderer.setRenderTarget(entry.target);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, false, false);
      entry.cleared = true;
    }
  }

  texture(name: string) {
    return this.grabs?.texture(name) ?? this.named.get(name)?.target.texture ?? this.external.get(name);
  }

  setExternalTextures(textures: ReadonlyMap<string, Texture>, cameraSources: ReadonlyMap<string, Texture> = textures) {
    this.external = textures;
    this.cameraSources = cameraSources;
  }

  setTexelSizes(values: VivifyValues, width: number, height: number) {
    values.clearNamedTexels();
    for (const name of this.grabNames ?? []) values.setNamedTexels(name, width, height);
    for (const name of this.external.keys()) values.setNamedTexels(name, width, height);
    for (const [name, { target }] of this.named) values.setNamedTexels(name, target.width, target.height);
  }

  dispose() {
    if (this.ownsGeometry) this.mesh.geometry.dispose();
    for (const target of this.targets) target.dispose();
    for (const entry of this.stored.values()) {
      entry.target.dispose();
      entry.scratch?.dispose();
    }
    this.named.clear();
    this.stored.clear();
  }
}
