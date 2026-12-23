// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-particles/src/curve/{mod,integral,gradient}.rs, changed for WebGL2/three.js
import type { ParticleCurve, ParticleGradient } from './particles-data';

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

function hermite({ c }: ParticleCurve, time: number) {
  const keys = c?.k ?? [];
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (first === undefined || last === undefined) return 0;
  if (time <= first[0]) return first[1];
  if (time >= last[0]) return last[1];
  let index = 0;
  while (index < keys.length - 2 && time > (keys[index + 1]?.[0] ?? 0)) index++;
  const [start, from, , slope0] = keys[index] ?? first;
  const [end, to, slope1] = keys[index + 1] ?? last;
  const span = end - start;
  if (!(span > 0)) return to;
  const s = (time - start) / span;
  const s2 = s * s;
  const s3 = s2 * s;
  return (
    (2 * s3 - 3 * s2 + 1) * from +
    (s3 - 2 * s2 + s) * slope0 * span +
    (-2 * s3 + 3 * s2) * to +
    (s3 - s2) * slope1 * span
  );
}

export function curveAt(curve: ParticleCurve, time: number, random: number) {
  if (curve.m === 1) return curve.s * hermite(curve, time);
  if (curve.m !== 3) return curve.s;
  const low = curve.n ?? 0;
  return low + (curve.s - low) * random;
}

/** The highest value of a constant or of two constants. */
export function constantMaxAbs({ m, s, n = 0 }: ParticleCurve) {
  return m === 3 ? Math.max(Math.abs(n), Math.abs(s)) : Math.abs(s);
}

const TABLE_STEPS = 64;

/** The second integral of a curve over the normalized age, in the trapezoid steps of the game. */
export function secondIntegralTable(curve: ParticleCurve) {
  const second = new Float32Array(TABLE_STEPS + 1);
  let first = 0;
  let previous = curveAt(curve, 0, 0);
  for (let step = 1; step <= TABLE_STEPS; step++) {
    const value = curveAt(curve, step / TABLE_STEPS, 0);
    const next = Math.fround(first + ((previous + value) * 0.5) / TABLE_STEPS);
    second[step] = (second[step - 1] ?? 0) + ((first + next) * 0.5) / TABLE_STEPS;
    first = next;
    previous = value;
  }
  return second;
}

export function tableAt(table: Float32Array, x: number) {
  const at = clamp01(x) * (table.length - 1);
  const index = Math.min(Math.floor(at), table.length - 2);
  const low = table[index] ?? 0;
  return low + ((table[index + 1] ?? 0) - low) * (at - index);
}

export const colorByte = (value: number) => Math.floor(clamp01(value) * 255 + 0.5);

function keysAt(keys: readonly (readonly number[])[], time: number, channel: number) {
  const value = (index: number) => keys[index]?.[channel] ?? 1;
  const at = (index: number) => keys[index]?.[0] ?? 0;
  const last = keys.length - 1;
  if (last < 0 || time <= at(0)) return value(0);
  if (time >= at(last)) return value(last);
  let index = 0;
  while (index < last - 1 && time > at(index + 1)) index++;
  const factor = (time - at(index)) / Math.max(at(index + 1) - at(index), 1e-9);
  return value(index) + (value(index + 1) - value(index)) * factor;
}

/** OptimizedGradient: the 8 bit copy of a gradient that the ColorModule reads. */
export class ByteGradient {
  private readonly times: number[];
  private readonly colors: number[][];

  constructor({ c, a }: ParticleGradient) {
    const units = [...c, ...a].map(([time]) => Math.floor(time * 65_535 + 0.5));
    this.times = [...new Set(units)].sort((x, y) => x - y).map((unit) => Math.fround(unit / 65_535));
    this.colors = this.times.map((time) =>
      [keysAt(c, time, 1), keysAt(c, time, 2), keysAt(c, time, 3), keysAt(a, time, 1)].map((value) =>
        Math.trunc(Math.fround(Math.fround(clamp01(value) * 255) + 0.5)),
      ),
    );
  }

  at(x: number, out: Uint8Array) {
    const { times, colors } = this;
    const time = Math.fround(x);
    let index = 1;
    while (index < times.length - 1 && !(time < (times[index] ?? 0))) index++;
    const start = times[index - 1] ?? 0;
    const inverseGap = Math.fround(1 / Math.fround((times[index] ?? 1) - start));
    const factor = clamp01(Math.fround(Math.fround(time - start) * inverseGap));
    const weight = Math.trunc(Math.fround(factor * 255));
    for (let channel = 0; channel < 4; channel++) {
      const from = colors[index - 1]?.[channel] ?? 255;
      const to = colors[index]?.[channel] ?? from;
      out[channel] = from + (((to - from) * weight + 128) >> 8);
    }
  }
}
