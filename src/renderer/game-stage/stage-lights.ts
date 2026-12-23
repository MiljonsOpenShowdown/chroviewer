// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/{v2,frame,apply,consumers}.rs and
// crates/bsr-game/src/lights/v3/color.rs, changed for WebGL2/three.js
import type { Object3D } from 'three';

import type { EventBox, LightColorEvent } from '../../core/beatmap/types';
import type { ColorScheme, Rgb } from '../../core/colors';
import { easingFromId } from '../../core/easing';
import { expandGlsEvents } from '../../core/lighting/gls-events';
import type { MapRenderData } from '../../core/placement/map-render-data';
import type { FireEffectData } from '../environment/types';
import type { BeatLines } from './beat-lines';
import type { ChevronSlots } from './spawn-rotation';
import {
  chromaEvents,
  ChromaSwitch,
  colorType,
  countUntil,
  fadesIn,
  lightState,
  usesChromaLights,
  type ChromaLights,
  type StageSlotData,
} from './stage-chroma';
import { deliveryTime, gameBeatTimes, type StageClock } from './stage-clock';

type Rgba = [number, number, number, number];

/** A color of a light switch: a slot of the color scheme or a fixed color, times a multiplier. */
export interface StageColorData {
  slot?: string;
  color: Rgba;
  multiplier: Rgba;
}

/** What gives the lights of a stage their colors, by light id. */
export interface StageLightsData {
  startup: { id: number; color: StageColorData; alpha?: number }[];
  /** Colors: left and right, then the same with the color boost. */
  switches: {
    id: number;
    eventType: number;
    offAlpha: number;
    lightOnStart: boolean;
    normal: StageColorData[];
    highlight: StageColorData[];
    /** The lights of the id. */
    slots: StageSlotData[];
    /** The light ids that Chroma events use, each with the place of its light. */
    chromaIds: [id: number, slot: number][];
  }[];
  /** `driven` is false for a group whose color events reach no light. */
  groups: { group: number; start: number; count: number; white?: Rgba; driven: boolean }[];
}

/** RuntimeLightWithIds: how the colors of several lights become one. */
export interface StageMixData {
  lights: { id: number; intensity: number }[];
  /** 0 takes the maximum, 1 the sum. */
  mixType: number;
  intensity: number;
  maxIntensity: number;
  multiplyColorByAlpha: boolean;
}

interface StageTintData {
  mix: StageMixData;
  /** The color of the first light as it is. */
  direct: boolean;
  grayscale: number;
  node?: { obj: number };
  order: number;
}

/** What a light component does with the color of its id. */
type StageLightRule =
  | {
      kind: 'tube';
      ids: number[];
      slots: number[];
      alpha?: number;
      chevron?: number;
      beatLine?: number;
    }
  | {
      kind: 'instanced';
      ids: number[];
      slots: number[];
      intensity: number;
      minAlpha: number;
      saturate: boolean;
      multiplyColorByAlpha: number;
      hdr: boolean;
      setColorOnly: boolean;
      inverseAlpha: boolean;
      multiplyColorWithAlpha: boolean;
      hides: boolean;
    }
  | {
      kind: 'material';
      ids: number[];
      slots: number[];
      alphaIntensity: number;
      setAlphaOnly: boolean;
      setColorOnly: boolean;
      alphaIntoColor: boolean;
      multiplyColorWithAlpha: boolean;
      colorMultiplier: number;
      authored: Rgba;
    }
  | {
      kind: 'sprite';
      ids: number[];
      slots: number[];
      multiplyColorByAlpha: number;
      alpha?: number;
      minAlpha: number;
      intensity: number;
      range?: [number, number];
    }
  | { kind: 'glow'; ids: number[]; slots: number[]; alphaMultiplier: number; minAlpha: number }
  | {
      kind: 'mixed';
      ids: number[];
      /** The place of the light among the lights of each id. */
      slots: number[];
      mix: StageMixData;
      lightMultiplier: number;
      alphaIntoColor: boolean;
      inverseAlpha: boolean;
      multiplyWithAlpha: boolean;
      hides: boolean;
      /** DirectionalLightWithIds with _setIntensityOnly: the light keeps this color. */
      fixedColor?: Rgb;
    }
  | { kind: 'tint'; ids: number[]; slots: number[]; drivers: StageTintData[]; tint: Rgb; chromaHides: boolean };

/** Lights with one id have the id for Chroma that the stage gives them. */
export type StageLightData = StageLightRule & { chromaId?: number };

/** A light with the color it shows. The color array stays the same object. */
export interface StageLight {
  data: StageLightData;
  color: [number, number, number];
  alpha: number;
  visible: boolean;
  /** Kind tint: the object of every driver, which switches it. */
  nodes: (Object3D | undefined)[];
  source: StageLights | null;
  stamp: number;
  /** What colors each of its ids. */
  inputs: (LightSlot | undefined)[];
  /** The event type and Chroma id of a light with one id: a Chroma environment can change them. */
  binding?: LightBinding;
}

interface LightBinding {
  eventType: number;
  lightId: number;
}

export function createStageLight(data: StageLightData, [binding]: readonly LightBinding[] = []): StageLight {
  return { data, color: [0, 0, 0], alpha: 0, visible: true, nodes: [], source: null, stamp: -1, inputs: [], binding };
}

export const canHide = ({ data }: StageLight) =>
  data.kind === 'sprite'
    ? data.range !== undefined
    : (data.kind === 'instanced' || data.kind === 'mixed') && data.hides;

/** Mathf.GammaToLinearSpace: a power of 2.2 from 1 up. */
export function gammaToLinear(value: number) {
  if (value <= 0.04045) return value / 12.92;
  return value < 1 ? ((value + 0.055) / 1.055) ** 2.4 : value ** 2.2;
}

/** Mathf.LinearToGammaSpace */
export function linearToGamma(value: number) {
  if (value <= 0) return 0;
  if (value <= 0.0031308) return value * 12.92;
  return value < 1 ? 1.055 * value ** (1 / 2.4) - 0.055 : value ** (1 / 2.2);
}

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);
const grayscale = (color: Rgba) => color[0] * 0.299 + color[1] * 0.587 + color[2] * 0.114;

function set(target: Rgba, color: readonly number[], alpha: number) {
  target[0] = color[0] ?? 0;
  target[1] = color[1] ?? 0;
  target[2] = color[2] ?? 0;
  target[3] = alpha;
}

function lerp(target: Rgba, from: Rgba, to: Rgba, amount: number) {
  target[0] = from[0] + (to[0] - from[0]) * amount;
  target[1] = from[1] + (to[1] - from[1]) * amount;
  target[2] = from[2] + (to[2] - from[2]) * amount;
  target[3] = from[3] + (to[3] - from[3]) * amount;
}

const itself = (time: number) => time;
const timeOf = ({ time }: { time: number }) => time;

/** Something that sets the color of one light id. The color holds from `from` until `until`. */
interface LightSource {
  color: Rgba;
  /** When it set the color last, in song seconds. */
  changedAt: number;
  order: number;
  from: number;
  until: number;
  sample: (now: number) => void;
}

interface SwitchEvent {
  time: number;
  value: number;
  brightness: number;
  order: number;
}

const outCubic = easingFromId(8);
const outExpo = easingFromId(17);
const linear = easingFromId(0);
const inOutCubic = easingFromId(9);

/** LightSwitchEventEffect */
class SwitchSource implements LightSource {
  readonly color: Rgba = [0, 0, 0, 0];
  changedAt = Number.NEGATIVE_INFINITY;
  order = Number.MAX_SAFE_INTEGER;
  from = Number.NaN;
  until = Number.NaN;
  private normal: Rgba[] = [];
  private highlight: Rgba[] = [];
  private index = Number.NaN;
  // Without and with the color boost
  private readonly start: [Rgba, Rgba] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  private readonly end: [Rgba, Rgba] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  private startTime = 0;
  private duration = 0;
  private ease = linear;
  private setTime = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly lights: StageLights,
    private readonly data: StageLightsData['switches'][number],
    private readonly events: readonly SwitchEvent[],
  ) {}

  setScheme(resolve: (color: StageColorData) => Rgba, white: Rgb, whiteBoost: Rgb) {
    const palette = (colors: StageColorData[]): Rgba[] => [
      ...colors.map(resolve),
      [white[0], white[1], white[2], 1],
      [whiteBoost[0], whiteBoost[1], whiteBoost[2], 1],
    ];
    this.normal = palette(this.data.normal);
    this.highlight = palette(this.data.highlight);
    this.index = Number.NaN;
  }

  private pick(palette: Rgba[], value: number, boost: 0 | 1): Rgba {
    const type = colorType(value);
    return palette[type === 2 ? 4 + boost : type + 2 * boost] ?? this.color;
  }

  /** The last color a light had before the event at `index`. */
  private colorBefore(index: number, boost: 0 | 1) {
    for (let at = index - 1; at >= 0; at--) {
      const value = this.events[at]?.value ?? 0;
      const state = lightState(value);
      if (state !== 'none' && state !== 'off') return this.pick(this.normal, value, boost);
    }
    return this.pick(this.normal, 0, boost);
  }

  private enter(index: number) {
    this.index = index;
    this.duration = 0;
    let at = index;
    while (at >= 0 && lightState(this.events[at]?.value ?? 0) === 'none') at--;
    const event = this.events[at];
    const { offAlpha, lightOnStart } = this.data;
    if (event === undefined) {
      this.setTime = Number.NEGATIVE_INFINITY;
      for (const boost of [0, 1] as const) {
        const color = this.pick(this.normal, 0, boost);
        set(this.end[boost], color, lightOnStart ? color[3] : offAlpha);
      }
      return;
    }
    const { time, value, brightness } = event;
    const state = lightState(value);
    this.setTime = time;
    this.startTime = time;
    const next = this.events[at + 1];
    const fading = next !== undefined && fadesIn(next.value) && (state === 'off' || state === 'on');
    if (state === 'flash' || state === 'fade') {
      this.startTime = deliveryTime(this.lights.clock, time);
      this.duration = state === 'flash' ? 0.6 : 1.5;
      this.ease = state === 'flash' ? outCubic : outExpo;
    } else if (fading) {
      this.duration = next.time - time;
      this.ease = linear;
    }
    for (const boost of [0, 1] as const) {
      const normal = this.pick(this.normal, value, boost);
      const [start, end] = [this.start[boost], this.end[boost]];
      if (state === 'flash' || state === 'fade') {
        const highlight = this.pick(this.highlight, value, boost);
        set(start, highlight, highlight[3] * brightness);
        set(end, normal, (state === 'flash' ? normal[3] : offAlpha) * brightness);
        continue;
      }
      if (state === 'off') set(end, this.colorBefore(at, boost), offAlpha * brightness);
      else set(end, normal, normal[3] * brightness);
      if (!fading) continue;
      const nextColor = this.pick(this.normal, next.value, boost);
      if (state === 'off') set(start, nextColor, 0);
      else set(start, end, end[3]);
      set(end, nextColor, nextColor[3] * next.brightness);
    }
  }

  sample(now: number) {
    const index = countUntil(this.events, timeOf, now) - 1;
    if (index !== this.index) this.enter(index);
    const boost = this.lights.boosted ? 1 : 0;
    const end = this.end[boost];
    const next = this.events[index + 1]?.time ?? Number.POSITIVE_INFINITY;
    let changed = this.setTime;
    this.from = this.events[index]?.time ?? Number.NEGATIVE_INFINITY;
    this.until = next;
    if (this.duration > 0) {
      const progress = clamp01((now - this.startTime) / this.duration);
      lerp(this.color, this.start[boost], end, this.ease(progress));
      changed = this.startTime + this.duration;
      if (now < changed) {
        changed = now;
        this.until = Number.NaN;
      } else {
        this.from = changed;
      }
    } else {
      set(this.color, end, end[3]);
    }
    this.changedAt = Math.max(changed, this.lights.lastToggle);
    const event = this.events[index];
    this.order = event !== undefined && this.changedAt === event.time ? event.order : Number.MAX_SAFE_INTEGER;
  }
}

interface GroupEvent {
  time: number;
  beatDuration: number;
  slot: number;
  brightness: number;
  ease: number;
  strobeFrequency: number;
  strobeBrightness: number;
  strobeFade: boolean;
}

/** LightColorGroupEffect and WhiteColorOrAlphaGroupEffect */
class GroupSource implements LightSource {
  readonly color: Rgba = [0, 0, 0, 0];
  changedAt = Number.NEGATIVE_INFINITY;
  readonly order = Number.MAX_SAFE_INTEGER;
  from = Number.NaN;
  until = Number.NaN;
  private readonly start: Rgba = [0, 0, 0, 0];
  private readonly end: Rgba = [0, 0, 0, 0];

  constructor(
    private readonly lights: StageLights,
    private readonly events: readonly GroupEvent[],
    private readonly white: Rgba | undefined,
  ) {}

  private pick(target: Rgba, slot: number, brightness: number) {
    const { white } = this;
    if (white !== undefined && slot !== 2) set(target, white, white[3] * brightness);
    else set(target, this.lights.schemeColor(slot, white === undefined && this.lights.boosted), brightness);
  }

  sample(now: number) {
    const { events, white, lights } = this;
    const index = countUntil(events, timeOf, now) - 1;
    const event = events[index];
    const next = events[index + 1];
    this.until = next?.time ?? Number.POSITIVE_INFINITY;
    this.changedAt = white === undefined ? lights.lastToggle : Number.NEGATIVE_INFINITY;
    if (event === undefined) {
      this.from = Number.NEGATIVE_INFINITY;
      set(this.color, lights.schemeColor(0, white === undefined && lights.boosted), 0);
      return;
    }
    const target = next === undefined || next.ease === -1 ? undefined : next;
    const tweenEnd =
      target !== undefined || event.strobeFrequency > 0
        ? next === undefined
          ? event.time + 1000
          : next.time
        : event.time;
    const duration = tweenEnd - event.time;
    const running = duration > 0 && now < tweenEnd;
    const progress = duration > 0 ? clamp01((now - event.time) / duration) : 0;
    this.from = running ? Number.NaN : tweenEnd;
    this.changedAt = Math.max(running ? now : tweenEnd, this.changedAt);
    this.pick(this.start, event.slot, event.brightness);
    if (target === undefined) set(this.color, this.start, this.start[3]);
    else {
      this.pick(this.end, target.slot, target.brightness);
      lerp(this.color, this.start, this.end, progress);
    }
    const endFrequency = target?.strobeFrequency ?? event.strobeFrequency;
    if ((event.strobeFrequency <= 0 && endFrequency <= 0) || duration <= 0) return;
    // The game divides by the beat again with every color boost change
    const scale = white === undefined ? (1 / event.beatDuration) ** lights.togglesBetween(event.time, now) : 1;
    const fromFrequency = (event.strobeFrequency / event.beatDuration) * scale;
    const toFrequency = (endFrequency / event.beatDuration) * scale;
    const elapsed = progress * duration;
    const half = (elapsed * elapsed) / (2 * duration);
    const phase = (-fromFrequency * half + fromFrequency * elapsed + toFrequency * half) % 1;
    const strobe =
      event.strobeBrightness +
      ((target?.strobeBrightness ?? event.strobeBrightness) - event.strobeBrightness) * progress;
    if (event.strobeFade) {
      const amount = inOutCubic(1 - Math.abs(phase * 2 - 1));
      this.color[3] += (strobe - this.color[3]) * amount;
    } else if (phase > 0.5) {
      this.color[3] = strobe;
    }
  }
}

/** A color that is set from outside: the start of the scene and the fires. */
class FixedSource implements LightSource {
  readonly color: Rgba = [0, 0, 0, 0];
  changedAt = Number.NEGATIVE_INFINITY;
  readonly order = Number.MAX_SAFE_INTEGER;
  from = Number.NEGATIVE_INFINITY;
  until = Number.POSITIVE_INFINITY;
  sample() {
    // Set from outside
  }
}

interface LightSlot {
  sources: LightSource[];
  color: Rgba;
  changedAt: number;
  order: number;
  sequence: number;
  stamp: number;
}

const KEPT_EASES = new Set([-1, 0, 1, 2, 3, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 100, 101, 102]);
const CLEAR: Readonly<Rgba> = [0, 0, 0, 0];
const mixed: Rgba = [0, 0, 0, 0];

function visibleInHierarchy(node: Object3D | undefined) {
  for (let current: Object3D | null = node ?? null; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

/** LightWithIdManager: the color of every light id at a song time. */
export class StageLights {
  boosted = false;
  /** The last change of the color boost. */
  lastToggle = Number.NEGATIVE_INFINITY;
  private readonly slots: (LightSlot | undefined)[] = [];
  private readonly used: LightSlot[] = [];
  private readonly switches: SwitchSource[] = [];
  private readonly startup: { source: FixedSource; color: StageColorData; alpha?: number }[] = [];
  private readonly fires: (FixedSource | undefined)[] = [];
  private readonly fireEvents: (readonly GroupEvent[])[] = [];
  /** The switches of a map with Chroma events, by light id: the lights of one id can differ. */
  private readonly chroma = new Map<number, { source: ChromaSwitch; entry: StageLightsData['switches'][number] }>();
  private readonly chromaSlots = new Map<ChromaLights, LightSlot>();
  private now = 0;
  private readonly toggles: number[] = [];
  private toggleCount = -1;
  private stamp = 0;
  private colors: ColorScheme | null = null;
  private brightness = 1;

  constructor(
    private readonly data: StageLightsData,
    map: MapRenderData,
    fires: readonly FireEffectData[],
    readonly clock: StageClock,
    readonly chevrons?: ChevronSlots,
    readonly beatLines?: BeatLines,
  ) {
    const secondsAt = gameBeatTimes(map.bpmEvents, map.songBpm);
    const events = new Map<number, SwitchEvent[]>(data.switches.map(({ eventType }) => [eventType, []]));
    let boosted = false;
    map.lightEvents.forEach(({ jsonTime, type, value, floatValue }, order) => {
      if (type === 5 && (value === 1) !== boosted) {
        boosted = value === 1;
        this.toggles.push(secondsAt(jsonTime));
      }
      events.get(type)?.push({ time: secondsAt(jsonTime), value, brightness: floatValue, order });
    });
    for (const { id, color, alpha } of data.startup) {
      if (data.switches.some((other) => other.id === id)) continue;
      const source = new FixedSource();
      this.startup.push({ source, color, alpha });
      this.add(id, source);
    }
    const beatDuration = (jsonTime: number) =>
      60 /
      (map.bpmEvents[Math.max(countUntil(map.bpmEvents, (event) => event.jsonTime, jsonTime) - 1, 0)]?.bpm ??
        map.songBpm);
    const customEvents = usesChromaLights(map) ? chromaEvents(map, secondsAt, beatDuration) : undefined;
    for (const entry of data.switches) {
      if (customEvents !== undefined) {
        const source = new ChromaSwitch(entry, customEvents.get(entry.eventType) ?? [], this.toggles, clock);
        this.chroma.set(entry.id, { source, entry });
        this.chromaSlots.set(source.shared, this.add(entry.id, source.shared));
        continue;
      }
      const source = new SwitchSource(this, entry, events.get(entry.eventType) ?? []);
      this.switches.push(source);
      this.add(entry.id, source);
    }
    const timelines = this.groupTimelines(map, secondsAt, beatDuration);
    const fireIds = new Set(fires.map((fire) => fire.LightId));
    for (const { start, count, white, driven } of data.groups) {
      if (!driven && white === undefined) continue;
      for (let id = start; id < start + count; id++) {
        if (!fireIds.has(id)) this.add(id, new GroupSource(this, timelines.get(id) ?? [], white));
      }
    }
    for (const { LightId, Color } of fires) {
      this.fireEvents.push((LightId === undefined ? undefined : timelines.get(LightId)) ?? []);
      const source = LightId === undefined ? undefined : new FixedSource();
      this.fires.push(source);
      if (source === undefined || LightId === undefined) continue;
      set(source.color, Color, 0);
      source.from = Number.NaN;
      this.add(LightId, source);
    }
  }

  private add(id: number, source: LightSource) {
    let slot = this.slots[id];
    if (slot === undefined) {
      slot = { sources: [], color: [0, 0, 0, 0], changedAt: 0, order: 0, sequence: 0, stamp: 0 };
      this.slots[id] = slot;
      this.used.push(slot);
    }
    slot.sources.push(source);
    slot.sequence = this.used.length;
    return slot;
  }

  private groupTimelines(
    map: MapRenderData,
    secondsAt: (jsonTime: number) => number,
    beatDuration: (jsonTime: number) => number,
  ) {
    const timelines = new Map<number, GroupEvent[]>();
    for (const { group, start, count } of this.data.groups) {
      const boxGroups = map.lightColorEventBoxGroups.filter(({ id }) => id === group);
      if (boxGroups.length === 0) continue;
      const elements = new Map<
        number,
        ReturnType<typeof expandGlsEvents<LightColorEvent, EventBox<LightColorEvent>>>
      >();
      for (const expanded of expandGlsEvents<LightColorEvent, EventBox<LightColorEvent>>(boxGroups, count)) {
        const list = elements.get(expanded.element);
        if (list === undefined) elements.set(expanded.element, [expanded]);
        else list.push(expanded);
      }
      for (const [element, list] of elements) {
        const events: GroupEvent[] = [];
        list.forEach(({ jsonTime, distributionOffset, event, box }, index) => {
          // A box ends where the next one of its light starts
          for (let later = index + 1; list[later]?.jsonTime === jsonTime; later++) if (list[later]?.box !== box) return;
          const previous = event.usePrevious === 1 ? events[events.length - 1] : undefined;
          events.push({
            time: secondsAt(jsonTime),
            beatDuration: beatDuration(jsonTime),
            slot: previous?.slot ?? (event.color === 1 || event.color === 2 ? event.color : 0),
            brightness: previous?.brightness ?? event.brightness + distributionOffset,
            ease: KEPT_EASES.has(event.easing) ? event.easing : -1,
            strobeFrequency: previous?.strobeFrequency ?? event.frequency,
            strobeBrightness: previous?.strobeBrightness ?? event.strobeBrightness,
            strobeFade: previous?.strobeFade ?? event.strobeFade === 1,
          });
        });
        timelines.set(start + element, events);
      }
    }
    return timelines;
  }

  /** The brightness events of a fire, in song seconds. */
  fireTimeline(index: number): readonly { time: number; brightness: number }[] {
    return this.fireEvents[index] ?? [];
  }

  /** What a fire gives to its light id. Before `update`. */
  setFire(index: number, alpha: number, changedAt: number) {
    const source = this.fires[index];
    if (source === undefined) return;
    source.color[3] = alpha;
    source.changedAt = changedAt;
  }

  schemeColor(slot: number, boost: boolean): Rgb {
    const { colors } = this;
    if (colors === null) return [0, 0, 0];
    if (slot === 1) return boost ? colors.environmentRightBoost : colors.environmentRight;
    if (slot === 2) return boost ? colors.environmentWhiteBoost : colors.environmentWhite;
    return boost ? colors.environmentLeftBoost : colors.environmentLeft;
  }

  togglesBetween(after: number, until: number) {
    return Math.max(countUntil(this.toggles, itself, until) - countUntil(this.toggles, itself, after), 0);
  }

  private setScheme(colors: ColorScheme) {
    this.colors = colors;
    const resolve = ({ slot, color, multiplier }: StageColorData): Rgba => {
      const base =
        slot === undefined ? color : this.schemeColor(slot.startsWith('color1') ? 1 : 0, slot.endsWith('Boost'));
      return [
        base[0] * multiplier[0],
        base[1] * multiplier[1],
        base[2] * multiplier[2],
        (slot === undefined ? color[3] : 1) * multiplier[3],
      ];
    };
    for (const source of this.switches) {
      source.setScheme(resolve, colors.environmentWhite, colors.environmentWhiteBoost);
    }
    for (const { source, entry } of this.chroma.values()) {
      const plain = entry.normal.map((color) => resolve({ ...color, multiplier: [1, 1, 1, 1] }));
      source.setPalette({
        original: [...plain, [...colors.environmentWhite, 1], [...colors.environmentWhiteBoost, 1]],
        normal: entry.normal.map(({ multiplier }) => multiplier),
        highlight: entry.highlight.map(({ multiplier }) => multiplier),
      });
    }
    for (const { source, color, alpha } of this.startup) {
      const resolved = resolve(color);
      set(source.color, resolved, alpha ?? resolved[3]);
    }
  }

  update(seconds: number, colors: ColorScheme, brightness: number) {
    const now = Math.fround(seconds);
    this.now = now;
    this.chevrons?.update(seconds);
    this.beatLines?.update(seconds);
    const toggleCount = countUntil(this.toggles, itself, now);
    const all = toggleCount !== this.toggleCount || colors !== this.colors || brightness !== this.brightness;
    if (all) {
      if (colors !== this.colors) this.setScheme(colors);
      this.brightness = brightness;
      this.toggleCount = toggleCount;
      this.boosted = toggleCount % 2 === 1;
      this.lastToggle = this.toggles[toggleCount - 1] ?? Number.NEGATIVE_INFINITY;
    }
    for (const slot of this.used) {
      let changed = all;
      for (const source of slot.sources) {
        if (!all && source.from <= now && now < source.until) continue;
        source.sample(now);
        changed = true;
      }
      if (changed) this.merge(slot);
    }
  }

  /** The source that set the color last has the light. */
  private merge(slot: LightSlot) {
    let latest: LightSource | undefined;
    for (const source of slot.sources) {
      if (latest === undefined || source.changedAt >= latest.changedAt) latest = source;
    }
    if (latest === undefined) return;
    slot.changedAt = latest.changedAt;
    slot.order = latest.order;
    const [red, green, blue, alpha] = latest.color;
    const { color } = slot;
    if (color[0] === red && color[1] === green && color[2] === blue && color[3] === alpha * this.brightness) return;
    set(color, latest.color, alpha * this.brightness);
    slot.stamp = ++this.stamp;
  }

  /** The color of a light id, or of one of its lights. An id without a source is black. */
  colorOf(id: number, slot?: number): Readonly<Rgba> {
    return this.inputOf(id, slot)?.color ?? CLEAR;
  }

  private inputOf(id: number, slot = -1): LightSlot | undefined {
    const shared = this.slots[id];
    const source = slot < 0 ? undefined : this.chroma.get(id)?.source;
    if (source === undefined) return shared;
    const lights = source.light(slot);
    let input = this.chromaSlots.get(lights);
    if (input === undefined) {
      lights.sample(this.now);
      input = {
        sources: [lights],
        color: [0, 0, 0, 0],
        changedAt: 0,
        order: 0,
        sequence: shared?.sequence ?? 0,
        stamp: 0,
      };
      this.chromaSlots.set(lights, input);
      this.used.push(input);
      this.merge(input);
    }
    return input;
  }

  private inputsOf({ data: { ids, slots, chromaId }, binding }: StageLight) {
    const [first = -1] = ids;
    if (ids.length === 1 && binding !== undefined) {
      const { eventType, lightId } = binding;
      // An object of a Chroma environment can have another event type, and an id of its own
      for (const [id, { source, entry }] of this.chroma) {
        if (entry.eventType !== eventType) continue;
        const unchanged = lightId === chromaId && id === first;
        return [this.inputOf(id, unchanged ? slots[0] : source.addSlot(lightId))];
      }
    }
    return ids.map((id, index) => this.inputOf(id, slots[index]));
  }

  private latestColor(inputs: StageLight['inputs']) {
    let latest: LightSlot | undefined;
    for (const slot of inputs) {
      if (slot === undefined) continue;
      if (
        latest === undefined ||
        slot.changedAt > latest.changedAt ||
        (slot.changedAt === latest.changedAt &&
          (slot.order > latest.order || (slot.order === latest.order && slot.sequence >= latest.sequence)))
      ) {
        latest = slot;
      }
    }
    return latest?.color ?? CLEAR;
  }

  /** RuntimeLightWithIds.ProcessNewColorData, into `mixed`. */
  private mix(
    { lights, mixType, intensity, maxIntensity, multiplyColorByAlpha }: StageMixData,
    inputs: StageLight['inputs'],
    offset = 0,
  ) {
    set(mixed, CLEAR, 0);
    for (let index = 0; index < lights.length; index++) {
      const color = inputs[offset + index]?.color ?? CLEAR;
      const weighted = color[3] * (lights[index]?.intensity ?? 0);
      const alpha = mixType === 0 ? Math.sqrt(Math.max(weighted, 0)) : weighted;
      for (let channel = 0; channel < 3; channel++) {
        const value = (color[channel] ?? 0) * (multiplyColorByAlpha ? alpha : 1);
        const before = mixed[channel] ?? 0;
        mixed[channel] = mixType === 0 ? Math.max(before, value) : before + value;
      }
      if (mixType === 0) mixed[3] = Math.max(mixed[3], alpha);
    }
    if (!multiplyColorByAlpha) {
      mixed[3] = Math.min(mixed[3] * intensity, maxIntensity);
      return;
    }
    const gray = grayscale(mixed) * intensity;
    const scale = gray > maxIntensity ? (intensity * maxIntensity) / gray : intensity;
    for (let channel = 0; channel < 4; channel++) mixed[channel] = (mixed[channel] ?? 0) * scale;
  }

  /** Gives a light the color of the current time, with what its component makes of it (ColorWasSet). */
  resolve(light: StageLight) {
    const { data, color } = light;
    if (light.source !== this) {
      light.source = this;
      light.stamp = -1;
      light.inputs = this.inputsOf(light);
    }
    if (data.kind === 'tint') {
      this.resolveTint(light, data);
      return light;
    }
    let stamp = 0;
    for (const input of light.inputs) stamp = Math.max(stamp, input?.stamp ?? 0);
    // Which of several ids came last can change without a new color
    const settled =
      data.kind !== 'tube' || (data.ids.length === 1 && data.chevron === undefined && data.beatLine === undefined);
    if (light.stamp === stamp && settled) return light;
    light.stamp = stamp;
    light.visible = true;
    const input = data.kind === 'mixed' ? CLEAR : this.latestColor(light.inputs);
    let alpha = input[3];
    let scale = 1;
    let gray: number | undefined;
    switch (data.kind) {
      case 'tube':
        alpha = data.alpha ?? alpha;
        if (data.chevron !== undefined) alpha *= this.chevrons?.amounts[data.chevron] ?? 0;
        if (data.beatLine !== undefined) alpha = this.beatLines?.alphas[data.beatLine] ?? 0;
        break;
      case 'instanced': {
        if (!data.setColorOnly) {
          alpha = Math.max(alpha, data.minAlpha) * data.intensity;
          if (data.saturate) alpha = clamp01(alpha);
        }
        if (data.multiplyColorByAlpha === 1) scale = input[3];
        else if (data.multiplyColorByAlpha === 2) scale = alpha;
        if (data.hdr) {
          scale *= data.intensity;
          alpha *= data.intensity;
        }
        if (data.inverseAlpha) alpha = 1 - alpha;
        if (data.multiplyColorWithAlpha) scale *= alpha;
        light.visible = !data.hides || alpha > 0.01;
        break;
      }
      case 'material': {
        const level = alpha * data.alphaIntensity;
        alpha = data.setColorOnly ? data.authored[3] : level;
        if (!data.setAlphaOnly && data.alphaIntoColor) {
          gray = level;
          if (!data.setColorOnly) alpha = 1;
        }
        scale = (data.multiplyColorWithAlpha ? level : 1) * data.colorMultiplier;
        break;
      }
      case 'sprite': {
        if (data.multiplyColorByAlpha === 1) scale = alpha;
        alpha = data.alpha ?? Math.max(alpha, data.minAlpha);
        if (data.multiplyColorByAlpha === 2) scale = alpha;
        light.visible = data.range === undefined || (alpha >= data.range[0] && alpha <= data.range[1]);
        break;
      }
      case 'glow':
        alpha = Math.max(alpha * data.alphaMultiplier, data.minAlpha);
        break;
      case 'mixed':
        this.resolveMixed(light, data);
        return light;
    }
    const base = data.kind === 'material' && data.setAlphaOnly ? data.authored : input;
    for (let channel = 0; channel < 3; channel++) {
      const value = (gray ?? base[channel] ?? 0) * scale;
      color[channel] = data.kind === 'sprite' ? clamp01(value * data.intensity) : value;
    }
    light.alpha = data.kind === 'sprite' ? clamp01(alpha * data.intensity) : alpha;
    return light;
  }

  private resolveMixed(light: StageLight, data: Extract<StageLightData, { kind: 'mixed' }>) {
    this.mix(data.mix, light.inputs);
    const { color } = light;
    const { fixedColor, lightMultiplier } = data;
    if (fixedColor !== undefined) {
      const brightest = Math.max(fixedColor[0], fixedColor[1], fixedColor[2]);
      for (let channel = 0; channel < 3; channel++) {
        color[channel] = brightest <= 0 ? mixed[3] : ((fixedColor[channel] ?? 0) * mixed[3]) / brightest;
      }
      light.alpha = 1;
      return;
    }
    let alpha = mixed[3] * lightMultiplier;
    if (data.inverseAlpha) alpha = 1 - alpha;
    for (let channel = 0; channel < 3; channel++) {
      const value = data.alphaIntoColor ? alpha : (mixed[channel] ?? 0) * lightMultiplier;
      color[channel] = value * (data.multiplyWithAlpha ? alpha : 1);
    }
    light.alpha = alpha;
    light.visible = !data.hides || alpha > 0.01;
  }

  private resolveTint(
    { color, nodes, inputs }: StageLight,
    { drivers, tint, chromaHides }: Extract<StageLightData, { kind: 'tint' }>,
  ) {
    if (chromaHides && this.chroma.size > 0) {
      color.fill(0);
      return;
    }
    let active: StageTintData | undefined;
    let offset = 0;
    let first = 0;
    for (let index = 0; index < drivers.length; index++) {
      const driver = drivers[index];
      if (driver === undefined) continue;
      const start = offset;
      offset += driver.mix.lights.length;
      if (!visibleInHierarchy(nodes[index]) || (active !== undefined && driver.order >= active.order)) continue;
      active = driver;
      first = start;
    }
    const lights = active?.mix.lights;
    if (active === undefined || lights === undefined || !lights.some(({ id }) => this.slots[id] !== undefined)) {
      [color[0], color[1], color[2]] = tint;
      return;
    }
    if (active.direct) set(mixed, inputs[first]?.color ?? CLEAR, 1);
    else this.mix(active.mix, inputs, first);
    const brightest = Math.max(mixed[0], mixed[1], mixed[2]);
    for (let channel = 0; channel < 3; channel++) {
      const value = mixed[channel] ?? 0;
      color[channel] = value + (brightest - value) * active.grayscale;
    }
  }
}
