// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/objects/arcs/mod.rs, changed for three.js
import type { ArcHeadObject, ArcInstance } from '../../core/placement/map-render-data';

const FADE_OUT_DURATION = 0.3;
const STAY_OFF_DURATION = 1;
const LONG_HEAD_INTENSITY = 0.5;
const SHORT_HEAD_INTENSITY = 1;
const TAIL_INTENSITY = 1.5;
const GOOD_CUT = 1;

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

/** SliderIntensityEffect: brighter to the tail; a missed head switches the arc off for a moment. Times in seconds. */
export function arcIntensity(
  arc: ArcInstance,
  head: ArcHeadObject | null,
  time: number,
  secondsPerBeat: number,
  hjdBeats = arc.hjdBeats,
) {
  const headTime = arc.headBeat * secondsPerBeat;
  const duration = Math.max((arc.tailBeat - arc.headBeat) * secondsPerBeat, 1e-4);
  const start = duration < hjdBeats * secondsPerBeat ? SHORT_HEAD_INTENSITY : LONG_HEAD_INTENSITY;
  const core = start + (TAIL_INTENSITY - start) * clamp01((time - headTime) / duration);
  const ramp = Math.max(duration - FADE_OUT_DURATION - STAY_OFF_DURATION, 0.1);
  if (!arc.hasHeadNote) return core * clamp01((time - headTime) / ramp);
  if (head?.replayEndTime === undefined || head.replayEventType === GOOD_CUT || time < head.replayEndTime) return core;
  const elapsed = time - head.replayEndTime;
  if (elapsed < FADE_OUT_DURATION)
    return core * (1 - (elapsed / FADE_OUT_DURATION) * (2 - elapsed / FADE_OUT_DURATION));
  return core * clamp01((elapsed - FADE_OUT_DURATION - STAY_OFF_DURATION) / ramp);
}

/** Whether the saber pulls the arc: from the cut of its head to its tail, after a miss once the arc is back. */
export function arcAttracted(arc: ArcInstance, head: ArcHeadObject | null, time: number, secondsPerBeat: number) {
  if (time >= arc.tailBeat * secondsPerBeat) return false;
  if (!arc.hasHeadNote) return time >= arc.headBeat * secondsPerBeat;
  if (head?.replayEndTime === undefined) return false;
  const delay = head.replayEventType === GOOD_CUT ? 0 : FADE_OUT_DURATION + STAY_OFF_DURATION;
  return time >= head.replayEndTime + delay;
}
