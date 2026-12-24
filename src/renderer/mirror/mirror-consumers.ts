import { Frustum, Matrix4, Mesh, WebGLCoordinateSystem, type Camera, type Material, type Object3D } from 'three';
import { z } from 'zod';

import { environmentMaterialFamily } from '../environment/materials/create-environment-material';
import { FOG_AFTER_BLUR_LAYER, FOG_BEFORE_BLUR_LAYER } from './planar-mirror';

const meshSchema = z.custom<Mesh>((value) => value instanceof Mesh);
const FOG_LAYER_MASK = (1 << FOG_BEFORE_BLUR_LAYER) | (1 << FOG_AFTER_BLUR_LAYER);
const frustum = new Frustum();
const viewProjection = new Matrix4();

function materialsFor(mesh: Mesh): Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

function visibleInHierarchy(object: Object3D) {
  let current: Object3D | null = object;
  while (current !== null) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}

export function collectMirrorConsumers(root: Object3D) {
  const consumers: Mesh[] = [];
  root.traverse((object) => {
    const mesh = meshSchema.safeParse(object);
    if (!mesh.success) return;
    if (materialsFor(mesh.data).some((material) => environmentMaterialFamily(material) === 'mirror')) {
      consumers.push(mesh.data);
    }
  });
  return consumers;
}

function showsMirror(mesh: Mesh) {
  return (
    visibleInHierarchy(mesh) &&
    materialsFor(mesh).some((material) => material.visible && environmentMaterialFamily(material) === 'mirror')
  );
}

export function hasVisibleMirrorConsumer(consumers: readonly Mesh[], camera: Camera) {
  return consumers.some((mesh) => camera.layers.test(mesh.layers) && showsMirror(mesh));
}

/** Whether a draw of this view can read the reflection. The camera's matrices have to be current. */
export function isMirrorConsumerInView(consumers: readonly Mesh[], camera: Camera) {
  // The fog of the game look has a wider camera of its own, and its draws read the reflection too
  if (consumers.some((mesh) => (mesh.layers.mask & FOG_LAYER_MASK) !== 0 && showsMirror(mesh))) return true;
  // The renderer's own culling test: the view does not draw what fails it
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(viewProjection, WebGLCoordinateSystem, camera.reversedDepth);
  return consumers.some(
    (mesh) =>
      camera.layers.test(mesh.layers) && showsMirror(mesh) && (!mesh.frustumCulled || frustum.intersectsObject(mesh)),
  );
}
