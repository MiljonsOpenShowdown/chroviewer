import {
  BackSide,
  BoxGeometry,
  Color,
  FrontSide,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  type WebGLRenderer,
} from 'three';
import { expect, test } from 'vite-plus/test';

import { PlanarMirror } from './planar-mirror';

test('turns the culling around for a material that is switched in later', () => {
  const [first, second] = [new MeshBasicMaterial(), new MeshBasicMaterial()];
  const mesh = new Mesh(new BoxGeometry(), first);
  mesh.userData.materialChoices = [first, second];
  const scene = new Scene().add(mesh);
  const camera = new PerspectiveCamera();
  camera.position.y = 2;
  camera.updateMatrixWorld();
  const mirror = new PlanarMirror({ mirrorQuality: 'high' }, 1, 1);
  mirror.updateMaterials(scene);
  mesh.material = second;

  const sides: number[] = [];
  const renderer = {
    getRenderTarget: () => null,
    getClearColor: (color: Color) => color,
    getClearAlpha: () => 1,
    setClearColor: () => undefined,
    setRenderTarget: () => undefined,
    clear: () => undefined,
    render: () => sides.push(mesh.material.side),
  } as unknown as WebGLRenderer;
  mirror.render(renderer, scene, camera);

  expect(sides).toEqual([BackSide]);
  expect(second.side).toBe(FrontSide);
  mirror.dispose();
});
