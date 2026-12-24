// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/collisions.rs and
// crates/bsr-game/src/lights/apply.rs (InstancedLight), changed for WebGL2/three.js: tube lights that end at what they
// hit, their reflections and the marks at the hit points
import { Quaternion, Vector3, type Object3D, type ShaderMaterial } from 'three';

import { decomposeTransform } from '../../core/noodle-runtime';
import { evaluateAnimationCurve } from '../environment/animation-curve';
import { componentAt, referenceKey, shaderMaterialsForMpbController } from '../environment/environment-component-utils';
import type { EnvironmentLighting, EnvironmentParametricTarget } from '../environment/environment-lighting';
import type { EnvironmentLightSegment } from '../environment/environment-runtime';
import type { EnvironmentSceneBuild } from '../environment/environment-scene-builder';
import type {
  EnvironmentData,
  InstancedMaterialLightControllerData,
  TubeCollisionLightData,
} from '../environment/types';
import { shaderColorUniform } from '../materials/shared';
import { StageColliders, type StageHit } from './stage-physics';

const UP = new Vector3(0, 1, 0);
const OFF_ALPHA = 0.01;

interface HitPoint {
  node: Object3D;
  transform: Object3D;
  restRotation: Quaternion;
  curve: NonNullable<TubeCollisionLightData['HitPoint']>['Curve'];
  light?: {
    node: Object3D;
    controller: InstancedMaterialLightControllerData;
    multiplyWithAlpha: boolean;
    property: string;
    materials: ShaderMaterial[];
  };
}

interface CollisionLight {
  target: EnvironmentParametricTarget;
  outputIndex: number;
  length: number;
  hidesWithoutAlpha: boolean;
  hitPoint?: HitPoint;
  // The last ray and what it hit
  origin: Vector3;
  direction: Vector3;
  maximum: number;
  colliderVersion: number;
  hit: StageHit;
  // What the light was last given
  setLength: number;
  setCollision: number;
  setStartAlpha: number;
}

interface CollisionEffect {
  origin: Object3D;
  mask: number;
  scaleNode?: Object3D;
  main: CollisionLight;
  bounces: CollisionLight[];
}

function visibleInHierarchy(node: Object3D) {
  for (let current: Object3D | null = node; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

const inverseLerp = (end: number, value: number) => (end === 0 ? 0 : Math.min(Math.max(value / end, 0), 1));

export function buildTubeCollisions(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  lighting: EnvironmentLighting,
) {
  const effects = collectEffects(data, scene, lighting);
  if (effects.length === 0) return { apply: () => undefined, dispose: () => undefined };
  const colliders = new StageColliders();
  data.objects.forEach((object, index) => {
    const node = scene.nodes[index];
    if (node === undefined) return;
    for (const collider of object.components?.StageCollider ?? []) {
      colliders.add(collider, node, collider.Mesh === undefined ? undefined : data.colliderMeshes?.[collider.Mesh]);
    }
  });

  const origin = new Vector3();
  const direction = new Vector3();
  const point = new Vector3();
  const parentPosition = new Vector3();
  const parentScale = new Vector3();
  const parentRotation = new Quaternion();
  const rotation = new Quaternion();
  const forward = new Vector3();

  function cast(light: CollisionLight, maximum: number, mask: number) {
    if (
      light.colliderVersion === colliders.version &&
      light.maximum === maximum &&
      light.origin.equals(origin) &&
      light.direction.equals(direction)
    ) {
      return;
    }
    colliders.raycast(origin, direction, maximum, mask, light.hit);
    light.colliderVersion = colliders.version;
    light.maximum = maximum;
    light.origin.copy(origin);
    light.direction.copy(direction);
  }

  /** Puts a node at `point` with `rotation`, both in the world. */
  function place(node: Object3D) {
    const { position, quaternion } = node;
    const { x, y, z } = position;
    const { x: qx, y: qy, z: qz, w: qw } = quaternion;
    position.copy(point);
    quaternion.copy(rotation);
    if (node.parent !== null) {
      decomposeTransform(node.parent.matrixWorld, parentPosition, parentRotation, parentScale);
      node.parent.worldToLocal(position);
      quaternion.premultiply(parentRotation.invert()).normalize();
    }
    const moved =
      position.x !== x ||
      position.y !== y ||
      position.z !== z ||
      quaternion.x !== qx ||
      quaternion.y !== qy ||
      quaternion.z !== qz ||
      quaternion.w !== qw;
    if (!moved) return;
    node.updateMatrix();
    node.updateMatrixWorld(true);
  }

  function hideHitPoint({ hitPoint }: CollisionLight) {
    if (hitPoint !== undefined) hitPoint.node.visible = false;
  }

  function showHitPoint(light: CollisionLight, output: EnvironmentLightSegment, collisionLength: number) {
    const { hit, hitPoint } = light;
    if (hitPoint === undefined) return;
    hitPoint.node.visible = hit.distance >= 0;
    if (hit.distance < 0) return;
    const { transform } = hitPoint;
    point.copy(origin).addScaledVector(direction, hit.distance);
    rotation.copy(hitPoint.restRotation);
    if (transform.parent !== null) {
      decomposeTransform(transform.parent.matrixWorld, parentPosition, parentRotation, parentScale);
      rotation.premultiply(parentRotation);
    }
    forward.set(0, 0, -1).applyQuaternion(rotation);
    rotation.premultiply(parentRotation.setFromUnitVectors(forward, hit.normal));
    place(transform);
    if (hitPoint.light === undefined) return;
    const intensity = evaluateAnimationCurve(hitPoint.curve, inverseLerp(light.length, collisionLength));
    lightHitPoint(hitPoint.light, hitPoint.node, output, intensity);
  }

  /** Gives the light its length and gives back the alpha it has at its end. */
  function setLight(
    light: CollisionLight,
    output: EnvironmentLightSegment,
    collisionLength: number,
    startAlpha: number,
  ) {
    const { target } = light;
    if (
      light.setLength !== light.length ||
      light.setCollision !== collisionLength ||
      light.setStartAlpha !== startAlpha
    ) {
      light.setLength = light.length;
      light.setCollision = collisionLength;
      light.setStartAlpha = startAlpha;
      target.setLength(light.length, collisionLength, startAlpha);
      for (const child of target.matrixTargets) child.updateMatrixWorld(true);
    }
    const lengthFactor = output.multiplyLengthByAlpha
      ? evaluateAnimationCurve(output.alphaToLengthCurve, output.alpha)
      : 1;
    const fogFactor = output.multiplyLengthByAlpha
      ? evaluateAnimationCurve(output.alphaToBloomLengthCurve, output.alpha)
      : 1;
    const visibleLength = Math.min(collisionLength, light.length);
    output.localStart[1] = -visibleLength * fogFactor * output.center;
    output.localEnd[1] = visibleLength * fogFactor * (1 - output.center);
    output.startAlpha = startAlpha;
    output.endAlpha = target.endAlpha * lengthFactor;
    const end =
      light.hit.distance < 0
        ? target.endAlpha
        : startAlpha + (target.endAlpha - startAlpha) * inverseLerp(light.length, visibleLength);
    return end * lengthFactor;
  }

  function apply(segments: EnvironmentLightSegment[]) {
    colliders.update();
    for (const { origin: originNode, mask, scaleNode, main, bounces } of effects) {
      const mainOutput = segments[main.outputIndex];
      if (mainOutput === undefined) continue;
      if (!visibleInHierarchy(originNode) || (main.hidesWithoutAlpha && mainOutput.alpha <= OFF_ALPHA)) {
        hideHitPoint(main);
        for (const bounce of bounces) hideBounce(bounce, segments);
        continue;
      }
      origin.setFromMatrixPosition(originNode.matrixWorld);
      direction.setFromMatrixColumn(originNode.matrixWorld, 1).normalize();
      const scale = scaleNode?.scale.y ?? 1;
      cast(main, main.length * scale, mask);
      const collisionLength = main.hit.distance < 0 ? Number.POSITIVE_INFINITY : main.hit.distance / scale;
      let endAlpha = setLight(main, mainOutput, collisionLength, main.target.startAlpha);
      showHitPoint(main, mainOutput, collisionLength);
      let previous = main;
      let reflected = true;
      for (const bounce of bounces) {
        const output = segments[bounce.outputIndex];
        reflected = reflected && previous.hit.distance >= 0 && previous.hit.reflects;
        if (!reflected || output === undefined) {
          hideBounce(bounce, segments);
          continue;
        }
        const { hit } = previous;
        origin.addScaledVector(direction, hit.distance);
        direction.addScaledVector(hit.normal, -2 * direction.dot(hit.normal));
        bounce.length = previous.length - hit.distance;
        point.copy(origin);
        rotation.setFromUnitVectors(UP, forward.copy(direction).normalize());
        bounce.target.node.visible = true;
        place(bounce.target.node);
        // The reflections carry the light id of the main light
        output.color = mainOutput.color;
        output.alpha = mainOutput.alpha;
        cast(bounce, bounce.length, mask);
        const bounceCollision = bounce.hit.distance < 0 ? Number.POSITIVE_INFINITY : bounce.hit.distance;
        endAlpha = setLight(bounce, output, bounceCollision, endAlpha);
        showHitPoint(bounce, output, bounceCollision);
        previous = bounce;
      }
    }
  }

  function hideBounce(bounce: CollisionLight, segments: EnvironmentLightSegment[]) {
    bounce.target.node.visible = false;
    hideHitPoint(bounce);
    const output = segments[bounce.outputIndex];
    if (output !== undefined) output.alpha = 0;
  }

  return { apply, dispose: () => undefined };
}

/** InstancedMaterialLightWithId with the intensity of the hit point. */
function lightHitPoint(
  { node, controller, multiplyWithAlpha, property, materials }: NonNullable<HitPoint['light']>,
  hitPointNode: Object3D,
  { color, alpha: lightAlpha }: EnvironmentLightSegment,
  intensity: number,
) {
  let alpha = lightAlpha;
  if (controller.SetColorOnly === 0) {
    alpha = Math.max(alpha, controller.MinAlpha) * intensity;
    if (controller.SaturateIntensity !== 0) alpha = Math.min(Math.max(alpha, 0), 1);
  }
  let multiplier =
    controller.MultiplyColorByAlpha === 1 ? lightAlpha : controller.MultiplyColorByAlpha === 2 ? alpha : 1;
  if (controller.HDR !== 0) {
    multiplier *= intensity;
    alpha *= intensity;
  }
  if (controller.InverseAlpha === 1) alpha = 1 - alpha;
  if (multiplyWithAlpha) multiplier *= alpha;
  const visible = controller.HideOnZeroAlpha !== 1 || alpha > OFF_ALPHA;
  if (node !== hitPointNode) node.visible = visible;
  else if (!visible) node.visible = false;
  for (const material of materials) {
    shaderColorUniform(material, property)?.setRGB(color[0] * multiplier, color[1] * multiplier, color[2] * multiplier);
    const alphaUniform = material.uniforms[`${property}Alpha`];
    if (alphaUniform !== undefined) alphaUniform.value = alpha;
  }
}

function collectEffects(data: EnvironmentData, scene: EnvironmentSceneBuild, lighting: EnvironmentLighting) {
  function hitPointFor(source: NonNullable<TubeCollisionLightData['HitPoint']>): HitPoint | undefined {
    const node = scene.nodes[source.Object.obj];
    const transform = scene.nodes[source.Transform.obj];
    if (node === undefined || transform === undefined) return undefined;
    const hitPoint = { node, transform, restRotation: transform.quaternion.clone(), curve: source.Curve };
    const lightNode = source.Light === undefined ? undefined : scene.nodes[source.Light.obj];
    const controller =
      source.Light === undefined
        ? undefined
        : componentAt(data, source.Light.obj, 'InstancedMaterialLightController', 0);
    const setter =
      controller === undefined
        ? undefined
        : componentAt(
            data,
            controller.MpbColorSetter.obj,
            'MaterialPropertyBlockColorSetter',
            controller.MpbColorSetter.componentIndex ?? 0,
          );
    if (lightNode === undefined || controller === undefined || setter === undefined) return hitPoint;
    return {
      ...hitPoint,
      light: {
        node: lightNode,
        controller,
        multiplyWithAlpha: setter.MultiplyWithAlpha !== 0,
        property: setter.Property,
        materials: shaderMaterialsForMpbController(data, scene.objectShaderMaterials, setter.Controller),
      },
    };
  }

  function lightFor({ Light, HitPoint }: TubeCollisionLightData): CollisionLight | undefined {
    const target = lighting.parametricTargets.get(referenceKey(Light));
    const controller = componentAt(data, Light.obj, 'ParametricBloomFogLightController', Light.componentIndex ?? 0);
    const segment = target?.segments[0];
    if (target === undefined || controller === undefined || segment === undefined) return undefined;
    const hitPoint = HitPoint === undefined ? undefined : hitPointFor(HitPoint);
    if (hitPoint !== undefined) hitPoint.node.visible = false;
    return {
      target,
      outputIndex: lighting.lightSegments.indexOf(segment),
      length: controller.Length,
      hidesWithoutAlpha: controller.DisableRenderersOnZeroAlpha !== 0,
      hitPoint,
      origin: new Vector3(),
      direction: new Vector3(),
      maximum: Number.NaN,
      colliderVersion: -1,
      hit: { distance: -1, normal: new Vector3(), reflects: false },
      setLength: Number.NaN,
      setCollision: Number.NaN,
      setStartAlpha: Number.NaN,
    };
  }

  return data.objects.flatMap((object, index): CollisionEffect[] =>
    (object.components?.TubeCollision ?? []).flatMap(({ LayerMask, ScaleTransform, Lights }) => {
      const origin = scene.nodes[index];
      const [main, ...bounces] = Lights.flatMap((light) => lightFor(light) ?? []);
      if (origin === undefined || main === undefined) return [];
      const scaleNode = ScaleTransform === undefined ? undefined : scene.nodes[ScaleTransform.obj];
      return [{ origin, mask: LayerMask, scaleNode, main, bounces }];
    }),
  );
}
