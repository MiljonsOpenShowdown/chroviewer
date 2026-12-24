import { Box3, Matrix4, PerspectiveCamera, Texture, Vector3, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vite-plus/test';

import type { VivifyNode } from './pack';
import { placeVivifyCamera, type VivifyCameraInstance } from './vivify-prefab-cameras';
import { pickVivifyProbe, vivifyProbeFace, VivifyProbes } from './vivify-probes';

const settings = {
  enabled: true,
  mode: 1,
  refresh: 1,
  resolution: 16,
  box_size: [10, 10, 10],
  box_offset: [0, 0, 0],
  near: 0.3,
  far: 100,
  background: [0, 0, 0, 0],
  culling_mask: -1,
  intensity: 1,
  hdr: true,
  box_projection: false,
  importance: 1,
  custom: null,
};

const instance = (start: number, end: number, probe: object): VivifyCameraInstance => ({
  animation: {
    nodes: [{ probe: { ...settings, ...probe } } as unknown as VivifyNode],
    active: new Uint8Array([1]),
    camera: (_, own) => own,
  },
  worlds: [new Matrix4()],
  span: [start, end],
  sample: (time) => time >= start && time < end,
});

const point = (x: number) => new Box3(new Vector3(x, x, x), new Vector3(x, x, x));

/** The face and the texel that a cubemap reads in a direction, from the D3D11 and WebGL specifications. */
function address({ x, y, z }: Vector3) {
  const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
  const [face, s, t, major] =
    ax >= ay && ax >= az
      ? [x > 0 ? 0 : 1, x > 0 ? -z : z, -y, ax]
      : ay >= az
        ? [y > 0 ? 2 : 3, x, y > 0 ? z : -z, ay]
        : [z > 0 ? 4 : 5, z > 0 ? x : -x, -y, az];
  return { face, s: s / major, t: t / major };
}

describe('vivifyProbeFace', () => {
  it('puts what its camera draws where a cubemap reads it', () => {
    const camera = new PerspectiveCamera();
    const position = new Vector3(3, -2, 7);
    for (let face = 0; face < 6; face++) {
      const options = { orthographic: false, ortho_size: 0, fov: 90, near: 0.3, far: 100 };
      placeVivifyCamera(camera, vivifyProbeFace(face, position), options, 1);
      for (const [s, t] of [
        [-0.75, 0.5],
        [0.25, -0.75],
      ] as const) {
        // the first row of the cubemap is the top of the picture
        const seen = new Vector3(s, -t, 0)
          .applyMatrix4(camera.projectionMatrixInverse)
          .applyMatrix4(camera.matrixWorld);
        seen.z *= -1;
        const read = address(seen.sub(position));
        expect(read.face).toBe(face);
        expect(read.s).toBeCloseTo(s, 5);
        expect(read.t).toBeCloseTo(t, 5);
      }
    }
  });
});

describe('pickVivifyProbe', () => {
  it('takes the importance, then the larger common part, then the smaller box', () => {
    const probe = (x: number, half: number, importance: number) => ({
      box: point(x).expandByScalar(half),
      settings: { importance },
    });
    const [outer, inner, other] = [probe(0, 250, 9), probe(0, 50, 9), probe(100, 20, 1)];
    const all = [outer, inner, other];
    expect(pickVivifyProbe(all, point(0))).toBe(inner);
    expect(pickVivifyProbe(all, point(100))).toBe(outer);
    expect(pickVivifyProbe(all, point(50).expandByScalar(5))).toBe(outer);
    expect(pickVivifyProbe(all, point(300))).toBeUndefined();
    expect(pickVivifyProbe([other], point(100))).toBe(other);
  });
});

describe('VivifyProbes', () => {
  const renderer = { getRenderTarget: () => null, setRenderTarget() {}, render() {} } as unknown as WebGLRenderer;
  const plan = (probes: VivifyProbes, time: number) => {
    const seen = probes.update(time) ? probes.pick(point(0)) : undefined;
    const list = probes.plan(seen === undefined ? [] : [seen]);
    for (const { probe, time: at } of list)
      for (let face = 0; face < 6; face++) probes.store(renderer, probe, face, at);
    return [list.map(({ time: at }) => at), seen === undefined ? undefined : probes.isDrawn(seen)];
  };

  it('draws a probe each frame, or once at the start of its prefab, while the map has them on', () => {
    const live = new VivifyProbes(
      [instance(1, 5, {})],
      () => undefined,
      (time) => time < 4,
    );
    expect([0, 2, 2, 3, 4].map((time) => plan(live, time))).toEqual([
      [[], undefined],
      [[2], true],
      [[2], true],
      [[3], true],
      [[], undefined],
    ]);
    const once = new VivifyProbes(
      [instance(1, 5, { refresh: 0 })],
      () => undefined,
      () => true,
    );
    expect([3, 4, 2].map((time) => plan(once, time))).toEqual([
      [[1], true],
      [[], true],
      [[], true],
    ]);
  });

  it('shows the cubemap of a custom probe without drawing', () => {
    const cubemap = new Texture();
    const probes = new VivifyProbes(
      [instance(0, 5, { mode: 2, custom: 7 })],
      () => cubemap,
      () => false,
    );
    expect(plan(probes, 1)).toEqual([[], true]);
    expect(probes.pick(point(0))?.texture).toBe(cubemap);
  });
});
