import {
  Color,
  Mesh,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  Vector4,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { expect, test, vi } from 'vite-plus/test';

import { createVivifyMap } from '../../core/vivify-data';
import { PostBloomPipeline } from '../post-bloom/pipeline';
import { VivifyCameras } from './vivify-cameras';

test('a secondary camera renders color and depth offscreen and publishes both textures for this view', () => {
  const map = createVivifyMap(
    JSON.stringify({
      customData: {
        customEvents: [
          {
            b: 1,
            t: 'CreateCamera',
            d: { id: 'notes', texture: '_Notes', depthTexture: '_NotesDepth', properties: { mainEffect: false } },
          },
          { b: 3, t: 'DestroyObject', d: { id: 'notes' } },
        ],
      },
    }),
    [],
    { beatsPerMinute: 60 },
    [],
  );
  const cameras = new VivifyCameras(map);
  const [frame] = cameras.update(2, 100, 50);
  if (frame === undefined) throw new Error('Missing secondary camera');
  const pipeline = new PostBloomPipeline();
  vi.spyOn(pipeline.sceneDepth, 'capture').mockReturnValue(true);
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const draws: { target: WebGLRenderTarget | null; scene: Scene; reverseDepth: boolean }[] = [];
  const viewport = new Vector4(10, 20, 100, 50);
  const scissor = viewport.clone();
  let target: WebGLRenderTarget | null = null;
  const renderer = {
    autoClear: true,
    getDrawingBufferSize: (out: Vector4) => out.set(200, 150, 0, 0),
    getRenderTarget: () => target,
    setRenderTarget: (value: WebGLRenderTarget | null) => {
      target = value;
    },
    getViewport: (out: Vector4) => out.copy(viewport),
    getScissor: (out: Vector4) => out.copy(scissor),
    getScissorTest: () => true,
    getClearColor: (out: Color) => out,
    getClearAlpha: () => 1,
    setViewport: (out: Vector4) => expect(out).toEqual(viewport),
    setScissor: (out: Vector4) => expect(out).toEqual(scissor),
    setScissorTest: (value: boolean) => expect(value).toBe(true),
    setClearColor() {},
    clear() {},
    render: (current: Scene) => {
      const mesh = current.children[0];
      const material = mesh instanceof Mesh ? mesh.material : undefined;
      const reverseDepth = material instanceof ShaderMaterial && material.uniforms._ReverseDepth?.value === true;
      draws.push({ target, scene: current, reverseDepth });
    },
  };
  pipeline.render(renderer as unknown as WebGLRenderer, scene, camera, null, undefined, null, undefined, false, {
    target: frame.color,
    depth: frame.depth,
    settings: frame.settings,
  });
  expect(draws).toHaveLength(3);
  expect(draws[0]?.scene).toBe(scene);
  expect(draws[0]?.target?.width).toBe(100);
  expect(draws[1]).toMatchObject({ target: frame.depth, reverseDepth: true });
  expect(draws[2]).toMatchObject({ target: frame.color, reverseDepth: false });
  expect(target).toBeNull();
  expect(renderer.autoClear).toBe(true);
  cameras.publish(frame);
  expect(cameras.textures.get('_Notes')).toBe(frame.color.texture);
  expect(cameras.textures.get('_NotesDepth')).toBe(frame.depth?.texture);
  expect(cameras.update(3, 100, 50)).toEqual([]);
  expect(cameras.textures.size).toBe(0);
  pipeline.dispose();
  cameras.dispose();
});
