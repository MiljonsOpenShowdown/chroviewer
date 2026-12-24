import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three';
import { expect, test } from 'vite-plus/test';

import { vivifyObjectParent, VivifyObjectProperties, VivifyTrailGeometry } from './vivify-objects';

test('assignment parents convert world translation and rotation to Unity space', () => {
  const parent = new Matrix4().makeRotationY(Math.PI / 2).setPosition(0, 0, -3);
  const note = new Matrix4().makeTranslation(1, 2, -4);
  const unity = vivifyObjectParent(new Matrix4(), note, parent);
  const vertex = new Vector3(1, 0, 0).applyMatrix4(unity);
  expect(vertex.x).toBeCloseTo(-4);
  expect(vertex.y).toBeCloseTo(2);
  expect(vertex.z).toBeCloseTo(5);
});

test('reusing a pooled object clears the previous cutout and cut plane', () => {
  const properties = new VivifyObjectProperties();
  const pose = { slot: 'note' as const, matrix: new Matrix4(), color: [0.2, 0.5, 0.7] as const };
  properties.update({ ...pose, dissolve: 0.25, cutPlane: [0, 0, 1, 0.1] });
  const [, [, cutout], [, offset], [, plane]] = properties.sources;
  expect(cutout.value[0]).toBe(0.75);
  expect(Math.hypot(...offset.value)).toBeCloseTo(10);
  expect(plane.value[3]).toBeCloseTo(0.1);
  properties.update(pose);
  for (const property of [cutout, offset, plane]) expect(property.mask).toBe(0);
});

test('followed saber trails honor the map geometry and seek independently', () => {
  const template = new BufferGeometry();
  template.setAttribute('_p2vs_location0', new BufferAttribute(new Float32Array(3), 3));
  template.setAttribute('_p2vs_location4', new BufferAttribute(new Float32Array(4), 4));
  const trail = new VivifyTrailGeometry(8, [template]);
  const frame = (time: number) => ({
    position: { x: time, y: 1, z: 0.5 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
  const parameters = { bottom: 0.2, top: 0.8, duration: 0.5, samplingFrequency: 50, granularity: 8 };
  const pose = {
    hand: 'leftHand' as const,
    color: [1, 0, 0] as const,
    opacity: 1,
    songSpeed: 1,
    poses: Array.from({ length: 60 }, (_, i) => ({
      time: i / 30,
      fps: 30,
      head: frame(i / 30),
      leftHand: frame(i / 30),
      rightHand: frame(i / 30),
    })),
    position: { x: 1, y: 1, z: -0.5 },
    quaternion: frame(1).rotation,
  };
  const position = trail.geometry.getAttribute('_p2vs_location0');
  expect(trail.update(1, parameters, pose)).toBe(true);
  expect(position.getZ(0)).toBeCloseTo(1.3);
  expect(position.getZ(2)).toBeCloseTo(0.7);
  expect(trail.geometry.getIndex()?.count).toBe(7 * 12);
  expect(trail.geometry.getAttribute('_p2vs_location4').getW(0)).toBe(1);
  const expected = position.array.slice();
  trail.update(1.5, parameters, { ...pose, position: { ...pose.position, x: 1.5 } });
  expect(trail.update(1, parameters, pose)).toBe(true);
  expect(position.array).toEqual(expected);
  expect(trail.update(1, { ...parameters, top: 0.2 }, pose)).toBe(false);
  trail.geometry.dispose();
  template.dispose();
});
