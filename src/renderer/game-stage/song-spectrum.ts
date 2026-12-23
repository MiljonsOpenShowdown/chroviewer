// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/audio/spectrogram.rs, changed for
// WebGL2/three.js: BasicSpectrogramData.ProcessedSamples as a function of the song time
import { countFrames, LIVE_STAGE_CLOCK, type StageClock } from './stage-clock';

const BANDS = 64;
// The rate of the game's mixer
const OUTPUT_RATE = 44_100;
const WINDOW = 128;
const WINDOW_BITS = 7;
const WRITTEN_BINS = WINDOW / 2 - 1;
const GAIN = 2.5;
const IMAGINARY_BIAS = 1e-8;
const DSP_BUFFER_SIZE = 512;
const INSTANT_CHANGE_THRESHOLD = 0.1;
// The values follow the song, so a frame depends on the ones before it: this long, at this rate
const WARMUP_SECONDS = 2;
const FRAMES_PER_SECOND = 90;
const CACHED_FRAMES = 1024;
// A browser gives the song at the rate of the audio device: this filter gives back what the mixer of the game has
const FILTER_REACH = 16;
const FILTER_STEPS = 256;

const window = new Float64Array(WINDOW);
const reversed = new Uint8Array(WINDOW);
const cosines = new Float64Array(WINDOW / 2);
const sines = new Float64Array(WINDOW / 2);
for (let index = 0; index < WINDOW; index++) {
  const angle = (2 * Math.PI * index) / WINDOW;
  window[index] =
    (0.35875 - 0.48829 * Math.cos(angle) + 0.14128 * Math.cos(2 * angle) - 0.01168 * Math.cos(3 * angle)) / WINDOW;
  for (let bit = 0; bit < WINDOW_BITS; bit++) {
    if ((index & (1 << bit)) !== 0) reversed[index] = (reversed[index] ?? 0) | (1 << (WINDOW_BITS - 1 - bit));
  }
  if (index < WINDOW / 2) {
    cosines[index] = Math.cos(angle);
    sines[index] = Math.sin(angle);
  }
}
const input = new Float64Array(WINDOW);
const real = new Float64Array(WINDOW);
const imaginary = new Float64Array(WINDOW);

const filter = new Float64Array(FILTER_REACH * FILTER_STEPS + 2);
for (let index = 0; index <= FILTER_REACH * FILTER_STEPS; index++) {
  const angle = (Math.PI * index) / FILTER_STEPS;
  const fade = 0.42 + 0.5 * Math.cos(angle / FILTER_REACH) + 0.08 * Math.cos((2 * angle) / FILTER_REACH);
  filter[index] = index === 0 ? 1 : (Math.sin(angle) / angle) * fade;
}

export class SongSpectrum {
  private readonly targets = new Float32Array(CACHED_FRAMES * BANDS);
  private readonly cachedTimes = new Float64Array(CACHED_FRAMES).fill(Number.NaN);

  /** `samples`: the first channel of the song. */
  constructor(
    private readonly samples: Float32Array,
    private readonly rate: number,
    private readonly clock: StageClock = LIVE_STAGE_CLOCK,
  ) {}

  withClock(clock: StageClock) {
    return new SongSpectrum(this.samples, this.rate, clock);
  }

  /** Writes the 64 bands at a song time. */
  read(seconds: number, output: Float32Array) {
    output.fill(0);
    const { frames, speed } = this.clock;
    const now = Math.fround(seconds);
    const grid = Math.fround(speed / FRAMES_PER_SECOND);
    const warmup = WARMUP_SECONDS * speed;
    // Without recorded frames at this time, frames at a steady rate
    const recorded = now >= (frames[0] ?? Infinity) && now <= (frames.at(-1) ?? -Infinity);
    const last = recorded ? countFrames(frames, now, true) - 1 : Math.floor(now / grid);
    const first = recorded
      ? Math.max(Math.min(countFrames(frames, now - warmup, true), last), last - CACHED_FRAMES + 1, 0)
      : last - Math.ceil(warmup / grid);
    let previous = recorded ? (frames[first - 1] ?? (frames[first] ?? 0) - grid) : (first - 1) * grid;
    for (let frame = first; frame <= last; frame++) {
      const time = recorded ? (frames[frame] ?? 0) : Math.fround(frame * grid);
      const delta = Math.max((time - previous) / speed, 0);
      const rise = Math.min(delta * 8, 1);
      const fall = Math.min(delta * 4, 1);
      previous = time;
      const slot = ((frame % CACHED_FRAMES) + CACHED_FRAMES) % CACHED_FRAMES;
      const offset = slot * BANDS;
      if (this.cachedTimes[slot] !== time) {
        this.analyse(time, offset);
        this.cachedTimes[slot] = time;
      }
      for (let band = 0; band < BANDS; band++) {
        const current = output[band] ?? 0;
        const target = this.targets[offset + band] ?? 0;
        const difference = target - current;
        output[band] =
          difference > INSTANT_CHANGE_THRESHOLD ? target : current + difference * (difference > 0 ? rise : fall);
      }
    }
  }

  /** The song at a position between two samples. */
  private sampleAt(position: number, bandwidth: number) {
    const start = Math.floor(position);
    if (bandwidth === 0) {
      const from = this.samples[start] ?? 0;
      return from + ((this.samples[start + 1] ?? 0) - from) * (position - start);
    }
    const reach = Math.ceil(FILTER_REACH / bandwidth);
    let sum = 0;
    for (let index = start - reach + 1; index <= start + reach; index++) {
      const place = Math.abs(index - position) * bandwidth * FILTER_STEPS;
      const step = Math.floor(place);
      if (step >= FILTER_REACH * FILTER_STEPS) continue;
      const from = filter[step] ?? 0;
      sum += (this.samples[index] ?? 0) * (from + ((filter[step + 1] ?? 0) - from) * (place - step));
    }
    return sum * bandwidth;
  }

  private analyse(seconds: number, offset: number) {
    const { speed } = this.clock;
    const written = Math.ceil(((seconds / speed) * OUTPUT_RATE) / DSP_BUFFER_SIZE) * DSP_BUFFER_SIZE;
    const step = (speed * this.rate) / OUTPUT_RATE;
    const first = (written - WINDOW) * step;
    // The game reads its own file without a filter, so only the change of the rate gets one
    const bandwidth = this.rate === OUTPUT_RATE ? 0 : Math.min(OUTPUT_RATE / this.rate, 1);
    for (let index = 0; index < WINDOW; index++) {
      input[index] = this.sampleAt(first + index * step, bandwidth) * (window[index] ?? 0);
    }
    for (let index = 0; index < WINDOW; index++) real[index] = input[reversed[index] ?? 0] ?? 0;
    imaginary.fill(IMAGINARY_BIAS);
    for (let size = 2; size <= WINDOW; size *= 2) {
      const half = size / 2;
      const stride = WINDOW / size;
      for (let start = 0; start < WINDOW; start += size) {
        for (let index = 0; index < half; index++) {
          const cosine = cosines[index * stride] ?? 0;
          const sine = sines[index * stride] ?? 0;
          const even = start + index;
          const odd = even + half;
          const [oddReal, oddImaginary] = [real[odd] ?? 0, imaginary[odd] ?? 0];
          const [evenReal, evenImaginary] = [real[even] ?? 0, imaginary[even] ?? 0];
          const turnedReal = oddReal * cosine + oddImaginary * sine;
          const turnedImaginary = oddImaginary * cosine - oddReal * sine;
          real[odd] = evenReal - turnedReal;
          imaginary[odd] = evenImaginary - turnedImaginary;
          real[even] = evenReal + turnedReal;
          imaginary[even] = evenImaginary + turnedImaginary;
        }
      }
    }
    for (let band = 0; band < BANDS; band++) {
      const level = band < WRITTEN_BINS ? Math.min(Math.hypot(real[band] ?? 0, imaginary[band] ?? 0) * GAIN, 1) : 0;
      this.targets[offset + band] = Math.log(level + 1) * (band + 1);
    }
  }
}
