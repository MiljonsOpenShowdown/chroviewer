import { RGBFormat, UnsignedInt101111Type, type WebGLRenderer, type WebGLRenderTarget } from 'three';

/** Game look: the float format of the game's bloom textures. Its rounding makes blue a few percent darker. */
export function useGameBloomFormat(renderer: WebGLRenderer, ...lists: WebGLRenderTarget[][]) {
  if (!renderer.extensions.has('EXT_color_buffer_float')) return;
  for (const list of lists) {
    for (const { texture } of list) {
      texture.format = RGBFormat;
      texture.type = UnsignedInt101111Type;
    }
  }
}
