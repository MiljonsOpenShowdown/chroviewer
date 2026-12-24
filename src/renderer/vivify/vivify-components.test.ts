import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { expect, test } from 'vite-plus/test';

import type { VivifyNode } from './pack';
import { unsupportedVivifyComponents, VivifyLods } from './vivify-components';

const node = (found: Partial<VivifyNode> = {}) => found as VivifyNode;

test('a LODGroup shows the level for its height in the view, and none below the last', () => {
  const lod = {
    enabled: true,
    center: [0, 0, 0] as [number, number, number],
    size: 1,
    fades: false,
    levels: [
      { height: 0.5, nodes: [1, 2] },
      { height: 0.1, nodes: [2, 3] },
    ],
  };
  const nodes = [node({ lod }), node(), node(), node()];
  const lods = new VivifyLods(nodes);
  // scale 2 makes the size 2; at 90 degrees the height is 2 / 2 / distance, times the bias 2: 2 / distance
  const worlds = nodes.map(() => new Matrix4().makeScale(1, 2, 1));
  const { projectionMatrix } = new PerspectiveCamera(90);
  const at = (distance: number, active = 1, projection = projectionMatrix) => {
    lods.update(worlds, [active, 1, 1, 1], new Vector3(0, 0, -distance), projection);
    return [...lods.hidden];
  };
  expect(at(3.9)).toEqual([0, 0, 0, 1]);
  expect(at(4.1)).toEqual([0, 1, 0, 0]);
  expect(at(19.9)).toEqual([0, 1, 0, 0]);
  expect(at(20.1)).toEqual([0, 1, 1, 1]);
  expect(at(20.1, 0)).toEqual([0, 0, 0, 0]);
  // 10 high: the height is 2 / 10 times the bias at every distance
  expect(at(99, 1, new OrthographicCamera(-5, 5, 5, -5).projectionMatrix)).toEqual([0, 1, 0, 0]);
  const disabled = new VivifyLods([node({ lod: { ...lod, enabled: false } }), ...nodes.slice(1)]);
  disabled.update(worlds, [1, 1, 1, 1], new Vector3(0, 0, -99), projectionMatrix);
  expect([...disabled.hidden]).toEqual([0, 0, 0, 0]);
});

test('names each component that is not drawn, and no collider, script or particle system', () => {
  expect(unsupportedVivifyComponents([node({ other: [120, 65, 114, 199] }), node({ other: [120, 999] })])).toEqual([
    'LineRenderer (2)',
    'Unity component 999 (1)',
  ]);
});
