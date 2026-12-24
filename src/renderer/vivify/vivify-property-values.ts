// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/uniforms/materials.rs, changed for WebGL2/three.js
import {
  sampleVivifySetting,
  type VivifyAnimatorEvent,
  type VivifyMap,
  type VivifyPrefabEvent,
  type VivifyPropertyWrites,
  type VivifyProviders,
} from '../../core/vivify-data';
import type { VivifyParamInput } from './animator-plan';
import type { VivifyMaterial, VivifyPack } from './pack';

/** What the events write to one property of one material now, shaped as an animator's write. */
interface VivifyPropertyValue {
  value: Float32Array;
  /** 0: no event writes it now */
  mask: number;
  /** In gamma space, as Material.SetColor takes it. */
  color: boolean;
}

/** Unity's [Gamma] property flag. */
const GAMMA = 32;

/** The time between two writes of an animated animator parameter. */
const ANIMATOR_STEP = 1 / 90;

/**
 * What events write into one material: its own SetMaterialProperty, and SetGlobalProperty for what the material
 * neither saves (`saved`) nor gets set itself.
 */
export function vivifyMaterialWrites(
  map: Pick<VivifyMap, 'materialWrites' | 'globalWrites'>,
  asset: string,
  saved: (name: string) => boolean = () => false,
) {
  const writes = new Map<string, VivifyPropertyWrites>(map.materialWrites.get(asset));
  for (const [name, entry] of map.globalWrites) {
    // Shader.SetGlobalColor stores the colour as given
    if (!writes.has(name) && !saved(name))
      writes.set(name, entry.type === 'Color' ? { ...entry, type: 'Vector' } : entry);
  }
  return writes;
}

/** Whether a material has a value of its own, which wins over a global one. */
export function vivifySaves(material: VivifyMaterial | undefined, name: string) {
  return (
    material !== undefined &&
    (material.floats.some(([key]) => key === name) ||
      material.colors.some(([key]) => key === name) ||
      material.textures.some((texture) => texture.name === name && texture.texture !== null))
  );
}

/** SetMaterialProperty and SetGlobalProperty on the materials of the prefabs, a function of the song time. */
export class VivifyPropertyValues {
  /** Every property, keyword and texture name that an event writes. */
  readonly names: ReadonlySet<string>;
  /** The textures that events put there. */
  readonly textures: [property: string, asset: string][];
  private readonly assets: Map<number, string>;
  private readonly materials = new Map<number, Map<string, VivifyPropertyWrites>>();
  private readonly sources = new Map<string, VivifyPropertyValue & { writes: VivifyPropertyWrites; gamma: boolean }>();

  constructor(
    private readonly map: VivifyMap,
    private readonly pack: VivifyPack,
    private readonly providers?: VivifyProviders,
  ) {
    this.assets = new Map(Object.entries(pack.materialNames).map(([asset, index]) => [index, asset]));
    const all = [...map.materialWrites.values(), map.globalWrites].flatMap((writes) => [...writes]);
    this.names = new Set(all.map(([name]) => name));
    this.textures = all.flatMap(([name, { textures }]) =>
      textures.map((write): [string, string] => [name, write.name]),
    );
  }

  private writes(material: number, name: string) {
    let writes = this.materials.get(material);
    if (writes === undefined) {
      const entry = this.pack.materials[material];
      writes = vivifyMaterialWrites(this.map, this.assets.get(entry?.source ?? material) ?? '', (property) =>
        vivifySaves(entry, property),
      );
      this.materials.set(material, writes);
    }
    return writes.get(name);
  }

  /** The same object on every call; update() fills it. */
  source(material: number, name: string): VivifyPropertyValue | undefined {
    const key = `${String(material)}/${name}`;
    let source = this.sources.get(key);
    if (source === undefined) {
      const writes = this.writes(material, name);
      if (writes === undefined || writes.values.length === 0) return undefined;
      const shader = this.pack.shaders[this.pack.materials[material]?.shader ?? -1];
      const property = shader?.props.find((candidate) => candidate.name === name);
      // Unity converts a [Gamma] float or vector like a colour
      const gamma = property !== undefined && property.kind > 0 && property.kind < 4 && (property.flags & GAMMA) !== 0;
      source = { writes, gamma, value: new Float32Array(4), mask: 0, color: false };
      this.sources.set(key, source);
    }
    return source;
  }

  update(time: number) {
    for (const source of this.sources.values()) {
      const { writes, gamma } = source;
      const value = sampleVivifySetting(writes.values, time, this.providers);
      source.mask = value === undefined ? 0 : writes.type === 'Float' ? 1 : 15;
      source.color = writes.type === 'Color' || gamma;
      if (value !== undefined) source.value.set(value);
    }
  }

  /** Material.SetKeyword is on from 1; the material's saved state before any event. */
  keyword(material: number, name: string, time: number) {
    const value = sampleVivifySetting(this.writes(material, name)?.values, time, this.providers);
    return value === undefined ? (this.pack.materials[material]?.keywords.includes(name) ?? false) : value[0] >= 1;
  }

  /** The asset that an event puts into a texture slot, undefined for the material's own. */
  texture(material: number, name: string, time: number) {
    return this.writes(material, name)?.textures.findLast((write) => write.time <= time)?.name;
  }
}

/** SetAnimatorProperty as the parameter writes of a prefab instance's animators, with times from its spawn. */
export function vivifyAnimatorInputs(
  events: readonly VivifyAnimatorEvent[],
  prefab: VivifyPrefabEvent,
  pack: Pick<VivifyPack, 'controllers'>,
  providers?: VivifyProviders,
): VivifyParamInput[] {
  const hashes = new Map(pack.controllers.flatMap(({ params }) => params.map(({ name, hash }) => [name, hash])));
  const inputs = new Map<string, VivifyParamInput>();
  for (const event of events) {
    const { time, duration, id } = event;
    if (id !== prefab.id || time < prefab.time || time >= (prefab.destroyed ?? Infinity)) continue;
    for (const { name, type, points } of event.properties) {
      const hash = hashes.get(name);
      if (hash === undefined) continue;
      const input = inputs.get(name) ?? { hash, writes: [], triggers: [] };
      inputs.set(name, input);
      const at = (offset: number) => {
        const value = sampleVivifySetting([{ ...event, points }], time + offset, providers)?.[0] ?? 0;
        return type === 'Bool' && points.length > 1 ? Number(value >= 1) : value;
      };
      const start = time - prefab.time;
      if (type === 'Trigger') input.triggers.push([start, points[0]?.value[0] !== 0]);
      else if (points.length <= 1 || duration <= 0) input.writes.push([start, at(duration)]);
      else {
        for (let k = 0; k * ANIMATOR_STEP < duration; k++)
          input.writes.push([start + k * ANIMATOR_STEP, at(k * ANIMATOR_STEP)]);
        input.writes.push([start + duration, at(duration)]);
      }
    }
  }
  return [...inputs.values()];
}
