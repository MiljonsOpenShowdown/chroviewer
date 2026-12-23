// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/spawn_rotation.rs, changed for
// WebGL2/three.js: 90 and 360 degree maps. All angles are the game's degrees, positive turns right.
import { secondsToSongBpmTime, songBpmTimeToSeconds } from '../../core/beatmap/bpm';
import type { MapRenderData } from '../../core/placement/map-render-data';
import { evaluateAnimationCurve, type AnimationCurveData } from '../environment/animation-curve';
import { countFrames, type StageClock } from './stage-clock';

const FIXED_DELTA = Math.fround(0.02);
const CHECKPOINT_STEPS = 256;
/** Seconds that an object flies before its jump. */
export const MOVE_DURATION = 0.5;
/** The frames of a map without a replay. */
const PREVIEW_FRAME_RATE = 90;
const PREVIEW_LEAD = 2;
/** The camera follows the mean of the lanes around this time after now, in game seconds. */
const CAMERA_AHEAD = 0.5;
/** How far before and after that time a lane still counts, in game seconds. */
const CAMERA_REACH = 1;
/** How many directions can have a lit chevron at a time. */
export const CHEVRON_COPIES = 12;

export interface LaneObject {
  seconds: number;
  /** Seconds, 0 for all but walls. */
  duration: number;
  rotation: number;
}

/** The line of a note on the floor. It turns the HUD while the note comes. */
export interface LaneLine {
  seconds: number;
  spawnSeconds: number;
  rotation: number;
}

interface LaneOptions {
  /** Seconds before an object when the lane starts to turn to it. */
  ahead: number;
  smooth: number;
  /** The smoothing of each HUD node. */
  hudSmooth: readonly number[];
  /** Song seconds per game second. */
  speed: number;
}

interface LaneState {
  step: number;
  delivered: number;
  angle: number;
  previousAngle: number;
  hudAngles: Float32Array;
  previousHudAngles: Float32Array;
}

/** The lane of the game's own 90 and 360 degree stage, and its HUD. */
const GAME_LANE = { ahead: 0.05, smooth: 2, hudSmooth: [4] };

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);
const lerp = (from: number, to: number, amount: number) => Math.fround(from + (to - from) * amount);

function deltaAngle(from: number, to: number) {
  const delta = Math.fround(to - from);
  const turn = Math.fround(delta - Math.floor(delta / 360) * 360);
  return turn > 180 ? turn - 360 : turn;
}

function copyState(state: LaneState): LaneState {
  return { ...state, hudAngles: state.hudAngles.slice(), previousHudAngles: state.previousHudAngles.slice() };
}

/** The eased angle of the lane and of the HUD. It steps with the physics of the game, so a seek starts at a checkpoint. */
export class LaneMotion {
  private readonly targets: { seconds: number; rotation: number }[];
  private readonly lines: LaneLine[];
  private readonly maxLead: number;
  private readonly amount: number;
  private readonly hudAmounts: number[];
  private readonly span: number;
  private readonly checkpoints: LaneState[];
  private live: LaneState;
  private factor = 1;

  constructor(
    objects: readonly LaneObject[],
    lines: readonly LaneLine[],
    { ahead, smooth, hudSmooth, speed }: LaneOptions,
  ) {
    this.targets = objects
      .map(({ seconds, rotation }) => ({ seconds: Math.fround(seconds - ahead), rotation }))
      .sort((left, right) => left.seconds - right.seconds);
    this.lines = [...lines].sort((left, right) => left.seconds - right.seconds);
    this.maxLead = lines.reduce((lead, { seconds, spawnSeconds }) => Math.max(lead, seconds - spawnSeconds), 0);
    this.amount = clamp01(Math.fround(FIXED_DELTA * smooth));
    this.hudAmounts = hudSmooth.map((value) => Math.fround(FIXED_DELTA * value));
    this.span = FIXED_DELTA * Math.max(Math.fround(speed), 1e-3);
    this.live = {
      step: 0,
      delivered: 0,
      angle: 0,
      previousAngle: 0,
      hudAngles: new Float32Array(hudSmooth.length),
      previousHudAngles: new Float32Array(hudSmooth.length),
    };
    this.checkpoints = [copyState(this.live)];
  }

  advance(seconds: number) {
    const target = Math.max(Math.floor((seconds + 1e-6) / this.span), 0);
    if (target < this.live.step || target - this.live.step > CHECKPOINT_STEPS) {
      const checkpoint = this.checkpoints[Math.min(Math.floor(target / CHECKPOINT_STEPS), this.checkpoints.length - 1)];
      if (checkpoint !== undefined && (this.live.step > target || this.live.step < checkpoint.step)) {
        this.live = copyState(checkpoint);
      }
    }
    while (this.live.step < target) {
      this.fixedStep(this.live);
      const { step } = this.live;
      if (step % CHECKPOINT_STEPS === 0 && step / CHECKPOINT_STEPS === this.checkpoints.length) {
        this.checkpoints.push(copyState(this.live));
      }
    }
    // The game draws past the last step instead of between the last two
    this.factor = 1 + Math.max(seconds - this.live.step * this.span, 0) / this.span;
  }

  /** The angle of the lane after advance. */
  get angle() {
    return lerp(this.live.previousAngle, this.live.angle, this.factor);
  }

  /** The angle of a HUD node in the world after advance. */
  hudAngle(node: number) {
    return lerp(this.live.previousHudAngles[node] ?? 0, this.live.hudAngles[node] ?? 0, this.factor);
  }

  private fixedStep(state: LaneState) {
    state.step++;
    const seconds = Math.fround(state.step * this.span);
    while ((this.targets[state.delivered]?.seconds ?? Infinity) <= seconds) state.delivered++;
    const target = this.targets[state.delivered - 1]?.rotation ?? 0;
    state.previousAngle = state.angle;
    state.angle = lerp(state.angle, target, this.amount);
    const aim = this.hudAim(seconds, target);
    for (const [node, amount] of this.hudAmounts.entries()) {
      const angle = state.hudAngles[node] ?? 0;
      state.previousHudAngles[node] = angle;
      state.hudAngles[node] = lerp(angle, Math.fround(angle + deltaAngle(angle, aim)), amount);
    }
  }

  /** The middle of all lines that are on the floor and of the angle of the lane. */
  private hudAim(seconds: number, target: number) {
    let start = 0;
    let end = this.lines.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if ((this.lines[middle]?.seconds ?? Infinity) <= seconds) start = middle + 1;
      else end = middle;
    }
    let first: LaneLine | undefined;
    for (let index = start; index < this.lines.length; index++) {
      const line = this.lines[index];
      if (line === undefined || line.seconds > seconds + this.maxLead) break;
      if (line.spawnSeconds <= seconds && line.spawnSeconds < (first?.spawnSeconds ?? Infinity)) first = line;
      end = index + 1;
    }
    if (first === undefined) return target;
    let low = 0;
    let high = 0;
    for (let index = start; index < end; index++) {
      const line = this.lines[index];
      if (line === undefined || line.spawnSeconds > seconds) continue;
      const delta = deltaAngle(first.rotation, line.rotation);
      low = Math.min(low, delta);
      high = Math.max(high, delta);
    }
    const middle = Math.fround(first.rotation + (low + high) * 0.5);
    const half = Math.fround(high - low) * 0.5;
    const toTarget = deltaAngle(middle, target);
    return Math.fround(middle + (Math.min(-half, toTarget) + Math.max(half, toTarget)) * 0.5);
  }
}

function laneObjectsOf({ laneObjects, songBpm }: MapRenderData) {
  return laneObjects.map(({ beat, durationBeats, rotation, isNote }) => ({
    seconds: songBpmTimeToSeconds(beat, songBpm),
    duration: songBpmTimeToSeconds(durationBeats, songBpm),
    rotation,
    isNote,
  }));
}

/** The lane and the HUD of a 90 or 360 degree map, null for any other map. */
export function mapLaneMotion(data: MapRenderData, speed: number, lane: Omit<LaneOptions, 'speed'> = GAME_LANE) {
  if (!data.rotationMode) return null;
  const lines = [...data.notes, ...data.bombs, ...data.chainLinks].map(({ beat, enterBeat, worldRotation }) => ({
    seconds: songBpmTimeToSeconds(beat, data.songBpm),
    spawnSeconds: songBpmTimeToSeconds(enterBeat, data.songBpm),
    rotation: worldRotation?.[1] ?? 0,
  }));
  return new LaneMotion(laneObjectsOf(data), lines, { ...lane, speed });
}

/** The angle of the camera: a weighted mean of the lanes of the notes around now, so that it turns before they come. */
export class CameraMotion {
  /** Ascending, one for each time. */
  private readonly lanes: { seconds: number; rotation: number }[] = [];
  private readonly ahead: number;
  private readonly reach: number;

  constructor(notes: readonly Pick<LaneObject, 'seconds' | 'rotation'>[], speed: number) {
    this.ahead = CAMERA_AHEAD * speed;
    this.reach = CAMERA_REACH * speed;
    let low = 0;
    let high = 0;
    for (const { seconds, rotation } of [...notes].sort((left, right) => left.seconds - right.seconds)) {
      const last = this.lanes[this.lanes.length - 1];
      if (last?.seconds === seconds) {
        // Notes that come together give the middle of their lanes
        low = Math.min(low, rotation);
        high = Math.max(high, rotation);
        last.rotation = (low + high) / 2;
      } else {
        low = high = rotation;
        this.lanes.push({ seconds, rotation });
      }
    }
  }

  angleAt(seconds: number) {
    const { lanes, reach } = this;
    const center = seconds + this.ahead;
    let start = 0;
    let end = lanes.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if ((lanes[middle]?.seconds ?? Infinity) <= center - reach) start = middle + 1;
      else end = middle;
    }
    let before = lanes[start - 1]?.rotation ?? 0;
    let angle = before;
    for (let index = start; index < lanes.length; index++) {
      const lane = lanes[index];
      if (lane === undefined || lane.seconds >= center + reach) break;
      // The part of a raised cosine that comes after the start of the lane
      const offset = (center - lane.seconds) / reach;
      angle += (lane.rotation - before) * 0.5 * (1 + offset + Math.sin(offset * Math.PI) / Math.PI);
      before = lane.rotation;
    }
    return angle;
  }
}

/** The camera also turns on a map of another mode that turns its notes. */
export function mapCameraMotion(data: MapRenderData, speed: number) {
  const notes = laneObjectsOf(data).filter(({ isNote }) => isNote);
  if (!data.rotationMode && notes.every(({ rotation }) => rotation === 0)) return null;
  return new CameraMotion(notes, speed);
}

/** The times of the chevrons as the pack has them, in seconds. */
export interface ChevronTimes {
  fadeInTime: number;
  fadeOutTime: number;
  jumpStartOffsetTime: number;
  cutOffsetTime: number;
  fadeInCurve: AnimationCurveData;
  fadeOutCurve: AnimationCurveData;
}

interface ChevronDirection {
  active: boolean;
  fadeOutStart: number;
  fadeInEnd: number;
  amount: number;
}

/** How bright the chevron of each direction is. The game decides it from frame to frame, so all frames are kept. */
export class ChevronTimeline {
  /** The angles that have a chevron, ascending. */
  readonly directions: number[];
  private readonly frames: Float32Array;
  /** Where the lit chevrons of each frame start in the next two lists. */
  private readonly offsets: Uint32Array;
  private readonly litDirections: number[] = [];
  private readonly litAmounts: number[] = [];

  constructor(
    objects: readonly LaneObject[],
    times: ChevronTimes,
    clock: StageClock,
    halfJumpSeconds: (seconds: number) => number,
  ) {
    const sorted = [...objects].sort((left, right) => left.seconds - right.seconds);
    this.directions = [...new Set(sorted.map(({ rotation }) => rotation))].sort((left, right) => left - right);
    const indices = new Map(this.directions.map((rotation, index) => [rotation, index]));
    this.frames = allFrames(clock, sorted);
    this.offsets = new Uint32Array(this.frames.length + 1);
    const chevrons = this.directions.map((): ChevronDirection => ({
      active: false,
      fadeOutStart: 0,
      fadeInEnd: 0,
      amount: 0,
    }));
    let next = 0;
    for (const [frame, seconds] of this.frames.entries()) {
      const halfJump = halfJumpSeconds(seconds);
      for (let object = sorted[next]; object !== undefined; object = sorted[++next]) {
        if (seconds < object.seconds - MOVE_DURATION - halfJump) break;
        const chevron = chevrons[indices.get(object.rotation) ?? -1];
        if (chevron !== undefined) light(chevron, object, times, halfJump);
      }
      const active = chevrons.filter((chevron) => chevron.active);
      const only = active[0];
      if (only !== undefined && active.length === 1) {
        const { fadeInTime, fadeOutTime, jumpStartOffsetTime } = times;
        only.fadeInEnd = Math.min(only.fadeInEnd, Math.fround(seconds - fadeInTime + jumpStartOffsetTime));
        only.fadeOutStart = Math.max(only.fadeOutStart, Math.fround(seconds + fadeOutTime + jumpStartOffsetTime));
      }
      for (const [index, chevron] of chevrons.entries()) {
        if (!chevron.active) continue;
        fade(chevron, seconds, times);
        if (!chevron.active) continue;
        this.litDirections.push(index);
        this.litAmounts.push(chevron.amount);
      }
      this.offsets[frame + 1] = this.litDirections.length;
    }
  }

  /** Writes the amount of light of every direction, 0 without a chevron. */
  sample(seconds: number, amounts: Float32Array) {
    amounts.fill(0);
    const frame = countFrames(this.frames, seconds, true);
    if (frame === 0) return;
    for (let index = this.offsets[frame - 1] ?? 0; index < (this.offsets[frame] ?? 0); index++) {
      amounts[this.litDirections[index] ?? 0] = this.litAmounts[index] ?? 0;
    }
  }
}

/** The recorded frames, and even ones where there is no recording: a map without a replay, or the rest of a live one. */
export function allFrames({ frames }: StageClock, objects: readonly LaneObject[]) {
  const end = objects.reduce((latest, { seconds, duration }) => Math.max(latest, seconds + duration), 0) + 2;
  const start = (frames[frames.length - 1] ?? -PREVIEW_LEAD) + 1 / PREVIEW_FRAME_RATE;
  const count = Math.max(Math.ceil((end - start) * PREVIEW_FRAME_RATE), 0);
  const all = new Float32Array(frames.length + count);
  all.set(frames);
  for (let index = 0; index < count; index++) all[frames.length + index] = start + index / PREVIEW_FRAME_RATE;
  return all;
}

function light(chevron: ChevronDirection, object: LaneObject, times: ChevronTimes, halfJump: number) {
  if (!chevron.active) {
    chevron.active = true;
    chevron.amount = 0;
  }
  const fadeInEnd = Math.fround(object.seconds - halfJump + times.jumpStartOffsetTime);
  const fadeOutStart = Math.fround(object.seconds + object.duration + times.cutOffsetTime);
  if (fadeInEnd - times.fadeInTime > chevron.fadeOutStart + times.fadeOutTime) chevron.fadeInEnd = fadeInEnd;
  chevron.fadeOutStart = Math.max(chevron.fadeOutStart, fadeOutStart);
}

function fade(chevron: ChevronDirection, seconds: number, times: ChevronTimes) {
  const { fadeInEnd, fadeOutStart } = chevron;
  if (fadeInEnd < seconds && fadeOutStart > seconds) {
    chevron.amount = 1;
  } else if (fadeInEnd > seconds) {
    const progress = clamp01(1 - (fadeInEnd - seconds) / times.fadeInTime);
    chevron.amount = evaluateAnimationCurve(times.fadeInCurve, progress);
  } else if (fadeOutStart + times.fadeOutTime < seconds) {
    chevron.active = false;
  } else if (fadeOutStart < seconds) {
    const progress = clamp01((seconds - fadeOutStart) / times.fadeOutTime);
    chevron.amount = evaluateAnimationCurve(times.fadeOutCurve, progress);
  }
}

/** The chevrons that are lit now, one for each copy in the stage. */
export class ChevronSlots {
  readonly amounts = new Float32Array(CHEVRON_COPIES);
  /** Degrees */
  readonly rotations = new Float32Array(CHEVRON_COPIES);
  private readonly timeline: ChevronTimeline;
  private readonly lit: Float32Array;

  constructor(data: MapRenderData, times: ChevronTimes, clock: StageClock) {
    this.timeline = new ChevronTimeline(
      laneObjectsOf(data),
      times,
      clock,
      (seconds) => data.movementStateAt?.(secondsToSongBpmTime(seconds, data.songBpm)).halfJumpDuration ?? 0,
    );
    this.lit = new Float32Array(this.timeline.directions.length);
  }

  update(seconds: number) {
    this.timeline.sample(seconds, this.lit);
    let slot = 0;
    for (const [index, amount] of this.lit.entries()) {
      if (amount <= 0 || slot === CHEVRON_COPIES) continue;
      this.amounts[slot] = amount;
      this.rotations[slot++] = this.timeline.directions[index] ?? 0;
    }
    this.amounts.fill(0, slot);
  }
}
