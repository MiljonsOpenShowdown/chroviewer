// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/objects/arcs/mod.rs, changed for three.js
import { NOTE_Y_OFFSET } from '../../core/placement/grid';
import type { ArcInstance, NoteInstance } from '../../core/placement/map-render-data';

const FADE_OUT_DURATION = 0.3;
const STAY_OFF_DURATION = 1;
const LONG_HEAD_INTENSITY = 0.5;
const SHORT_HEAD_INTENSITY = 1;
const TAIL_INTENSITY = 1.5;
const GOOD_CUT = 1;

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

/** The note each arc starts at, null for an arc without one. */
export function findArcHeads(arcs: readonly ArcInstance[], notes: readonly NoteInstance[]) {
  const key = (beat: number, colorIndex: number) => `${beat.toFixed(3)}:${String(colorIndex)}`;
  const starts = new Map<string, NoteInstance[]>();
  for (const arc of arcs) starts.set(key(arc.headBeat, arc.colorIndex), []);
  for (const note of notes) starts.get(key(note.beat, note.colorIndex))?.push(note);
  return arcs.map((arc) => {
    const start = arc.points[0];
    if (start === undefined) return null;
    const candidates = starts.get(key(arc.headBeat, arc.colorIndex)) ?? [];
    return candidates.find((note) => Math.hypot(note.x - start.x, note.y - NOTE_Y_OFFSET - start.y) < 0.3) ?? null;
  });
}

/** SliderIntensityEffect: brighter to the tail; a missed head switches the arc off for a moment. Times in seconds. */
export function arcIntensity(
  arc: ArcInstance,
  head: NoteInstance | null,
  time: number,
  secondsPerBeat: number,
  hjdBeats = arc.hjdBeats,
) {
  const headTime = arc.headBeat * secondsPerBeat;
  const duration = Math.max((arc.tailBeat - arc.headBeat) * secondsPerBeat, 1e-4);
  const start = duration < hjdBeats * secondsPerBeat ? SHORT_HEAD_INTENSITY : LONG_HEAD_INTENSITY;
  const core = start + (TAIL_INTENSITY - start) * clamp01((time - headTime) / duration);
  const ramp = Math.max(duration - FADE_OUT_DURATION - STAY_OFF_DURATION, 0.1);
  if (head === null) return core * clamp01((time - headTime) / ramp);
  if (head.replayEndTime === undefined || head.replayEventType === GOOD_CUT || time < head.replayEndTime) return core;
  const elapsed = time - head.replayEndTime;
  if (elapsed < FADE_OUT_DURATION)
    return core * (1 - (elapsed / FADE_OUT_DURATION) * (2 - elapsed / FADE_OUT_DURATION));
  return core * clamp01((elapsed - FADE_OUT_DURATION - STAY_OFF_DURATION) / ramp);
}

/** Whether the saber pulls the arc: from the cut of its head to its tail, after a miss once the arc is back. */
export function arcAttracted(arc: ArcInstance, head: NoteInstance | null, time: number, secondsPerBeat: number) {
  if (time >= arc.tailBeat * secondsPerBeat) return false;
  if (head === null) return time >= arc.headBeat * secondsPerBeat;
  if (head.replayEndTime === undefined) return false;
  const delay = head.replayEventType === GOOD_CUT ? 0 : FADE_OUT_DURATION + STAY_OFF_DURATION;
  return time >= head.replayEndTime + delay;
}
