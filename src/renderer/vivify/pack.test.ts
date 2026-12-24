import { expect, test } from 'vite-plus/test';

import { readVivifyPack } from './pack';

/** The converter's output: our JSON, then the pack, from 16 byte boundaries. */
function packOf(components: object, sections: Record<string, object>) {
  const encoder = new TextEncoder();
  const align = (value: number) => Math.ceil(value / 16) * 16;
  const ours = encoder.encode(JSON.stringify({ programs: [], components }));
  const blobs: Record<string, { offset: number; len: number }> = {};
  const data: Uint8Array[] = [];
  let length = 0;
  for (const [name, value] of Object.entries(sections)) {
    data.push(encoder.encode(JSON.stringify(value)));
    blobs[name] = { offset: length, len: data.at(-1)?.length ?? 0 };
    length += blobs[name].len;
  }
  const head = encoder.encode(JSON.stringify({ sections: blobs, log: [] }));
  const packAt = align(4 + ours.length);
  let at = packAt + align(16 + head.length);
  const bytes = new Uint8Array(at + length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, ours.length, true);
  bytes.set(ours, 4);
  bytes.set(encoder.encode('BSRVIVPK'), packAt);
  view.setUint32(packAt + 8, 21, true);
  view.setUint32(packAt + 12, head.length, true);
  bytes.set(head, packAt + 16);
  for (const section of data) {
    bytes.set(section, at);
    at += section.length;
  }
  return bytes.buffer;
}

test("a text whose shared material has another atlas draws with its font's atlas and material", () => {
  const renderer = { kind: 'text', materials: [0] };
  const shared = {
    name: 'Shared',
    floats: [
      ['_GradientScale', 10],
      ['_TextureWidth', 1024],
    ],
    colors: [['_FaceColor', [1, 1, 1, 1]]],
    textures: [{ name: '_MainTex', texture: 0, scale: [1, 1], offset: [0, 0] }],
  };
  const atlas = { width: 2, height: 1, data: { offset: 0, len: 8 } };
  const pack = readVivifyPack(
    packOf(
      {
        log: [],
        nodes: [],
        clips: [],
        masks: [],
        twists: [],
        shapes: [],
        fonts: [['a', 0, { floats: [['_TextureWidth', 512]], colors: [] }, atlas]],
      },
      {
        prefabs: { a: [{ renderers: [renderer] }] },
        materials: { materials: [shared], material_names: {} },
        textures: [{ name: 'other' }],
      },
    ),
  );
  const material = pack.materials[pack.prefabs.a?.[0]?.renderers[0]?.materials[0] ?? -1];
  expect(material?.floats).toEqual([
    ['_GradientScale', 10],
    ['_TextureWidth', 512],
  ]);
  expect(material?.colors).toEqual(shared.colors);
  expect(pack.textures[material?.textures[0]?.texture ?? -1]).toMatchObject({ width: 2, height: 1, format: 'Rgba8' });
  // the shared material is left to whoever else uses it
  expect(pack.materials[0]?.textures[0]?.texture).toBe(0);
});
