// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/{vivify/cameras/depth,env/build,objects/kinds}.rs, changed for WebGL2/three.js
import {
  DepthTexture,
  FloatType,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  ShaderMaterial,
  WebGLRenderTarget,
  type Camera,
  type Material,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';

import { environmentMaterialFamily } from '../environment/materials/create-environment-material';
import { DEPTH_TEXTURE_LAYER } from '../mirror/planar-mirror';
import { POST_BLOOM_COPY_FRAG, POST_BLOOM_VERT } from '../post-bloom/shaders';
import { compileFor } from '../warm-up';

/** `userData.castsDepth` of a material or its mesh says it where the state of the material does not. */
interface CasterMetadata {
  castsDepth?: boolean;
}

/** Whether the game's shader has a ShadowCaster pass and is in an opaque queue. */
function castsDepth(mesh: Mesh, material: Material) {
  const known = (material.userData as CasterMetadata).castsDepth ?? (mesh.userData as CasterMetadata).castsDepth;
  if (known !== undefined) return known;
  const family = environmentMaterialFamily(material);
  return (
    !material.transparent && material.depthWrite && (family === undefined || family === 'lit' || family === 'mirror')
  );
}

/** Unity's _CameraDepthTexture of one camera, as D3D has it: 1 at the near plane, 0 at the far plane. */
export class VivifyDepth {
  private readonly depth = new WebGLRenderTarget(1, 1, {
    format: RedFormat,
    depthTexture: new DepthTexture(1, 1, FloatType),
  });
  private readonly output = new WebGLRenderTarget(1, 1, {
    format: RedFormat,
    type: FloatType,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    depthBuffer: false,
  });
  private readonly quad = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      vertexShader: POST_BLOOM_VERT,
      fragmentShader: POST_BLOOM_COPY_FRAG,
      uniforms: {
        _SourceTex: { value: this.depth.depthTexture },
        _MinAlpha: { value: 0 },
        _ReverseDepth: { value: true },
      },
      depthTest: false,
      depthWrite: false,
    }),
  );
  private readonly quadCamera = new OrthographicCamera();
  /** Of the running `render`: the casters, and the state of their materials before it. */
  private readonly meshes: Mesh[] = [];
  private readonly depthWrites = new Map<Material, boolean>();

  constructor() {
    this.quad.frustumCulled = false;
  }

  compile(renderer: WebGLRenderer) {
    compileFor(renderer, this.output, this.quad, this.quadCamera);
  }

  /** Draws the casters that the camera sees; those in `vivify` have the layer already. */
  render(renderer: WebGLRenderer, scene: Scene, camera: Camera, width: number, height: number, vivify: Object3D) {
    const { meshes, depthWrites } = this;
    const add = (mesh: Mesh, material: Material) => {
      const casts = castsDepth(mesh, material);
      if (!depthWrites.has(material)) depthWrites.set(material, material.depthWrite);
      material.depthWrite = casts;
    };
    for (const child of scene.children) {
      if (child === vivify) continue;
      child.traverseVisible((mesh) => {
        if (!(mesh instanceof Mesh) || !mesh.layers.test(camera.layers)) return;
        const material = mesh.material as Material | Material[];
        if (Array.isArray(material)) {
          if (!material.some((entry) => castsDepth(mesh, entry))) return;
          for (const entry of material) add(mesh, entry);
        } else {
          if (!castsDepth(mesh, material)) return;
          add(mesh, material);
        }
        meshes.push(mesh);
      });
    }
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const previousLayers = camera.layers.mask;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.autoClear = false;
    camera.layers.set(DEPTH_TEXTURE_LAYER);
    for (const mesh of meshes) mesh.layers.enable(DEPTH_TEXTURE_LAYER);
    try {
      this.depth.setSize(width, height);
      this.output.setSize(width, height);
      renderer.setRenderTarget(this.depth);
      // only the depth is of use
      gl.drawBuffers([gl.NONE]);
      renderer.clear(false, true, false);
      renderer.render(scene, camera);
      renderer.setRenderTarget(this.output);
      renderer.render(this.quad, this.quadCamera);
    } finally {
      for (const mesh of meshes) mesh.layers.disable(DEPTH_TEXTURE_LAYER);
      for (const [material, depthWrite] of depthWrites) material.depthWrite = depthWrite;
      meshes.length = 0;
      depthWrites.clear();
      camera.layers.mask = previousLayers;
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }
    return this.output.texture;
  }

  dispose() {
    this.depth.dispose();
    this.output.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
