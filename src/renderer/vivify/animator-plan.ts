// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-vivify/src/runtime/animator/ (mod.rs, simulate.rs, track.rs) and clip.rs, changed for WebGL2/three.js
import type { VivifyAnimatorState, VivifyBlendTree, VivifyClip, VivifyController, VivifyTransition } from './pack';

export function animatorStateClips(state: VivifyAnimatorState): number[] {
  const clips = (tree: VivifyBlendTree): number[] =>
    'clip' in tree ? [tree.clip] : tree.children.flatMap(({ node }) => clips(node));
  return state.blend_tree == null ? (state.clip === null ? [] : [state.clip]) : clips(state.blend_tree);
}

export interface VivifyParamInput {
  /** Animator.StringToHash: the CRC-32 of the name */
  hash: number;
  /** [time, value], each held until the next */
  writes: [number, number][];
  triggers: [number, boolean][];
}

/** A state that plays: a layer has one, two during a cross-fade. */
export interface Motion {
  state: number;
  normalized: number;
  weight: number;
}

interface Track {
  hash: number;
  kind: number;
  default: number;
  steps: [number, number][];
  /** The integral of the value up to each step. */
  sums: number[];
  triggers: [number, boolean][];
}

interface Playing {
  state: number;
  nu: number;
}

interface Segment {
  t0: number;
  cur: Playing;
  from: Playing | null;
  fadeStart: number;
  fadeLength: number;
}

interface Layer {
  lengths: number[];
  speeds: { speed: number; track: number }[];
  segments: Segment[];
}

/** longer than any map */
export const MAX_HORIZON = 1200;
/** an exit-time loop of a very short clip; past it the last segment plays on */
const MAX_SEGMENTS = 200_000;
/** a transition firing on every loop of a zero-length clip can stall the time */
const MAX_STEPS = 1_000_000;
const TRIGGER = 9;
const INTEGER = 3;

export function evalCurve(keys: Float32Array, t: number) {
  const count = Math.floor(keys.length / 5);
  if (count === 0) return 0;
  let low = 0;
  let high = count;
  while (high - low > 1) {
    const middle = (low + high) >>> 1;
    if ((keys[middle * 5] ?? 0) <= t) low = middle;
    else high = middle;
  }
  const at = low * 5;
  const time = keys[at] ?? 0;
  // a streamed clip's first frame sits at -infinity
  const d = Number.isFinite(time) ? Math.max(t - time, 0) : 0;
  return (((keys[at + 1] ?? 0) * d + (keys[at + 2] ?? 0)) * d + (keys[at + 3] ?? 0)) * d + (keys[at + 4] ?? 0);
}

export function clipTimeAtNormalized(clip: VivifyClip, state: VivifyAnimatorState, nu: number) {
  const length = Math.max(clip.stop - clip.start, 1e-6);
  const x = (nu + state.cycle_offset) * length;
  if (state.looped || clip.looped) return clip.start + (((x % length) + length) % length);
  return clip.start + Math.min(Math.max(x, 0), length);
}

/** The count of leading items at or before t. */
function upTo<T>(items: T[], t: number, time: (item: T | undefined) => number) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (time(items[middle]) <= t) low = middle + 1;
    else high = middle;
  }
  return low;
}

// states are clamped to the layer's range where they are chosen
const lengthOf = (layer: Layer, state: number) => layer.lengths[state] ?? 1;
const speedOf = (layer: Layer, state: number) => layer.speeds[state] ?? { speed: 0, track: -1 };
const transitionsOf = (source: VivifyController['layers'][number], state: number) =>
  source.states[state]?.transitions ?? [];

const stepTime = (step: [number, number] | undefined) => step?.[0] ?? Infinity;
const segmentTime = (segment: Segment | undefined) => segment?.t0 ?? Infinity;
const stepIndex = (track: Track, t: number) => upTo(track.steps, t, stepTime) - 1;
const valueAt = (track: Track, t: number) => track.steps[stepIndex(track, t)]?.[1] ?? track.default;

function integral(track: Track, t: number) {
  const i = stepIndex(track, t);
  const step = track.steps[i];
  return step === undefined ? track.default * t : (track.sums[i] ?? 0) + step[1] * (t - step[0]);
}

/** When the integral reaches the target, from a time on. */
function reachIntegral(track: Track, from: number, target: number, rising: boolean) {
  let at = from;
  let sum = integral(track, from);
  for (let i = stepIndex(track, from); ; i++) {
    const value = track.steps[i]?.[1] ?? track.default;
    const end = track.steps[i + 1]?.[0];
    const need = target - sum;
    const span = end === undefined ? Infinity : end - at;
    if ((rising && value > 0 && need <= value * span) || (!rising && value < 0 && need >= value * span))
      return at + need / value;
    if (end === undefined) return null;
    sum += value * (end - at);
    at = end;
  }
}

function createTrack(param: VivifyController['params'][number], inputs: VivifyParamInput[]): Track {
  const own = inputs.filter((input) => input.hash === param.hash);
  const steps = own.flatMap((input) => input.writes).sort((a, b) => a[0] - b[0]);
  const triggers = own.flatMap((input) => input.triggers).sort((a, b) => a[0] - b[0]);
  // SetInteger truncates
  const written = param.kind === INTEGER ? steps.map(([t, v]): [number, number] => [t, Math.trunc(v)]) : steps;
  let sum = 0;
  let at = 0;
  let value = param.default;
  const sums = written.map(([t, v]) => {
    sum += value * (t - at);
    at = t;
    value = v;
    return sum;
  });
  return { hash: param.hash, kind: param.kind, default: param.default, steps: written, sums, triggers };
}

/**
 * Mecanim as modelled: normalized time advances by `dt * speed * (speed parameter) / clip length`; transitions are
 * checked Any State first, then the current state's; one fires when its conditions hold and, with an exit time, when
 * the normalized time reaches it (below 1: every loop; from 1 on: once), resetting its triggers; a cross-fade runs its
 * whole duration (interruption source None). Planned once, looked up per frame.
 */
export class AnimatorPlan {
  private readonly tracks: Track[];
  private readonly layers: Layer[];
  private readonly horizon: number;

  /** Clip weights inside a state's tree, including parameter writes at the sampled song time. */
  clips(state: VivifyAnimatorState, time: number): { clip: number; weight: number }[] {
    const parameter = (hash: number) => {
      const track = this.tracks.find((entry) => entry.hash === hash);
      return track === undefined ? 0 : valueAt(track, time);
    };
    const visit = (tree: VivifyBlendTree, weight: number): { clip: number; weight: number }[] => {
      if ('clip' in tree) return [{ clip: tree.clip, weight }];
      if (tree.kind === 4) {
        const weights = tree.children.map(({ param }) => Math.max(0, parameter(param)));
        const total = weights.reduce((sum, value) => sum + value, 0);
        return total === 0
          ? []
          : tree.children.flatMap(({ node }, i) => visit(node, (weight * (weights[i] ?? 0)) / total));
      }
      const children = [...tree.children].sort((a, b) => a.threshold - b.threshold);
      const value = parameter(tree.param);
      const high = children.findIndex(({ threshold }) => threshold >= value);
      const b = children[high === -1 ? children.length - 1 : high];
      const a = children[Math.max(0, high - 1)];
      if (b === undefined) return [];
      if (high <= 0 || a === undefined || a === b) return visit(b.node, weight);
      const mix = (value - a.threshold) / Math.max(b.threshold - a.threshold, 1e-6);
      return [...visit(a.node, weight * (1 - mix)), ...visit(b.node, weight * mix)].filter(({ weight }) => weight > 0);
    };
    return state.blend_tree == null
      ? state.clip === null
        ? []
        : [{ clip: state.clip, weight: 1 }]
      : visit(state.blend_tree, 1);
  }

  /** Writes to parameters the controller lacks are ignored, as SetFloat on an unknown name is. */
  constructor(controller: VivifyController, clips: VivifyClip[], inputs: VivifyParamInput[], horizon: number) {
    this.horizon = Math.min(Math.max(horizon, 0), MAX_HORIZON);
    this.tracks = controller.params.map((param) => createTrack(param, inputs));
    this.layers = controller.layers.map((source) => {
      const layer: Layer = {
        // no clip: 1 s
        lengths: source.states.map((state) => {
          const clip = state.clip === null ? undefined : clips[state.clip];
          return clip === undefined ? 1 : Math.max(clip.stop - clip.start, 1e-6);
        }),
        speeds: source.states.map((state) => ({
          speed: state.speed,
          track: this.tracks.findIndex((track) => track.hash === state.speed_param),
        })),
        segments: [],
      };
      this.simulate(source, layer);
      return layer;
    });
  }

  segmentCount() {
    return this.layers.reduce((sum, layer) => sum + layer.segments.length, 0);
  }

  /** Fills out with the layer's motions at a time and gives their count (0 to 2). */
  motions(layerIndex: number, time: number, out: [Motion, Motion]) {
    const layer = this.layers[layerIndex];
    if (layer === undefined) return 0;
    const t = Math.max(time, 0);
    const segment = layer.segments[upTo(layer.segments, t, segmentTime) - 1];
    if (segment === undefined) return 0;
    const { cur, from, t0, fadeStart, fadeLength } = segment;
    if (from === null || fadeLength <= 0) {
      out[0].state = cur.state;
      out[0].normalized = this.normalizedAt(layer, cur, t0, t);
      out[0].weight = 1;
      return 1;
    }
    const weight = Math.min(Math.max((t - fadeStart) / fadeLength, 0), 1);
    out[0].state = from.state;
    out[0].normalized = this.normalizedAt(layer, from, t0, t);
    out[0].weight = 1 - weight;
    out[1].state = cur.state;
    out[1].normalized = this.normalizedAt(layer, cur, t0, t);
    out[1].weight = weight;
    return 2;
  }

  private normalizedAt(layer: Layer, playing: Playing, t0: number, t: number) {
    const { speed, track } = speedOf(layer, playing.state);
    const parameter = this.tracks[track];
    const elapsed = parameter === undefined ? t - t0 : integral(parameter, t) - integral(parameter, t0);
    return playing.nu + (speed * elapsed) / lengthOf(layer, playing.state);
  }

  private reach(layer: Layer, playing: Playing, t0: number, from: number, target: number) {
    const { speed, track } = speedOf(layer, playing.state);
    if (speed === 0) return null;
    const need = ((target - playing.nu) * lengthOf(layer, playing.state)) / speed;
    const parameter = this.tracks[track];
    if (parameter !== undefined) return reachIntegral(parameter, from, integral(parameter, t0) + need, need >= 0);
    const t = t0 + need;
    return t >= from && need >= 0 ? t : null;
  }

  private conditionsHold(transition: VivifyTransition, t: number, pending: boolean[]) {
    return transition.conditions.every(({ mode, param, threshold }) => {
      const k = this.tracks.findIndex((track) => track.hash === param);
      const track = this.tracks[k];
      if (track === undefined) return false;
      const value = track.kind === TRIGGER ? Number(pending[k]) : valueAt(track, t);
      switch (mode) {
        case 1:
          return value !== 0;
        case 2:
          return value === 0;
        case 3:
          return value > threshold;
        case 4:
          return value < threshold;
        case 6:
          return value === threshold;
        case 7:
          return value !== threshold;
        default:
          return false;
      }
    });
  }

  private exitCrossing(
    layer: Layer,
    transition: VivifyTransition,
    current: Playing,
    t0: number,
    after: number,
    nuAfter: number,
  ) {
    if (!transition.has_exit_time || speedOf(layer, current.state).speed <= 0) return null;
    const exit = transition.exit_time;
    let target = exit;
    if (exit < 1) {
      let loop = Math.max(Math.floor(nuAfter - exit) + 1, 0);
      if (loop + exit <= nuAfter) loop += 1;
      target = loop + exit;
    } else if (nuAfter >= exit) return null;
    const time = this.reach(layer, current, t0, after, target);
    return time === null || time < after ? null : { time, target };
  }

  private simulate(source: VivifyController['layers'][number], layer: Layer) {
    if (source.states.length === 0) return;
    const start = Math.min(source.default_state, source.states.length - 1);
    let segment: Segment = { t0: 0, cur: { state: start, nu: 0 }, from: null, fadeStart: 0, fadeLength: 0 };
    layer.segments.push(segment);
    const pending = this.tracks.map(() => false);
    const events = this.tracks
      .flatMap((track, k) => [
        ...track.triggers.map(([t, set]) => ({ t, k, set: set as boolean | null })),
        ...track.steps.map(([t]) => ({ t, k, set: null as boolean | null })),
      ])
      .sort((a, b) => a.t - b.t);
    let next = 0;
    let t = 0;
    let checked = 0;
    let quiet: number | null = null;
    // conditions change only at events: transitions are checked at events, fade ends and exit-time crossings
    for (let step = 0; step < MAX_STEPS && layer.segments.length < MAX_SEGMENTS; step++) {
      const event = events[next];
      let time = event === undefined ? Infinity : Math.max(event.t, t);
      if (segment.from !== null) time = Math.min(time, segment.fadeStart + segment.fadeLength);
      else {
        for (const transitions of [source.any_state, transitionsOf(source, segment.cur.state)]) {
          for (const transition of transitions) {
            const crossing = this.exitCrossing(layer, transition, segment.cur, segment.t0, t, checked);
            if (crossing !== null) time = Math.min(time, crossing.time);
          }
        }
      }
      if (!Number.isFinite(time) || time > this.horizon) break;
      t = time;
      let changed = false;
      for (let due = events[next]; due !== undefined && due.t <= t; due = events[++next]) {
        if (due.set !== null) pending[due.k] = due.set;
        changed = true;
      }
      if (segment.from !== null && t >= segment.fadeStart + segment.fadeLength) {
        const cur = { state: segment.cur.state, nu: this.normalizedAt(layer, segment.cur, segment.t0, t) };
        segment = { t0: t, cur, from: null, fadeStart: t, fadeLength: 0 };
        layer.segments.push(segment);
        // exit points the destination passed during the fade are not checked
        checked = cur.nu;
        changed = true;
      }
      if (segment.from === null) {
        const result = this.transition(source, layer, segment, pending, t, checked);
        changed ||= result.segment !== segment;
        ({ segment, checked } = result);
      }
      if (changed || segment.from !== null) quiet = null;
      else {
        quiet ??= checked;
        if (checked - quiet >= 1) checked = this.skipLoops(source, layer, segment, checked, events[next]?.t);
      }
    }
  }

  /** Takes the transitions that fire at t. */
  private transition(
    source: VivifyController['layers'][number],
    layer: Layer,
    segment: Segment,
    pending: boolean[],
    t: number,
    checked: number,
  ) {
    for (let chain = 0; chain < 8; chain++) {
      const nuNow = this.normalizedAt(layer, segment.cur, segment.t0, t);
      // a crossing time can fall a hair short of its exit point
      let reached = nuNow;
      let fired: VivifyTransition | undefined;
      const anyState = source.any_state.map((transition) => ({ transition, any: true }));
      const own = transitionsOf(source, segment.cur.state).map((transition) => ({ transition, any: false }));
      for (const { transition, any } of [...anyState, ...own]) {
        if (transition.has_exit_time) {
          // each crossing is checked once
          const after = Math.min(segment.t0, t);
          const crossing = this.exitCrossing(layer, transition, segment.cur, segment.t0, after, checked);
          if (crossing === null || crossing.time > t + 1e-5) continue;
          reached = Math.max(reached, crossing.target);
        } else if (transition.conditions.length === 0) {
          // Unity ignores a transition with neither an exit time nor conditions
          continue;
        }
        if (any && !transition.can_self && transition.dest === segment.cur.state) continue;
        if (this.conditionsHold(transition, t, pending)) {
          fired = transition;
          break;
        }
      }
      checked = reached;
      if (fired === undefined) break;
      for (const { param } of fired.conditions) {
        const k = this.tracks.findIndex((track) => track.hash === param);
        if (this.tracks[k]?.kind === TRIGGER) pending[k] = false;
      }
      const from = { state: segment.cur.state, nu: nuNow };
      const length = fired.fixed_duration
        ? fired.duration
        : (fired.duration * lengthOf(layer, from.state)) / Math.max(Math.abs(speedOf(layer, from.state).speed), 1e-6);
      const cur = { state: Math.min(fired.dest, source.states.length - 1), nu: fired.offset };
      segment = { t0: t, cur, from: length > 0 ? from : null, fadeStart: t, fadeLength: Math.max(length, 0) };
      if (layer.segments.at(-1)?.t0 === t) layer.segments[layer.segments.length - 1] = segment;
      else layer.segments.push(segment);
      checked = cur.nu;
      if (length > 0) break;
    }
    return { segment, checked };
  }

  /**
   * Between events every looped exit point fails as it did a loop ago (a very short clip loops ~1e6 times a second):
   * skip whole loops up to two before the next event or an exit point from 1 on.
   */
  private skipLoops(
    source: VivifyController['layers'][number],
    layer: Layer,
    segment: Segment,
    checked: number,
    nextEvent: number | undefined,
  ) {
    const until = Math.min(nextEvent ?? this.horizon, this.horizon);
    let limit = this.normalizedAt(layer, segment.cur, segment.t0, until);
    for (const transitions of [source.any_state, transitionsOf(source, segment.cur.state)]) {
      for (const { has_exit_time: hasExit, exit_time: exit } of transitions) {
        if (hasExit && exit >= 1 && exit > checked) limit = Math.min(limit, exit);
      }
    }
    const loops = Math.floor(limit - 2 - checked);
    return loops >= 1 ? checked + loops : checked;
  }
}
