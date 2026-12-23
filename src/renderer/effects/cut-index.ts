import type { Replay, ReplayNoteEvent } from '../../core/replay/types';
import { isChainLink } from './note-debris-motion';

const GOOD_CUT = 1;
const BOMB_CUT = 4;
const SHOCKWAVE_MIN_INTERVAL = 0.06;

/** Particles one cut emits into one particle system. Times are real seconds, see clockScale. */
export interface CutBurst {
  note: ReplayNoteEvent;
  time: number;
  seed: number;
  count: number;
  minimumLifetime: number;
  maximumLifetime: number;
}

export interface CutIndex {
  explosion: CutBurst[];
  direction: CutBurst[];
  bomb: CutBurst[];
  shockwaves: CutBurst[];
}

export const createCutIndex = (): CutIndex => ({ explosion: [], direction: [], bomb: [], shockwaves: [] });

/** The game animates its particles in real time, so a faster song speed plays them slower in song time. */
export const clockScale = (replay: Replay) => 1 / (replay.metadata.songSpeed || 1);

function noteSeed(note: ReplayNoteEvent) {
  const { time, lineIndex, lineLayer, colorType } = note.noteId;
  return (Math.round(time * 1000) * 31 + lineIndex * 7 + lineLayer * 3 + colorType) >>> 0;
}

/** The game never emits past a system's particle limit: expected live particles of earlier bursts take the room. */
function pushBurst(bursts: CutBurst[], burst: CutBurst, particleLimit: number) {
  let alive = 0;
  for (let index = bursts.length - 1; index >= 0; index--) {
    const earlier = bursts[index];
    // no burst lives longer than 2.4 s
    if (earlier === undefined || burst.time - earlier.time > 2.4) break;
    const remaining = earlier.time + earlier.maximumLifetime - burst.time;
    const spread = Math.max(earlier.maximumLifetime - earlier.minimumLifetime, 1e-6);
    alive += earlier.count * Math.min(Math.max(remaining / spread, 0), 1);
  }
  burst.count = Math.min(burst.count, Math.max(0, Math.floor(particleLimit - alive)));
  if (burst.count > 0) bursts.push(burst);
}

export function buildCutIndex(replay: Replay): CutIndex {
  const index = createCutIndex();
  const scale = clockScale(replay);
  const colorTimes: number[][] = [[], []];
  const cuts: ReplayNoteEvent[] = [];
  for (const note of replay.notes) {
    if (note.eventType !== BOMB_CUT) colorTimes[note.noteId.colorType]?.push(note.noteId.time);
    if (note.eventType === GOOD_CUT || note.eventType === BOMB_CUT) cuts.push(note);
  }
  for (const times of colorTimes) times.sort((a, b) => a - b);
  cuts.sort((a, b) => a.time - b.time);

  const cursors = [0, 0];
  for (const note of cuts) {
    const time = note.time * scale;
    const seed = noteSeed(note);
    const burst = (count: number, minimumLifetime: number, maximumLifetime: number): CutBurst => ({
      note,
      time,
      seed,
      count,
      minimumLifetime,
      maximumLifetime,
    });
    const lastShockwave = index.shockwaves.at(-1);
    if (lastShockwave === undefined || time - lastShockwave.time > SHOCKWAVE_MIN_INTERVAL) {
      index.shockwaves.push(burst(1, 0.9, 0.9));
    }
    if (note.eventType === BOMB_CUT) {
      pushBurst(index.bomb, burst(70, 0.5, 0.7), 200);
      continue;
    }
    const color = note.noteId.colorType;
    const times = colorTimes[color] ?? [];
    let cursor = cursors[color] ?? 0;
    // cuts are in cut order, which can differ a little from note order
    while (cursor > 0 && (times[cursor - 1] ?? 0) > note.noteId.time + 1e-4) cursor--;
    while (cursor < times.length && (times[cursor] ?? 0) <= note.noteId.time + 1e-4) cursor++;
    cursors[color] = cursor;
    const untilNext = (times[cursor] ?? Number.POSITIVE_INFINITY) - note.noteId.time;
    const lifetime = Math.min(Math.max(untilNext + 0.1, 0.5), 2);
    const link = isChainLink(note);
    pushBurst(index.direction, burst(link ? 50 : 150, 0.8 * lifetime, 1.2 * lifetime), 500);
    pushBurst(index.explosion, burst(link ? 20 : 50, 0.3, 0.6), 500);
  }
  return index;
}

/** How many bursts start at or before `time`. */
export function burstsBefore(bursts: readonly CutBurst[], time: number) {
  let low = 0;
  let high = bursts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((bursts[middle]?.time ?? Number.POSITIVE_INFINITY) <= time) low = middle + 1;
    else high = middle;
  }
  return low;
}
