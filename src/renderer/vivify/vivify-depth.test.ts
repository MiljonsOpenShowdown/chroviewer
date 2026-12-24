import {
  BoxGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PerspectiveCamera,
  Scene,
  Vector3,
  type WebGLRenderer,
} from 'three';
import { expect, test, vi } from 'vite-plus/test';

import { DEPTH_TEXTURE_LAYER, MAIN_ONLY_LAYER } from '../mirror/planar-mirror';
import { VivifyDepth } from './vivify-depth';
import { VivifyValues } from './vivify-uniforms';

function sceneWithCasters() {
  const scene = new Scene();
  const add = (name: string, options: ConstructorParameters<typeof MeshBasicMaterial>[0], castsDepth?: boolean) => {
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial(options));
    mesh.name = name;
    if (castsDepth !== undefined) mesh.userData.castsDepth = castsDepth;
    scene.add(mesh);
    return mesh;
  };
  add('note', {});
  add('glow', { transparent: true });
  add('sky', { depthWrite: false });
  add('hidden', {}).visible = false;
  add('fog', {}).layers.set(4);
  const wall = add('wall', { transparent: true, depthWrite: false }, true);
  add('frame', {}, false);
  const vivify = new Object3D();
  vivify.add(new Mesh(new BoxGeometry(), new MeshBasicMaterial()));
  scene.add(vivify);
  return { scene, vivify, wall };
}

test('draws what casts into its own target and leaves the scene and the renderer as they were', () => {
  const { scene, vivify, wall } = sceneWithCasters();
  const camera = new PerspectiveCamera();
  camera.layers.enable(MAIN_ONLY_LAYER);
  const { mask } = camera.layers;
  const previous = {};
  let target: unknown = previous;
  const drawn: unknown[] = [];
  const renderer = {
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget: (next: unknown) => (target = next),
    getContext: () => ({ NONE: 0, drawBuffers: vi.fn() }),
    clear: vi.fn(),
    render: vi.fn((object: Object3D) => {
      if (object !== scene) return;
      const names: string[] = [];
      scene.traverseVisible((child) => {
        if (child instanceof Mesh && child.layers.test(camera.layers)) names.push(child.name);
      });
      drawn.push([names, wall.material.depthWrite, target]);
    }),
  };
  const depth = new VivifyDepth();
  const texture = depth.render(renderer as unknown as WebGLRenderer, scene, camera, 64, 32, vivify);

  expect(drawn).toEqual([[['note', 'wall'], true, expect.anything()]]);
  expect((drawn[0] as unknown[])[2]).not.toBe(texture.renderTarget);
  expect(texture.image).toMatchObject({ width: 64, height: 32 });
  expect(target).toBe(previous);
  expect(renderer.autoClear).toBe(true);
  expect(camera.layers.mask).toBe(mask);
  expect(wall.material.depthWrite).toBe(false);
  scene.traverse(({ layers }) => expect(layers.isEnabled(DEPTH_TEXTURE_LAYER)).toBe(false));

  renderer.render.mockImplementationOnce(() => {
    throw new Error('lost');
  });
  expect(() => depth.render(renderer as unknown as WebGLRenderer, scene, camera, 64, 32, vivify)).toThrow('lost');
  expect([target, camera.layers.mask, wall.material.depthWrite]).toEqual([previous, mask, false]);
});

test('the reversed depth is what the shaders of the bundle decode', () => {
  const camera = new PerspectiveCamera(60, 2, 0.1, 5000);
  camera.updateMatrixWorld();
  const values = new VivifyValues();
  values.setFrame(camera, 0, 64, 32);
  const [x = 0, y = 0, z = 0, w = 0] = values.d3d.zBufferParams;
  for (const distance of [0.1, 3, 400, 5000]) {
    const depth = (new Vector3(0, 0, -distance).applyMatrix4(camera.projectionMatrix).z + 1) / 2;
    // LinearEyeDepth and Linear01Depth
    expect(1 / (z * (1 - depth) + w) / distance).toBeCloseTo(1, 6);
    expect((1 / (x * (1 - depth) + y)) * camera.far).toBeCloseTo(distance, 2);
    // SV_Position.z of the same point
    const clip = new Vector3(0, 0, distance).applyMatrix4(new Matrix4().fromArray(values.d3d.viewProjection));
    expect(clip.z).toBeCloseTo(1 - depth, 6);
  }
});
