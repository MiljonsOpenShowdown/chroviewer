import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  CustomBlending,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  MaxEquation,
  Mesh,
  OneFactor,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
  Vector4,
  ZeroFactor,
  PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
  WebGLRenderTarget,
  type IUniform,
} from 'three';

import { useGameBloomFormat } from '../bloom-format';
import type { EnvironmentBackgroundGradient } from '../environment/environment-runtime';
import { GAME_FOG_PARAMS, type FogParams } from '../fog-math';
import type { RendererLook } from '../look';
import { FOG_AFTER_BLUR_LAYER, FOG_BEFORE_BLUR_LAYER } from '../mirror/planar-mirror';
import {
  BLOOMFOG_DOWNSAMPLE_FRAG,
  BLOOMFOG_FINAL_UPSAMPLE_FRAG,
  BLOOMFOG_UPSAMPLE_FRAG,
  CAPTURE_FRAG,
  CAPTURE_VERT,
  FULLSCREEN_VERT,
  SKY_GRADIENT_FRAG,
  SKY_GRADIENT_VERT,
} from '../shaders/passes';
import {
  BLOOMFOG_CAPTURE_FOV,
  BLOOMFOG_CAPTURE_SIZE,
  BLOOMFOG_LINE_WIDTH,
  bloomfogPyramidLayout,
  bloomfogUpsampleWeights,
} from './blur-math';
import { GameFrame, type GameFrameUniforms } from './game-frame';
import { GAME_FOG_FOV, GAME_LINE_WIDTH, gameFogUpsampleWeights, gameLineMask } from './game-math';
import {
  GAME_CAPTURE_FRAG,
  GAME_CAPTURE_VERT,
  GAME_FOG_DOWNSAMPLE_FRAG,
  GAME_FOG_FINAL_UPSAMPLE_FRAG,
  GAME_FOG_UPSAMPLE_FRAG,
  GAME_SKY_GRADIENT_FRAG,
} from './game-shaders';
import { createLightQuadScratch, writeLightQuad, type LightSegment, type Mat16 } from './light-quads';
import { uint32PrefixEqual } from './output-cache';

/** The game look adds its per view values, so every material that spreads these gets them. */
export interface FogUniforms extends Partial<GameFrameUniforms> {
  _BloomPrePassTexture: { value: Texture };
  _CustomFogTextureToScreenRatio: { value: Vector2 };
  _CustomFogOffset: { value: number };
  _CustomFogAttenuation: { value: number };
  _CustomFogHeightFogStartY: { value: number };
  _CustomFogHeightFogHeight: { value: number };
}

/** Adds light to the finished fog texture. */
export interface FogGlow {
  draw(renderer: WebGLRenderer, camera: PerspectiveCamera, projection: Matrix4, fog: WebGLRenderTarget): void;
}

const MASK_X = [
  0, 0, 11, 27, 44, 65, 87, 109, 134, 156, 180, 201, 219, 236, 250, 255, 255, 255, 250, 236, 220, 201, 180, 157, 134,
  110, 87, 64, 44, 27, 11, 0,
];
const maskY = (y: number) => (y === 0 || y === 31 ? 0 : y === 1 ? 134 : y === 30 ? 186 : 255);

function buildAlphaMask() {
  const data = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const index = (y * 32 + x) * 4;
      data[index] = data[index + 1] = data[index + 2] = 255;
      data[index + 3] = Math.round(((MASK_X[x] ?? 0) * maskY(y)) / 255);
    }
  }
  const texture = new DataTexture(data, 32, 32, RGBAFormat);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

function fullscreenTriangle() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return geometry;
}

function renderTarget(width: number, height: number) {
  return new WebGLRenderTarget(width, height, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer: false,
  });
}

function passMaterial(fragmentShader: string, uniforms: ShaderMaterial['uniforms']) {
  return new ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
  });
}

type BloomfogSampleUniforms = ShaderMaterial['uniforms'] & {
  _SourceTex: IUniform<Texture>;
  _BloomTex: IUniform<Texture>;
  _SourceTexelSize: IUniform<Vector2>;
  _SampleScale: IUniform<number>;
  _CombineSrc: IUniform<number>;
  _CombineDst: IUniform<number>;
};

const INITIAL_QUAD_CAPACITY = 256;

function quadBuffers(capacity: number) {
  const positions = new Float32Array(capacity * 12);
  const viewPositions = new Float32Array(capacity * 12);
  const colors = new Float32Array(capacity * 16);
  const uvs = new Float32Array(capacity * 12);
  return {
    positions,
    viewPositions,
    colors,
    uvs,
    positionBits: new Uint32Array(positions.buffer),
    viewPositionBits: new Uint32Array(viewPositions.buffer),
    colorBits: new Uint32Array(colors.buffer),
    uvBits: new Uint32Array(uvs.buffer),
  };
}

type QuadBuffers = ReturnType<typeof quadBuffers>;

function bindQuadGeometry(geometry: BufferGeometry, buffers: QuadBuffers, capacity: number) {
  const index = new Uint32Array(capacity * 6);
  for (let i = 0; i < capacity; i++) {
    const vertex = i * 4;
    index.set([vertex, vertex + 1, vertex + 2, vertex + 2, vertex + 3, vertex], i * 6);
  }
  const attribute = (name: string, array: Float32Array, itemSize: number) => {
    const attribute = new BufferAttribute(array, itemSize);
    attribute.setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
    return attribute;
  };
  const attributes = {
    positions: attribute('position', buffers.positions, 3),
    viewPositions: attribute('viewPos', buffers.viewPositions, 3),
    colors: attribute('quadColor', buffers.colors, 4),
    uvs: attribute('uv3', buffers.uvs, 3),
  };
  geometry.setIndex(new BufferAttribute(index, 1));
  geometry.setDrawRange(0, 0);
  return attributes;
}

function uploadQuadAttribute(attribute: BufferAttribute, array: Float32Array, quadCount: number) {
  attribute.array = array;
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, quadCount * 4 * attribute.itemSize);
  attribute.needsUpdate = true;
}

export class BloomfogPipeline {
  readonly fogUniforms: FogUniforms;
  /** Per view values of the game look; null in the classic look. */
  readonly gameFrame: GameFrame | null;

  private hasGameFormat = false;
  private readonly raw: WebGLRenderTarget;
  private readonly downs: WebGLRenderTarget[];
  private readonly ups: WebGLRenderTarget[];
  private readonly prepass: WebGLRenderTarget;

  private readonly captureScene = new Scene();
  private readonly passScene = new Scene();
  private readonly passCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly fsMesh: Mesh;
  private readonly captureMesh: Mesh;
  private readonly quadGeometry = new BufferGeometry();
  private alphaMask: Texture;
  private readonly captureUniforms: {
    _BloomfogAlphaMask: IUniform<Texture>;
    _CaptureFalloff: IUniform<number>;
    _CaptureOffset: IUniform<number>;
  };

  private quadCapacity = INITIAL_QUAD_CAPACITY;
  private uploadedQuads = quadBuffers(this.quadCapacity);
  private pendingQuads = quadBuffers(this.quadCapacity);
  private quadAttributes = bindQuadGeometry(this.quadGeometry, this.uploadedQuads, this.quadCapacity);

  private readonly addCaptureMaterial: ShaderMaterial;
  private readonly maxCaptureMaterial: ShaderMaterial;
  private readonly downsampleMaterial: ShaderMaterial;
  private readonly upsampleMaterial: ShaderMaterial;
  private readonly finalUpsampleMaterial: ShaderMaterial;
  private readonly gradientMaterial: ShaderMaterial;
  private gradient: EnvironmentBackgroundGradient | null = null;
  private gradientTexture: DataTexture | null = null;
  private readonly gradientUniforms = {
    _GradientTex: { value: this.gradientTexture },
    _InverseProjectionMatrix: { value: new Matrix4() },
    _CameraToWorldMatrix: { value: new Matrix4() },
    _Color: { value: new Vector4(1, 1, 1, 1) },
  };
  private readonly cachedGradientCamera = new Float64Array(32);
  private readonly nextGradientCamera = new Float64Array(32);
  private readonly downsampleUniforms: {
    _SourceTex: IUniform<Texture>;
    _SourceTexelSize: IUniform<Vector2>;
  };
  private readonly upsampleUniforms: BloomfogSampleUniforms;
  private readonly finalUpsampleUniforms: BloomfogSampleUniforms & {
    _GlobalIntensityTex: IUniform<Texture>;
    _AutoExposureLimit: IUniform<number>;
    _LegacyAutoExposure: IUniform<number>;
  };

  private readonly clearColorTmp = new Color();
  private readonly captureProjection = new Matrix4();
  private readonly lightQuadScratch = createLightQuadScratch();
  // prepass holds this renderer's output for the cached inputs below; null means it must be redrawn
  private cachedRenderer: WebGLRenderer | null = null;
  private cachedQuadCount = -1;
  private cachedAdditiveQuadCount = -1;
  private cachedAutoExposureLimit = Number.NaN;
  private disposed = false;
  private captureSize: number;
  // Game look: the reflection has its own, smaller fog at half the size
  private reflection: BloomfogPipeline | null = null;
  private fogScene: Scene | null = null;
  private glow: FogGlow | null = null;
  private readonly fogObjectCamera: PerspectiveCamera | null;
  private black: DataTexture | null;

  constructor(
    captureSize = BLOOMFOG_CAPTURE_SIZE,
    private readonly look: RendererLook = 'classic',
    private readonly main?: BloomfogPipeline,
  ) {
    const game = look === 'game';
    this.captureSize = captureSize;
    this.alphaMask = game ? gameLineMask() : buildAlphaMask();
    this.captureUniforms = {
      _BloomfogAlphaMask: { value: this.alphaMask },
      _CaptureFalloff: { value: GAME_FOG_PARAMS.attenuation },
      _CaptureOffset: { value: GAME_FOG_PARAMS.offset },
    };
    this.fogObjectCamera = game ? new PerspectiveCamera() : null;
    if (this.fogObjectCamera !== null) {
      this.fogObjectCamera.matrixAutoUpdate = false;
      this.fogObjectCamera.matrixWorldAutoUpdate = false;
    }
    this.black = game ? new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat) : null;
    if (this.black !== null) this.black.needsUpdate = true;
    const layout = bloomfogPyramidLayout(captureSize);
    this.raw = renderTarget(captureSize, captureSize);
    this.downs = layout.levels.map(({ width, height }) => renderTarget(width, height));
    this.ups = layout.levels.map(({ width, height }) => renderTarget(width, height));
    this.prepass = renderTarget(captureSize, captureSize);
    this.downsampleUniforms = {
      _SourceTex: { value: this.raw.texture },
      _SourceTexelSize: { value: new Vector2() },
    };
    this.upsampleUniforms = {
      _SourceTex: { value: this.raw.texture },
      _BloomTex: { value: this.raw.texture },
      _SourceTexelSize: { value: new Vector2() },
      _SampleScale: { value: layout.sampleScale },
      _CombineSrc: { value: 1 },
      _CombineDst: { value: 1 },
    };
    this.finalUpsampleUniforms = {
      _SourceTex: { value: this.raw.texture },
      _BloomTex: { value: this.raw.texture },
      _SourceTexelSize: { value: new Vector2() },
      _SampleScale: { value: layout.sampleScale },
      _CombineSrc: { value: 1 },
      _CombineDst: { value: 1 },
      _GlobalIntensityTex: { value: this.downs.at(-1)?.texture ?? this.raw.texture },
      _AutoExposureLimit: { value: GAME_FOG_PARAMS.autoExposureLimit },
      _LegacyAutoExposure: { value: 0 },
    };
    if (!game) this.loadAlphaMask();

    this.gameFrame = main?.gameFrame ?? (game ? new GameFrame() : null);
    this.fogUniforms = main?.fogUniforms ?? {
      _BloomPrePassTexture: { value: this.prepass.texture },
      _CustomFogTextureToScreenRatio: { value: new Vector2(1, 1) },
      _CustomFogOffset: { value: GAME_FOG_PARAMS.offset },
      _CustomFogAttenuation: { value: GAME_FOG_PARAMS.attenuation },
      _CustomFogHeightFogStartY: { value: GAME_FOG_PARAMS.startY },
      _CustomFogHeightFogHeight: { value: GAME_FOG_PARAMS.height },
      ...this.gameFrame?.uniforms,
    };

    const captureMaterial = (blendEquation: typeof AddEquation | typeof MaxEquation) =>
      new ShaderMaterial({
        vertexShader: game ? GAME_CAPTURE_VERT : CAPTURE_VERT,
        fragmentShader: game ? GAME_CAPTURE_FRAG : CAPTURE_FRAG,
        uniforms: this.captureUniforms,
        side: DoubleSide,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        blending: CustomBlending,
        blendEquation,
        blendSrc: OneFactor,
        blendDst: OneFactor,
        blendEquationAlpha: blendEquation,
        blendSrcAlpha: ZeroFactor,
        blendDstAlpha: ZeroFactor,
      });
    this.addCaptureMaterial = captureMaterial(AddEquation);
    this.maxCaptureMaterial = captureMaterial(MaxEquation);
    this.downsampleMaterial = passMaterial(
      game ? GAME_FOG_DOWNSAMPLE_FRAG : BLOOMFOG_DOWNSAMPLE_FRAG,
      this.downsampleUniforms,
    );
    this.upsampleMaterial = passMaterial(game ? GAME_FOG_UPSAMPLE_FRAG : BLOOMFOG_UPSAMPLE_FRAG, this.upsampleUniforms);
    if (main !== undefined) this.upsampleMaterial.defines.BOX_UPSAMPLE = 1;
    this.finalUpsampleMaterial = passMaterial(
      game ? GAME_FOG_FINAL_UPSAMPLE_FRAG : BLOOMFOG_FINAL_UPSAMPLE_FRAG,
      this.finalUpsampleUniforms,
    );
    this.gradientMaterial = new ShaderMaterial({
      vertexShader: SKY_GRADIENT_VERT,
      fragmentShader: game ? GAME_SKY_GRADIENT_FRAG : SKY_GRADIENT_FRAG,
      uniforms: this.gradientUniforms,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendEquationAlpha: AddEquation,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
    });

    this.captureMesh = new Mesh(this.quadGeometry, [this.addCaptureMaterial, this.maxCaptureMaterial]);
    this.captureMesh.frustumCulled = false;
    this.captureScene.add(this.captureMesh);

    this.fsMesh = new Mesh(fullscreenTriangle(), this.downsampleMaterial);
    this.fsMesh.frustumCulled = false;
    this.passScene.add(this.fsMesh);
  }

  private loadAlphaMask() {
    new TextureLoader().load(`${import.meta.env.BASE_URL}environments/textures/bloomfog-alpha-mask.png`, (texture) => {
      if (this.disposed) {
        texture.dispose();
        return;
      }
      texture.minFilter = LinearFilter;
      texture.magFilter = LinearFilter;
      const previous = this.alphaMask;
      this.alphaMask = texture;
      this.captureUniforms._BloomfogAlphaMask.value = texture;
      previous.dispose();
      this.invalidate();
    });
  }

  setCaptureSize(captureSize: number) {
    if (captureSize === this.captureSize) return;
    this.captureSize = captureSize;
    const layout = bloomfogPyramidLayout(captureSize);
    this.raw.setSize(captureSize, captureSize);
    this.prepass.setSize(captureSize, captureSize);
    while (this.downs.length > layout.levels.length) this.downs.pop()?.dispose();
    while (this.ups.length > layout.levels.length) this.ups.pop()?.dispose();
    while (this.downs.length < layout.levels.length) this.downs.push(renderTarget(1, 1));
    while (this.ups.length < layout.levels.length) this.ups.push(renderTarget(1, 1));
    this.hasGameFormat = false;
    layout.levels.forEach((level, index) => {
      this.downs[index]?.setSize(level.width, level.height);
      this.ups[index]?.setSize(level.width, level.height);
    });
    this.upsampleUniforms._SampleScale.value = layout.sampleScale;
    this.finalUpsampleUniforms._SampleScale.value = layout.sampleScale;
    this.finalUpsampleUniforms._GlobalIntensityTex.value = this.downs.at(-1)?.texture ?? this.raw.texture;
    this.invalidate();
    this.reflection?.setCaptureSize(captureSize / 2);
  }

  private ensureCapacity(count: number) {
    if (count <= this.quadCapacity) return;
    let capacity = this.quadCapacity;
    while (capacity < count) capacity *= 2;
    this.quadGeometry.dispose();
    this.quadCapacity = capacity;
    this.uploadedQuads = quadBuffers(capacity);
    this.pendingQuads = quadBuffers(capacity);
    this.quadAttributes = bindQuadGeometry(this.quadGeometry, this.uploadedQuads, capacity);
    this.invalidate();
  }

  private writeQuads(lights: readonly LightSegment[], view: Mat16, projection: Mat16) {
    this.ensureCapacity(lights.length);
    const pending = this.pendingQuads;
    let quadCount = 0;
    let additiveQuadCount = 0;
    for (const blendMode of ['add', 'max']) {
      for (const light of lights) {
        if ((light.blendMode ?? 'max') !== blendMode) continue;
        const written = writeLightQuad(
          light,
          view,
          projection,
          this.look === 'game' ? GAME_LINE_WIDTH : BLOOMFOG_LINE_WIDTH,
          pending.positions,
          pending.viewPositions,
          pending.colors,
          pending.uvs,
          quadCount,
          this.lightQuadScratch,
          this.look,
        );
        if (written) quadCount++;
      }
      if (blendMode === 'add') additiveQuadCount = quadCount;
    }
    return { quadCount, additiveQuadCount };
  }

  private outputMatches(renderer: WebGLRenderer, quadCount: number, additiveQuadCount: number) {
    if (renderer !== this.cachedRenderer) return false;
    if (quadCount !== this.cachedQuadCount || additiveQuadCount !== this.cachedAdditiveQuadCount) return false;
    if (!Object.is(Math.fround(this.finalUpsampleUniforms._AutoExposureLimit.value), this.cachedAutoExposureLimit)) {
      return false;
    }
    if (this.gradientTexture !== null) {
      for (let index = 0; index < 32; index++) {
        if (this.nextGradientCamera[index] !== this.cachedGradientCamera[index]) return false;
      }
    }
    const uploaded = this.uploadedQuads;
    const pending = this.pendingQuads;
    return (
      uint32PrefixEqual(uploaded.positionBits, pending.positionBits, quadCount * 12) &&
      uint32PrefixEqual(uploaded.viewPositionBits, pending.viewPositionBits, quadCount * 12) &&
      uint32PrefixEqual(uploaded.colorBits, pending.colorBits, quadCount * 16) &&
      uint32PrefixEqual(uploaded.uvBits, pending.uvBits, quadCount * 12)
    );
  }

  private uploadQuadOutput(quadCount: number, additiveQuadCount: number) {
    const uploaded = this.pendingQuads;
    this.pendingQuads = this.uploadedQuads;
    this.uploadedQuads = uploaded;
    uploadQuadAttribute(this.quadAttributes.positions, uploaded.positions, quadCount);
    uploadQuadAttribute(this.quadAttributes.viewPositions, uploaded.viewPositions, quadCount);
    uploadQuadAttribute(this.quadAttributes.colors, uploaded.colors, quadCount);
    uploadQuadAttribute(this.quadAttributes.uvs, uploaded.uvs, quadCount);
    this.quadGeometry.setDrawRange(0, quadCount * 6);
    this.quadGeometry.clearGroups();
    if (additiveQuadCount > 0) this.quadGeometry.addGroup(0, additiveQuadCount * 6, 0);
    const maxQuadCount = quadCount - additiveQuadCount;
    if (maxQuadCount > 0) this.quadGeometry.addGroup(additiveQuadCount * 6, maxQuadCount * 6, 1);
  }

  private commitOutput(renderer: WebGLRenderer, quadCount: number, additiveQuadCount: number) {
    this.cachedRenderer = renderer;
    this.cachedQuadCount = quadCount;
    this.cachedAdditiveQuadCount = additiveQuadCount;
    this.cachedAutoExposureLimit = Math.fround(this.finalUpsampleUniforms._AutoExposureLimit.value);
    this.cachedGradientCamera.set(this.nextGradientCamera);
  }

  private renderGradientPass(renderer: WebGLRenderer) {
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.fsMesh.material = this.gradientMaterial;
    renderer.setRenderTarget(this.prepass);
    renderer.render(this.passScene, this.passCamera);
    renderer.autoClear = previousAutoClear;
    renderer.setRenderTarget(previousTarget);
  }

  private clearPrepass(renderer: WebGLRenderer) {
    const previousTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColorTmp);
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.prepass);
    renderer.clear(true, false, false);
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(this.clearColorTmp, previousClearAlpha);
  }

  setBackgroundGradient(gradient: EnvironmentBackgroundGradient | null) {
    this.gradient = gradient;
    this.reflection?.setBackgroundGradient(gradient);
    this.gradientTexture?.dispose();
    this.gradientTexture = null;
    this.gradientUniforms._GradientTex.value = null;
    if (gradient !== null) {
      const texture = new DataTexture(new Uint8Array(gradient.ramp), gradient.ramp.length / 4, 1, RGBAFormat);
      texture.colorSpace = SRGBColorSpace;
      texture.minFilter = LinearFilter;
      texture.magFilter = LinearFilter;
      texture.wrapS = ClampToEdgeWrapping;
      texture.wrapT = ClampToEdgeWrapping;
      texture.needsUpdate = true;
      this.gradientTexture = texture;
      this.gradientUniforms._GradientTex.value = texture;
      const tint = new Color(gradient.tint[0], gradient.tint[1], gradient.tint[2]).convertSRGBToLinear();
      this.gradientUniforms._Color.value.set(tint.r, tint.g, tint.b, gradient.tint[3]);
    }
    this.invalidate();
  }

  /** Game look: the gradient's live tint (linear). */
  setGradientTint(tint: Color) {
    const color = this.gradientUniforms._Color.value;
    if (color.x !== tint.r || color.y !== tint.g || color.z !== tint.b) {
      color.set(tint.r, tint.g, tint.b, color.w);
      this.invalidate();
    }
    this.reflection?.setGradientTint(tint);
  }

  setFogParams(params: FogParams) {
    const legacyAutoExposure = params.legacyAutoExposure === true ? 1 : 0;
    const captureChanged =
      this.captureUniforms._CaptureOffset.value !== params.offset ||
      this.captureUniforms._CaptureFalloff.value !== params.attenuation ||
      this.finalUpsampleUniforms._AutoExposureLimit.value !== params.autoExposureLimit ||
      this.finalUpsampleUniforms._LegacyAutoExposure.value !== legacyAutoExposure;
    this.fogUniforms._CustomFogOffset.value = params.offset;
    this.fogUniforms._CustomFogAttenuation.value = params.attenuation;
    this.fogUniforms._CustomFogHeightFogStartY.value = params.startY;
    this.fogUniforms._CustomFogHeightFogHeight.value = params.height;
    this.captureUniforms._CaptureOffset.value = params.offset;
    this.captureUniforms._CaptureFalloff.value = params.attenuation;
    this.finalUpsampleUniforms._AutoExposureLimit.value = params.autoExposureLimit;
    this.finalUpsampleUniforms._LegacyAutoExposure.value = legacyAutoExposure;
    if (captureChanged) this.invalidate();
    this.reflection?.setFogParams(params);
  }

  invalidate() {
    this.cachedRenderer = null;
    this.reflection?.invalidate();
  }

  /**
   * Game look: the scene whose objects on the two fog layers are also drawn into the fog, or null without any. Such
   * objects can move freely, so the fog is then drawn every frame.
   */
  setFogScene(scene: Scene | null) {
    this.fogScene = scene;
    this.reflection?.setFogScene(scene);
    this.invalidate();
  }

  /**
   * The glow of a video screen, which changes every frame, so the fog is then drawn every frame. The smaller fog of the
   * broadcast preset goes without.
   */
  setGlow(glow: FogGlow | null) {
    if (glow === this.glow) return;
    this.glow = glow;
    this.invalidate();
  }

  /** The fog of the mirrored view. The game look has a smaller fog for it, so both stay cached. */
  renderReflection(renderer: WebGLRenderer, camera: PerspectiveCamera, lights: readonly LightSegment[]) {
    if (this.look === 'classic') {
      this.render(renderer, camera, lights);
      return;
    }
    if (this.reflection === null) {
      this.reflection = new BloomfogPipeline(this.captureSize / 2, this.look, this);
      this.reflection.setFogParams({
        autoExposureLimit: this.finalUpsampleUniforms._AutoExposureLimit.value,
        legacyAutoExposure: this.finalUpsampleUniforms._LegacyAutoExposure.value === 1,
        offset: this.fogUniforms._CustomFogOffset.value,
        attenuation: this.fogUniforms._CustomFogAttenuation.value,
        startY: this.fogUniforms._CustomFogHeightFogStartY.value,
        height: this.fogUniforms._CustomFogHeightFogHeight.value,
      });
      this.reflection.setBackgroundGradient(this.gradient);
      this.reflection.setFogScene(this.fogScene);
    }
    this.reflection.render(renderer, camera, lights);
  }

  withoutPrePass(draw: () => void) {
    if (this.black === null) {
      this.black = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat);
      this.black.needsUpdate = true;
    }
    const uniform = this.fogUniforms._BloomPrePassTexture;
    const texture = uniform.value;
    uniform.value = this.black;
    try {
      draw();
    } finally {
      uniform.value = texture;
    }
  }

  private renderFogObjects(
    renderer: WebGLRenderer,
    camera: PerspectiveCamera,
    layer: number,
    target: WebGLRenderTarget,
  ) {
    const fogCamera = this.fogObjectCamera;
    if (this.fogScene === null || fogCamera === null || this.black === null) return;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    fogCamera.projectionMatrix.copy(this.captureProjection);
    fogCamera.projectionMatrixInverse.copy(this.captureProjection).invert();
    fogCamera.matrixWorld.copy(camera.matrixWorld);
    fogCamera.matrixWorldInverse.copy(camera.matrixWorldInverse);
    fogCamera.layers.set(layer);
    // The fog texture may be the one that is drawn to, so its readers get black here, as in the game
    this.fogUniforms._BloomPrePassTexture.value = this.black;
    this.gameFrame?.beginPrepass(this.captureSize);
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.render(this.fogScene, fogCamera);
    renderer.autoClear = previousAutoClear;
    renderer.setRenderTarget(previousTarget);
    this.gameFrame?.endPrepass();
    this.fogUniforms._BloomPrePassTexture.value = this.prepass.texture;
  }

  render(renderer: WebGLRenderer, camera: PerspectiveCamera, lights: readonly LightSegment[]) {
    const projection = this.captureProjection.copy(camera.projectionMatrix);
    const elements = projection.elements;
    const tanHalf = Math.tan((this.look === 'game' ? GAME_FOG_FOV : BLOOMFOG_CAPTURE_FOV) * 0.5 * (Math.PI / 180));
    const ratioX = clamp01(1 / (tanHalf * elements[0]));
    const ratioY = clamp01(1 / (tanHalf * elements[5]));
    elements[0] *= ratioX;
    elements[8] *= ratioX;
    elements[5] *= ratioY;
    elements[9] *= ratioY;
    this.fogUniforms._CustomFogTextureToScreenRatio.value.set(ratioX, ratioY);
    this.fogUniforms._BloomPrePassTexture.value = this.prepass.texture;
    if (this.gradientTexture !== null) {
      this.gradientUniforms._InverseProjectionMatrix.value.copy(projection).invert();
      this.gradientUniforms._CameraToWorldMatrix.value.copy(camera.matrixWorld);
      this.nextGradientCamera.set(camera.matrixWorld.elements);
      this.nextGradientCamera.set(elements, 16);
    }
    const { quadCount, additiveQuadCount } = this.writeQuads(lights, camera.matrixWorldInverse.elements, elements);

    const glow = this.captureSize >= BLOOMFOG_CAPTURE_SIZE ? this.glow : null;
    if (this.fogScene === null && glow === null && this.outputMatches(renderer, quadCount, additiveQuadCount)) return;
    if (this.look === 'game' && !this.hasGameFormat) {
      useGameBloomFormat(renderer, [this.raw, this.prepass], this.downs, this.ups);
      this.hasGameFormat = true;
    }
    if (quadCount === 0 && this.fogScene === null) {
      this.clearPrepass(renderer);
      if (this.gradientTexture !== null) this.renderGradientPass(renderer);
      glow?.draw(renderer, camera, projection, this.prepass);
      this.commitOutput(renderer, quadCount, additiveQuadCount);
      return;
    }
    this.uploadQuadOutput(quadCount, additiveQuadCount);

    const previousTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColorTmp);
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);

    renderer.setRenderTarget(this.raw);
    // The shared compositor disables autoClear so tile output can accumulate.
    // Fog uses additive blending and must start with an empty capture target.
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clear(true, false, false);
    renderer.render(this.captureScene, this.passCamera);
    renderer.autoClear = previousAutoClear;
    this.renderFogObjects(renderer, camera, FOG_BEFORE_BLUR_LAYER, this.raw);

    this.fsMesh.material = this.downsampleMaterial;
    let source = this.raw;
    for (const target of this.downs) {
      this.downsampleUniforms._SourceTex.value = source.texture;
      this.downsampleUniforms._SourceTexelSize.value.set(1 / source.width, 1 / source.height);
      renderer.setRenderTarget(target);
      renderer.render(this.passScene, this.passCamera);
      source = target;
    }

    const globalIntensity = this.downs.at(-1);
    if (globalIntensity !== undefined) {
      this.finalUpsampleUniforms._GlobalIntensityTex.value = globalIntensity.texture;
    }
    for (let index = this.downs.length - 2; index >= 0; index--) {
      const down = this.downs[index];
      if (down === undefined) continue;
      const target = index === 0 ? this.prepass : this.ups[index];
      if (target === undefined) continue;
      const weights =
        this.look === 'game'
          ? gameFogUpsampleWeights(index, this.downs.length)
          : bloomfogUpsampleWeights(index, this.downs.length);
      const uniforms = index === 0 ? this.finalUpsampleUniforms : this.upsampleUniforms;
      uniforms._SourceTex.value = source.texture;
      uniforms._BloomTex.value = down.texture;
      uniforms._SourceTexelSize.value.set(1 / source.width, 1 / source.height);
      uniforms._CombineSrc.value = weights.currentLevel;
      uniforms._CombineDst.value = weights.upsampled;
      this.fsMesh.material = index === 0 ? this.finalUpsampleMaterial : this.upsampleMaterial;
      renderer.setRenderTarget(target);
      renderer.render(this.passScene, this.passCamera);
      source = target;
    }

    if (this.gradientTexture !== null) this.renderGradientPass(renderer);
    this.renderFogObjects(renderer, camera, FOG_AFTER_BLUR_LAYER, this.prepass);
    glow?.draw(renderer, camera, projection, this.prepass);

    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(this.clearColorTmp, previousClearAlpha);
    this.commitOutput(renderer, quadCount, additiveQuadCount);
  }

  dispose() {
    this.disposed = true;
    this.reflection?.dispose();
    if (this.main === undefined) this.gameFrame?.dispose();
    this.black?.dispose();
    this.raw.dispose();
    for (const target of [...this.downs, ...this.ups]) target.dispose();
    this.prepass.dispose();
    this.addCaptureMaterial.dispose();
    this.maxCaptureMaterial.dispose();
    this.downsampleMaterial.dispose();
    this.upsampleMaterial.dispose();
    this.finalUpsampleMaterial.dispose();
    this.gradientMaterial.dispose();
    this.gradientTexture?.dispose();
    this.quadGeometry.dispose();
    this.fsMesh.geometry.dispose();
    this.alphaMask.dispose();
  }
}
