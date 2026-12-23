import { Color } from 'three';

import type { Rgb } from '../../core/colors';
import { GAME_SPRITE_MESH } from '../game-stage/convert-pack';
import { createStageLight } from '../game-stage/stage-lights';
import {
  componentAt,
  groupEffects,
  referenceKey,
  shaderMaterialsForMpbController,
} from './environment-component-utils';
import { lightBindings } from './environment-light-runtime';
import type { EnvironmentLighting } from './environment-lighting';
import type { EnvironmentGlsColorGroup, EnvironmentGlsColorTarget } from './environment-runtime';
import type { EnvironmentSceneBuild } from './environment-scene-builder';
import type { EnvironmentData, ObjectReference } from './types';
type ControlledMaterialType = 'MaterialLightController' | 'InstancedMaterialLightController' | 'SpriteLightController';

const controlledMaterialTypes: ControlledMaterialType[] = [
  'MaterialLightController',
  'InstancedMaterialLightController',
  'SpriteLightController',
];

function glsLightControllerAt(data: EnvironmentData, reference: ObjectReference) {
  const index = reference.componentIndex ?? 0;
  switch (reference.component) {
    case 'InstancedMaterialLightController':
      return componentAt(data, reference.obj, 'InstancedMaterialLightController', index);
    case 'LightIntensityController':
      return componentAt(data, reference.obj, 'LightIntensityController', index);
    case 'LightSink':
      return componentAt(data, reference.obj, 'LightSink', index);
    case 'MaterialLightController':
      return componentAt(data, reference.obj, 'MaterialLightController', index);
    case 'ParametricBloomFogLightController':
      return componentAt(data, reference.obj, 'ParametricBloomFogLightController', index);
    case 'SpriteLightController':
      return componentAt(data, reference.obj, 'SpriteLightController', index);
    default:
      return undefined;
  }
}

export function buildEnvironmentGlsColors(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  lighting: EnvironmentLighting,
  gameLook: boolean,
): EnvironmentGlsColorGroup[] {
  /** The lights at the hit points of the colliding tubes, tube-collisions.ts colors them. */
  const hitLights = new Set(
    data.objects.flatMap(({ components }) =>
      (components?.TubeCollision ?? []).flatMap(({ Lights }) =>
        Lights.flatMap(({ HitPoint }) => HitPoint?.Light?.obj ?? []),
      ),
    ),
  );

  /** The object a light shows and hides. In the game look a light that never hides leaves it to the switches. */
  function visibilityNode(reference: ObjectReference) {
    if (gameLook && reference.component === 'InstancedMaterialLightController') {
      const controller = componentAt(
        data,
        reference.obj,
        'InstancedMaterialLightController',
        reference.componentIndex ?? 0,
      );
      if (controller?.HideOnZeroAlpha !== 1) return undefined;
    }
    return scene.nodes[reference.obj];
  }

  function mpbColorSetterFor(reference: ObjectReference) {
    const setterReference = componentAt(
      data,
      reference.obj,
      'InstancedMaterialLightController',
      reference.componentIndex ?? 0,
    )?.MpbColorSetter;
    return setterReference === undefined
      ? undefined
      : componentAt(data, setterReference.obj, 'MaterialPropertyBlockColorSetter', setterReference.componentIndex ?? 0);
  }

  function controllerMaterials(reference: ObjectReference) {
    const componentIndex = reference.componentIndex ?? 0;
    if (reference.component === 'InstancedMaterialLightController' && hitLights.has(reference.obj)) return [];
    if (reference.component === 'MaterialLightController') {
      const controller = componentAt(data, reference.obj, 'MaterialLightController', componentIndex);
      return controller?.Renderer === null || controller?.Renderer === undefined
        ? []
        : (scene.objectShaderMaterials[controller.Renderer.obj] ?? []);
    }
    if (reference.component === 'InstancedMaterialLightController') {
      const setter = mpbColorSetterFor(reference);
      return setter === undefined
        ? []
        : shaderMaterialsForMpbController(data, scene.objectShaderMaterials, setter.Controller);
    }
    if (reference.component === 'SpriteLightController') {
      const controller = componentAt(data, reference.obj, 'SpriteLightController', componentIndex);
      return scene.objectShaderMaterials[controller?.Renderer?.obj ?? reference.obj] ?? [];
    }
    // A light that is its own glow: its parametric light sets the material already
    if (data.objects[reference.obj]?.mesh === GAME_SPRITE_MESH) return [];
    return scene.objectShaderMaterials[reference.obj] ?? [];
  }

  /** Game look: the color of the material as it was made, which SetAlphaOnly and SetColorOnly keep. */
  function authoredColor(reference: ObjectReference, property: string) {
    const [material] = controllerMaterials(reference);
    if (material?.userData.gameStage !== true) return undefined;
    const value: unknown = material.uniforms[property]?.value;
    const alpha: unknown = material.uniforms[`${property}Alpha`]?.value;
    const color: Rgb | undefined = value instanceof Color ? [value.r, value.g, value.b] : undefined;
    return { color, alpha: typeof alpha === 'number' ? alpha : undefined };
  }

  function controllerColorTransform(reference: ObjectReference): EnvironmentGlsColorTarget['transform'] {
    const componentIndex = reference.componentIndex ?? 0;
    if (reference.component === 'MaterialLightController') {
      const controller = componentAt(data, reference.obj, 'MaterialLightController', componentIndex);
      if (controller !== undefined) {
        const authored = authoredColor(reference, controller.Property);
        const authoredRgb = controller.SetAlphaOnly === 0 ? undefined : authored?.color;
        const fullAlpha = authored !== undefined && authoredRgb === undefined && controller.AlphaIntoColor !== 0;
        return (color, alpha) => {
          const adjustedAlpha = alpha * controller.AlphaIntensity;
          let adjustedColor: Rgb =
            authoredRgb ??
            (controller.AlphaIntoColor !== 0 ? [adjustedAlpha, adjustedAlpha, adjustedAlpha] : color);
          let multiplier = 1;
          if (controller.MultiplyColorWithAlpha !== 0) multiplier *= adjustedAlpha;
          if (controller.MultiplyColor !== 0) multiplier *= controller.ColorMultiplier;
          adjustedColor = [adjustedColor[0] * multiplier, adjustedColor[1] * multiplier, adjustedColor[2] * multiplier];
          return {
            color: adjustedColor,
            alpha:
              controller.SetColorOnly !== 0 ? (authored?.alpha ?? controller.Alpha) : fullAlpha ? 1 : adjustedAlpha,
            visible: true,
          };
        };
      }
    }
    if (reference.component === 'InstancedMaterialLightController') {
      const controller = componentAt(data, reference.obj, 'InstancedMaterialLightController', componentIndex);
      const setter = mpbColorSetterFor(reference);
      if (controller !== undefined) {
        return (color, alpha) => {
          let adjustedAlpha =
            controller.SetColorOnly !== 0 ? alpha : Math.max(controller.MinAlpha, alpha) * controller.Intensity;
          if (controller.SaturateIntensity !== 0) adjustedAlpha = Math.min(Math.max(adjustedAlpha, 0), 1);
          const colorMultiplier =
            controller.MultiplyColorByAlpha === 1 ? alpha : controller.MultiplyColorByAlpha === 2 ? adjustedAlpha : 1;
          const intensity = controller.HDR !== 0 ? controller.Intensity : 1;
          const finalAlpha = controller.InverseAlpha === 1 ? 1 - adjustedAlpha * intensity : adjustedAlpha * intensity;
          const setterMultiplier = setter?.MultiplyWithAlpha === 0 ? 1 : finalAlpha;
          return {
            color: [
              color[0] * colorMultiplier * intensity * setterMultiplier,
              color[1] * colorMultiplier * intensity * setterMultiplier,
              color[2] * colorMultiplier * intensity * setterMultiplier,
            ],
            alpha: finalAlpha,
            visible: controller.HideOnZeroAlpha !== 1 || finalAlpha > 0.01,
          };
        };
      }
    }
    if (reference.component === 'SpriteLightController') {
      const controller = componentAt(data, reference.obj, 'SpriteLightController', componentIndex);
      if (controller !== undefined) {
        return (color, alpha) => {
          const adjustedAlpha = controller.SetColorOnly !== 0 ? alpha : Math.max(alpha, controller.MinAlpha);
          const colorMultiplier =
            controller.MultiplyColorByAlpha === 1 ? alpha : controller.MultiplyColorByAlpha === 2 ? adjustedAlpha : 1;
          return {
            color: [
              color[0] * colorMultiplier * controller.Intensity,
              color[1] * colorMultiplier * controller.Intensity,
              color[2] * colorMultiplier * controller.Intensity,
            ],
            alpha: adjustedAlpha * controller.Intensity,
            visible:
              controller.HideIfAlphaOutOfRange === 0 ||
              (adjustedAlpha >= controller.HideAlphaRangeMin && adjustedAlpha <= controller.HideAlphaRangeMax),
          };
        };
      }
    }
    return (color, alpha) => ({ color, alpha, visible: true });
  }

  function controllerColorProperty(reference: ObjectReference) {
    const componentIndex = reference.componentIndex ?? 0;
    if (reference.component === 'MaterialLightController') {
      return componentAt(data, reference.obj, 'MaterialLightController', componentIndex)?.Property;
    }
    if (reference.component === 'InstancedMaterialLightController') {
      return mpbColorSetterFor(reference)?.Property;
    }
    return '_Color';
  }

  data.objects.forEach((object, objectIndex) => {
    for (const component of controlledMaterialTypes) {
      object.components?.[component]?.forEach((controller, componentIndex) => {
        if (!controller.enabled) return;
        const reference: ObjectReference = { obj: objectIndex, component, componentIndex };
        const effects = scene.lightEffectsByTarget.get(referenceKey(reference)) ?? [];
        if (effects.length === 0 && controller.StageLight === undefined) return;
        const materials = controllerMaterials(reference);
        if (materials.length === 0) return;
        const node = visibilityNode(reference);
        lighting.materialLights.push({
          materials,
          stage:
            controller.StageLight && createStageLight(controller.StageLight, lightBindings(effects, controller.ID)),
          bindings: lightBindings(effects, controller.ID),
          intensityMultiplier: 1,
          initialVisible: node?.visible,
          node,
          transform: controllerColorTransform(reference),
          colorProperty: controllerColorProperty(reference) ?? '_Color',
        });
      });
    }
  });

  return groupEffects(data, 'LightColorGroupEffectManager', 'LightColorGroupEffect').flatMap(({ groupId, effect }) => {
    if (!effect.enabled) return [];
    const targets = effect.lightEntries.flatMap((reference): EnvironmentGlsColorTarget[] => {
      const controller = glsLightControllerAt(data, reference);
      if (controller?.enabled !== true) return [];
      const parametric = lighting.parametricTargets.get(referenceKey(reference));
      return [
        {
          id: controller.ID,
          node: reference.component === 'ParametricBloomFogLightController' ? undefined : visibilityNode(reference),
          materials: controllerMaterials(reference),
          colorProperty: controllerColorProperty(reference) ?? '_Color',
          segments: parametric?.segments ?? [],
          materialLights: parametric?.materialLights ?? [],
          transform: controllerColorTransform(reference),
        },
      ];
    });
    return [{ color: effect.Color, switchedIds: effect.SwitchedIDs, groupId, count: effect.Count, targets }];
  });
}
