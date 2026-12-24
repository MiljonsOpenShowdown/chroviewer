import {
  BackSide,
  Color,
  DataTexture,
  FrontSide,
  LinearFilter,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  PlaneGeometry,
  RGBAFormat,
  Material,
  type Scene,
  SRGBColorSpace,
  type Texture,
  Vector3,
  Vector4,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { z } from 'zod';

import { gameMirrorSize, type RendererLook } from '../look';
import { MULTISAMPLE_DEPTH_STENCIL_RESOLVE_OPTIONS } from '../platform';
import { mirrorTextureSize, type QualitySettings } from '../quality';
import {
  cameraSpacePlane,
  planeDistanceToPoint,
  planeFromPointNormal,
  obliqueProjection,
  reflectionMatrix,
} from './mirror-math';
import { MirrorPassMaterial } from './mirror-pass-material';

export const MAIN_ONLY_LAYER = 1;
export const SCREEN_DISPLACEMENT_LAYER = 2;
export const AFTER_SCREEN_DISPLACEMENT_LAYER = 3;
// Game look: objects the environment also draws into the bloom fog, before or after its blur
export const FOG_BEFORE_BLUR_LAYER = 4;
export const FOG_AFTER_BLUR_LAYER = 5;
/** What the camera depth texture of Vivify materials is drawn from. */
export const DEPTH_TEXTURE_LAYER = 6;

const FOG_LAYERS = (1 << FOG_BEFORE_BLUR_LAYER) | (1 << FOG_AFTER_BLUR_LAYER);
const MEDIUM_REFLECTION_LAYERS = 536885504;
const HIGH_REFLECTION_LAYERS = 537952032;
const meshSchema = z.custom<Mesh>((value) => value instanceof Mesh);
const mirrorMetadataSchema = z.looseObject({
  mirrorExcluded: z.boolean().optional(),
  environmentLayer: z.number().optional(),
  materialChoices: z.array(z.instanceof(Material)).optional(),
});

function blackTexture() {
  const texture = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export class PlanarMirror {
  readonly mesh: Mesh<PlaneGeometry, Material>;
  readonly reflectionTexture: { value: Texture };

  private target: WebGLRenderTarget | null = null;
  private targetResolution = 0;
  private targetSamples = 0;
  private readonly black = blackTexture();
  private readonly mirrorCamera = new PerspectiveCamera();
  private readonly clearColorTmp = new Color();
  private readonly normal = new Vector3();
  private readonly planePos = new Vector3();
  private readonly camPos = new Vector3();
  private readonly reflection = new Matrix4();
  private readonly plane = new Vector4();
  private readonly clipPlane = new Vector4();
  private readonly pointScratch = new Vector3();
  private readonly normalScratch = new Vector3();
  private readonly inverseProjectionScratch = new Matrix4();
  private readonly qScratch = new Vector4();
  private readonly cScratch = new Vector4();
  private readonly flippedMaterials = new Set<Material>();
  private readonly mirrorPassUniforms = new Set<MirrorPassMaterial['uniforms']['_MirrorPass']>();
  private readonly excludedObjects = new Set<Mesh>();
  private readonly reflectionLayers: number;

  constructor(
    quality: QualitySettings,
    width: number,
    length: number,
    options: { resolution?: number; msaaSamples?: number } = {},
    private readonly look: RendererLook = 'classic',
  ) {
    const size = options.resolution ?? (look === 'game' ? gameMirrorSize : mirrorTextureSize)(quality.mirrorQuality);
    const disabled = options.resolution === undefined ? quality.mirrorQuality === 'none' : size === 0;
    this.reflectionTexture = { value: this.black };
    this.setPerformance(disabled ? 0 : size, options.msaaSamples ?? (quality.mirrorQuality === 'high' ? 2 : 0));
    this.reflectionLayers = quality.mirrorQuality === 'low' ? MEDIUM_REFLECTION_LAYERS : HIGH_REFLECTION_LAYERS;
    this.mesh = new Mesh(new PlaneGeometry(width, length));
    this.mesh.rotateX(-Math.PI / 2);
    this.mesh.layers.set(MAIN_ONLY_LAYER);
    this.mirrorCamera.matrixAutoUpdate = false;
    this.mirrorCamera.matrixWorldAutoUpdate = false;
  }

  setPerformance(resolution?: number, msaaSamples?: number) {
    const nextResolution = resolution ?? this.targetResolution;
    const nextSamples = msaaSamples ?? this.targetSamples;
    if (nextResolution === this.targetResolution && nextSamples === this.targetSamples) return false;
    this.target?.dispose();
    this.targetResolution = nextResolution;
    this.targetSamples = nextSamples;
    this.target =
      nextResolution === 0
        ? null
        : new WebGLRenderTarget(nextResolution, nextResolution, {
            format: RGBAFormat,
            depthBuffer: true,
            stencilBuffer: true,
            samples: nextSamples,
            // 8 bit sRGB like the game look's scene target
            ...(this.look === 'game' ? { colorSpace: SRGBColorSpace } : {}),
            ...MULTISAMPLE_DEPTH_STENCIL_RESOLVE_OPTIONS,
          });
    this.reflectionTexture.value = this.target?.texture ?? this.black;
    return true;
  }

  get resolution() {
    return this.targetResolution;
  }

  updateMaterials(scene: Scene) {
    this.flippedMaterials.clear();
    this.mirrorPassUniforms.clear();
    this.excludedObjects.clear();
    scene.traverse((object) => {
      const parsed = meshSchema.safeParse(object);
      if (!parsed.success) return;
      const mesh = parsed.data;
      const metadata = mirrorMetadataSchema.safeParse(mesh.userData);
      if (metadata.success && metadata.data.mirrorExcluded === true) this.excludedObjects.add(mesh);
      const environmentLayer = metadata.success ? metadata.data.environmentLayer : undefined;
      if (environmentLayer !== undefined && (this.reflectionLayers & (1 << environmentLayer)) === 0) {
        const fogLayers = mesh.layers.mask & FOG_LAYERS;
        // An object that only the fog draws stays out of the main view too
        if (mesh.layers.mask !== fogLayers) mesh.layers.set(MAIN_ONLY_LAYER);
        mesh.layers.mask |= fogLayers;
      }
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const choices = metadata.success ? (metadata.data.materialChoices ?? []) : [];
      for (const entry of [...materials, ...choices]) {
        if (entry.side === FrontSide || entry.side === BackSide) this.flippedMaterials.add(entry);
        if (entry instanceof MirrorPassMaterial) this.mirrorPassUniforms.add(entry.uniforms._MirrorPass);
      }
    });
  }

  render(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    prepareReflection?: (renderer: WebGLRenderer, camera: PerspectiveCamera) => void,
  ) {
    if (this.target === null) return;

    this.mesh.updateMatrixWorld();
    this.normal.set(0, 0, 1).transformDirection(this.mesh.matrixWorld);
    this.mesh.getWorldPosition(this.planePos);
    this.planePos.addScaledVector(this.normal, -0.001);
    const plane = planeFromPointNormal(this.planePos, this.normal, this.plane);
    camera.getWorldPosition(this.camPos);
    if (planeDistanceToPoint(plane, this.camPos) <= 0.0001) {
      this.reflectionTexture.value = this.black;
      return;
    }
    this.reflectionTexture.value = this.target.texture;

    const mirror = this.mirrorCamera;
    reflectionMatrix(plane, this.reflection);
    mirror.matrixWorldInverse.multiplyMatrices(camera.matrixWorldInverse, this.reflection);
    mirror.matrixWorld.copy(mirror.matrixWorldInverse).invert();
    mirror.projectionMatrix.copy(camera.projectionMatrix);
    mirror.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    const clipPlane = cameraSpacePlane(
      mirror.matrixWorldInverse,
      this.planePos,
      this.normal,
      this.clipPlane,
      this.pointScratch,
      this.normalScratch,
    );
    mirror.layers.mask = camera.layers.mask;
    mirror.layers.disable(MAIN_ONLY_LAYER);
    mirror.layers.disable(SCREEN_DISPLACEMENT_LAYER);

    // The game does not turn the culling around for the fog of the mirrored view
    prepareReflection?.(renderer, mirror);

    for (const material of this.flippedMaterials) {
      material.side = material.side === FrontSide ? BackSide : FrontSide;
    }
    for (const uniform of this.mirrorPassUniforms) uniform.value = 1;
    const hiddenObjects = [...this.excludedObjects].filter((object) => object.visible);
    for (const object of hiddenObjects) object.visible = false;

    const prevTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColorTmp);
    const prevClearAlpha = renderer.getClearAlpha();
    try {
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(this.target);
      obliqueProjection(
        camera.projectionMatrix,
        clipPlane,
        mirror.projectionMatrix,
        this.inverseProjectionScratch,
        this.qScratch,
        this.cScratch,
      );
      mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
      // Shared tile rendering leaves autoClear off. Reflection color/depth
      // belong to this POV and must not survive from the previous frame.
      renderer.clear(true, true, true);
      renderer.render(scene, mirror);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(this.clearColorTmp, prevClearAlpha);
      for (const material of this.flippedMaterials) {
        material.side = material.side === FrontSide ? BackSide : FrontSide;
      }
      for (const uniform of this.mirrorPassUniforms) uniform.value = 0;
      for (const object of hiddenObjects) object.visible = true;
    }
  }

  dispose() {
    this.target?.dispose();
    this.black.dispose();
    this.mesh.geometry.dispose();
  }
}
