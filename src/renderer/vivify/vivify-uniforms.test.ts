import { Box3, Matrix4, PerspectiveCamera, Vector2, Vector3, Vector4 } from 'three';
import { describe, expect, test } from 'vite-plus/test';

import type { FogUniforms } from '../bloomfog/pipeline';
import type { VivifyBlockMember, VivifyPack } from './pack';
import {
  planVivifyBlock,
  vivifyBlockMemory,
  vivifyMissesValue,
  VivifyValues,
  writeVivifyBlock,
  writeVivifyProperty,
} from './vivify-uniforms';

const member = (
  name: string,
  offset: number,
  components = 4,
  kind: VivifyBlockMember['kind'] = 'f',
  count = 1,
): VivifyBlockMember => ({ name, offset, kind, components, count, stride: count > 1 ? 16 : 0 });

const property = (name: string, kind: number, flags = 0) => ({
  name,
  kind,
  flags,
  default: [0.5, 0.5, 0.5, 0.5],
  default_texture: '',
  tex_dim: 2,
});

const pack = (d3d: boolean) =>
  ({
    programs: [{ shader: 0, reflection: { textures: [], d3d } }],
    shaders: [
      {
        name: '',
        props: [property('_Color', 0), property('_Hdr', 0, 16), property('_Mode', 2), property('_Default', 0)],
      },
    ],
    materials: [
      {
        shader: 0,
        floats: [
          ['_Mode', 3],
          ['_Leftover', 7],
        ],
        colors: [
          ['_Color', [0.5, 1, 0, 0.5]],
          ['_Hdr', [0.5, 2, 0, 1]],
        ],
        textures: [{ name: '_MainTex', texture: 0, scale: [2, 3], offset: [4, 5] }],
      },
    ],
    textures: [{ width: 4, height: 8 }],
  }) as unknown as VivifyPack;

function camera() {
  const view = new PerspectiveCamera(70, 1.5, 0.1, 100);
  view.position.set(1, 2, 3);
  view.rotation.set(0.1, 0.2, 0);
  view.updateMatrixWorld();
  return view;
}

function fill(members: VivifyBlockMember[], size: number, d3d = false, animated: string[] = []) {
  const values = new VivifyValues();
  values.setFrame(camera(), 10, 600, 400);
  values.setObject(new Matrix4().makeTranslation(1, 2, 5));
  const block = { name: '', binding: 1, size, members, vertex: true, fragment: true };
  const plan = planVivifyBlock(pack(d3d), 0, block, 0, values, new Set(animated));
  const memory = vivifyBlockMemory(new ArrayBuffer(size + 256));
  writeVivifyBlock(plan, memory, 256);
  return { plan, memory, values, floats: memory.floats.subarray(64), ints: memory.ints.subarray(64) };
}

describe('Vivify uniform blocks', () => {
  test('writes the reflection probe of each draw, and shares the block where no prefab has one', () => {
    const block = {
      name: '',
      binding: 1,
      size: 32,
      members: [member('unity_SpecCube0_HDR', 0), member('unity_SpecCube1_BoxMin', 16)],
      vertex: true,
      fragment: true,
    };
    const write = (probes: boolean) => {
      const values = new VivifyValues([], probes);
      const plan = planVivifyBlock(pack(false), 0, block, 0, values, new Set());
      const box = new Box3(new Vector3(-1, -2, -3), new Vector3(1, 2, 3));
      const memory = vivifyBlockMemory(new ArrayBuffer(32));
      return [undefined, { intensity: 2, box, position: new Vector3(), projects: true }].map((probe) => {
        values.setProbe(probe);
        writeVivifyBlock(plan, memory, 0);
        return [plan.shared, ...memory.floats];
      });
    };
    const none = [1, 1, 0, 0, 0, 0, 0, 1];
    expect(write(false)).toEqual([
      [true, ...none],
      [true, ...none],
    ]);
    expect(write(true)).toEqual([
      [false, ...none],
      [false, 2, 1, 0, 0, -1, -2, -3, 1],
    ]);
  });

  test('writes material values in linear space, integers as integers', () => {
    const { floats, ints, plan } = fill(
      [
        member('_Color', 0),
        member('_Hdr', 16),
        member('_Default', 32),
        member('_MainTex_ST', 48),
        member('_MainTex_TexelSize', 64),
        member('_Mode', 80, 1, 'i'),
        member('_Leftover', 84, 1),
      ],
      96,
    );
    expect(floats[0]).toBeCloseTo(0.214);
    expect([...floats.subarray(1, 8)]).toEqual([1, 0, 0.5, 0.5, 2, 0, 1]);
    expect(floats[8]).toBeCloseTo(0.214);
    expect([...floats.subarray(12, 20)]).toEqual([2, 3, 4, 5, 0.25, 0.125, 4, 8]);
    expect(ints[20]).toBe(3);
    // saved in the material, but the shader does not declare it
    expect(floats[21]).toBe(0);
    expect(plan.unresolved).toEqual(['_Leftover']);
  });

  test('writes animated components over the own value, colours from gamma space', () => {
    const { plan, memory, floats } = fill([member('_Color', 16)], 32, false, ['_Color']);
    const own = plan.properties.get('_Color');
    expect(own).toBeDefined();
    if (own === undefined) return;
    const animated = { value: new Float32Array([0, 0.5, 0, 0.25]), mask: 0b1010, color: true };
    writeVivifyProperty(own, animated, memory, 256);
    expect(floats[4]).toBeCloseTo(0.214);
    expect(floats[5]).toBeCloseTo(0.214);
    expect(floats[7]).toBe(0.25);
  });

  test('puts a point of Unity where the camera of the scene sees it', () => {
    const point = new Vector4(3, 1, 4, 1);
    // the object moves it by (1, 2, 5), and three.js has -z
    const expected = new Vector3(4, 3, -9).project(camera());
    const members = [member('hlslcc_mtx4x4unity_ObjectToWorld', 0, 4, 'f', 4), member('unity_MatrixVP', 64, 16)];
    for (const d3d of [false, true]) {
      const { floats } = fill(members, 128, d3d);
      const clip = point
        .clone()
        .applyMatrix4(new Matrix4().fromArray(floats, 0))
        .applyMatrix4(new Matrix4().fromArray(floats, 16));
      clip.divideScalar(clip.w);
      expect(clip.x).toBeCloseTo(expected.x);
      // D3D into a render texture: y down, z from 1 (near) to 0 (far)
      expect(clip.y).toBeCloseTo(d3d ? -expected.y : expected.y);
      expect(clip.z).toBeCloseTo(d3d ? (1 - expected.z) / 2 : expected.z);
    }
  });

  test('shares the blocks without object values', () => {
    expect(fill([member('_Time', 0), member('_WorldSpaceCameraPos', 16, 3)], 32).plan.shared).toBe(true);
    expect(fill([member('unity_WorldTransformParams', 0)], 16).plan.shared).toBe(false);
    const { floats } = fill([member('_Time', 0), member('_WorldSpaceCameraPos', 16, 3)], 32);
    expect([...floats.subarray(0, 7)]).toEqual([0.5, 10, 20, 30, 1, 2, -3]);
  });

  test('takes the bloom fog of the view, but a property of the material wins', () => {
    const { plan, memory, values, floats } = fill(
      [member('_CustomFogTextureToScreenRatio', 0, 2), member('_CustomFogOffset', 8, 1), member('_SongTime', 16)],
      32,
    );
    values.setGameValues({
      _CustomFogTextureToScreenRatio: { value: new Vector2(0.5, 0.25) },
      _CustomFogOffset: { value: 3 },
      _CustomFogAttenuation: { value: 0 },
      _CustomFogHeightFogStartY: { value: 0 },
      _CustomFogHeightFogHeight: { value: 0 },
    } as FogUniforms);
    writeVivifyBlock(plan, memory, 256);
    expect([...floats.subarray(0, 4)]).toEqual([0.5, 0.25, 3, 0]);
    expect(plan.unresolved.filter(vivifyMissesValue)).toEqual(['_SongTime']);
    expect(['unity_ProbeVolumeMin', '_Leftover'].some(vivifyMissesValue)).toBe(false);

    const own = pack(true);
    own.shaders[0]?.props.push({ ...property('_CustomFogOffset', 2), default: [7, 0, 0, 0] });
    const block = { name: '', binding: 1, size: 16, members: [member('_CustomFogOffset', 0, 1)] };
    const declared = planVivifyBlock(own, 0, { ...block, vertex: true, fragment: true }, 0, values, new Set());
    expect(new Float32Array(declared.template.buffer)[0]).toBe(7);
    expect(declared.ops).toEqual([]);
  });

  test('writes each ForwardBase vertex light color at its own array offset', () => {
    const { plan, memory, values, floats } = fill([member('unity_LightColor', 0, 4, 'f', 4)], 64);
    values.vertexLightColors.set([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 0.25, 0.5, 0.75, 1]);
    writeVivifyBlock(plan, memory, 256);
    expect(plan.shared).toBe(false);
    expect([...floats]).toEqual([...values.vertexLightColors]);
  });
});
