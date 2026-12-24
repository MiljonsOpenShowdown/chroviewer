import { eulerFromQuaternion, quaternionFromEuler, sampleRotation, type PointSampleContext } from './point-definition';

interface SmoothState {
  songBpmTime: number;
  values: number[];
}

export class HeckBaseProviderRuntime implements PointSampleContext {
  private readonly smooth = new Map<string, SmoothState>();

  constructor(
    private readonly raw: (name: string, songBpmTime: number) => readonly number[] | undefined,
    private readonly secondsAt: (songBpmTime: number) => number,
  ) {}

  baseProvider(name: string, songBpmTime: number) {
    const [base = '', ...modifiers] = name.split('.');
    const values = this.raw(base, songBpmTime);
    if (values === undefined) return undefined;
    let result = [...values];
    let key = base;
    let rotation = base.endsWith('Rotation');
    for (const modifier of modifiers) {
      key += `.${modifier}`;
      if (modifier.startsWith('s')) {
        const multiplier = Number.parseFloat(modifier.slice(1).replace('_', '.'));
        if (!Number.isFinite(multiplier)) continue;
        result = this.smoothed(key, result, songBpmTime, multiplier, rotation);
        continue;
      }
      result = Array.from(modifier).map((component) => result['xyzw'.indexOf(component)] ?? 0);
      rotation = false;
    }
    return result;
  }

  reset() {
    this.smooth.clear();
  }

  private smoothed(key: string, source: readonly number[], songBpmTime: number, multiplier: number, rotation: boolean) {
    const state = this.smooth.get(key);
    if (state === undefined || songBpmTime < state.songBpmTime || state.values.length !== source.length) {
      const values = [...source];
      this.smooth.set(key, { songBpmTime, values });
      return values;
    }
    if (songBpmTime === state.songBpmTime) return state.values;
    const delta = this.secondsAt(songBpmTime) - this.secondsAt(state.songBpmTime);
    state.values = towards(state.values, source, Math.min(Math.max(delta * multiplier, 0), 1), rotation);
    state.songBpmTime = songBpmTime;
    return state.values;
  }
}

/** One smoothing step; rotations are Euler degrees and turn the short way. */
function towards(previous: readonly number[], source: readonly number[], amount: number, rotation: boolean) {
  if (rotation && previous.length === 3 && source.length === 3) {
    const value = sampleRotation(
      [
        { value: quaternionFromEuler([previous[0] ?? 0, previous[1] ?? 0, previous[2] ?? 0]), time: 0 },
        { value: quaternionFromEuler([source[0] ?? 0, source[1] ?? 0, source[2] ?? 0]), time: 1 },
      ],
      amount,
    );
    return value === undefined ? [...source] : [...eulerFromQuaternion(value)];
  }
  return previous.map((value, index) => value + ((source[index] ?? 0) - value) * amount);
}

/** The fixed step of the windowed smoothing, in place of the game's frames. */
const SMOOTH_STEPS_PER_SECOND = 60;
/** The window ends where the start has e^-7 of its weight left, or here. */
const SMOOTH_WINDOW_MAX = 10;

/**
 * Base providers for samplers that read any beat in any order. .sN is folded from the raw values over a window before
 * the beat instead of from the last call, so a value depends on the beat alone.
 */
export class HeckWindowBaseProviders implements PointSampleContext {
  // for the reads of one synchronous frame: the raw values may change after it
  private readonly cache = new Map<string, readonly number[] | undefined>();

  constructor(
    private readonly raw: (name: string, songBpmTime: number) => readonly number[] | undefined,
    private readonly secondsAt: (songBpmTime: number) => number,
    private readonly beatAt: (seconds: number) => number,
  ) {}

  baseProvider(name: string, songBpmTime: number): readonly number[] | undefined {
    const key = `${name}@${String(songBpmTime)}`;
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.cache.size === 0) queueMicrotask(() => this.cache.clear());
    const value = this.read(name, songBpmTime);
    this.cache.set(key, value);
    return value;
  }

  private read(name: string, songBpmTime: number) {
    const dot = name.lastIndexOf('.');
    if (dot < 0) return this.raw(name, songBpmTime);
    const prefix = name.slice(0, dot);
    const modifier = name.slice(dot + 1);
    if (!modifier.startsWith('s')) {
      const values = this.baseProvider(prefix, songBpmTime);
      return values && Array.from(modifier).map((component) => values['xyzw'.indexOf(component)] ?? 0);
    }
    const multiplier = Number.parseFloat(modifier.slice(1).replace('_', '.'));
    if (!Number.isFinite(multiplier)) return this.baseProvider(prefix, songBpmTime);
    return this.smoothed(prefix, songBpmTime, multiplier);
  }

  private smoothed(prefix: string, songBpmTime: number, multiplier: number) {
    const [base = '', ...modifiers] = prefix.split('.');
    const rotation = base.endsWith('Rotation') && modifiers.every((modifier) => modifier.startsWith('s'));
    const seconds = this.secondsAt(songBpmTime);
    const window = multiplier > 0 ? Math.min(7 / multiplier, SMOOTH_WINDOW_MAX) : SMOOTH_WINDOW_MAX;
    // steps on a grid of the song, so that neighbouring beats fold the same samples
    const last = Math.floor(seconds * SMOOTH_STEPS_PER_SECOND);
    const amount = Math.min(Math.max(multiplier / SMOOTH_STEPS_PER_SECOND, 0), 1);
    let result: readonly number[] | undefined;
    for (let step = Math.ceil((seconds - window) * SMOOTH_STEPS_PER_SECOND); step <= last; step++) {
      const source = this.baseProvider(prefix, this.beatAt(step / SMOOTH_STEPS_PER_SECOND));
      if (source === undefined) return undefined;
      result = result === undefined ? source : towards(result, source, amount, rotation);
    }
    const source = this.baseProvider(prefix, songBpmTime);
    if (source === undefined || result === undefined) return source;
    const rest = Math.min(Math.max((seconds - last / SMOOTH_STEPS_PER_SECOND) * multiplier, 0), 1);
    return towards(result, source, rest, rotation);
  }
}
