import type { NjsEvent } from '../beatmap/types';
import { easingFromId, type EasingFunction } from '../easing';

export interface SpawnState {
  noteJumpSpeed: number;
  halfJumpDuration: number;
  halfJumpDurationInBeats: number;
  jumpDuration: number;
  jumpDistance: number;
  halfJumpDistance: number;
}

export interface SpawnProvider {
  baseHalfJumpDurationInBeats: number;
  /** The half jump duration at the slowest note jump speed of the map. */
  maxHalfJumpDurationInBeats: number;
  /** Writes to `target` when there is one. */
  stateAt(songBpmTime: number, target?: SpawnState): SpawnState;
}

interface Segment {
  start: number;
  end: number;
  relativeNjs: number;
  nextRelativeNjs: number;
  easing: EasingFunction;
}

export const createSpawnState = (): SpawnState => ({
  noteJumpSpeed: 0,
  halfJumpDuration: 0,
  halfJumpDurationInBeats: 0,
  jumpDuration: 0,
  jumpDistance: 0,
  halfJumpDistance: 0,
});

export function createSpawnProvider(
  njsEvents: NjsEvent[],
  baseNoteJumpSpeed: number,
  noteStartBeatOffset: number,
  songBpm: number,
  recordedJumpDistance?: number,
  minimumHalfJumpDurationInBeats = 0.25,
): SpawnProvider {
  const oneBeatDuration = 60 / songBpm;
  const baseHalfJumpDurationInBeats =
    recordedJumpDistance !== undefined &&
    Number.isFinite(recordedJumpDistance) &&
    recordedJumpDistance > 0 &&
    baseNoteJumpSpeed > 0
      ? recordedJumpDistance / baseNoteJumpSpeed / 2 / oneBeatDuration
      : calculateHalfJumpDuration(baseNoteJumpSpeed, noteStartBeatOffset, songBpm, minimumHalfJumpDurationInBeats);

  const events: NjsEvent[] = [
    { jsonTime: 0, songBpmTime: 0, usePrevious: 0, easing: 0, relativeNjs: 0 },
    ...[...njsEvents].sort((a, b) => a.songBpmTime - b.songBpmTime),
  ];

  const resolved: number[] = [];
  for (const event of events) {
    const previous = resolved[resolved.length - 1] ?? 0;
    resolved.push(event.usePrevious === 1 ? previous : event.relativeNjs);
  }

  const segments: Segment[] = events.map((event, i) => {
    const next = events[i + 1];
    const relativeNjs = resolved[i] ?? 0;
    return {
      start: event.songBpmTime,
      end: next?.songBpmTime ?? Infinity,
      relativeNjs,
      nextRelativeNjs: next === undefined ? relativeNjs : (resolved[i + 1] ?? 0),
      // The game keeps the speed of the map up to the first event
      easing: easingFromId(i === 0 ? -1 : (next?.easing ?? 0)),
    };
  });

  function stateFor(relativeNjs: number, state = createSpawnState()): SpawnState {
    const noteJumpSpeed = Math.max(baseNoteJumpSpeed + relativeNjs, 0.01);
    const factor = Math.min(noteJumpSpeed / baseNoteJumpSpeed, 1);
    const halfJumpDuration = (oneBeatDuration * baseHalfJumpDurationInBeats) / factor;
    const jumpDuration = halfJumpDuration * 2;
    const jumpDistance = noteJumpSpeed * jumpDuration;
    state.noteJumpSpeed = noteJumpSpeed;
    state.halfJumpDuration = halfJumpDuration;
    state.halfJumpDurationInBeats = baseHalfJumpDurationInBeats / factor;
    state.jumpDuration = jumpDuration;
    state.jumpDistance = jumpDistance;
    state.halfJumpDistance = jumpDistance / 2;
    return state;
  }

  function stateAt(songBpmTime: number, target?: SpawnState): SpawnState {
    let active: Segment | undefined;
    for (const segment of segments) {
      if (segment.start > songBpmTime) break;
      active = segment;
    }
    if (active === undefined) return stateFor(0, target);
    const span = active.end - active.start;
    const normalized = Number.isFinite(span) && span > 0 ? (songBpmTime - active.start) / span : 0;
    const eased = active.easing(normalized);
    const relativeNjs = active.relativeNjs + (active.nextRelativeNjs - active.relativeNjs) * eased;
    return stateFor(relativeNjs, target);
  }

  const { halfJumpDurationInBeats } = stateFor(Math.min(...resolved));
  return { baseHalfJumpDurationInBeats, maxHalfJumpDurationInBeats: halfJumpDurationInBeats, stateAt };
}

function calculateHalfJumpDuration(
  noteJumpSpeed: number,
  startBeatOffset: number,
  bpm: number,
  minimumHalfJumpDurationInBeats: number,
) {
  let halfJumpDuration = 4;
  const secondsPerBeat = 60 / bpm;
  // An exact 18 m half jump is allowed. A smaller threshold halves it again
  // and can collapse difficulties with negative offsets to the minimum jump.
  while (noteJumpSpeed * secondsPerBeat * halfJumpDuration > 18) halfJumpDuration /= 2;
  return Math.max(halfJumpDuration + startBeatOffset, minimumHalfJumpDurationInBeats);
}
