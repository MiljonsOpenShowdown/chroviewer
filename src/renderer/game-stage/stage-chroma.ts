// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/chroma/{mod,switch}.rs, changed for
// WebGL2/three.js: ChromaLightSwitchEventEffect, a light switch with colors and lights of its own per event
import { chromaColor } from '../../core/chroma';
import { easingFromId, easingFromName, type EasingFunction } from '../../core/easing';
import { customLightIds, customPropIds } from '../../core/lighting/basic-light';
import type { MapRenderData } from '../../core/placement/map-render-data';
import { deliveryTime, frameBefore, type StageClock } from './stage-clock';

type Rgba = [number, number, number, number];

/** One of the lights of an id, in the order in which the game registers them. */
export interface StageSlotData {
  /** The lights that one _propID reaches together. */
  lane?: number;
  /** Registered after the switch: dark until its first event. */
  late: boolean;
}

interface ChromaPalette {
  /** Left and right, the same with the color boost, white and white with the boost. */
  original: Rgba[];
  /** The multipliers of the first four. */
  normal: Rgba[];
  highlight: Rgba[];
}

interface ChromaGradient {
  start: number;
  duration: number;
  from: Readonly<Rgba>;
  to: Readonly<Rgba>;
  ease: EasingFunction;
}

interface ChromaEvent {
  time: number;
  value: number;
  brightness: number;
  order: number;
  color?: Readonly<Rgba>;
  gradient?: ChromaGradient;
  ids?: number[];
  lanes?: number[];
  ease?: EasingFunction;
  hsv: boolean;
}

/** From an event on, the lights take this color instead of the one of the scheme. */
interface CustomColor {
  event: number;
  time: number;
  color?: Readonly<Rgba>;
  gradient?: ChromaGradient;
}

interface GradientSpan {
  start: number;
  end: number;
  gradient: ChromaGradient;
  cut: boolean;
}

interface ChromaSwitchData {
  offAlpha: number;
  lightOnStart: boolean;
  slots: StageSlotData[];
  chromaIds: [id: number, slot: number][];
}

type LightState = 'none' | 'off' | 'on' | 'flash' | 'fade';

const RGB_VALUE = 2_000_000_000;
const CHROMA_KEY = /^_?(color|lightID|propID|lightGradient)$/;
const WHITE: Readonly<Rgba> = [1, 1, 1, 1];
const outCubic = easingFromId(8);
const outExpo = easingFromId(17);
const linear = easingFromId(0);

export function lightState(value: number): LightState {
  switch (value) {
    case 0:
      return 'off';
    case 1:
    case 4:
    case 5:
    case 8:
    case 9:
    case 12:
      return 'on';
    case 2:
    case 6:
    case 10:
      return 'flash';
    case -1:
    case 3:
    case 7:
    case 11:
      return 'fade';
    default:
      return 'none';
  }
}

/** The event fades in from the one before it. */
export const fadesIn = (value: number | undefined) => value === 4 || value === 8 || value === 12;

/** 0 and 1 for the two colors of the environment, 2 for white. */
export const colorType = (value: number) => (value >= 5 && value <= 8 ? 1 : value >= 9 && value <= 12 ? 2 : 0);

export const usesChromaLights = ({ lightEvents }: MapRenderData) =>
  lightEvents.some(
    ({ value, customData }) =>
      value >= RGB_VALUE || (customData !== undefined && Object.keys(customData).some((key) => CHROMA_KEY.test(key))),
  );

/** How many of the ascending times are at or before `time`. */
export function countUntil<T>(list: readonly T[], timeOf: (item: T) => number, time: number) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const item = list[middle];
    if (item !== undefined && timeOf(item) <= time) low = middle + 1;
    else high = middle;
  }
  return low;
}

const itself = (time: number) => time;
const timeOf = ({ time }: { time: number }) => time;
const startOf = ({ start }: { start: number }) => start;
const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

function copy(target: Rgba, color: Readonly<Rgba>) {
  target[0] = color[0];
  target[1] = color[1];
  target[2] = color[2];
  target[3] = color[3];
}

function mix(target: Rgba, from: Readonly<Rgba>, to: Readonly<Rgba>, amount: number) {
  target[0] = from[0] + (to[0] - from[0]) * amount;
  target[1] = from[1] + (to[1] - from[1]) * amount;
  target[2] = from[2] + (to[2] - from[2]) * amount;
  target[3] = from[3] + (to[3] - from[3]) * amount;
}

/** UnityEngine.Color.RGBToHSV, in place. */
function toHsv(color: Rgba) {
  const [red, green, blue] = color;
  let offset = 0;
  let [value, one, two] = [red, green, blue];
  if (blue > green && blue > red) [offset, value, one, two] = [4, blue, red, green];
  else if (green > red) [offset, value, one, two] = [2, green, blue, red];
  const range = value - Math.min(one, two);
  let hue = 0;
  if (value !== 0) {
    hue = (offset + (one - two) / (range === 0 ? 1 : range)) / 6;
    if (hue < 0) hue += 1;
  }
  color[0] = hue;
  color[1] = value === 0 ? 0 : range / value;
  color[2] = value;
}

/** UnityEngine.Color.HSVToRGB with hdr, in place: the hue does not wrap. */
function fromHsv(color: Rgba) {
  const [hue, saturation, value] = color;
  const sector = Math.floor(hue * 6);
  const part = hue * 6 - sector;
  const low = value * (1 - saturation);
  const falling = value * (1 - saturation * part);
  const rising = value * (1 - saturation * (1 - part));
  let red = 0;
  let green = 0;
  let blue = 0;
  if (saturation === 0) [red, green, blue] = [value, value, value];
  else if (sector === 0 || sector === 6) [red, green, blue] = [value, rising, low];
  else if (sector === 1) [red, green, blue] = [falling, value, low];
  else if (sector === 2) [red, green, blue] = [low, value, rising];
  else if (sector === 3) [red, green, blue] = [low, falling, value];
  else if (sector === 4) [red, green, blue] = [rising, low, value];
  else if (sector === 5 || sector === -1) [red, green, blue] = [value, low, falling];
  color[0] = red;
  color[1] = green;
  color[2] = blue;
}

function gradientColor(target: Rgba, { start, duration, from, to, ease }: ChromaGradient, time: number) {
  const elapsed = time - start;
  if (elapsed < 0) copy(target, from);
  else if (duration <= 0 || elapsed > duration) copy(target, to);
  else mix(target, from, to, ease(elapsed / duration));
}

function namedEasing(name: unknown) {
  return typeof name === 'string' ? easingFromName(name) : undefined;
}

function gradientData(value: unknown, start: number, beatDuration: number): ChromaGradient | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { _duration, _startColor, _endColor, _easing } = value as Record<string, unknown>;
  const color = (candidate: unknown) =>
    Array.isArray(candidate) ? (chromaColor({ _color: candidate }) ?? WHITE) : WHITE;
  return {
    start,
    duration: Math.fround((typeof _duration === 'number' ? _duration : 0) * beatDuration),
    from: color(_startColor),
    to: color(_endColor),
    ease: namedEasing(_easing) ?? linear,
  };
}

/** The basic events of the map with their Chroma data, by type. */
export function chromaEvents(
  { lightEvents }: MapRenderData,
  secondsAt: (jsonTime: number) => number,
  beatDuration: (jsonTime: number) => number,
) {
  const byType = new Map<number, ChromaEvent[]>();
  lightEvents.forEach(({ jsonTime, type, value, floatValue, customData }, order) => {
    const time = secondsAt(jsonTime);
    const event = { jsonTime, songBpmTime: 0, type, value, floatValue, customData };
    const list = byType.get(type) ?? [];
    byType.set(type, list);
    list.push({
      time,
      value,
      brightness: floatValue,
      order,
      color: chromaColor(customData),
      gradient: gradientData(customData?._lightGradient, time, beatDuration(jsonTime)),
      ids: customLightIds(event),
      lanes: customPropIds(event),
      ease: namedEasing(customData?._easing ?? customData?.easing),
      hsv: (customData?._lerpType ?? customData?.lerpType) === 'HSV',
    });
  });
  // Old events hold the color of the later events of their type in their value
  for (const list of byType.values()) {
    const packed = list.filter(({ value }) => value >= RGB_VALUE);
    if (packed.length === 0) continue;
    for (const event of list) {
      const last = packed[countUntil(packed, timeOf, event.time) - 1];
      if (event.color !== undefined || last === undefined) continue;
      const rgb = last.value - RGB_VALUE;
      event.color = [((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, 1];
    }
  }
  return byType;
}

/** Lights that the same events reach. The color array stays the same object. */
export class ChromaLights {
  readonly color: Rgba = [0, 0, 0, 0];
  changedAt = Number.NEGATIVE_INFINITY;
  order = Number.MAX_SAFE_INTEGER;
  /** The color can change in every frame. */
  readonly from = Number.NaN;
  readonly until = Number.NaN;
  private readonly next: (ChromaEvent | undefined)[];

  constructor(
    private readonly owner: ChromaSwitch,
    /** The events, as places in the list of the switch. */
    private readonly selected: readonly number[],
    chain: readonly number[],
    private readonly reach: number,
    private readonly late: boolean,
  ) {
    this.next = selected.map((index) => {
      const at = Math.min(
        owner.broadcastChain[countUntil(owner.broadcastChain, itself, index)] ?? Infinity,
        chain[countUntil(chain, itself, index)] ?? Infinity,
      );
      return owner.events[at];
    });
  }

  private readonly eventTime = (index: number) => this.owner.events[index]?.time ?? Infinity;

  sample(now: number) {
    const { owner, selected, color } = this;
    let at = countUntil(selected, this.eventTime, now) - 1;
    let until = now;
    while (at >= 0 && lightState(owner.events[selected[at] ?? -1]?.value ?? 0) === 'none') {
      until = this.eventTime(selected[at] ?? -1);
      at--;
    }
    const index = selected[at];
    const event = index === undefined ? undefined : owner.events[index];
    if (index === undefined || event === undefined) {
      owner.startColor(color, this.late);
      this.changedAt = Number.NEGATIVE_INFINITY;
      this.order = Number.MAX_SAFE_INTEGER;
    } else {
      const refreshed = owner.refresh(index, event.time, until, this.reach);
      const settled = owner.eventColor(color, event, this.next[at], refreshed, now);
      this.changedAt = now < settled ? now : Math.max(settled, refreshed);
      this.order = this.changedAt === event.time ? event.order : Number.MAX_SAFE_INTEGER;
    }
  }
}

export class ChromaSwitch {
  /** Events for every light of the switch, as places in the list. */
  readonly broadcast: number[] = [];
  /** Events without light ids: a fade goes on to the next of them. */
  readonly broadcastChain: number[] = [];
  /** What the light id itself shows. */
  readonly shared: ChromaLights;
  private readonly named = new Map<number, number[]>();
  private readonly bySlot = new Map<number, number[]>();
  private readonly slotOfKey: Map<number, number>;
  private readonly lights: (ChromaLights | undefined)[] = [];
  private readonly reaches: number[] = [];
  private readonly customColors: CustomColor[] = [];
  private readonly spans: GradientSpan[] = [];
  private readonly custom: Rgba = [0, 0, 0, 0];
  private hasCustom = false;
  private boost: 0 | 2 = 0;
  private readonly start: Rgba = [0, 0, 0, 0];
  private readonly end: Rgba = [0, 0, 0, 0];
  private palette: ChromaPalette = { original: [], normal: [], highlight: [] };

  constructor(
    private readonly data: ChromaSwitchData,
    readonly events: readonly ChromaEvent[],
    /** When the color boost changes, off first. */
    private readonly toggles: readonly number[],
    private readonly clock: StageClock,
  ) {
    this.collectColors();
    this.slotOfKey = new Map(data.chromaIds);
    events.forEach(({ ids, lanes }, index) => {
      if (ids === undefined) this.broadcastChain.push(index);
      for (const id of new Set(ids)) append(this.named, id, index);
      if (lanes === undefined && ids === undefined) {
        this.broadcast.push(index);
        return;
      }
      const slots =
        lanes === undefined
          ? (ids ?? []).map((id) => this.slotOfKey.get(id) ?? id)
          : data.slots.flatMap(({ lane }, slot) => (lane !== undefined && lanes.includes(lane) ? [slot] : []));
      for (const slot of new Set(slots)) append(this.bySlot, slot, index);
    });
    // The game starts a light with the first event, once every light before it has one
    const first = this.broadcast[0] ?? Infinity;
    let reach = Number.NEGATIVE_INFINITY;
    data.slots.forEach((_, slot) => {
      const index = Math.min(first, this.bySlot.get(slot)?.[0] ?? Infinity);
      reach = Math.max(reach, events[index]?.time ?? Infinity);
      this.reaches.push(reach);
    });
    this.shared = new ChromaLights(
      this,
      this.broadcast,
      this.named.get(0) ?? [],
      events[first]?.time ?? Infinity,
      false,
    );
  }

  /** Every event with a color, and where a gradient runs. */
  private collectColors() {
    let empty = true;
    let gradient: ChromaGradient | undefined;
    let span: GradientSpan | undefined;
    const cancel = (time: number) => {
      if (span !== undefined && (time < span.end || frameBefore(this.clock, time) <= span.end)) {
        span.end = time;
        span.cut = true;
      }
      span = undefined;
      gradient = undefined;
    };
    this.events.forEach((event, index) => {
      const { time, color } = event;
      if (event.gradient !== undefined) {
        cancel(time);
        gradient = event.gradient;
        if (gradient.duration > 0 && color === undefined) {
          span = { start: time, end: time + gradient.duration, gradient, cut: false };
          this.spans.push(span);
        }
      }
      if (color !== undefined) cancel(time);
      if (color !== undefined || event.gradient !== undefined) {
        this.customColors.push({ event: index, time, color, gradient: event.gradient });
        empty = false;
        return;
      }
      if (gradient !== undefined && frameBefore(this.clock, time) - gradient.start <= gradient.duration + 1e-6) return;
      gradient = undefined;
      span = undefined;
      if (!empty) this.customColors.push({ event: index, time });
      empty = true;
    });
  }

  setPalette(palette: ChromaPalette) {
    this.palette = palette;
  }

  /** The slot that a Chroma environment gives to a light with a new id. */
  addSlot(key: number) {
    const known = this.slotOfKey.get(key);
    if (known !== undefined) return known;
    const slot = this.reaches.length;
    this.slotOfKey.set(key, slot);
    const events = this.named.get(key)?.filter((index) => this.events[index]?.lanes === undefined) ?? [];
    this.bySlot.set(slot, events);
    const first = Math.min(this.broadcast[0] ?? Infinity, events[0] ?? Infinity);
    const before = this.reaches[this.reaches.length - 1] ?? Number.NEGATIVE_INFINITY;
    this.reaches.push(Math.max(before, this.events[first]?.time ?? Infinity));
    return slot;
  }

  light(slot: number): ChromaLights {
    const known = this.lights[slot];
    if (known !== undefined) return known;
    const chain = this.chainOf(slot);
    const late = this.data.slots[slot]?.late ?? true;
    const own = this.bySlot.get(slot) ?? [];
    const reach = this.reaches[slot] ?? Infinity;
    const same = this.lights.findIndex(
      (light, other) =>
        light !== undefined &&
        this.reaches[other] === reach &&
        (this.data.slots[other]?.late ?? true) === late &&
        own.length === 0 &&
        this.bySlot.get(other) === undefined &&
        this.chainOf(other) === chain,
    );
    const lights =
      this.lights[same] ??
      new ChromaLights(
        this,
        [...this.broadcast, ...own].sort((a, b) => a - b),
        chain ?? [],
        reach,
        late,
      );
    this.lights[slot] = lights;
    return lights;
  }

  /** The events that name a light: a fade of it goes on to the next of them. */
  private chainOf(slot: number) {
    let key: number | undefined;
    for (const [id, other] of this.slotOfKey) if (other === slot && (key === undefined || id < key)) key = id;
    return this.named.get(key ?? 0);
  }

  private boostAt(time: number): 0 | 2 {
    return countUntil(this.toggles, itself, time) % 2 === 1 ? 2 : 0;
  }

  private scaled(target: Rgba, value: number, custom: boolean, multipliers: readonly Rgba[]) {
    const { original } = this.palette;
    const type = colorType(value);
    if (type === 2) {
      copy(target, original[this.boost === 0 ? 4 : 5] ?? WHITE);
      return;
    }
    const color = custom ? this.custom : (original[type + this.boost] ?? WHITE);
    const multiplier = multipliers[type + this.boost] ?? WHITE;
    for (let channel = 0; channel < 4; channel++) target[channel] = (color[channel] ?? 0) * (multiplier[channel] ?? 0);
  }

  /** The color of a light before its first event. */
  startColor(target: Rgba, late: boolean) {
    if (late) {
      target.fill(0);
      return;
    }
    this.boost = 0;
    this.scaled(target, 0, false, this.palette.normal);
    if (!this.data.lightOnStart) target[3] = this.data.offAlpha;
  }

  private setCustom(at: number, time: number) {
    const { color, gradient } = this.customColors[at] ?? {};
    this.hasCustom = color !== undefined || gradient !== undefined;
    if (color !== undefined) copy(this.custom, color);
    else if (gradient !== undefined) gradientColor(this.custom, gradient, time);
  }

  /**
   * The color boost and a running gradient color the lights again after their event. Gives the time of the last of
   * them, or minus infinity, and prepares the colors for `eventColor`.
   */
  refresh(index: number, time: number, until: number, reach: number) {
    let best = Number.NEGATIVE_INFINITY;
    let running: GradientSpan | undefined;
    const toggle = this.toggles[countUntil(this.toggles, itself, until) - 1];
    if (toggle !== undefined && toggle > time && toggle >= reach) best = toggle;
    let at = countUntil(this.spans, startOf, until) - 1;
    if (this.spans[at]?.start === until) at--;
    const span = this.spans[at];
    if (span !== undefined) {
      const end = Math.min(until, span.end);
      if (end > time && end >= reach && end > best) {
        best = end;
        running = span;
      }
    }
    if (best > time) {
      if (running?.cut === true && best === running.end) {
        this.hasCustom = true;
        gradientColor(this.custom, running.gradient, frameBefore(this.clock, best));
      } else {
        this.setCustom(countUntil(this.customColors, timeOf, best) - 1, best);
      }
      this.boost = this.boostAt(best);
    } else {
      this.setCustom(countUntil(this.customColors, ({ event }) => event, index) - 1, time);
      this.boost = this.boostAt(time);
    }
    return best;
  }

  private blend(target: Rgba, amount: number, hsv: boolean) {
    if (!hsv) {
      mix(target, this.start, this.end, amount);
      return;
    }
    toHsv(this.start);
    toHsv(this.end);
    mix(target, this.start, this.end, amount);
    fromHsv(target);
  }

  /** Gives the time at which the color stops to change by itself. */
  eventColor(target: Rgba, event: ChromaEvent, next: ChromaEvent | undefined, refreshed: number, now: number) {
    const { time, value, brightness, hsv } = event;
    const state = lightState(value);
    const { start, end, palette, hasCustom } = this;
    const { offAlpha } = this.data;
    if (state === 'flash' || state === 'fade') {
      const flash = state === 'flash';
      this.scaled(start, value, hasCustom, palette.highlight);
      start[3] *= brightness;
      this.scaled(end, value, hasCustom, palette.normal);
      end[3] = (flash ? end[3] : offAlpha) * brightness;
      const from = deliveryTime(this.clock, time);
      const duration = flash ? 0.6 : 1.5;
      const ease = event.ease ?? (flash ? outCubic : outExpo);
      this.blend(target, ease(clamp01((now - from) / duration)), hsv);
      return from + duration;
    }
    // Off takes the left color
    this.scaled(start, state === 'off' ? 0 : value, hasCustom, palette.normal);
    start[3] = (state === 'off' ? offAlpha : start[3]) * brightness;
    if (next === undefined || !fadesIn(next.value)) {
      copy(target, start);
      return Math.max(time, refreshed);
    }
    if (next.color !== undefined && colorType(next.value) !== 2) copy(this.custom, next.color);
    this.scaled(end, next.value, next.color !== undefined, palette.normal);
    end[3] *= next.brightness;
    if (state === 'off') {
      copy(start, end);
      start[3] = 0;
    }
    const duration = next.time - time;
    this.blend(target, (event.ease ?? linear)(duration > 0 ? clamp01((now - time) / duration) : 1), hsv);
    return next.time;
  }
}

function append(lists: Map<number, number[]>, key: number, index: number) {
  const list = lists.get(key);
  if (list === undefined) lists.set(key, [index]);
  else if (list[list.length - 1] !== index) list.push(index);
}
