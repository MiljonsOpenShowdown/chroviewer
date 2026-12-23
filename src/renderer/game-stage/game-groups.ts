// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/v3/{mod,transform}.rs,
// changed for WebGL2/three.js: the turns and shifts of the light groups
import type {
  EventBox,
  EventBoxGroup,
  FloatFxEvent,
  LightRotationEvent,
  LightTranslationEvent,
} from '../../core/beatmap/types';
import {
  beatDistributionStep,
  convertIndexFilter,
  valueDistributionOffset,
  type ConvertedIndexFilter,
  type FilterEntry,
} from '../../core/lighting/gls-distribution';
import type { MapRenderData } from '../../core/placement/map-render-data';
import { gameEasing, knownEasing } from './game-easing';

interface GroupEvent {
  seconds: number;
  value: number;
  /** What the event before glides to. */
  target: number;
  easing: number;
}

interface ElementEvent<Event> {
  /** In beats of the map. */
  beat: number;
  distribution: number;
  flip: number;
  event: Event;
}

/** What a box does with one element, until the next group takes the element over. */
interface Claim<Box> {
  groupBeat: number;
  box: Box;
  filter: ConvertedIndexFilter;
  entry: FilterEntry;
  step: number;
  until: number;
}

const lerp = (start: number, end: number, amount: number) => start + (end - start) * amount;
const repeat = (value: number) => Math.min(Math.max(Math.fround(value - Math.floor(value / 360) * 360), 0), 360);

function targetAngle(start: number, end: number, loops: number, direction: number) {
  const turn = repeat(Math.fround(end - start));
  // Half a turn goes forward
  const delta = turn > 180 ? turn - 360 : turn;
  if (direction === 1) return start + (delta >= 0 ? delta : delta + 360) + loops * 360;
  if (direction === 2) return start + (delta <= 0 ? delta : delta - 360) - loops * 360;
  return start + delta + (delta >= 0 ? 1 : -1) * loops * 360;
}

/** The value of one element of a group over time. Several objects can follow it. */
export class GroupTimeline {
  private value = 0;
  private heldFrom = Number.NaN;
  private heldUntil = Number.NaN;

  constructor(private readonly events: readonly GroupEvent[]) {}

  instants() {
    return this.events.map(({ seconds }) => seconds);
  }

  /** Whether an event starts now or a glide is running. */
  writesAt(seconds: number) {
    const index = this.next(seconds);
    const event = this.events[index - 1];
    const next = this.events[index];
    return event !== undefined && (event.seconds === seconds || (next !== undefined && next.easing !== -1));
  }

  glidesAfter(seconds: number) {
    const index = this.next(seconds);
    const next = this.events[index];
    return index > 0 && next !== undefined && next.easing !== -1;
  }

  /** The index of the first event after this moment. */
  private next(seconds: number) {
    let low = 0;
    let high = this.events.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((this.events[middle]?.seconds ?? Infinity) <= seconds) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  at(seconds: number) {
    if (this.heldFrom <= seconds && seconds < this.heldUntil) return this.value;
    const index = this.next(seconds);
    const event = this.events[index - 1];
    const next = this.events[index];
    this.value = event?.value ?? 0;
    if (event === undefined || next === undefined || next.easing === -1) {
      this.heldFrom = event?.seconds ?? -Infinity;
      this.heldUntil = next?.seconds ?? Infinity;
      return this.value;
    }
    this.heldFrom = Number.NaN;
    const progress = Math.fround((seconds - event.seconds) / (next.seconds - event.seconds));
    this.value = Math.fround(lerp(event.value, next.target, gameEasing(next.easing)(progress)));
    return this.value;
  }
}

/** The boxes of the effect values have no axis and no flip. */
type GroupBox<Event> = EventBox<Event> & { axis?: number; flip?: number };

function expandElements<Event extends { relativeJsonTime: number }>(
  allGroups: readonly EventBoxGroup<GroupBox<Event>>[],
  groupId: number,
  count: number,
  /** Whether an event at the moment that the next group takes over still counts. */
  withLast = true,
) {
  const claims = new Map<string, Claim<GroupBox<Event>>[]>();
  const groups = allGroups.filter(({ id }) => id === groupId).sort((a, b) => a.jsonTime - b.jsonTime);
  for (const group of groups) {
    const groupBeat = Math.fround(group.jsonTime);
    const taken = new Set<string>();
    for (const box of group.boxes) {
      const filter = convertIndexFilter(box.indexFilter, count);
      if (filter === null) continue;
      const lastBeat = box.events[box.events.length - 1]?.relativeJsonTime ?? 0;
      const step = Math.fround(beatDistributionStep(filter, box.beatDistributionType, box.beatDistribution, lastBeat));
      for (const entry of filter.entries) {
        const key = elementKey(box.axis ?? 0, entry.element);
        if (taken.has(key)) continue;
        taken.add(key);
        const list = claims.get(key) ?? [];
        claims.set(key, list);
        const previous = list[list.length - 1];
        if (previous !== undefined) previous.until = Math.fround(groupBeat + step * entry.durationOrder);
        list.push({ groupBeat, box, filter, entry, step, until: Infinity });
      }
    }
  }
  return new Map(
    [...claims].map(([key, list]) => [
      key,
      list
        .flatMap(({ groupBeat, box, filter, entry, step, until }) => {
          const { distributionType, distribution } = box;
          // Without an easing that the game knows a distribution spreads evenly
          const easing = Math.max(knownEasing(box.easing), 0);
          const offset = Math.fround(
            valueDistributionOffset(filter, entry.distributionOrder, distributionType, distribution, easing),
          );
          return box.events.flatMap((event, index): ElementEvent<Event>[] => {
            const beat = Math.fround(groupBeat + event.relativeJsonTime + Math.fround(entry.durationOrder * step));
            if (withLast ? beat > until : beat >= until) return [];
            return [
              {
                beat,
                distribution: index === 0 && box.affectFirst !== 1 ? 0 : offset,
                flip: box.flip === 1 ? -1 : 1,
                event,
              },
            ];
          });
        })
        .sort((a, b) => a.beat - b.beat),
    ]),
  );
}

const elementKey = (axis: number, element: number) => `${String(axis)}:${String(element)}`;

/** The timelines of the light groups of a map. */
export class GameGroups {
  private readonly rotations = new Map<number, Map<string, ElementEvent<LightRotationEvent>[]>>();
  private readonly translations = new Map<number, Map<string, ElementEvent<LightTranslationEvent>[]>>();
  private readonly values = new Map<number, Map<string, ElementEvent<FloatFxEvent>[]>>();
  private readonly timelines = new Map<string, GroupTimeline>();

  constructor(
    private readonly data: MapRenderData,
    /** From a beat of the map to seconds. */
    private readonly seconds: (jsonTime: number) => number,
  ) {}

  rotation(groupId: number, count: number, axis: number, element: number) {
    return this.timeline(`r:${[groupId, axis, element].join(':')}`, () => {
      let elements = this.rotations.get(groupId);
      if (elements === undefined) {
        elements = expandElements(this.data.lightRotationEventBoxGroups, groupId, count);
        this.rotations.set(groupId, elements);
      }
      return this.rotationEvents(elements.get(elementKey(axis, element)) ?? []);
    });
  }

  translation(
    groupId: number,
    count: number,
    axis: number,
    element: number,
    mirror: boolean,
    limits: readonly [number, number],
    distributionLimits: readonly [number, number],
  ) {
    return this.timeline(`t:${[groupId, axis, element, mirror].join(':')}`, () => {
      let elements = this.translations.get(groupId);
      if (elements === undefined) {
        elements = expandElements(this.data.lightTranslationEventBoxGroups, groupId, count);
        this.translations.set(groupId, elements);
      }
      let previous: number | undefined;
      return (elements.get(elementKey(axis, element)) ?? []).map(({ beat, distribution, flip, event }) => {
        const side = flip * (mirror ? -1 : 1);
        const value =
          event.usePrevious === 1 && previous !== undefined
            ? previous
            : Math.fround(
                lerp(limits[0], limits[1], (event.translation * side + 1) * 0.5) +
                  lerp(distributionLimits[0], distributionLimits[1], (distribution * side + 1) * 0.5),
              );
        previous = value;
        return { seconds: this.seconds(beat), value, target: value, easing: knownEasing(event.easing) };
      });
    });
  }

  value(groupId: number, count: number, element: number) {
    return this.timeline(`v:${[groupId, element].join(':')}`, () => {
      let elements = this.values.get(groupId);
      if (elements === undefined) {
        elements = expandElements(this.data.fxEventBoxGroups, groupId, count, false);
        this.values.set(groupId, elements);
      }
      let previous: number | undefined;
      return (elements.get(elementKey(0, element)) ?? []).map(({ beat, distribution, event }) => {
        const value =
          event.usePrevious === 1 && previous !== undefined ? previous : Math.fround(event.value + distribution);
        previous = value;
        return { seconds: this.seconds(beat), value, target: value, easing: knownEasing(event.easing) };
      });
    });
  }

  private timeline(key: string, events: () => GroupEvent[]) {
    let timeline = this.timelines.get(key);
    if (timeline === undefined) {
      timeline = new GroupTimeline(events());
      this.timelines.set(key, timeline);
    }
    return timeline;
  }

  private rotationEvents(events: ElementEvent<LightRotationEvent>[]) {
    let previous: number | undefined;
    return events.map(({ beat, distribution, flip, event }): GroupEvent => {
      const size = Math.abs(distribution);
      const offset = (size % 360) * (distribution >= 0 ? 1 : -1);
      const value =
        event.usePrevious === 1 && previous !== undefined
          ? previous
          : repeat(Math.fround((offset + event.rotation) * flip));
      const loops = event.loop + Math.floor(size / 360);
      const target = previous === undefined ? value : targetAngle(previous, value, loops, event.direction);
      previous = value;
      return { seconds: this.seconds(beat), value, target, easing: knownEasing(event.easing) };
    });
  }
}
