import { Box3, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, test } from 'vite-plus/test';

import { createVivifyMap } from '../../core/vivify-data';
import { gammaToLinear } from '../game-stage/stage-lights';
import type { VivifyLight, VivifyNode } from './pack';
import { setVivifyAmbient, VivifyLighting } from './vivify-lights';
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
              d: { duration: 2, renderSettings: { ambientLight: 'fade', fog: true } },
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
});
