// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/{bindings,resources,setup}.rs, changed for WebGL2/three.js
import {
  ClampToEdgeWrapping,
  CompressedArrayTexture,
  CompressedCubeTexture,
  CompressedTexture,
  CubeTexture,
  Data3DTexture,
  DataArrayTexture,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearMipmapNearestFilter,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapNearestFilter,
  NoColorSpace,
  RED_GREEN_RGTC2_Format,
  RED_RGTC1_Format,
  RedFormat,
  RepeatWrapping,
  RGB_BPTC_UNSIGNED_Format,
  RGBA_BPTC_Format,
  RGBA_S3TC_DXT1_Format,
  RGBA_S3TC_DXT5_Format,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
  UnsignedByteType,
  WebGLRenderTarget,
  type CompressedPixelFormat,
  type CompressedTextureMipmap,
  type Texture,
  type WebGLRenderer,
} from 'three';

import { decodeBcn } from '../game-stage/bcn';
import type { VivifyPack, VivifyProgram, VivifyTexture } from './pack';

type Reflection = VivifyProgram['reflection'];
type TextureSlot = Reflection['textures'][number];
type Level = VivifyTexture['levels'][number];

interface Sampling {
  filter: number;
  wrapU: number;
  wrapV: number;
  aniso: number;
}

const BLOCK_FORMATS: Partial<Record<VivifyTexture['format'], [CompressedPixelFormat, extension: string]>> = {
  Bc1: [RGBA_S3TC_DXT1_Format, 'WEBGL_compressed_texture_s3tc'],
  Bc3: [RGBA_S3TC_DXT5_Format, 'WEBGL_compressed_texture_s3tc'],
  Bc4: [RED_RGTC1_Format, 'EXT_texture_compression_rgtc'],
  Bc5: [RED_GREEN_RGTC2_Format, 'EXT_texture_compression_rgtc'],
  Bc6h: [RGB_BPTC_UNSIGNED_Format, 'EXT_texture_compression_bptc'],
  Bc7: [RGBA_BPTC_Format, 'EXT_texture_compression_bptc'],
};
const DECODED = { Bc1: 'bc1-rgba-unorm', Bc3: 'bc3-rgba-unorm', Bc5: 'bc5-rg-unorm', Bc7: 'bc7-rgba-unorm' } as const;

const wrapping = (mode: number) =>
  mode === 1 ? ClampToEdgeWrapping : mode === 2 || mode === 3 ? MirroredRepeatWrapping : RepeatWrapping;

function setSampling<T extends Texture>(texture: T, { filter, wrapU, wrapV, aniso }: Sampling, mipmapped: boolean) {
  texture.wrapS = wrapping(wrapU);
  texture.wrapT = wrapping(wrapV);
  texture.magFilter = filter === 0 ? NearestFilter : LinearFilter;
  if (!mipmapped) texture.minFilter = texture.magFilter;
  else if (filter === 0) texture.minFilter = NearestMipmapNearestFilter;
  else texture.minFilter = filter === 1 ? LinearMipmapNearestFilter : LinearMipmapLinearFilter;
  texture.anisotropy = filter >= 1 ? Math.min(Math.max(aniso, 1), 16) : 1;
  texture.generateMipmaps = false;
  // Unity stores the bottom row first, as WebGL wants it
  texture.flipY = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/** BC4 as the first half of BC5: the decoder has no BC4 of its own. */
function widenBc4(data: Uint8Array) {
  const out = new Uint8Array(data.length * 2);
  for (let i = 0; i < data.length; i += 8) out.set(data.subarray(i, i + 8), i * 2);
  return out;
}

function swapRedBlue(data: Uint8Array) {
  const out = data.slice();
  for (let i = 0; i < out.length; i += 4) {
    out[i] = data[i + 2] ?? 0;
    out[i + 2] = data[i] ?? 0;
  }
  return out;
}

/** The three.js texture of a bundle texture; throws where WebGL2 cannot show it. */
function createTexture(pack: VivifyPack, source: VivifyTexture, renderer: WebGLRenderer): Texture {
  const { format, width, height } = source;
  const block = BLOCK_FORMATS[format];
  // WebGL takes S3TC only with a multiple of 4 at level 0
  const native =
    block !== undefined &&
    width % 4 === 0 &&
    height % 4 === 0 &&
    renderer.extensions.has(block[1]) &&
    (!source.srgb || format === 'Bc7' || renderer.extensions.has('WEBGL_compressed_texture_s3tc_srgb'));
  const half = format === 'Rgba16f';
  const texels = (data: Level['data'], width: number, height: number) => {
    const bytes = pack.bytes(data);
    if (native) return bytes;
    if (format === 'Bc4') return decodeBcn('bc5-rg-unorm', widenBc4(bytes), width, height);
    if (format === 'Bc6h') throw new Error('BC6H is not supported on this device');
    if (format === 'Bgra8') return swapRedBlue(bytes);
    // a copy, because a Uint16Array needs its own alignment
    if (half) return new Uint16Array(bytes.slice().buffer);
    return block === undefined ? bytes : decodeBcn(DECODED[format as keyof typeof DECODED], bytes, width, height);
  };
  const mipmaps = (levels: Level[]) =>
    levels.map((level) => {
      // The pack reports the rounded BC block rectangle. WebGL allocates logical mip dimensions.
      const mipWidth = block === undefined ? level.width : Math.max(1, Math.floor(width / 2 ** level.level));
      const mipHeight = block === undefined ? level.height : Math.max(1, Math.floor(height / 2 ** level.level));
      return {
        data: texels(level.data, mipWidth, mipHeight) as Uint8Array<ArrayBuffer>,
        width: mipWidth,
        height: mipHeight,
      };
    });
  const face = (index: number) =>
    source.levels.filter((level) => level.face === index).sort((a, b) => a.level - b.level);
  const base = mipmaps(face(0));
  const [largest] = base;
  if (largest === undefined) throw new Error('the texture has no image');
  const type = half ? HalfFloatType : UnsignedByteType;
  const pixels = format === 'R8' ? RedFormat : format === 'Rg8' ? RGFormat : RGBAFormat;
  const upload = native ? block[0] : pixels;
  let texture: Texture;
  if (source.layers > 0 || source.faces === 6) {
    // three.js uploads RGBA through these classes too, and with mips
    if (!native && pixels !== RGBAFormat) throw new Error(`${format} arrays and cubes are not supported`);
    const images = Array.from({ length: Math.max(source.layers, source.faces) }, (_, i) =>
      i === 0 ? base : mipmaps(face(i)),
    );
    texture =
      source.layers > 0
        ? new CompressedArrayTexture(
            base.map((level, i) => ({ ...level, data: concat(images.map((image) => image[i]?.data)) })),
            width,
            height,
            source.layers,
            upload as CompressedPixelFormat,
            type,
          )
        : new CompressedCubeTexture(
            images.map((levels) => ({ width, height, mipmaps: levels })) as unknown as CompressedTextureMipmap[],
            upload as CompressedPixelFormat,
            type,
          );
  } else if (native) {
    texture = new CompressedTexture(base, width, height, block[0]);
  } else {
    texture = new DataTexture(largest.data, width, height, pixels, type);
    if (base.length > 1) texture.mipmaps = base;
  }
  texture.colorSpace = source.srgb ? SRGBColorSpace : NoColorSpace;
  return setSampling(
    texture,
    { filter: source.filter, wrapU: source.wrap_u, wrapV: source.wrap_v, aniso: source.aniso },
    base.length > 1,
  );
}

/** A RenderTexture asset and what is in it now. */
export interface VivifyRenderTexture {
  /** In the pack's textures. */
  index: number;
  target: WebGLRenderTarget;
  /** It holds a depth buffer, which the shaders read as red. */
  depthOnly: boolean;
  /** Quantization after a camera copy for Unity's signed normalized formats. */
  signedNormalized?: number;
  /** Unity GraphicsFormat of the original target. */
  colorFormat?: number;
  /** The song time of the picture in it, NO_PICTURE for none. */
  content: number;
  /** Who drew it. */
  owner?: object;
  /** The larger, the later it was needed. */
  used: number;
}

/** The content of a RenderTexture that is black. */
export const NO_PICTURE = -1e9;

const renderTextures = new WeakMap<Texture, VivifyRenderTexture>();

/** The RenderTexture asset that a texture of a material shows, if it is one. */
export const vivifyRenderTexture = (texture: Texture) => renderTextures.get(texture);

function createRenderTexture(index: number, source: VivifyTexture): VivifyRenderTexture {
  const { color_format: colorFormat, depth_bits: depthBits } = source.render_target as {
    color_format: number;
    depth_bits: number;
  };
  const depthOnly = colorFormat === 0 && depthBits > 0;
  const filter = source.filter === 0 ? NearestFilter : LinearFilter;
  const target = new WebGLRenderTarget(source.width, source.height, {
    format: depthOnly ? RedFormat : RGBAFormat,
    type: [12, 28, 52].includes(colorFormat)
      ? FloatType
      : depthOnly || source.format === 'Rgba16f'
        ? HalfFloatType
        : UnsignedByteType,
    colorSpace: source.srgb ? SRGBColorSpace : NoColorSpace,
    minFilter: filter,
    magFilter: filter,
    wrapS: wrapping(source.wrap_u),
    wrapT: wrapping(source.wrap_v),
    // the cameras draw into a target of their own, which has the depth
    depthBuffer: false,
  });
  const entry = {
    index,
    target,
    depthOnly,
    colorFormat,
    signedNormalized: colorFormat === 12 ? 127 : colorFormat === 28 ? 32767 : 0,
    content: NO_PICTURE,
    used: 0,
  };
  renderTextures.set(target.texture, entry);
  return entry;
}

function concat(parts: (Uint8Array | undefined)[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + (part?.length ?? 0), 0));
  let at = 0;
  for (const part of parts) {
    if (part === undefined) continue;
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const DEFAULT_SAMPLING: Sampling = { filter: 1, wrapU: 0, wrapV: 0, aniso: 1 };

/** Unity's built-in textures. The coloured ones are sRGB, so gray samples as 0.212. */
const DEFAULT_COLORS: Partial<Record<string, readonly [rgba: number[], srgb: boolean]>> = {
  white: [[255, 255, 255, 255], true],
  black: [[0, 0, 0, 0], true],
  red: [[255, 0, 0, 0], true],
  gray: [[127, 127, 127, 127], true],
  grey: [[127, 127, 127, 127], true],
  linearGray: [[127, 127, 127, 127], false],
  linearGrey: [[127, 127, 127, 127], false],
  bump: [[127, 127, 255, 255], false],
};

/** `name` is undefined for a slot that is not a property of the shader. */
function createDefault(dim: TextureSlot['dim'], name: string | undefined): Texture {
  const onePixel = ([rgba, srgb]: readonly [rgba: number[], srgb: boolean]) => {
    const texture = new DataTexture(new Uint8Array(rgba), 1, 1);
    texture.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    return texture;
  };
  if (dim === 'D2') return onePixel(DEFAULT_COLORS[name ?? ''] ?? [[0, 0, 0, 0], true]);
  if (dim === 'Cube') {
    // Unity fills an empty cube property with gray if it names no built-in colour, but not an engine global
    const color: readonly [number[], boolean] =
      name === undefined ? [[0, 0, 0, 0], false] : (DEFAULT_COLORS[name] ?? [[127, 127, 127, 127], true]);
    const cube = new CubeTexture(Array.from({ length: 6 }, () => onePixel(color)));
    cube.colorSpace = color[1] ? SRGBColorSpace : NoColorSpace;
    return cube;
  }
  const white = new Uint8Array(4).fill(255);
  return dim === 'D3' ? new Data3DTexture(white, 1, 1, 1) : new DataArrayTexture(white, 1, 1, 1);
}

const textureDim = ({ layers, faces }: VivifyTexture): TextureSlot['dim'] =>
  layers > 0 ? 'D2Array' : faces === 6 ? 'Cube' : 'D2';

/** The textures of one pack on one renderer, made when a material first asks for them. */
export class VivifyTextures {
  readonly problems: string[] = [];
  readonly all = new Set<Texture>();

  private readonly bundled = new Map<number, Texture | null>();
  private readonly targets: WebGLRenderTarget[] = [];
  private readonly defaults = new Map<string, Texture>();
  private readonly resampled = new Map<string, Texture>();
  private readonly anisotropies = new Map<Texture, number>();
  private anisotropicMode = -1;

  constructor(
    private readonly pack: VivifyPack,
    private readonly renderer: WebGLRenderer,
  ) {}

  /** QualitySettings.anisotropicFiltering: Disable, Enable per texture, ForceEnable. */
  setAnisotropicFiltering(mode: number) {
    mode = Math.min(2, Math.max(0, Math.trunc(mode)));
    if (mode === this.anisotropicMode && this.anisotropies.size === this.all.size) return;
    for (const texture of this.all) {
      const own = this.anisotropies.get(texture) ?? texture.anisotropy;
      this.anisotropies.set(texture, own);
      const mipmapped = texture.minFilter !== NearestFilter && texture.minFilter !== LinearFilter;
      const maximum = this.renderer.capabilities.getMaxAnisotropy();
      const next = mode === 0 || !mipmapped ? 1 : Math.min(maximum, mode === 2 ? Math.max(9, own) : own);
      if (texture.anisotropy !== next) {
        texture.anisotropy = next;
        texture.needsUpdate = true;
      }
    }
    this.anisotropicMode = mode;
  }

  /**
   * What a material shows in a texture slot, sampled with the sampler that the shader combines it with. `written` is
   * the texture that an event puts there.
   */
  resolve(reflection: Reflection, slot: TextureSlot, sampler: number | null, material: number, written?: number) {
    const texture = this.lookup(slot, material, written);
    if (sampler === null || sampler === slot.sampler_binding) return texture;
    const inline = reflection.samplers.find(({ binding }) => binding === sampler);
    if (inline !== undefined) {
      const { packed } = inline;
      return this.resample(texture, {
        filter: packed & 3,
        wrapU: (packed >> 2) & 3,
        wrapV: (packed >> 4) & 3,
        aniso: 1,
      });
    }
    // the sampler of another texture of the shader
    const owner = reflection.textures.find(({ sampler_binding: binding }) => binding === sampler);
    const source = owner === undefined ? undefined : this.bundledTexture(owner, material);
    if (source === undefined) return this.resample(texture, DEFAULT_SAMPLING);
    const { filter, wrap_u: wrapU, wrap_v: wrapV, aniso } = source;
    return this.resample(texture, { filter, wrapU, wrapV, aniso });
  }

  private bundledTexture({ name, dim }: TextureSlot, material: number, written?: number) {
    const own = this.pack.materials[material]?.textures.find((entry) => entry.name === name)?.texture ?? -1;
    const source = this.pack.textures[written ?? own];
    return source !== undefined && textureDim(source) === dim ? source : undefined;
  }

  /** A cubemap of the pack, for a reflection probe. */
  cubemap(index: number) {
    const source = this.pack.textures[index];
    return source !== undefined && textureDim(source) === 'Cube' ? this.load(source, index) : null;
  }

  /** A RenderTexture that a material shows; undefined before one does. */
  renderTexture(index: number) {
    const texture = this.bundled.get(index);
    return texture == null ? undefined : vivifyRenderTexture(texture);
  }

  private load(source: VivifyTexture, index: number) {
    let texture = this.bundled.get(index);
    if (texture === undefined) {
      texture = this.create(source, index);
      this.bundled.set(index, texture);
    }
    return texture;
  }

  private lookup(slot: TextureSlot, material: number, written?: number) {
    const source = this.bundledTexture(slot, material, written) ?? this.bundledTexture(slot, material);
    if (source !== undefined) {
      const texture = this.load(source, this.pack.textures.indexOf(source));
      if (texture !== null) return texture;
    }
    const shader = this.pack.shaders[this.pack.materials[material]?.shader ?? -1];
    const prop =
      slot.dim === 'D2' || slot.dim === 'Cube' ? shader?.props.find(({ name }) => name === slot.name) : undefined;
    const color = prop === undefined ? undefined : (prop.default_texture ?? '');
    const key = `${slot.dim} ${color ?? '-'}`;
    let texture = this.defaults.get(key);
    if (texture === undefined) {
      texture = setSampling(createDefault(slot.dim, color), DEFAULT_SAMPLING, false);
      this.defaults.set(key, texture);
      this.all.add(texture);
    }
    return texture;
  }

  private create(source: VivifyTexture, index: number) {
    if (source.levels.length === 0) {
      if (source.render_target === null || textureDim(source) !== 'D2') return null;
      const { target } = createRenderTexture(index, source);
      this.targets.push(target);
      return target.texture;
    }
    try {
      const texture = createTexture(this.pack, source, this.renderer);
      this.all.add(texture);
      return texture;
    } catch (error) {
      this.problems.push(`texture ${source.name}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** three.js keeps the sampler state in the texture, so another state is another texture. */
  private resample(texture: Texture, sampling: Sampling) {
    // three.js cannot clone this class, and the clone of a target's texture has no picture
    if (texture instanceof CompressedCubeTexture || renderTextures.has(texture)) return texture;
    const mipmapped = texture.minFilter !== NearestFilter && texture.minFilter !== LinearFilter;
    const next = setSampling(texture.clone(), sampling, mipmapped);
    const same =
      next.wrapS === texture.wrapS &&
      next.wrapT === texture.wrapT &&
      next.minFilter === texture.minFilter &&
      next.magFilter === texture.magFilter &&
      next.anisotropy === texture.anisotropy;
    if (same) return texture;
    const key = `${String(texture.id)} ${Object.values(sampling).join(' ')}`;
    const known = this.resampled.get(key);
    if (known !== undefined) return known;
    this.resampled.set(key, next);
    this.all.add(next);
    return next;
  }

  dispose() {
    for (const target of this.targets) target.dispose();
    for (const texture of this.all) texture.dispose();
    this.all.clear();
  }
}
