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
  type Object3D,
  type Texture,
  type WebGLRenderer,
} from 'three';

import type { VivifyCameraProperties } from '../../core/vivify-camera';
import { useGameBloomFormat } from '../bloom-format';
import type { GameFrame } from '../bloomfog/game-frame';
import { AFTER_SCREEN_DISPLACEMENT_LAYER, SCREEN_DISPLACEMENT_LAYER } from '../mirror/planar-mirror';
import { MULTISAMPLE_DEPTH_STENCIL_RESOLVE_OPTIONS } from '../platform';
import type { VivifyBlits } from '../vivify/vivify-blits';
import type { VivifyGrabs } from '../vivify/vivify-grabs';
import { compileFor } from '../warm-up';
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
  POST_BLOOM_COPY_FRAG,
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

/** What a camera without a main effect draws into. */
interface CameraOutput {
  /** Undefined: the current render target, inside `area`. */
  target?: WebGLRenderTarget;
  area?: { x: number; y: number; width: number; height: number };
  /** The target takes the depth and not the colour. */
  depthOnly?: boolean;
  signedNormalized?: number;
  width: number;
  height: number;
}

/** Unity's clear flags, background colour (gamma space) and viewport rect of a camera. */
interface CameraClear {
  clear: number;
  background: readonly [number, number, number, number];
  rect: readonly [number, number, number, number];
}

const MAX_CAMERA_TARGETS = 4;

export class PostBloomPipeline {
  private readonly sceneTarget = renderTarget(1, 1, true);
  private readonly screenDisplacementTarget = renderTarget(1, 1, true);
  private readonly downs: WebGLRenderTarget[] = [];
  private readonly ups: WebGLRenderTarget[] = [];
  /** By size and format. */
  private readonly cameraTargets = new Map<string, WebGLRenderTarget>();
  private readonly noiseTexture = blueNoiseTexture();

  private readonly passScene = new Scene();
  private readonly hudScene = new Scene();
  private readonly passCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly passMesh: Mesh;
  private readonly drawingBufferSize = new Vector2();
  private readonly clearColor = new Color();
  private readonly cameraClearColor = new Color();
  private readonly previousViewport = new Vector4();
  private readonly previousScissor = new Vector4();
  private layout = postBloomLayout(1, 1);
  private hasGameFormat = false;
  private hasBlitPrograms = false;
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
    _MinAlpha: { value: 1 },
  };
  private readonly copyUniforms = {
    _SourceTex: { value: this.sceneTarget.texture },
    _MinAlpha: { value: 1 },
    _ReverseDepth: { value: false },
    _SignedNormalized: { value: 0 },
  };

  private readonly prefilterMaterial = passMaterial(POST_BLOOM_PREFILTER_13_FRAG, this.prefilterUniforms);
  private readonly downsampleMaterial = passMaterial(POST_BLOOM_DOWNSAMPLE_13_FRAG, this.downsampleUniforms);
  private readonly upsampleMaterial = passMaterial(POST_BLOOM_UPSAMPLE_TENT_FRAG, this.upsampleUniforms);
  private readonly compositeMaterial = passMaterial(POST_BLOOM_COMPOSITE_FRAG, this.compositeUniforms);
  private readonly copyMaterial = passMaterial(POST_BLOOM_COPY_FRAG, this.copyUniforms);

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
      this.disposeCameraTargets();
    }
  }

  private cameraTarget(width: number, height: number, { type, colorSpace }: Texture) {
    const key = [width, height, type, colorSpace].join(' ');
    let target = this.cameraTargets.get(key);
    if (target === undefined) {
      if (this.cameraTargets.size >= MAX_CAMERA_TARGETS) this.disposeCameraTargets();
      target = renderTarget(width, height, true);
      target.texture.type = type;
      target.texture.colorSpace = colorSpace;
      target.samples = this.sceneTarget.samples;
      this.cameraTargets.set(key, target);
    }
    return target;
  }

  private disposeCameraTargets() {
    for (const target of this.cameraTargets.values()) target.dispose();
    this.cameraTargets.clear();
  }

  /**
   * Draws cameras over each other, without bloom and Blits. `draw` renders one of them; it gets the size of its
   * viewport.
   */
  renderCameras<Camera extends CameraClear>(
    renderer: WebGLRenderer,
    cameras: readonly Camera[],
    { target: output, area, depthOnly = false, width, height, signedNormalized = 0 }: CameraOutput,
    draw: (camera: Camera, width: number, height: number) => void,
  ) {
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    renderer.getViewport(this.previousViewport);
    renderer.getScissor(this.previousScissor);
    const previousScissorTest = renderer.getScissorTest();
    renderer.getClearColor(this.clearColor);
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.autoClear = false;
    try {
      const target = this.cameraTarget(width, height, output?.texture ?? this.sceneTarget.texture);
      target.viewport.set(0, 0, width, height);
      target.scissorTest = false;
      renderer.setRenderTarget(cameras.length === 0 && output !== undefined ? output : target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      if (cameras.length === 0) return;
      for (const camera of cameras) {
        const { clear, background, rect } = camera;
        const left = Math.round(Math.min(Math.max(rect[0], 0), 1) * width);
        const bottom = Math.round(Math.min(Math.max(rect[1], 0), 1) * height);
        const right = Math.round(Math.min(Math.max(rect[0] + rect[2], 0), 1) * width);
        const top = Math.round(Math.min(Math.max(rect[1] + rect[3], 0), 1) * height);
        if (right <= left || top <= bottom) continue;
        target.viewport.set(left, bottom, right - left, top - bottom);
        target.scissor.copy(target.viewport);
        target.scissorTest = true;
        renderer.setRenderTarget(target);
        this.gameFrame?.beginView(right - left, top - bottom);
        const [r, g, b, a] = background;
        // the target first: three.js converts the colour for the one that is set
        renderer.setClearColor(this.cameraClearColor.setRGB(r, g, b, SRGBColorSpace), a);
        if (clear <= 3) renderer.clear(clear <= 2, true, true);
        if (depthOnly) this.sceneDepth.beginPass(target);
        draw(camera, right - left, top - bottom);
      }
      const depth = depthOnly && this.sceneDepth.capture(renderer);
      renderer.setRenderTarget(output ?? previousTarget);
      if (area !== undefined) {
        renderer.setViewport(area.x, area.y, area.width, area.height);
        renderer.setScissor(area.x, area.y, area.width, area.height);
        renderer.setScissorTest(true);
      }
      this.copy(
        renderer,
        depth ? this.sceneDepth.texture.value : target.texture,
        output === undefined ? 1 : 0,
        depth,
        signedNormalized,
      );
    } finally {
      if (depthOnly) this.sceneDepth.endFrame();
      renderer.setClearColor(this.clearColor, previousClearAlpha);
      renderer.setRenderTarget(previousTarget);
      renderer.setViewport(this.previousViewport);
      renderer.setScissor(this.previousScissor);
      renderer.setScissorTest(previousScissorTest);
      renderer.autoClear = previousAutoClear;
    }
  }

  render(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: Camera,
    displacementRegion: { minX: number; minY: number; maxX: number; maxY: number } | null,
    output?: { x: number; y: number; width: number; height: number; renderWidth?: number; renderHeight?: number },
    blits: VivifyBlits | null = null,
    hud?: Object3D,
    capture = false,
    view?: {
      target?: WebGLRenderTarget;
      depth?: WebGLRenderTarget;
      settings?: VivifyCameraProperties;
      grabs?: VivifyGrabs;
    },
  ) {
    renderer.getDrawingBufferSize(this.drawingBufferSize);
    const width = Math.max(1, Math.floor(view?.target?.width ?? output?.renderWidth ?? this.drawingBufferSize.x));
    const height = Math.max(1, Math.floor(view?.target?.height ?? output?.renderHeight ?? this.drawingBufferSize.y));
    if (this.sceneTarget.width !== width || this.sceneTarget.height !== height) this.resize(width, height);

    this.gameFrame?.beginView(width, height);
    if (this.gameFrame !== null && !this.hasGameFormat) {
      useGameBloomFormat(renderer, this.downs, this.ups);
      this.hasGameFormat = true;
    }

    const previousTarget = renderer.getRenderTarget();
    const outputTarget = view?.target ?? previousTarget;
    const previousAutoClear = renderer.autoClear;
    renderer.getViewport(this.previousViewport);
    renderer.getScissor(this.previousScissor);
    const previousScissorTest = renderer.getScissorTest();
    renderer.getClearColor(this.clearColor);
    const previousClearAlpha = renderer.getClearAlpha();
    const before = blits?.has('BeforeMainEffect') === true;
    const after = blits?.has('AfterMainEffect') === true;
    const mainEffect = view?.settings?.mainEffect !== false;
    const minOutputAlpha = view?.target === undefined ? 1 : 0;
    const lateHud = (before || after || capture) && hud?.visible === true && hud.parent === scene ? hud : undefined;
    renderer.autoClear = false;
    try {
      blits?.clearNamed(renderer);
      const background = view?.settings?.clearFlags === 'SolidColor' ? view.settings.backgroundColor : undefined;
      if (background == null) renderer.setClearColor(0x000000, 0);
      else {
        const [r, g, b, a] = background;
        renderer.setClearColor(this.cameraClearColor.setRGB(r, g, b, SRGBColorSpace), a);
      }
      const target = this.screenDisplacementTarget;
      const left = displacementRegion === null ? 0 : Math.max(Math.floor(displacementRegion.minX * width) - 2, 0);
      const bottom = displacementRegion === null ? 0 : Math.max(Math.floor(displacementRegion.minY * height) - 2, 0);
      const right = displacementRegion === null ? 0 : Math.min(Math.ceil(displacementRegion.maxX * width) + 2, width);
      const top = displacementRegion === null ? 0 : Math.min(Math.ceil(displacementRegion.maxY * height) + 2, height);
      if (lateHud !== undefined) lateHud.visible = false;
      try {
        if (right > left && top > bottom) {
          target.scissor.set(left, bottom, right - left, top - bottom);
          target.scissorTest = left > 0 || bottom > 0 || right < width || top < height;
          const layerMask = camera.layers.mask;
          camera.layers.disable(SCREEN_DISPLACEMENT_LAYER);
          camera.layers.disable(AFTER_SCREEN_DISPLACEMENT_LAYER);
          renderer.setRenderTarget(target);
          renderer.clear(true, true, true);
          view?.grabs?.beginPass();
          this.sceneDepth.beginPass(target);
          try {
            renderer.render(scene, camera);
          } finally {
            camera.layers.mask = layerMask;
          }
        }
        renderer.setRenderTarget(this.sceneTarget);
        renderer.clear(true, true, true);
        view?.grabs?.beginPass();
        this.sceneDepth.beginPass(this.sceneTarget);
        renderer.render(scene, camera);
        if (view?.depth !== undefined) {
          const depth = this.sceneDepth.capture(renderer);
          renderer.setRenderTarget(view.depth);
          if (depth) this.copy(renderer, this.sceneDepth.texture.value, 0, true);
          else {
            renderer.setClearColor(0x000000, 0);
            renderer.clear(true, false, false);
          }
        }
      } finally {
        this.sceneDepth.endFrame();
        if (lateHud !== undefined) lateHud.visible = true;
      }

      let sceneTexture = this.sceneTarget.texture;
      if (before) {
        let input = sceneTexture;
        if (this.gameFrame === null) {
          // the shaders expect the game's 8 bit colours, the scene here is half float
          const target = blits.target(input, width, height);
          renderer.setRenderTarget(target);
          this.blitCopy(renderer, input);
          input = target.texture;
        }
        const result = blits.run('BeforeMainEffect', renderer, input, width, height, this.blitCopy);
        if (blits.has('BeforeMainEffect', true)) sceneTexture = result;
      }

      if (mainEffect) {
        let source = this.sceneTarget;
        for (let index = 0; index < this.layout.levels.length; index++) {
          const target = this.downs[index];
          if (target === undefined) continue;
          const uniforms = index === 0 ? this.prefilterUniforms : this.downsampleUniforms;
          uniforms._SourceTex.value = index === 0 ? sceneTexture : source.texture;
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
        this.compositeUniforms._SourceTex.value = sceneTexture;
        this.compositeUniforms._BloomTex.value = bloomTarget.texture;
        this.compositeUniforms._SourceTexelSize.value.set(1 / width, 1 / height);
        this.compositeUniforms._BlueNoiseScale.value.set(width / 64, height / 64);
        this.compositeUniforms._RandomValue.value = (this.noiseFrame * 0.61803398875) % 1;
        this.compositeUniforms._MinAlpha.value = minOutputAlpha;
        this.passMesh.material = this.compositeMaterial;
      }
      let effect: Texture | null = mainEffect ? null : sceneTexture;
      if (
        blits !== null &&
        mainEffect &&
        (after || (!capture && lateHud !== undefined && sceneTexture === this.sceneTarget.texture))
      ) {
        // the Blits read the scene's alpha, as the game's composite leaves it
        this.compositeUniforms._MinAlpha.value = after ? 0 : 1;
        const target = blits.target(sceneTexture, width, height);
        renderer.setRenderTarget(target);
        renderer.render(this.passScene, this.passCamera);
        this.compositeUniforms._MinAlpha.value = minOutputAlpha;
        effect = target.texture;
      }
      if (after && effect !== null)
        effect = blits.run('AfterMainEffect', renderer, effect, width, height, this.blitCopy);
      if (lateHud !== undefined && !capture) {
        // Reuse the scene's depth to keep 3D HUD placement and occlusion after the Blits.
        renderer.setRenderTarget(this.sceneTarget);
        if (effect === null) renderer.render(this.passScene, this.passCamera);
        else if (effect !== this.sceneTarget.texture) this.copy(renderer, effect, minOutputAlpha);
        this.hudScene.add(lateHud);
        try {
          renderer.render(this.hudScene, camera);
        } finally {
          scene.add(lateHud);
        }
        effect = this.sceneTarget.texture;
      }
      renderer.setRenderTarget(outputTarget);
      if (output !== undefined && !capture) {
        renderer.setViewport(output.x, output.y, output.width, output.height);
        renderer.setScissor(output.x, output.y, output.width, output.height);
        renderer.setScissorTest(true);
      }
      if (!capture) {
        if (effect === null) renderer.render(this.passScene, this.passCamera);
        else this.copy(renderer, effect, minOutputAlpha);
      }
    } finally {
      renderer.setClearColor(this.clearColor, previousClearAlpha);
      renderer.setViewport(this.previousViewport);
      renderer.setScissor(this.previousScissor);
      renderer.setScissorTest(previousScissorTest);
      if (renderer.getRenderTarget() !== previousTarget || previousTarget !== null)
        renderer.setRenderTarget(previousTarget);
      renderer.autoClear = previousAutoClear;
    }
    if (!this.hasBlitPrograms && blits?.hasBlits === true) this.compileForBlits(renderer);
  }

  /** With Blits the main effect goes into a target, and copies go there and to the canvas. */
  private compileForBlits(renderer: WebGLRenderer) {
    this.hasBlitPrograms = true;
    for (const [material, target] of [
      [this.compositeMaterial, this.sceneTarget],
      [this.copyMaterial, this.sceneTarget],
      [this.copyMaterial, null],
    ] as const) {
      this.passMesh.material = material;
      compileFor(renderer, target, this.passScene, this.passCamera);
    }
  }

  private copy(renderer: WebGLRenderer, source: Texture, minAlpha: number, reverseDepth = false, signedNormalized = 0) {
    this.copyUniforms._SourceTex.value = source;
    this.copyUniforms._MinAlpha.value = minAlpha;
    this.copyUniforms._ReverseDepth.value = reverseDepth;
    this.copyUniforms._SignedNormalized.value = signedNormalized;
    this.passMesh.material = this.copyMaterial;
    renderer.render(this.passScene, this.passCamera);
  }

  private readonly blitCopy = (renderer: WebGLRenderer, source: Texture) => this.copy(renderer, source, 0);

  dispose() {
    this.sceneTarget.dispose();
    this.screenDisplacementTarget.dispose();
    this.screenDisplacementDepth.value.dispose();
    this.sceneDepth.dispose();
    this.disposeCameraTargets();
    for (const target of [...this.downs, ...this.ups]) target.dispose();
    this.noiseTexture.dispose();
    this.prefilterMaterial.dispose();
    this.downsampleMaterial.dispose();
    this.upsampleMaterial.dispose();
    this.compositeMaterial.dispose();
    this.copyMaterial.dispose();
    this.passMesh.geometry.dispose();
  }
}
