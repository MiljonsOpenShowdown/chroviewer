// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/cinema/glow.rs, changed for WebGL2/three.js
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  HalfFloatType,
  type Matrix4,
  Mesh,
  OneFactor,
  PerspectiveCamera,
  ShaderMaterial,
  SrcAlphaFactor,
  type Texture,
  Vector2,
  Vector3,
  type WebGLRenderer,
  WebGLRenderTarget,
  ZeroFactor,
} from 'three';

import type { FogGlow } from '../bloomfog/pipeline';
import { FULLSCREEN_VERT } from '../shaders/passes';
import type { CinemaScreen } from './cinema-screen';

const BASE_BOOST = 0.045;
const MIN_ATTENUATION = 0.3;

const KAWASE_FRAG = /* glsl */ `
uniform sampler2D _SourceTex;
uniform vec2 _Offset;
uniform float _Boost;
uniform float _Gamma;
uniform float _Alpha;
varying vec2 vUv;
void main() {
  vec2 d = _Offset;
  vec3 color = texture2D(_SourceTex, vUv + d).rgb + texture2D(_SourceTex, vUv - d).rgb
    + texture2D(_SourceTex, vUv + vec2(-d.x, d.y)).rgb + texture2D(_SourceTex, vUv + vec2(d.x, -d.y)).rgb;
  color *= 0.25 + _Boost;
  if (_Gamma > 0.5) color *= color * (color * 0.305306017 + 0.682171106) + 0.0125228781;
  gl_FragColor = vec4(color, _Alpha);
}
`;

/** The glow of the screen in the fog and the sky around it. */
export class CinemaGlow implements FogGlow {
  private readonly picture = this.target();
  private readonly ping = this.target();
  private readonly pong = this.target();
  private readonly narrow = this.target();
  private readonly wide = this.target();
  private readonly camera = new PerspectiveCamera();
  private readonly uniforms = {
    _SourceTex: { value: null as Texture | null },
    _Offset: { value: new Vector2() },
    _Boost: { value: 0 },
    _Gamma: { value: 0 },
    _Alpha: { value: 1 },
  };
  private readonly replace = this.material(false);
  private readonly add = this.material(true);
  private readonly triangle: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly center = new Vector3();
  private readonly forward = new Vector3();
  private readonly clearColor = new Color();

  constructor(
    private readonly screen: CinemaScreen,
    private readonly intensity: number,
  ) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this.triangle = new Mesh(geometry, this.replace);
    this.triangle.frustumCulled = false;
    this.camera.matrixAutoUpdate = false;
    this.camera.matrixWorldAutoUpdate = false;
  }

  private target() {
    return new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  }

  private material(add: boolean) {
    return new ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: KAWASE_FRAG,
      uniforms: this.uniforms,
      depthTest: false,
      depthWrite: false,
      transparent: add,
      ...(add
        ? {
            blending: CustomBlending,
            blendSrc: SrcAlphaFactor,
            blendDst: OneFactor,
            blendSrcAlpha: ZeroFactor,
            blendDstAlpha: OneFactor,
          }
        : {}),
    });
  }

  private boost(camera: PerspectiveCamera, { mesh, width, height }: NonNullable<CinemaScreen['main']>) {
    const toScreen = this.center.setFromMatrixPosition(mesh.matrixWorld);
    toScreen.sub(this.forward.setFromMatrixPosition(camera.matrixWorld));
    const forward = this.forward.setFromMatrixColumn(camera.matrixWorld, 2).negate();
    const angle = (toScreen.angleTo(forward) * 180) / Math.PI;
    const attenuation = Math.max(angle / (camera.fov / 2), MIN_ATTENUATION);
    const base = BASE_BOOST / Math.sqrt(Math.sqrt(width * height) / Math.max(toScreen.length(), 1e-3));
    return ((base * Math.sqrt(this.intensity)) / (attenuation + 0.7)) * (camera.fov / 100);
  }

  /** Adds the glow to the finished fog texture, which `projection` was drawn with. */
  draw(renderer: WebGLRenderer, camera: PerspectiveCamera, projection: Matrix4, fog: WebGLRenderTarget) {
    const { main } = this.screen;
    if (main === null) return;
    const half = Math.max(fog.width >> 1, 1);
    this.picture.setSize(fog.width, fog.width);
    for (const target of [this.ping, this.pong, this.narrow, this.wide]) target.setSize(half, half);

    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const previousAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);

    this.camera.projectionMatrix.copy(projection);
    this.camera.projectionMatrixInverse.copy(projection).invert();
    this.camera.matrixWorld.copy(camera.matrixWorld);
    this.camera.matrixWorldInverse.copy(camera.matrixWorldInverse);
    renderer.setRenderTarget(this.picture);
    renderer.clear(true, false, false);
    renderer.render(main.mesh, this.camera);

    const boost = this.boost(camera, main);
    this.blur(renderer, this.picture, [0, 1, 2], this.narrow, 0);
    this.blur(renderer, this.narrow, [3, 4, 5, 7, 8, 9, 10], this.wide, boost);
    this.blur(renderer, this.narrow, [2, 3], this.wide, boost, 0.5);
    this.pass(renderer, this.wide, null, fog, 0, false, 1);

    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(this.clearColor, previousAlpha);
    renderer.autoClear = previousAutoClear;
  }

  /** The last pass darkens the values to linear ones; with `added` it is added at that strength. */
  private blur(
    renderer: WebGLRenderer,
    source: WebGLRenderTarget,
    kernel: readonly number[],
    target: WebGLRenderTarget,
    boost: number,
    added?: number,
  ) {
    let from = source;
    kernel.forEach((step, index) => {
      const last = index === kernel.length - 1;
      const to = last ? target : from === this.ping ? this.pong : this.ping;
      this.pass(renderer, from, step, to, boost, last, last ? added : undefined);
      from = to;
    });
  }

  private pass(
    renderer: WebGLRenderer,
    from: WebGLRenderTarget,
    step: number | null,
    to: WebGLRenderTarget,
    boost: number,
    gamma: boolean,
    added?: number,
  ) {
    const { uniforms } = this;
    uniforms._SourceTex.value = from.texture;
    uniforms._Offset.value.setScalar(step === null ? 0 : (step + 0.5) / from.width);
    uniforms._Boost.value = boost;
    uniforms._Gamma.value = gamma ? 1 : 0;
    uniforms._Alpha.value = added ?? 1;
    this.triangle.material = added === undefined ? this.replace : this.add;
    renderer.setRenderTarget(to);
    renderer.render(this.triangle, this.camera);
  }

  dispose() {
    for (const target of [this.picture, this.ping, this.pong, this.narrow, this.wide]) target.dispose();
    this.triangle.geometry.dispose();
    this.replace.dispose();
    this.add.dispose();
  }
}
