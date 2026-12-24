import {
  BackSide,
  DepthTexture,
  DoubleSide,
  FrontSide,
  Mesh,
  ShaderMaterial,
  Texture,
  VideoTexture,
  WebGLRenderTarget,
  type Camera,
  type Material,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';

import type { LoadedEnvironment } from './environment/environment-runtime';

/** The work of one frame ends after this. */
const STEP_MS = 4;
/** The views of a page take turns: after a step nothing runs for this many times its length. */
const PAUSE = 2;

let pausedUntil = 0;

/**
 * Starts the compiling of an object's programs without waiting for it. Those for the canvas (null) are not the ones for
 * a render target.
 */
export function compileFor(
  renderer: WebGLRenderer,
  target: WebGLRenderTarget | null,
  object: Object3D,
  camera: Camera,
  scene?: Scene,
) {
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  try {
    renderer.compile(object, camera, scene);
  } finally {
    renderer.setRenderTarget(previous);
  }
}

/** The programs that three.js has for a material. */
function programsOf(renderer: WebGLRenderer, material: Material) {
  const { programs } = renderer.properties.get(material) as {
    programs?: Map<string, { isReady: () => boolean; getUniforms: () => unknown }>;
  };
  return [...(programs?.values() ?? [])];
}

function collectMeshes(root: Object3D, environment: LoadedEnvironment | null) {
  const meshes: Mesh[] = [];
  const visit = (object: Object3D, inEnvironment: boolean) => {
    // a mesh waits for its time; a group is off for this map, but lights switch those of the environment too
    if (object instanceof Mesh) meshes.push(object);
    else if (!object.visible && (!inEnvironment || environment?.chromaOnlyNodes?.includes(object) === true)) return;
    for (const child of object.children) visit(child, inEnvironment || child === environment?.root);
  };
  visit(root, false);
  return meshes;
}

function isInside(object: Object3D, root: Object3D) {
  let current: Object3D | null = object;
  while (current !== null && current !== root) current = current.parent;
  return current !== null;
}

function flipSides(materials: readonly Material[]) {
  for (const material of materials) material.side = material.side === FrontSide ? BackSide : FrontSide;
}

/** Makes the programs and textures of what a scene does not show yet, a few in each frame. */
export class SceneWarmUp {
  private readonly target = new WebGLRenderTarget(1, 1, { depthBuffer: false });
  /** Null before the scene was searched. */
  private waiting: Mesh[] | null = null;
  private compiling: Material[] = [];

  /** Call when the scene has other objects. */
  restart() {
    this.waiting = null;
    this.compiling = [];
  }

  get done() {
    return this.waiting?.length === 0 && this.compiling.length === 0;
  }

  /** Call after a frame, so that what it shows does not wait for the programs of the rest. */
  run(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: Camera,
    environment: LoadedEnvironment | null,
    /** The mirror draws the scene too, with the other side of the materials. */
    mirrored: boolean,
  ) {
    const start = performance.now();
    if (start < pausedUntil) return;
    const isOver = () => performance.now() - start >= STEP_MS;
    this.waiting ??= collectMeshes(scene, environment);
    while (this.waiting.length > 0 && !isOver()) {
      const mesh = this.waiting.pop();
      if (mesh !== undefined && isInside(mesh, scene)) this.prepare(renderer, mesh, camera, scene, mirrored);
    }
    // without the extension the first question to a program waits for its compiling
    if (!renderer.extensions.has('KHR_parallel_shader_compile')) this.compiling = [];
    while (!isOver()) {
      const [material] = this.compiling;
      if (material === undefined) break;
      const programs = programsOf(renderer, material);
      if (programs.some((program) => !program.isReady())) break;
      for (const program of programs) program.getUniforms();
      this.compiling.shift();
    }
    const end = performance.now();
    pausedUntil = end + (end - start) * PAUSE;
  }

  private prepare(renderer: WebGLRenderer, mesh: Mesh, camera: Camera, scene: Scene, mirrored: boolean) {
    const materials = [mesh.material].flat();
    if (materials.every((material) => programsOf(renderer, material).length > 0)) return;
    const flipped = mirrored && mesh.layers.isEnabled(0) ? materials.filter(({ side }) => side !== DoubleSide) : [];
    if (flipped.length > 0) {
      flipSides(flipped);
      compileFor(renderer, this.target, mesh, camera, scene);
      flipSides(flipped);
    }
    compileFor(renderer, this.target, mesh, camera, scene);
    this.compiling.push(...materials);
    for (const material of materials) {
      if (!(material instanceof ShaderMaterial)) continue;
      for (const { value } of Object.values(material.uniforms)) {
        if (!(value instanceof Texture) || value instanceof VideoTexture || value instanceof DepthTexture) continue;
        if (value.version > 0 && !value.isRenderTargetTexture && value.image != null) renderer.initTexture(value);
      }
    }
  }

  dispose() {
    this.target.dispose();
  }
}
