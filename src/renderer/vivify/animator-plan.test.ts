// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-vivify/src/runtime/animator/tests.rs, changed for WebGL2/three.js
import { describe, expect, test } from 'vite-plus/test';

import { AnimatorPlan, type Motion, type VivifyParamInput } from './animator-plan';
import type { VivifyAnimatorState, VivifyClip, VivifyController, VivifyTransition } from './pack';

const clip = (length: number, looped: boolean): VivifyClip => ({
  name: '',
  start: 0,
  stop: length,
  looped,
  curves: [],
  pptr: [],
});

const state = (
  index: number,
  transitions: VivifyTransition[] = [],
  speedParameter: number | null = null,
): VivifyAnimatorState => ({
  clip: index,
  speed: 1,
  cycle_offset: 0,
  looped: false,
  transitions,
  speed_param: speedParameter,
});

const transition = (dest: number, duration: number, exit: number | null, param?: number): VivifyTransition => ({
  dest,
  duration,
  offset: 0,
  exit_time: exit ?? 0.75,
  has_exit_time: exit !== null,
  fixed_duration: true,
  can_self: true,
  conditions: param === undefined ? [] : [{ mode: 1, param, threshold: 0 }],
});

const controller = (
  states: VivifyAnimatorState[],
  anyState: VivifyTransition[] = [],
  params: VivifyController['params'] = [],
): VivifyController => ({
  name: '',
  layers: [{ default_state: 0, states, weight: 1, any_state: anyState }],
  params,
});

const parameter = (kind: number) => ({ hash: 7, name: 'p', kind, default: 0 });
const inputs = (input: Partial<VivifyParamInput>): VivifyParamInput[] => [
  { hash: 7, writes: [], triggers: [], ...input },
];

function motions(plan: AnimatorPlan, time: number) {
  const out: [Motion, Motion] = [
    { state: 0, normalized: 0, weight: 0 },
    { state: 0, normalized: 0, weight: 0 },
  ];
  return out.slice(0, plan.motions(0, time, out));
}

describe('AnimatorPlan', () => {
  test('cross-fades from Any State on a trigger', () => {
    const plan = new AnimatorPlan(
      controller([state(0), state(0), state(1)], [transition(2, 0.25, null, 7)], [parameter(9)]),
      [clip(12.05, true), clip(1.5, false)],
      inputs({ triggers: [[28.8, true]] }),
      32,
    );
    expect(motions(plan, 10)).toHaveLength(1);
    expect(motions(plan, 10)[0]?.normalized).toBeCloseTo(10 / 12.05, 6);
    const fading = motions(plan, 28.8 + 0.125);
    expect(fading.map((motion) => motion.state)).toEqual([0, 2]);
    expect(fading[1]?.weight).toBeCloseTo(0.5, 4);
    expect(fading[1]?.normalized).toBeCloseTo(0.125 / 1.5, 5);
    expect(motions(plan, 30)).toMatchObject([{ state: 2 }]);
    expect(motions(plan, 31.9)[0]?.normalized).toBeCloseTo(3.1 / 1.5, 4);
  });

  test('integrates a speed parameter', () => {
    // SetAnimatorProperty from 0 to 1.8 over 2 s
    const writes = Array.from({ length: 201 }, (_, i): [number, number] => [10 + i * 0.01, 1.8 * (i / 200)]);
    const plan = new AnimatorPlan(
      controller([state(0, [], 7)], [], [parameter(1)]),
      [clip(1, true)],
      inputs({ writes }),
      100,
    );
    expect(motions(plan, 9)[0]?.normalized).toBe(0);
    expect(motions(plan, 14)[0]?.normalized).toBeCloseTo(5.4, 1);
  });

  test('loops on an exit time', () => {
    const plan = new AnimatorPlan(controller([state(0, [transition(0, 0.25, 0.75)])]), [clip(2, true)], [], 20);
    expect(motions(plan, 1.4)).toHaveLength(1);
    const [from, to] = motions(plan, 1.6);
    expect(from?.normalized).toBeCloseTo(0.8, 5);
    expect(to?.normalized).toBeCloseTo(0.05, 5);
    expect(to?.weight).toBeCloseTo(0.4, 4);
    expect(motions(plan, 3.1)[1]?.normalized).toBeCloseTo(0.05, 4);
    expect(plan.segmentCount()).toBe(2 * 13 + 1);
  });

  test('checks a failed exit time again in the next loop', () => {
    const planOf = (writes: [number, number][]) =>
      new AnimatorPlan(
        controller([state(0, [transition(0, 0.25, 0.3, 7)])], [], [parameter(4)]),
        [clip(2, true)],
        inputs({ writes }),
        20,
      );
    expect(planOf([]).segmentCount()).toBe(1);
    const plan = planOf([[5, 1]]);
    expect(motions(plan, 6.59)).toHaveLength(1);
    expect(motions(plan, 6.7)[1]?.normalized).toBeCloseTo(0.05, 4);
  });

  test('ends on zero length clips', () => {
    const waiting = new AnimatorPlan(
      controller([state(0, [transition(0, 0, 0.3, 7)])], [], [parameter(9)]),
      [clip(0, true)],
      inputs({ triggers: [[90, true]] }),
      100,
    );
    expect(waiting.segmentCount()).toBe(2);
    const flicker = new AnimatorPlan(controller([state(0, [transition(0, 0, 0.9)])]), [clip(0, true)], [], 30);
    expect(flicker.segmentCount()).toBeGreaterThan(0);
  });
});
