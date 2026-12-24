import {
  CustomBlending,
  DoubleSide,
  EqualStencilFunc,
  FrontSide,
  GreaterEqualDepth,
  NoBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ReplaceStencilOp,
  ReverseSubtractEquation,
} from 'three';
import { describe, expect, test } from 'vite-plus/test';

import type { VivifyPass } from './pack';
import { vivifyRenderOrder, vivifyRenderState } from './vivify-render-state';

const state: VivifyPass['state'] = {
  blend: null,
  color_mask: 15,
  zwrite: true,
  ztest: 4,
  cull: 2,
  offset: [0, 0],
  stencil: null,
};

describe('Vivify render state', () => {
  test('maps the Unity enums', () => {
    expect(vivifyRenderState(state, 2000)).toMatchObject({
      transparent: false,
      blending: NoBlending,
      depthWrite: true,
      side: FrontSide,
    });
    const face: [number, number, number, number] = [3, 2, 0, 0];
    expect(
      vivifyRenderState(
        {
          ...state,
          blend: [1, 10, 1, 10, 2, 0],
          ztest: 7,
          cull: 0,
          offset: [-1, -2],
          stencil: { reference: 1, read_mask: 255, write_mask: 255, front: face, back: face },
        },
        3000,
      ),
    ).toMatchObject({
      transparent: true,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendEquation: ReverseSubtractEquation,
      depthFunc: GreaterEqualDepth,
      side: DoubleSide,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      stencilFunc: EqualStencilFunc,
      stencilZPass: ReplaceStencilOp,
      // the notes keep their bit
      stencilFuncMask: 0xdf,
      stencilWriteMask: 0xdf,
    });
  });

  test('orders by queue, then back to front, between the parts of the scene', () => {
    const order = (queue: number, distance = 0, index = 0) => vivifyRenderOrder(queue, distance, index);
    // the sky of the game look is 2100, wall cores are 1001, sparkles 1011, flying scores 1020
    expect(order(1000)).toBeLessThan(order(2000));
    expect(order(2000, 5, 9)).toBeLessThan(order(2001));
    expect(order(2000, 9, 1)).toBeLessThan(order(2000, 5, 2));
    expect(order(2099)).toBeLessThan(2100);
    expect(order(2450)).toBeGreaterThan(2450);
    expect(order(3000, 1000)).toBeLessThan(order(3000, 1));
    expect(order(3000, 0, 9000)).toBeLessThan(order(3001, 1e6));
    expect(order(3002)).toBeLessThan(1001);
    expect(order(3100)).toBeGreaterThan(1011);
    expect(order(4000)).toBeGreaterThan(1020);
  });

  test('puts the sorting layer and order before the queue', () => {
    const order = (sorting: [number, number], queue = 3000, distance = 0) =>
      vivifyRenderOrder(queue, distance, 0, sorting);
    // the environment goes from -499 in the transparent list and to 3000 in the opaque one
    expect(order([0, -1], 5000)).toBeLessThan(-499);
    expect(order([0, 1], 0)).toBeGreaterThan(3000);
    expect(order([0, 1], 5000)).toBeLessThan(order([0, 2], 2501));
    expect(order([0, 32767], 5000)).toBeLessThan(order([1, -32768], 0));
    expect(order([0, 1], 3000)).toBeLessThan(order([0, 1], 3001, 1e6));
    expect(order([0, 1], 3000, 5)).toBeLessThan(order([0, 1], 3000, 4));
  });
});
