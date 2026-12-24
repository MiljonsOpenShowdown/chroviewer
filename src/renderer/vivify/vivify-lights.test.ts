import { Box3, DataUtils, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, test } from 'vite-plus/test';

import { createVivifyMap } from '../../core/vivify-data';
import { gammaToLinear } from '../game-stage/stage-lights';
import type { VivifyLight, VivifyNode } from './pack';
import { createVivifyFalloff, setVivifyAmbient, setVivifyFog, VivifyLighting } from './vivify-lights';
import { VivifyValues } from './vivify-uniforms';

const light = (changes: Partial<VivifyLight> = {}): VivifyLight => ({
  kind: 1,
  enabled: true,
  color: [1, 0.5, 0, 1],
  intensity: 0.5,
  range: 6,
  spot_angle: 30,
  render_mode: 0,
  shadows: 0,
  shadow_strength: 1,
  shadow_bias: 0.05,
  shadow_normal_bias: 0.4,
  shadow_near_plane: 0.2,
  shadow_custom_resolution: -1,
  culling_mask: 1,
  draw_halo: false,
  ...changes,
});

const instance = (...lights: VivifyLight[]) => ({
  root: { visible: true },
  animation: {
    nodes: lights.map((entry) => ({ lights: [entry] }) as VivifyNode),
    active: new Uint8Array(lights.length).fill(1),
    light: (_: number, own: VivifyLight) => own,
  },
  worlds: lights.map(() => new Matrix4().makeRotationX(Math.PI / 2).scale(new Vector3(2, 2, 2))),
});

describe('Vivify lights', () => {
  test('the main light is the most important directional light, linear, against its forward axis', () => {
    const values = new VivifyValues();
    const lighting = new VivifyLighting();
    const lit = instance(light({ kind: 2, intensity: 9 }), light({ intensity: 1, render_mode: 2 }), light());
    lighting.update(values, [lit]);
    [0, 1, 0, 0].forEach((v, i) => expect(values.lightDirection[i]).toBeCloseTo(v));
    expect(values.lightColor[0]).toBeCloseTo(gammaToLinear(0.5));
    expect(values.lightColor[1]).toBeCloseTo(gammaToLinear(0.25));
    lighting.apply(values, 1, new Matrix4());
    expect([...values.lightColor, ...values.lightDirection]).toEqual(Array(8).fill(0));
    lit.root.visible = false;
    lighting.update(values, [lit]);
    expect([...values.lightColor, ...values.lightDirection]).toEqual(Array(8).fill(0));
  });

  test('ambient light is zero before an event, then follows the animated setting', () => {
    const map = createVivifyMap(
      JSON.stringify({
        customData: {
          pointDefinitions: {
            fade: [
              [0, 0, 0, 1, 0],
              [1, 1, 1, 1, 1],
            ],
          },
          customEvents: [
            {
              b: 2,
              t: 'SetRenderingSettings',
              d: {
                duration: 2,
                renderSettings: { ambientLight: 'fade', fog: 1, fogColor: [1, 0.5, 0, 1], fogEndDistance: 64 },
              },
            },
          ],
        },
      }),
      [],
      { beatsPerMinute: 60 },
      [],
    );
    const values = new VivifyValues();
    setVivifyAmbient(values, map.ambient, 1);
    expect(values.ambientSh[0]?.[3]).toBe(0);
    setVivifyAmbient(values, map.ambient, 3);
    expect(values.ambientSh[0]?.[3]).toBeCloseTo(gammaToLinear(0.5));
    setVivifyAmbient(values, map.ambient, 9);
    expect(values.ambientSh[2]?.[3]).toBeCloseTo(1);
    expect(map.unsupportedSettings).toEqual(['renderSettings.fog']);

    // GameCore: black, density 0.05, linear from 0 to 300
    setVivifyFog(values, map.fog, 1);
    expect([...values.fogColor]).toEqual([0, 0, 0, 1]);
    [0.05 * 1.2011224, 0.05 * 1.442695, -1 / 300, 1].forEach((v, i) => expect(values.fogParams[i]).toBeCloseTo(v, 6));
    setVivifyFog(values, map.fog, 9);
    expect(values.fogColor[1]).toBeCloseTo(gammaToLinear(0.5));
    expect(values.fogParams[2]).toBeCloseTo(-1 / 64);
    // additive light must not add the fog again
    const lighting = new VivifyLighting();
    lighting.update(values, [instance(light({ kind: 2, render_mode: 1 }))]);
    lighting.apply(values, 0, new Matrix4());
    expect(lighting.setPixel(values, 0)).toBeDefined();
    expect([...values.fogColor]).toEqual([0, 0, 0, 0]);
    lighting.setBase(values);
    expect(values.fogColor[0]).toBe(1);
  });

  test('point light bounds, spot cones and layer masks determine vertex slots', () => {
    const values = new VivifyValues();
    values.setFrame(new PerspectiveCamera(70), 0, 100, 100);
    const lighting = new VivifyLighting();
    const lit = instance(light({ kind: 0 }), light({ kind: 2, range: 2 }), light({ kind: 2, culling_mask: 2 }));
    lit.worlds = [
      new Matrix4().makeTranslation(0, 0, 3),
      new Matrix4().makeTranslation(0.5, 0, 6),
      new Matrix4().makeTranslation(0, 0, 6),
    ];
    const bounds = new Box3(new Vector3(-0.2, -0.2, -0.2), new Vector3(0.2, 0.2, 0.2));
    lighting.update(values, [lit]);
    expect(lighting.apply(values, 0, new Matrix4().makeTranslation(0, 0, 6), bounds)).toBe(true);
    expect(values.vertexLights[2]?.[0]).toBe(6);
    expect(values.vertexLights[2]?.[1]).toBe(3);
    expect(values.vertexLights[3]?.[0]).toBeCloseTo(25 / 4);
    expect(values.vertexLightColors[0]).toBeCloseTo(gammaToLinear(0.5));
    expect(lighting.apply(values, 0, new Matrix4().makeTranslation(-3, 0, 6), bounds)).toBe(false);
    expect([...values.vertexLightColors]).toEqual(Array(16).fill(0));
    expect(lighting.apply(values, 1, new Matrix4().makeTranslation(-3, 0, 6), bounds)).toBe(true);
    expect(values.vertexLights[2]?.[0]).toBe(6);
  });

  test('secondary directional and overflow lights are added to ambient SH per draw', () => {
    const values = new VivifyValues();
    values.setFrame(new PerspectiveCamera(70), 0, 100, 100);
    const lighting = new VivifyLighting();
    const lit = instance(
      light({ intensity: 3, color: [0, 0, 1, 1] }),
      light({ intensity: 1, color: [1, 0, 0, 1] }),
      ...Array.from({ length: 5 }, () => light({ kind: 2, intensity: 1, color: [0, 1, 0, 1] })),
    );
    lit.worlds = lit.worlds.map((_, i) => new Matrix4().makeTranslation(0, 0, 5 + i * 0.1));
    values.ambientSh[0]?.set([0, 0, 0, 0.1]);
    lighting.update(values, [lit]);
    expect(lighting.apply(values, 0, new Matrix4().makeTranslation(0, 0, 5))).toBe(true);
    expect(values.sh[0]?.[2]).toBeCloseTo(-8 / 17);
    expect(values.sh[0]?.[3]).toBeCloseTo(0.1 + 4 / 17 - (15 / 68) * (2 / 3));
    expect(values.sh[1]?.[2]).toBeGreaterThan(0);
    expect(lighting.apply(values, 1, new Matrix4().makeTranslation(0, 0, 5))).toBe(false);
    expect(values.sh[0]?.[3]).toBeCloseTo(0.1);
    expect([...(values.sh[1] ?? [])]).toEqual(Array(4).fill(0));
  });

  test('Important lights are per pixel above the pixelLightCount, on the layers of their mask', () => {
    const values = new VivifyValues();
    values.setFrame(new PerspectiveCamera(70), 0, 100, 100);
    const lighting = new VivifyLighting();
    const lit = instance(
      light({ intensity: 3 }),
      light({ intensity: 1, render_mode: 1 }),
      ...Array.from({ length: 5 }, () => light({ kind: 2, range: 4, render_mode: 1 })),
      light({ kind: 2, range: 4 }),
    );
    lit.worlds = lit.worlds.map(() => new Matrix4().makeTranslation(1, 2, 5));
    const pixels = (layer: number, pixelLightCount: number) => {
      lighting.update(values, [lit], pixelLightCount);
      const vertex = lighting.apply(values, layer, new Matrix4().makeTranslation(1, 2, 6));
      let count = 0;
      while (lighting.setPixel(values, count)) count++;
      return { count, vertex };
    };
    expect(pixels(0, 0)).toEqual({ count: 6, vertex: true });
    expect(pixels(0, 7)).toEqual({ count: 7, vertex: false });
    expect(pixels(1, 7)).toEqual({ count: 0, vertex: false });

    pixels(0, 0);
    // unity_WorldToLight puts a point of the world into units of the range
    const seen = (index: number) => {
      lighting.setPixel(values, index);
      return new Vector3(1, 2, 7).applyMatrix4(new Matrix4().fromArray(values.worldToLight)).toArray();
    };
    expect(seen(1)).toEqual([0, 0, 0.5]);
    expect([...values.lightDirection]).toEqual([1, 2, 5, 1]);
    // the second directional light: from -z, at full strength everywhere
    expect(seen(0).map(Math.abs)).toEqual([0, 0, 0]);
    expect(values.lightDirection[2]).toBeLessThan(-1e8);
    lighting.setBase(values, 0);
    expect([...values.lightDirection].map((v) => v + 0)).toEqual([0, 0, -1, 0]);
  });

  test('point lights fall off as in Unity and end at the range', () => {
    const texels = createVivifyFalloff().image.data as unknown as Uint16Array;
    const at = (s: number) => DataUtils.fromHalfFloat(texels[Math.round(s * 1024) * 4] ?? -1);
    expect(at(0)).toBe(1);
    // half the range: 1 / (1 + 25 / 4)
    expect(at(0.25)).toBeCloseTo(0.1379, 3);
    // halfway through the fade from 0.64 to 1: 0.5 / (1 + 25 * 0.82)
    expect(at(0.82)).toBeCloseTo(0.0233, 3);
    expect(at(1023 / 1024)).toBe(0);
  });
});
