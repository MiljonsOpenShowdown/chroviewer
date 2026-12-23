import { WebGLRenderTarget, type WebGLRenderer } from 'three';
import { expect, test, vi } from 'vite-plus/test';

import { SceneDepth } from './scene-depth';

test('copies the depth once per pass, never for other targets, and frees it when unused', ({ onTestFinished }) => {
  class FakeContext {
    readonly blitFramebuffer = vi.fn();
    readonly bindFramebuffer = vi.fn();
    readonly getParameter = vi.fn();
  }
  vi.stubGlobal('WebGL2RenderingContext', FakeContext);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const gl = new FakeContext();
  let current: WebGLRenderTarget | null = null;
  // SAFETY: capture only uses these three methods
  const renderer = {
    getContext: () => gl,
    getRenderTarget: () => current,
    setRenderTarget: (target: WebGLRenderTarget | null) => {
      current = target;
    },
  } as unknown as WebGLRenderer;
  const sceneTarget = new WebGLRenderTarget(320, 180);
  const depth = new SceneDepth();
  const dispose = vi.spyOn(depth, 'dispose');

  current = new WebGLRenderTarget(64, 64);
  expect(depth.capture(renderer)).toBe(false);
  depth.beginPass(sceneTarget);
  expect(depth.capture(renderer)).toBe(false);
  expect(gl.blitFramebuffer).not.toHaveBeenCalled();

  current = sceneTarget;
  expect(depth.capture(renderer)).toBe(true);
  expect(depth.capture(renderer)).toBe(true);
  expect(gl.blitFramebuffer).toHaveBeenCalledOnce();
  expect(gl.blitFramebuffer.mock.calls[0]?.slice(0, 8)).toEqual([0, 0, 320, 180, 0, 0, 320, 180]);
  expect(current).toBe(sceneTarget);

  depth.endFrame();
  expect(dispose).not.toHaveBeenCalled();
  depth.beginPass(sceneTarget);
  depth.endFrame();
  depth.endFrame();
  expect(dispose).toHaveBeenCalledOnce();
});
