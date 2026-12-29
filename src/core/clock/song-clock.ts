import { Result } from 'better-result';

import { secondsToSongBpmTime } from '../beatmap/bpm';
import {
  createTransport,
  songTimeAt,
  transportPause,
  transportPlay,
  transportSeek,
  transportSetRate,
} from './transport';

export interface LoopWindow {
  start: number;
  end: number;
}

export function loopWindow(center: number, length: number, duration: number): LoopWindow {
  const start = Math.min(Math.max(center - length / 2, 0), Math.max(duration - length, 0));
  return { start, end: Math.min(start + length, duration) };
}

/** The first channel of the decoded song. A clock always gives the same object. */
export interface SongAudio {
  samples: Float32Array;
  right?: Float32Array;
  rate: number;
}

export interface SongClock {
  duration: number;
  /** Null for a clock without audio. */
  songAudio(): SongAudio | null;
  audioBlocked(): boolean;
  isPlaying(): boolean;
  getRate(): number;
  currentTime(): number;
  currentBeat(): number;
  play(): void;
  pause(): void;
  seek(songTime: number): void;
  correctDrift(songTime: number): void;
  setRate(rate: number): void;
  setVolume(volume: number): void;
  //volume: a gain (0 to 1) and a low-pass cutoff in Hz (null: fully open), ramped in rampSeconds.
  setEffects(volume: number, lowpassHz: number | null, rampSeconds: number): void;
  setAudioOffset(offset: number): void;
  setLoop(loop: LoopWindow | null): void;
  getLoop(): LoopWindow | null;
  unlockAudio(): Promise<boolean>;
  dispose(): void;
}

export interface ClockDriver {
  now(): number;
  songAudio?(): SongAudio;
  start?(songTime: number, rate: number, audioOffset: number): void;
  stop?(): void;
  setRate?(rate: number): void;
  setVolume?(volume: number): void;
  setEffects?(volume: number, lowpassHz: number | null, rampSeconds: number): void;
  audioBlocked?(): boolean;
  unlockAudio?(): Promise<boolean>;
  dispose?(): void;
}

export function createClock(duration: number, songBpm: number, driver: ClockDriver): SongClock {
  let state = createTransport();
  let audioOffset = 0;
  let playbackRate = state.rate;
  let loop: LoopWindow | null = null;

  const clamp = (songTime: number) => Math.min(Math.max(songTime, 0), duration);

  function restartDriver(songTime: number) {
    driver.start?.(songTime, state.rate, audioOffset);
  }

  function syncEnd() {
    if (!state.playing) return;
    const now = driver.now();
    const songTime = songTimeAt(state, now);
    if (loop !== null && songTime >= loop.end) {
      const wrapped = loop.start + ((songTime - loop.start) % (loop.end - loop.start));
      state = transportSeek(state, now, wrapped);
      restartDriver(wrapped);
    } else if (songTime >= duration) {
      state = transportSeek(transportPause(state, now), now, duration);
      driver.stop?.();
    }
  }

  function currentTime() {
    syncEnd();
    return clamp(songTimeAt(state, driver.now()));
  }

  return {
    duration,
    songAudio: () => driver.songAudio?.() ?? null,
    audioBlocked: () => driver.audioBlocked?.() ?? false,
    isPlaying: () => {
      syncEnd();
      return state.playing;
    },
    getRate: () => state.rate,
    currentTime,
    currentBeat: () => secondsToSongBpmTime(currentTime(), songBpm),
    play: () => {
      syncEnd();
      if (state.playing) return;
      const next = transportPlay(state, driver.now());
      state = next;
      if (next.playing) driver.start?.(next.anchorSongTime, next.rate, audioOffset);
    },
    pause: () => {
      if (!state.playing) return;
      state = transportPause(state, driver.now());
      state = transportSetRate(state, driver.now(), playbackRate);
      driver.stop?.();
    },
    seek: (songTime: number) => {
      const target = clamp(songTime);
      state = transportSetRate(state, driver.now(), playbackRate);
      state = transportSeek(state, driver.now(), target);
      if (state.playing) restartDriver(target);
    },
    setRate: (rate: number) => {
      playbackRate = rate;
      const next = transportSetRate(state, driver.now(), rate);
      state = next;
      if (!next.playing) return;
      if (audioOffset === 0) driver.setRate?.(rate);
      else restartDriver(next.anchorSongTime);
    },
    correctDrift: (songTime: number) => {
      if (!Number.isFinite(songTime) || !state.playing) return;
      const now = driver.now();
      const error = clamp(songTime) - clamp(songTimeAt(state, now));
      // Preserve a continuous, forward-moving clock and the existing audio
      // source. Repeated sync observations must never become repeated seeks.
      const correction = Math.abs(error) <= 0.01 ? 0 : Math.min(0.05, Math.max(-0.05, error / 2));
      const rate = playbackRate * (1 + correction);
      if (rate === state.rate) return;
      state = transportSetRate(state, now, rate);
      driver.setRate?.(rate);
    },
    setVolume: (volume: number) => {
      driver.setVolume?.(Math.min(Math.max(volume, 0), 1));
    },
    setEffects: (volume: number, lowpassHz: number | null, rampSeconds: number) => {
      driver.setEffects?.(Math.min(Math.max(volume, 0), 1), lowpassHz, Math.max(rampSeconds, 0));
    },
    setAudioOffset: (offset: number) => {
      if (offset === audioOffset) return;
      audioOffset = offset;
      if (state.playing) restartDriver(clamp(songTimeAt(state, driver.now())));
    },
    setLoop: (next) => {
      loop = next !== null && next.end > next.start ? next : null;
    },
    getLoop: () => loop,
    unlockAudio: async () => {
      const wasBlocked = driver.audioBlocked?.() ?? false;
      const unlocked = (await driver.unlockAudio?.()) ?? true;
      if (wasBlocked && unlocked && state.playing) restartDriver(clamp(songTimeAt(state, driver.now())));
      return unlocked;
    },
    dispose: () => {
      if (state.playing) state = transportPause(state, driver.now());
      driver.stop?.();
      driver.dispose?.();
    },
  };
}

export function createSilentClock(
  duration: number,
  songBpm: number,
  now: () => number = () => performance.now() / 1000,
): SongClock {
  return createClock(duration, songBpm, { now });
}

export interface AudioClockOptions {
  audioData: ArrayBuffer;
  songBpm: number;
  volume?: number;
  context?: AudioContext;
}

/** Moves a param from its current value (also mid-ramp) to value over seconds, without a jump. */
function rampParam(param: AudioParam, value: number, now: number, seconds: number, exponential: boolean) {
  const current = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(current, now);
  if (seconds <= 0 || current === value) param.setValueAtTime(value, now);
  else if (exponential) param.exponentialRampToValueAtTime(value, now + seconds);
  else param.linearRampToValueAtTime(value, now + seconds);
}

type AudioPlaybackState = { kind: 'idle' } | { kind: 'playing'; source: AudioBufferSourceNode } | { kind: 'disposed' };

export async function createAudioClock({ audioData, songBpm, volume = 1, context }: AudioClockOptions) {
  const ownsContext = context === undefined;
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  const ctx = context ?? new AudioContext();
  const decoded = await decodeAudio(ctx, audioData);
  if (decoded.isErr()) {
    if (ownsContext) void ctx.close();
    return decoded;
  }
  const buffer = decoded.value;
  const gain = ctx.createGain();
  gain.gain.value = Math.min(Math.max(volume, 0), 1);
  // Song-only effects (setEffects): source -> volume -> effects gain -> low-pass -> output
  const effectsGain = ctx.createGain();
  const lowpass = ctx.createBiquadFilter();
  const openFrequency = ctx.sampleRate / 2;
  lowpass.type = 'lowpass';
  lowpass.frequency.value = openFrequency;
  gain.connect(effectsGain);
  effectsGain.connect(lowpass);
  lowpass.connect(ctx.destination);
  let playback: AudioPlaybackState = { kind: 'idle' };
  let output: 'locked' | 'live' | 'parked' = 'locked';
  let songAudio: SongAudio | null = null;

  function park() {
    output = 'parked';
    void Result.tryPromise(() => ctx.suspend());
  }

  function stopSource() {
    if (playback.kind !== 'playing') return;
    const active = playback.source;
    playback = { kind: 'idle' };
    active.onended = null;
    Result.try(() => active.stop());
    active.disconnect();
  }

  const driver: ClockDriver = {
    now: () => performance.now() / 1000,
    songAudio: () =>
      (songAudio ??= {
        samples: buffer.getChannelData(0),
        right: buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : undefined,
        rate: buffer.sampleRate,
      }),
    audioBlocked: () => output !== 'parked' && ctx.state !== 'running',
    start: (songTime, rate, audioOffset) => {
      if (playback.kind === 'disposed') return;
      stopSource();
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      source.connect(gain);
      source.onended = () => {
        source.disconnect();
        if (playback.kind === 'playing' && playback.source === source) playback = { kind: 'idle' };
      };
      playback = { kind: 'playing', source };
      const requestedAt = driver.now();
      const begin = () => {
        output = 'live';
        const audioTime = songTime + (driver.now() - requestedAt) * rate - audioOffset * rate;
        source.start(
          ctx.currentTime + Math.max(-audioTime / rate, 0),
          Math.min(Math.max(audioTime, 0), buffer.duration),
        );
      };
      if (output === 'live' && ctx.state === 'running') {
        begin();
        return;
      }
      void Result.tryPromise(() => ctx.resume()).then((resumed) => {
        if (resumed.isErr() || playback.kind === 'disposed') return;
        if (playback.kind === 'idle') park();
        else if (playback.source === source) begin();
      });
    },
    stop: () => {
      stopSource();
      if (output === 'live') park();
    },
    setRate: (rate) => {
      if (playback.kind === 'playing') playback.source.playbackRate.value = rate;
    },
    setVolume: (nextVolume) => {
      if (playback.kind !== 'disposed') gain.gain.setValueAtTime(nextVolume, ctx.currentTime);
    },
    setEffects: (nextVolume, lowpassHz, rampSeconds) => {
      if (playback.kind === 'disposed') return;
      const frequency = lowpassHz === null ? openFrequency : Math.min(Math.max(lowpassHz, 20), openFrequency);
      rampParam(effectsGain.gain, nextVolume, ctx.currentTime, rampSeconds, false);
      // Exponential, so the cutoff sweeps evenly by ear
      rampParam(lowpass.frequency, frequency, ctx.currentTime, rampSeconds, true);
    },
    unlockAudio: async () => {
      if (playback.kind === 'disposed') return false;
      if (output === 'parked') return true;
      await ctx.resume();
      if (ctx.state !== 'running') return false;
      if (playback.kind === 'idle') park();
      return true;
    },
    dispose: () => {
      if (playback.kind === 'disposed') return;
      stopSource();
      playback = { kind: 'disposed' };
      gain.disconnect();
      effectsGain.disconnect();
      lowpass.disconnect();
      if (ownsContext) void ctx.close();
    },
  };

  if (ctx.state === 'running') park();
  return Result.ok(createClock(buffer.duration, songBpm, driver));
}

/** The first channel of a song, at the rate of the game's mixer, without an audio device. */
export async function decodeSongAudio(audioData: ArrayBuffer) {
  const decoded = await decodeAudio(new OfflineAudioContext(1, 1, 44_100), audioData);
  // A copy, so the other channels can go
  return decoded.map((buffer): SongAudio => ({
    samples: buffer.getChannelData(0).slice(),
    right: buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : undefined,
    rate: buffer.sampleRate,
  }));
}

async function decodeAudio(ctx: BaseAudioContext, audioData: ArrayBuffer) {
  const native = await Result.tryPromise(() => ctx.decodeAudioData(audioData.slice(0)));
  if (native.isOk() || !isOggAudio(audioData)) return native;
  return decodeOggVorbis(ctx, audioData);
}

function isOggAudio(audioData: ArrayBuffer) {
  const signature = new Uint8Array(audioData, 0, Math.min(audioData.byteLength, 4));
  return signature[0] === 0x4f && signature[1] === 0x67 && signature[2] === 0x67 && signature[3] === 0x53;
}

/**
 * An Ogg Vorbis file's length in seconds without decoding it: the last page's
 * granule position (samples) over the identification header's sample rate.
 * Null for anything else, so silent clocks can match the audio clock's length.
 */
export function oggVorbisDuration(audioData: ArrayBuffer): number | null {
  if (!isOggAudio(audioData) || audioData.byteLength < 27) return null;
  const bytes = new Uint8Array(audioData);
  const view = new DataView(audioData);
  // The first page holds only the identification header: 0x01 "vorbis"
  const packet = 27 + (bytes[26] ?? 0);
  if (packet + 16 > bytes.length || bytes[packet] !== 0x01) return null;
  if (String.fromCharCode(...bytes.subarray(packet + 1, packet + 7)) !== 'vorbis') return null;
  const sampleRate = view.getUint32(packet + 12, true);
  if (sampleRate === 0) return null;
  // The last page with a granule position (-1 means no packet ends on it)
  for (let page = bytes.length - 27; page > 0; page--) {
    if (bytes[page] !== 0x4f || bytes[page + 1] !== 0x67 || bytes[page + 2] !== 0x67 || bytes[page + 3] !== 0x53)
      continue;
    if (bytes[page + 4] !== 0) continue;
    const granule = view.getBigInt64(page + 6, true);
    if (granule > 0n) return Number(granule) / sampleRate;
  }
  return null;
}

async function decodeOggVorbis(ctx: BaseAudioContext, audioData: ArrayBuffer) {
  return Result.tryPromise(async () => {
    const { OggVorbisDecoderWebWorker } = await import('@wasm-audio-decoders/ogg-vorbis');
    const decoder = new OggVorbisDecoderWebWorker();
    try {
      await decoder.ready;
      const decoded = await decoder.decodeFile(new Uint8Array(audioData));
      const buffer = ctx.createBuffer(decoded.channelData.length, decoded.samplesDecoded, decoded.sampleRate);
      for (const [channel, channelData] of decoded.channelData.entries()) {
        buffer.getChannelData(channel).set(channelData);
      }
      return buffer;
    } finally {
      await decoder.free();
    }
  });
}
