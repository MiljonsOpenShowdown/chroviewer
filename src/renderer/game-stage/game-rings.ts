// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/rings.rs, changed for WebGL2/three.js
import type { BasicEvent } from '../../core/beatmap/types';
import type { EnvironmentRingGroup } from '../environment/environment-runtime';
import { chromaMotion, type ChromaMotion } from './chroma-motion';
import { GameRandom } from './game-random';

const FIXED_DELTA = Math.fround(0.02);
const CHECKPOINT_STEPS = 256;

// The fields of a ring in the state
const ROTATION = 0;
const PREVIOUS_ROTATION = 1;
const ROTATION_TARGET = 2;
const ROTATION_SPEED = 3;
const DEPTH = 4;
const PREVIOUS_DEPTH = 5;
const DEPTH_TARGET = 6;
const DEPTH_SPEED = 7;
const FIELDS = 8;

interface Wave {
  angle: number;
  step: number;
  propagation: number;
  flexy: number;
  progress: number;
}

interface RingState {
  rings: Float32Array;
  waves: Wave[];
  random: GameRandom;
  nextRotation: number;
  nextStep: number;
  step: number;
}

export interface RingEvents {
  forType: (eventType: number) => readonly BasicEvent[];
  seconds: (event: BasicEvent) => number;
  /** Song seconds per game second. */
  speed: number;
  chroma: boolean;
}

interface RingEvent {
  seconds: number;
  chroma?: ChromaMotion;
}

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

function copyState({ rings, waves, random, nextRotation, nextStep, step }: RingState): RingState {
  return {
    rings: rings.slice(),
    waves: waves.map((wave) => ({ ...wave })),
    random: new GameRandom(random.state),
    nextRotation,
    nextStep,
    step,
  };
}

/** The rings of one manager. They step with the physics of the game, so a seek starts at a checkpoint. */
export class GameRings {
  private readonly count: number;
  private readonly depthOffset: number;
  private readonly rotationEvents: RingEvent[];
  private readonly stepEvents: RingEvent[];
  private readonly span: number;
  private readonly checkpoints: RingState[] = [];
  private live: RingState;
  private factor = 1;

  /** The depths are where the rings start. */
  constructor(
    private readonly group: EnvironmentRingGroup,
    private readonly depths: readonly number[],
    events: RingEvents,
  ) {
    this.count = group.rings.length;
    this.depthOffset = group.rings[0]?.positionOffset[2] ?? 0;
    this.span = FIXED_DELTA * Math.max(Math.fround(events.speed), 1e-3);
    const list = (type: number | undefined): RingEvent[] =>
      type === undefined
        ? []
        : events.forType(type).map((event) => ({
            seconds: events.seconds(event),
            chroma: events.chroma ? chromaMotion(event) : undefined,
          }));
    this.rotationEvents = list(group.rotationEventType);
    this.stepEvents = list(group.positionEventType);
    const rings = new Float32Array(this.count * FIELDS);
    depths.forEach((depth, ring) => {
      rings[ring * FIELDS + DEPTH] = depth;
      rings[ring * FIELDS + PREVIOUS_DEPTH] = depth;
    });
    const random = new GameRandom(0x9e3779b9 + Math.imul(group.randomId ?? 0, 0x85ebca6b));
    this.live = { rings, waves: [], random, nextRotation: 0, nextStep: 0, step: 0 };
    const config = group.rotationConfig;
    if (config !== undefined) {
      this.live.waves.push({
        angle: Math.fround(config.startupRotationAngle),
        step: Math.fround(config.startupRotationStep),
        propagation: Math.fround(config.startupPropagationSpeed),
        flexy: Math.fround(config.startupFlexySpeed),
        progress: 0,
      });
      this.stepWaves(this.live);
      this.stepRings(this.live);
    }
    this.checkpoints.push(copyState(this.live));
  }

  advance(seconds: number) {
    const target = this.stepsAt(seconds);
    if (target < this.live.step || target - this.live.step > CHECKPOINT_STEPS) {
      const index = Math.min(Math.floor(target / CHECKPOINT_STEPS), this.checkpoints.length - 1);
      const checkpoint = this.checkpoints[index];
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

  /** The angle of a ring in degrees after advance. */
  rotation(ring: number) {
    return this.between(ring * FIELDS + PREVIOUS_ROTATION, ring * FIELDS + ROTATION);
  }

  depth(ring: number) {
    return this.between(ring * FIELDS + PREVIOUS_DEPTH, ring * FIELDS + DEPTH);
  }

  /** The depth of every ring after every step, for the lasers that start from it. */
  depthHistory(until: number) {
    const start = this.checkpoints[0];
    const steps = this.stepsAt(until) + 1;
    const history = new Float32Array(steps * this.count);
    if (start === undefined) return history;
    const state = copyState(start);
    while (state.step < steps) {
      const row = state.step * this.count;
      this.fixedStep(state);
      for (let ring = 0; ring < this.count; ring++) {
        history[row + ring] = state.rings[ring * FIELDS + DEPTH] ?? 0;
      }
    }
    return history;
  }

  /** The depth that a laser of a ring reads in a frame. */
  depthAt(history: Float32Array, ring: number, seconds: number) {
    const step = Math.min(this.stepsAt(seconds), history.length / Math.max(this.count, 1));
    const start = this.depths[ring] ?? 0;
    if (step === 0) return start;
    const current = history[(step - 1) * this.count + ring] ?? 0;
    const previous = step > 1 ? (history[(step - 2) * this.count + ring] ?? 0) : start;
    const factor = 1 + (seconds - step * this.span) / this.span;
    return Math.fround(previous + (current - previous) * factor);
  }

  private between(previousField: number, field: number) {
    const previous = this.live.rings[previousField] ?? 0;
    return Math.fround(previous + ((this.live.rings[field] ?? 0) - previous) * this.factor);
  }

  private stepsAt(seconds: number) {
    return seconds < 0 ? 0 : Math.floor((seconds + 1e-6) / this.span);
  }

  private fixedStep(state: RingState) {
    state.step++;
    const until = Math.fround(state.step * this.span);
    for (;;) {
      const event = this.rotationEvents[state.nextRotation];
      if (event === undefined || event.seconds > until) break;
      this.turn(state, event.chroma);
      state.nextRotation++;
    }
    for (;;) {
      const event = this.stepEvents[state.nextStep];
      if (event === undefined || event.seconds > until) break;
      this.spread(state, state.nextStep + 1, event.chroma);
      state.nextStep++;
    }
    this.stepWaves(state);
    this.stepRings(state);
  }

  private turn({ rings, waves, random }: RingState, chroma: ChromaMotion | undefined) {
    const config = this.group.rotationConfig;
    if (config === undefined) return;
    const draw = random.sample();
    let step = -config.step + draw * 2 * config.step;
    if (config.stepType === 0) step = draw * config.step;
    else if (config.stepType === 2) step = draw < 0.5 ? config.step : 0;
    const first = rings[ROTATION_TARGET] ?? 0;
    if (chroma === undefined) {
      const direction = random.sample() < 0.5 ? -1 : 1;
      waves.push({
        angle: Math.fround(first + config.rotation * direction),
        step: Math.fround(step),
        propagation: Math.fround(config.propagationSpeed),
        flexy: Math.fround(config.flexySpeed),
        progress: 0,
      });
      return;
    }
    if (chroma.nameFilter !== undefined && chroma.nameFilter !== config.name.toLowerCase()) return;
    let right = chroma.direction === undefined ? random.sample() < 0.5 : chroma.direction === 1;
    if (chroma.counterSpin && !config.name.includes('Big')) right = !right;
    const rotation = chroma.reset ? config.rotation : (chroma.rotation ?? config.rotation);
    waves.push({
      angle: Math.fround(first + (right ? -rotation : rotation)),
      step: chroma.reset ? 0 : Math.fround((chroma.step ?? step) * chroma.stepMultiplier),
      propagation: chroma.reset ? 50 : Math.fround((chroma.prop ?? config.propagationSpeed) * chroma.propMultiplier),
      flexy: chroma.reset ? 50 : Math.fround((chroma.speed ?? config.flexySpeed) * chroma.speedMultiplier),
      progress: 0,
    });
  }

  private spread({ rings }: RingState, sameTypeIndex: number, chroma: ChromaMotion | undefined) {
    const config = this.group.positionConfig;
    if (config === undefined) return;
    const step = chroma?.step ?? (sameTypeIndex % 2 === 0 ? config.maxPositionStep : config.minPositionStep);
    for (let ring = 0; ring < this.count; ring++) {
      rings[ring * FIELDS + DEPTH_TARGET] = ring * step;
      rings[ring * FIELDS + DEPTH_SPEED] = chroma?.speed ?? config.moveSpeed;
    }
  }

  private stepWaves({ rings, waves }: RingState) {
    for (let index = waves.length - 1; index >= 0; index--) {
      const wave = waves[index];
      if (wave === undefined) continue;
      let ring = Math.floor(wave.progress);
      wave.progress = Math.fround(wave.progress + wave.propagation);
      for (; ring < wave.progress && ring < this.count; ring++) {
        rings[ring * FIELDS + ROTATION_TARGET] = wave.angle + ring * wave.step;
        rings[ring * FIELDS + ROTATION_SPEED] = wave.flexy;
      }
      if (wave.progress >= this.count) waves.splice(index, 1);
    }
  }

  private stepRings({ rings }: RingState) {
    for (let base = 0; base < rings.length; base += FIELDS) {
      const rotation = rings[base + ROTATION] ?? 0;
      const depth = rings[base + DEPTH] ?? 0;
      const turn = clamp01(Math.fround(FIXED_DELTA * (rings[base + ROTATION_SPEED] ?? 0)));
      const move = clamp01(Math.fround(FIXED_DELTA * (rings[base + DEPTH_SPEED] ?? 0)));
      const target = Math.fround(this.depthOffset + (rings[base + DEPTH_TARGET] ?? 0));
      rings[base + PREVIOUS_ROTATION] = rotation;
      rings[base + ROTATION] = rotation + ((rings[base + ROTATION_TARGET] ?? 0) - rotation) * turn;
      rings[base + PREVIOUS_DEPTH] = depth;
      rings[base + DEPTH] = depth + (target - depth) * move;
    }
  }
}
