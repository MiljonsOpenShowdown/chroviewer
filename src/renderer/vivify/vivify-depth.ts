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

  constructor() {
    this.quad.frustumCulled = false;
  }

  /** Draws the casters that the camera sees; those in `vivify` have the layer already. */
  render(renderer: WebGLRenderer, scene: Scene, camera: Camera, width: number, height: number, vivify: Object3D) {
    const meshes: Mesh[] = [];
    const depthWrites = new Map<Material, boolean>();
    for (const child of scene.children) {
      if (child === vivify) continue;
      child.traverseVisible((mesh) => {
        if (!(mesh instanceof Mesh) || !mesh.layers.test(camera.layers)) return;
        const materials = [mesh.material as Material | Material[]].flat();
        const casts = materials.map((material) => castsDepth(mesh, material));
        if (!casts.includes(true)) return;
        meshes.push(mesh);
        materials.forEach((material, i) => {
          if (!depthWrites.has(material)) depthWrites.set(material, material.depthWrite);
          material.depthWrite = casts[i] === true;
        });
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
