// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/screen.rs, changed for WebGL2/three.js
import { WebGLRenderTarget, type WebGLRenderer } from 'three';

export const vivifyGrabName = (name: string) => name || '_GrabTexture';

interface Capture {
  target: WebGLRenderTarget;
  frame: number;
}

/** A named GrabPass captures once per camera draw. An unnamed GrabPass captures each time it is reached. */
export class VivifyGrabs {
  private readonly captures = new Map<string, Capture>();
  private frame = 0;

  beginPass() {
    this.frame++;
  }

  capture(renderer: WebGLRenderer, name: string) {
    const source = renderer.getRenderTarget();
    if (source === null) return;
    const key = vivifyGrabName(name);
    let capture = this.captures.get(key);
    if (name !== '' && capture?.frame === this.frame) return;
    if (
      capture === undefined ||
      capture.target.texture.type !== source.texture.type ||
      capture.target.texture.format !== source.texture.format ||
      capture.target.texture.colorSpace !== source.texture.colorSpace
    ) {
      capture?.target.dispose();
      const { colorSpace, format, type } = source.texture;
      // a multisampled source only blits to the same format; the options' types are narrower than a texture's
      const target = new WebGLRenderTarget(source.width, source.height, { type, depthBuffer: false });
      target.texture.colorSpace = colorSpace;
      target.texture.format = format;
      capture = { target, frame: -1 };
      this.captures.set(key, capture);
    }
    const { width, height } = source;
    const { target } = capture;
    target.setSize(width, height);
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const framebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    renderer.setRenderTarget(target);
    try {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      capture.frame = this.frame;
    } finally {
      renderer.setRenderTarget(source);
    }
  }

  texture(name: string) {
    const capture = this.captures.get(name);
    return capture?.frame === this.frame ? capture.target.texture : undefined;
  }

  dispose() {
    for (const { target } of this.captures.values()) target.dispose();
    this.captures.clear();
  }
}
