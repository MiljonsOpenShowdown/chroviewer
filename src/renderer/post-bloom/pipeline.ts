import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DepthStencilFormat,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  UnsignedByteType,
  UnsignedInt248Type,
  Vector2,
  Vector4,
  WebGLRenderTarget,
  type Camera,
  type WebGLRenderer,
} from 'three';

import { useGameBloomFormat } from '../bloom-format';
import type { GameFrame } from '../bloomfog/game-frame';
import { AFTER_SCREEN_DISPLACEMENT_LAYER, SCREEN_DISPLACEMENT_LAYER } from '../mirror/planar-mirror';
import { MULTISAMPLE_DEPTH_STENCIL_RESOLVE_OPTIONS } from '../platform';
import { blueNoiseData } from './blue-noise';
import {
  GAME_BLOOM_DOWNSAMPLE_FRAG,
  GAME_BLOOM_PREFILTER_FRAG,
  GAME_BLOOM_UPSAMPLE_FRAG,
  GAME_COMPOSITE_FRAG,
} from './game-shaders';
import {
  POST_BLOOM_ALPHA_WEIGHTS,
  POST_BLOOM_BASE_COLOR_BOOST,
  POST_BLOOM_BASE_COLOR_BOOST_THRESHOLD,
  POST_BLOOM_INTENSITY,
  POST_BLOOM_SCENE_SAMPLES,
  POST_BLOOM_TEXTURE_WIDTH,
  postBloomLayout,
  postBloomUpsampleWeights,
} from './math';
import { SceneDepth } from './scene-depth';
import {
  POST_BLOOM_COMPOSITE_FRAG,
  POST_BLOOM_DOWNSAMPLE_13_FRAG,
  POST_BLOOM_PREFILTER_13_FRAG,
  POST_BLOOM_UPSAMPLE_TENT_FRAG,
  POST_BLOOM_VERT,
} from './shaders';

function fullscreenTriangle() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return geometry;
}

function renderTarget(width: number, height: number, depthBuffer = false) {
  return new WebGLRenderTarget(width, height, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer,
    stencilBuffer: depthBuffer,
    ...MULTISAMPLE_DEPTH_STENCIL_RESOLVE_OPTIONS,
  });
}

function passMaterial(fragmentShader: string, uniforms: ShaderMaterial['uniforms']) {
  return new ShaderMaterial({
    vertexShader: POST_BLOOM_VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
  });
}

function blueNoiseTexture() {
  const size = 64;
  const texture = new DataTexture(blueNoiseData(size), size, size, RGBAFormat);
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export class PostBloomPipeline {
  private readonly sceneTarget = renderTarget(1, 1, true);
  private readonly screenDisplacementTarget = renderTarget(1, 1, true);
  private readonly downs: WebGLRenderTarget[] = [];
  private readonly ups: WebGLRenderTarget[] = [];
  private readonly noiseTexture = blueNoiseTexture();

  private readonly passScene = new Scene();
  private readonly passCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly passMesh: Mesh;
  private readonly drawingBufferSize = new Vector2();
  private readonly clearColor = new Color();
  private readonly previousViewport = new Vector4();
  private readonly previousScissor = new Vector4();
  private layout = postBloomLayout(1, 1);
  private hasGameFormat = false;
  private noiseFrame = 0;

  readonly screenDisplacementTexture = { value: this.screenDisplacementTarget.texture };
  readonly screenDisplacementDepth = { value: new DepthTexture(1, 1, UnsignedInt248Type) };

  readonly sceneDepth = new SceneDepth();

  private readonly prefilterUniforms = {
    _SourceTex: { value: this.sceneTarget.texture },
    _SourceTexelSize: { value: new Vector2() },
    _AlphaWeights: { value: POST_BLOOM_ALPHA_WEIGHTS },
  };
  private readonly downsampleUniforms = {
    _SourceTex: { value: this.sceneTarget.texture },
    _SourceTexelSize: { value: new Vector2() },
  };
  private readonly upsampleUniforms = {
    _SourceTex: { value: this.sceneTarget.texture },
    _BloomTex: { value: this.sceneTarget.texture },
    _SourceTexelSize: { value: new Vector2() },
    _SampleScale: { value: this.layout.sampleScale },
    _CombineSrc: { value: 1 },
    _CombineDst: { value: 1 },
  };
  private readonly compositeUniforms = {
    _SourceTex: { value: this.sceneTarget.texture },
    _BloomTex: { value: this.sceneTarget.texture },
    _BlueNoiseTex: { value: this.noiseTexture },
    _SourceTexelSize: { value: new Vector2(1, 1) },
    _BlueNoiseScale: { value: new Vector2(1, 1) },
    _RandomValue: { value: 0 },
    _BloomIntensity: { value: POST_BLOOM_INTENSITY },
    _BaseColorBoost: { value: POST_BLOOM_BASE_COLOR_BOOST },
    _BaseColorBoostThreshold: { value: POST_BLOOM_BASE_COLOR_BOOST_THRESHOLD },
    _Fade: { value: 1 },
  };

  private readonly prefilterMaterial = passMaterial(POST_BLOOM_PREFILTER_13_FRAG, this.prefilterUniforms);
  private readonly downsampleMaterial = passMaterial(POST_BLOOM_DOWNSAMPLE_13_FRAG, this.downsampleUniforms);
  private readonly upsampleMaterial = passMaterial(POST_BLOOM_UPSAMPLE_TENT_FRAG, this.upsampleUniforms);
  private readonly compositeMaterial = passMaterial(POST_BLOOM_COMPOSITE_FRAG, this.compositeUniforms);

  constructor(
    private textureWidth = POST_BLOOM_TEXTURE_WIDTH,
    msaaSamples = POST_BLOOM_SCENE_SAMPLES,
    // Set in the game look only
    private readonly gameFrame: GameFrame | null = null,
  ) {
    if (gameFrame !== null) {
      // 8 bit sRGB like the game: every blend stops at 1, and the GPU converts on write and read
      for (const { texture } of [this.sceneTarget, this.screenDisplacementTarget]) {
        texture.type = UnsignedByteType;
        texture.colorSpace = SRGBColorSpace;
      }
      this.prefilterMaterial.fragmentShader = GAME_BLOOM_PREFILTER_FRAG;
      this.downsampleMaterial.fragmentShader = GAME_BLOOM_DOWNSAMPLE_FRAG;
      this.upsampleMaterial.fragmentShader = GAME_BLOOM_UPSAMPLE_FRAG;
      this.compositeMaterial.fragmentShader = GAME_COMPOSITE_FRAG;
      Object.assign(this.compositeMaterial.uniforms, gameFrame.uniforms);
    }
    this.sceneTarget.samples = msaaSamples;
    this.screenDisplacementDepth.value.format = DepthStencilFormat;
    this.screenDisplacementTarget.depthTexture = this.screenDisplacementDepth.value;
    this.passMesh = new Mesh(fullscreenTriangle(), this.prefilterMaterial);
    this.passMesh.frustumCulled = false;
    this.passScene.add(this.passMesh);
    this.resize(1, 1);
  }

  private resize(width: number, height: number) {
    this.sceneTarget.setSize(width, height);
    this.screenDisplacementTarget.setSize(width, height);
    this.layout = postBloomLayout(width, height, this.textureWidth, this.gameFrame === null ? 'classic' : 'game');
    while (this.downs.length < this.layout.levels.length) this.downs.push(renderTarget(1, 1));
    while (this.ups.length < this.layout.levels.length) this.ups.push(renderTarget(1, 1));
    this.hasGameFormat = false;
    while (this.downs.length > this.layout.levels.length) this.downs.pop()?.dispose();
    while (this.ups.length > this.layout.levels.length) this.ups.pop()?.dispose();
    this.upsampleUniforms._SampleScale.value = this.layout.sampleScale;
    this.layout.levels.forEach((level, index) => {
      this.downs[index]?.setSize(level.width, level.height);
      this.ups[index]?.setSize(level.width, level.height);
    });
  }

  setPerformance(textureWidth: number, msaaSamples: number) {
    if (this.textureWidth !== textureWidth) {
      this.textureWidth = textureWidth;
      this.resize(this.sceneTarget.width, this.sceneTarget.height);
    }
    if (this.sceneTarget.samples !== msaaSamples) {
      this.sceneTarget.samples = msaaSamples;
      this.sceneTarget.dispose();
    }
  }

  render(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: Camera,
    displacementRegion: { minX: number; minY: number; maxX: number; maxY: number } | null,
    output?: { x: number; y: number; width: number; height: number; renderWidth?: number; renderHeight?: number },
  ) {
    renderer.getDrawingBufferSize(this.drawingBufferSize);
    const width = Math.max(1, Math.floor(output?.renderWidth ?? this.drawingBufferSize.x));
    const height = Math.max(1, Math.floor(output?.renderHeight ?? this.drawingBufferSize.y));
    if (this.sceneTarget.width !== width || this.sceneTarget.height !== height) this.resize(width, height);

    this.gameFrame?.beginView(width, height);
    if (this.gameFrame !== null && !this.hasGameFormat) {
      useGameBloomFormat(renderer, this.downs, this.ups);
      this.hasGameFormat = true;
    }

    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    renderer.getViewport(this.previousViewport);
    renderer.getScissor(this.previousScissor);
    const previousScissorTest = renderer.getScissorTest();
    renderer.getClearColor(this.clearColor);
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);
    const target = this.screenDisplacementTarget;
    const left = displacementRegion === null ? 0 : Math.max(Math.floor(displacementRegion.minX * width) - 2, 0);
    const bottom = displacementRegion === null ? 0 : Math.max(Math.floor(displacementRegion.minY * height) - 2, 0);
    const right = displacementRegion === null ? 0 : Math.min(Math.ceil(displacementRegion.maxX * width) + 2, width);
    const top = displacementRegion === null ? 0 : Math.min(Math.ceil(displacementRegion.maxY * height) + 2, height);
    if (right > left && top > bottom) {
      target.scissor.set(left, bottom, right - left, top - bottom);
      target.scissorTest = left > 0 || bottom > 0 || right < width || top < height;
      const layerMask = camera.layers.mask;
      camera.layers.disable(SCREEN_DISPLACEMENT_LAYER);
      camera.layers.disable(AFTER_SCREEN_DISPLACEMENT_LAYER);
      renderer.setRenderTarget(target);
      renderer.clear(true, true, true);
      this.sceneDepth.beginPass(target);
      renderer.render(scene, camera);
      camera.layers.mask = layerMask;
    }
    renderer.setRenderTarget(this.sceneTarget);
    renderer.clear(true, true, true);
    this.sceneDepth.beginPass(this.sceneTarget);
    renderer.render(scene, camera);
    this.sceneDepth.endFrame();

    let source = this.sceneTarget;
    for (let index = 0; index < this.layout.levels.length; index++) {
      const target = this.downs[index];
      if (target === undefined) continue;
      const uniforms = index === 0 ? this.prefilterUniforms : this.downsampleUniforms;
      uniforms._SourceTex.value = source.texture;
      uniforms._SourceTexelSize.value.set(1 / source.width, 1 / source.height);
      this.passMesh.material = index === 0 ? this.prefilterMaterial : this.downsampleMaterial;
      renderer.setRenderTarget(target);
      renderer.render(this.passScene, this.passCamera);
      source = target;
    }

    let bloomTarget = source;
    for (let index = this.layout.levels.length - 2; index >= 0; index--) {
      const current = this.downs[index];
      const target = this.ups[index];
      if (current === undefined || target === undefined) continue;
      const weights = postBloomUpsampleWeights(index, this.layout.levels.length);
      this.upsampleUniforms._SourceTex.value = source.texture;
      this.upsampleUniforms._BloomTex.value = current.texture;
      this.upsampleUniforms._SourceTexelSize.value.set(1 / source.width, 1 / source.height);
      this.upsampleUniforms._CombineSrc.value = weights.currentLevel;
      this.upsampleUniforms._CombineDst.value = weights.upsampled;
      this.passMesh.material = this.upsampleMaterial;
      renderer.setRenderTarget(target);
      renderer.render(this.passScene, this.passCamera);
      source = target;
      bloomTarget = target;
    }

    this.noiseFrame++;
    this.compositeUniforms._BloomTex.value = bloomTarget.texture;
    this.compositeUniforms._SourceTexelSize.value.set(1 / width, 1 / height);
    this.compositeUniforms._BlueNoiseScale.value.set(width / 64, height / 64);
    this.compositeUniforms._RandomValue.value = (this.noiseFrame * 0.61803398875) % 1;
    this.passMesh.material = this.compositeMaterial;
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(this.clearColor, previousClearAlpha);
    if (output !== undefined) {
      renderer.setViewport(output.x, output.y, output.width, output.height);
      renderer.setScissor(output.x, output.y, output.width, output.height);
      renderer.setScissorTest(true);
    }
    renderer.render(this.passScene, this.passCamera);
    renderer.setViewport(this.previousViewport);
    renderer.setScissor(this.previousScissor);
    renderer.setScissorTest(previousScissorTest);
    renderer.autoClear = previousAutoClear;
  }

  dispose() {
    this.sceneTarget.dispose();
    this.screenDisplacementTarget.dispose();
    this.screenDisplacementDepth.value.dispose();
    this.sceneDepth.dispose();
    for (const target of [...this.downs, ...this.ups]) target.dispose();
    this.noiseTexture.dispose();
    this.prefilterMaterial.dispose();
    this.downsampleMaterial.dispose();
    this.upsampleMaterial.dispose();
    this.compositeMaterial.dispose();
    this.passMesh.geometry.dispose();
  }
}
