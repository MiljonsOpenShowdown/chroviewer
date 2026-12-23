import {
  DepthStencilFormat,
  DepthTexture,
  RedFormat,
  UnsignedInt248Type,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';

/** View distance of the solid scene, for a perspective projection. */
export const SCENE_DISTANCE_CHUNK = /* glsl */ `
uniform sampler2D _SceneDepth;
uniform mat4 projectionMatrix;
float sceneDistance(ivec2 texel) {
  texel = clamp(texel, ivec2(0), textureSize(_SceneDepth, 0) - 1);
  float depth = texelFetch(_SceneDepth, texel, 0).r * 2.0 - 1.0;
  return projectionMatrix[3][2] / (depth + projectionMatrix[2][2]);
}
`;

/**
 * Copy of the depth buffer that is being drawn, made when the first soft particle of a pass asks for it. The copy also
 * resolves multisampling, and avoids sampling the depth that is attached. Nothing is allocated until then.
 */
export class SceneDepth {
  readonly texture = { value: new DepthTexture(1, 1, UnsignedInt248Type) };

  private readonly target: WebGLRenderTarget;
  private source: WebGLRenderTarget | null = null;
  private captured = false;
  private used = false;
  private allocated = false;

  constructor() {
    // The format has to match the depth buffers of the source, or the blit is invalid
    this.texture.value.format = DepthStencilFormat;
    this.target = new WebGLRenderTarget(1, 1, {
      format: RedFormat,
      stencilBuffer: true,
      depthTexture: this.texture.value,
    });
  }

  beginPass(source: WebGLRenderTarget) {
    this.source = source;
    this.captured = false;
  }

  /** Call after the last pass of a frame: a frame without soft particles frees the copy. */
  endFrame() {
    this.source = null;
    if (!this.used && this.allocated) this.dispose();
    this.used = false;
  }

  /** For onBeforeRender. False when the current pass has no depth to sample, such as the mirror. */
  capture(renderer: WebGLRenderer) {
    const { source, target } = this;
    if (source === null || renderer.getRenderTarget() !== source) return false;
    if (this.captured) return true;
    const gl = renderer.getContext();
    if (!(gl instanceof WebGL2RenderingContext)) return false;
    const { width, height } = source;
    const framebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    target.setSize(width, height);
    renderer.setRenderTarget(target);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    // Also puts the read binding back
    renderer.setRenderTarget(source);
    this.captured = this.used = this.allocated = true;
    return true;
  }

  dispose() {
    this.target.dispose();
    this.allocated = false;
  }
}
