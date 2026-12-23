// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/node_effects.rs and
// crates/bsr-engine/src/env/{apply,rig}.rs, changed for WebGL2/three.js
import type { IUniform, ShaderMaterial, Texture, Vector4 } from 'three';

import {
  rendererObjectsForMpbController,
  shaderMaterialsForMpbController,
} from '../environment/environment-component-utils';
import type {
  EnvironmentEventSwitch,
  EnvironmentGlsFxTarget,
  EnvironmentMaterialLight,
} from '../environment/environment-runtime';
import type { EnvironmentSceneBuild } from '../environment/environment-scene-builder';
import { createEnvironmentMaterial } from '../environment/materials/create-environment-material';
import type { EnvironmentMaterialContext } from '../environment/materials/material-context';
import type { EnvironmentData, ObjectReference, StageGateData } from '../environment/types';
import { gammaToLinear, type StageLights } from './stage-lights';

/** ColorArrayLightWithIds: a shader array with one light per slot. */
export interface ColorArrayLightsData {
  MpbController: ObjectReference;
  Count: number;
  Offset: number;
  /** LightSlot: its place among the lights of that id. */
  Lights: { Slot: number; ID: number; LightSlot: number }[];
}

/** Turns the renderer of its object on and off, not the object. */
export interface RendererSwitchData {
  EventType: number;
  ActivateOn: boolean;
  InitialOn: boolean;
}

/** TextureIntSwitchEventEffect. A texture of -1 is the own texture of the material. */
export interface TextureSwitchData {
  MpbController: ObjectReference;
  EventType: number;
  DefaultValue: number;
  Property: string;
  Textures: { Value: number; Texture: number }[];
}

export interface MaterialSwitchFxData {
  MpbController: ObjectReference;
  Materials: (string | null)[];
  ValueBounds: [number, number];
}

/** One component of a vector of a material. */
export interface MaterialVectorFxData {
  MpbController: ObjectReference;
  Property: string;
  Component: number;
  Default: [number, number, number, number];
}

/** The light color array of the materials that show it. */
export interface EnvironmentColorArray {
  lights: ColorArrayLightsData['Lights'];
  arrays: { slots: Vector4[]; linear: boolean }[];
}

const RGB_VALUE = 2_000_000_000;
const BOOST_EVENT = 5;

/** Old Chroma events hold a color in their value, which switches nothing. */
export const isSwitchValue = (value: number) => value < RGB_VALUE;

export function buildStageSwitches(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  textures: readonly (Texture | undefined)[],
): EnvironmentEventSwitch[] {
  return data.objects.flatMap(({ components }, index) => [
    ...(components?.RendererSwitch ?? []).flatMap(({ EventType, ActivateOn, InitialOn }): EnvironmentEventSwitch[] => {
      const node = scene.nodes[index];
      const mesh = node && scene.rendererMeshes.get(node);
      if (mesh === undefined) return [];
      return [
        {
          eventType: EventType,
          defaultValue: InitialOn === ActivateOn ? 1 : 0,
          accepts: isSwitchValue,
          apply: (value) => {
            mesh.visible = (value === 1) === ActivateOn;
          },
        },
      ];
    }),
    ...(components?.TextureSwitch ?? []).map((component): EnvironmentEventSwitch => {
      const uniforms = shaderMaterialsForMpbController(
        data,
        scene.objectShaderMaterials,
        component.MpbController,
      ).flatMap((material) => {
        const uniform: IUniform<Texture> | undefined = material.uniforms[component.Property];
        return uniform === undefined ? [] : [{ uniform, own: uniform.value }];
      });
      const choices = new Map(component.Textures.map(({ Value, Texture }) => [Value, textures[Texture]]));
      const fallback = choices.get(component.DefaultValue);
      return {
        eventType: component.EventType,
        defaultValue: component.DefaultValue,
        accepts: isSwitchValue,
        apply: (value) => {
          const texture = choices.has(value) ? choices.get(value) : fallback;
          for (const { uniform, own } of uniforms) uniform.value = texture ?? own;
        },
      };
    }),
  ]);
}

interface SwitchEvent {
  songBpmTime: number;
  value: number;
}

/**
 * LightManager: the directional lights that are on from a beat on, by index. A light that turns on goes behind the ones
 * that are on already.
 */
export function directionalLightOrders(
  gates: readonly (readonly StageGateData[] | undefined)[],
  eventsForType: (eventType: number) => readonly SwitchEvent[],
): { beat: number; lights: number[] }[] {
  const types = new Set(
    gates.flatMap((list) => (list ?? []).map((gate) => ('EventType' in gate ? gate.EventType : BOOST_EVENT))),
  );
  const changes = [...types]
    .flatMap((type) => eventsForType(type).map(({ songBpmTime, value }) => ({ beat: songBpmTime, type, value })))
    .filter(({ value }) => isSwitchValue(value))
    .sort((a, b) => a.beat - b.beat);
  const values = new Map<number, number>();
  const kept = new Map<number, number>();
  const isOn = (list: readonly StageGateData[] | undefined) =>
    (list ?? []).every((gate) => {
      if (!('EventType' in gate)) return (values.get(BOOST_EVENT) === 1) === gate.ActivateOnBoost;
      const value = (gate.IgnoreOnFail ? kept : values).get(gate.EventType) ?? gate.DefaultValue;
      return gate.Values.includes(value);
    });
  const next = (before: number[]) => {
    const on = gates.flatMap((list, index) => (isOn(list) ? [index] : []));
    return [...before.filter((index) => on.includes(index)), ...on.filter((index) => !before.includes(index))];
  };
  const orders = [{ beat: Number.NEGATIVE_INFINITY, lights: next([]) }];
  changes.forEach(({ beat, type, value }, index) => {
    values.set(type, value);
    if (value !== -1) kept.set(type, value);
    if (changes[index + 1]?.beat === beat) return;
    const before = orders[orders.length - 1]?.lights ?? [];
    const lights = next(before);
    if (lights.join() !== before.join()) orders.push({ beat, lights });
  });
  return orders;
}

export function collectColorArrays(data: EnvironmentData, scene: EnvironmentSceneBuild): EnvironmentColorArray[] {
  return data.objects.flatMap(({ components }) =>
    (components?.ColorArrayLights ?? []).map(({ MpbController, Count, Offset, Lights }) => ({
      lights: Lights,
      arrays: shaderMaterialsForMpbController(data, scene.objectShaderMaterials, MpbController).flatMap(
        ({ uniforms, defines }) => {
          const slots: Vector4[] | undefined = uniforms._ColorsArray?.value;
          if (slots === undefined || uniforms._ColorsArrayLength === undefined) return [];
          uniforms._ColorsArrayLength.value = Count;
          if (uniforms._ColorsArrayOffset !== undefined) uniforms._ColorsArrayOffset.value = Offset;
          // SimpleLit makes the slots linear in its shader
          return [{ slots, linear: defines.SL_COLOR_ARRAY === undefined }];
        },
      ),
    })),
  );
}

/** Without `stage` the lights are off. */
export function applyColorArray({ lights, arrays }: EnvironmentColorArray, stage: StageLights | null) {
  for (const { Slot, ID, LightSlot } of lights) {
    const color = stage?.colorOf(ID, LightSlot);
    for (const { slots, linear } of arrays) {
      const slot = slots[Slot];
      if (slot === undefined) continue;
      if (color === undefined) slot.set(0, 0, 0, 0);
      else if (linear) slot.set(gammaToLinear(color[0]), gammaToLinear(color[1]), gammaToLinear(color[2]), color[3]);
      else slot.set(color[0], color[1], color[2], color[3]);
    }
  }
}

/** Mathf.RoundToInt: a half goes to the even number. */
function roundToInt(value: number) {
  const rounded = Math.round(value);
  return rounded - value === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
}

export function materialSwitchTarget(
  data: EnvironmentData,
  scene: EnvironmentSceneBuild,
  context: EnvironmentMaterialContext,
  materialLights: readonly EnvironmentMaterialLight[],
  { MpbController, Materials, ValueBounds: [min, max] }: MaterialSwitchFxData,
): EnvironmentGlsFxTarget {
  const renderers = rendererObjectsForMpbController(data, MpbController).flatMap((object) => {
    const node = scene.nodes[object];
    const mesh = node && scene.rendererMeshes.get(node);
    const [own] = scene.objectShaderMaterials[object] ?? [];
    if (mesh === undefined || own === undefined) return [];
    const lights = materialLights.filter(({ materials }) => materials.includes(own));
    // The property block stays on the renderer
    const block = (data.objects[object]?.components?.MpbFx ?? []).map(({ PropertyName }) => PropertyName);
    const choices = Materials.map((name): ShaderMaterial => {
      const source = name === null ? undefined : data.materials[name];
      const choice = source === undefined ? undefined : createEnvironmentMaterial(source, context)?.shader;
      if (choice === undefined) return own;
      scene.materialInstances.add(choice);
      for (const name of [...block, '_LookupTexel', '_LookupGridObjectSpacePivot']) {
        const uniform = own.uniforms[name];
        if (uniform !== undefined && choice.uniforms[name] !== undefined) choice.uniforms[name] = uniform;
      }
      for (const { materials } of lights) materials.push(choice);
      return choice;
    });
    // The mirror turns the culling around, also for the materials that are not on the mesh yet
    mesh.userData.materialChoices = choices;
    return [{ mesh, choices }];
  });
  const apply = (value: number) => {
    const index = Math.min(roundToInt(Math.abs(min + (max - min) * 0.5 * (value + 1))), Materials.length - 1);
    for (const { mesh, choices } of renderers) mesh.material = choices[index] ?? mesh.material;
  };
  apply(0);
  return { apply, reset: () => apply(0) };
}

export function materialVectorTarget(
  data: EnvironmentData,
  objectMaterials: ShaderMaterial[][],
  { MpbController, Property, Component, Default }: MaterialVectorFxData,
): EnvironmentGlsFxTarget {
  const vectors = shaderMaterialsForMpbController(data, objectMaterials, MpbController).flatMap(({ uniforms }) => {
    const vector: Vector4 | undefined = uniforms[Property]?.value;
    return vector === undefined ? [] : [vector.set(...Default)];
  });
  const apply = (value: number) => {
    for (const vector of vectors) vector.setComponent(Component, value);
  };
  return { apply, reset: () => apply(Default[Component] ?? 0) };
}
