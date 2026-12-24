// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/vivify/parse.rs and crates/bsr-engine/src/vivify/skins/lookup.rs, changed for WebGL2/three.js

type Json = Record<string, unknown>;

export type VivifyObjectSlot =
  | 'note'
  | 'dotNote'
  | 'bomb'
  | 'chainHead'
  | 'chainLink'
  | 'noteDebris'
  | 'chainHeadDebris'
  | 'chainLinkDebris'
  | 'leftSaber'
  | 'rightSaber';

type Slot = VivifyObjectSlot | 'leftTrail' | 'rightTrail';

/** The ends are z in the saber's space, the duration is in real seconds. */
export interface VivifyTrail {
  top: number;
  bottom: number;
  duration: number;
  samplingFrequency: number;
  granularity: number;
}

/** One object of an AssignObjectPrefab event. */
export interface VivifyAssign {
  time: number;
  slot: Slot;
  /** Of the notes; the sabers have none. */
  tracks: string[];
  /** Null: the game's own object. */
  asset: string | null;
  /** Replaces what was assigned before; else it is added. */
  single: boolean;
  trail?: VivifyTrail;
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const number = (value: unknown, fallback: number) => (typeof value === 'number' ? value : fallback);
const integer = (value: unknown, fallback: number) => (Number.isInteger(value) ? (value as number) : fallback);
const pointZ = (value: unknown, fallback: number) =>
  Array.isArray(value) && value.length >= 3 && value.every((v) => typeof v === 'number')
    ? (value[2] as number)
    : fallback;

/** Undefined for a slot that the event leaves alone. */
function assetOf(value: unknown) {
  if (value === undefined || value === '') return undefined;
  // some maps write the text "null" for the game's own object
  return typeof value === 'string' && value !== 'null' ? value.toLowerCase() : null;
}

const NOTES: Partial<Record<string, [key: string, slot: Slot][]>> = {
  colorNotes: [
    ['asset', 'note'],
    ['debrisAsset', 'noteDebris'],
    ['anyDirectionAsset', 'dotNote'],
  ],
  bombNotes: [['asset', 'bomb']],
  burstSliders: [
    ['asset', 'chainHead'],
    ['debrisAsset', 'chainHeadDebris'],
  ],
  burstSliderElements: [
    ['asset', 'chainLink'],
    ['debrisAsset', 'chainLinkDebris'],
  ],
};

/** The assignments of an AssignObjectPrefab event, none where the mod drops the event. */
export function parseVivifyAssign(data: Json, time: number): VivifyAssign[] {
  const { loadMode } = data;
  if (loadMode != null && loadMode !== 'Single' && loadMode !== 'Additive') return [];
  const single = loadMode !== 'Additive';
  const assigns: VivifyAssign[] = [];
  const add = (slot: Slot, value: unknown, tracks: string[], trail?: VivifyTrail) => {
    const asset = assetOf(value);
    if (asset !== undefined) assigns.push({ time, slot, tracks, asset, single, trail });
  };
  for (const [key, value] of Object.entries(data)) {
    if (key === 'loadMode') continue;
    if (!isObject(value)) return [];
    if (key === 'saber') {
      const { type } = value;
      if (type !== 'Left' && type !== 'Right' && type !== 'Both') return [];
      const trail = {
        top: pointZ(value.trailTopPos, 1),
        bottom: pointZ(value.trailBottomPos, 0),
        duration: number(value.trailDuration, 0.4),
        samplingFrequency: integer(value.trailSamplingFrequency, 50),
        granularity: integer(value.trailGranularity, 60),
      };
      for (const hand of ['left', 'right'] as const) {
        if (type === (hand === 'left' ? 'Right' : 'Left')) continue;
        add(`${hand}Saber`, value.asset, []);
        add(`${hand}Trail`, value.trailAsset, [], trail);
      }
      continue;
    }
    const tracks = [value.track].flat().filter((track) => typeof track === 'string');
    for (const [name, slot] of NOTES[key] ?? []) add(slot, value[name], tracks);
  }
  return assigns;
}

interface AssignedAsset {
  asset: string;
  trail?: VivifyTrail;
}

/** What is assigned to one slot and track from `time` on. */
interface Step {
  time: number;
  assets: AssignedAsset[];
  /** The game's own object shows too. */
  own: boolean;
}

/** What is assigned to an object at a time. */
export interface VivifyAssigned {
  assets: AssignedAsset[];
  /** The game's own object does not show. */
  hide: boolean;
  /** The time of the last assignment. */
  since: number;
}

const SABER_TRACKS = [''];

export class VivifyAssignments {
  private readonly steps = new Map<Slot, Map<string, Step[]>>();
  private readonly result: VivifyAssigned = { assets: [], hide: false, since: 0 };

  /** `available`: whether an asset can be drawn; the game's own object stands in for one that cannot. */
  constructor(assigns: readonly VivifyAssign[], available: (asset: string) => boolean) {
    for (const { time, slot, tracks, asset, single, trail } of assigns) {
      const byTrack = this.steps.get(slot) ?? new Map<string, Step[]>();
      this.steps.set(slot, byTrack);
      for (const track of /Saber|Trail/.test(slot) ? SABER_TRACKS : tracks) {
        const steps = byTrack.get(track) ?? [];
        byTrack.set(track, steps);
        const last = steps.at(-1);
        const drawn = asset !== null && available(asset);
        const kept = single ? [] : (last?.assets ?? []);
        steps.push({
          time,
          assets: drawn ? [...kept.filter((entry) => entry.asset !== asset), { asset, trail }] : kept,
          own: !drawn || (!single && (last?.own ?? true)),
        });
      }
    }
  }

  /** What an object on `tracks` has at `time`. The result is valid until the next call. */
  at(slot: Slot, time: number, tracks: readonly string[] = SABER_TRACKS): VivifyAssigned {
    const { result } = this;
    result.assets.length = 0;
    result.hide = false;
    result.since = 0;
    const byTrack = this.steps.get(slot);
    if (byTrack === undefined) return result;
    for (const track of tracks) {
      const step = byTrack.get(track)?.findLast((entry) => entry.time <= time);
      if (step === undefined) continue;
      result.since = Math.max(result.since, step.time);
      if (!step.own) result.hide = true;
      for (const entry of step.assets) {
        if (!result.assets.some(({ asset }) => asset === entry.asset)) result.assets.push(entry);
      }
    }
    return result;
  }
}
