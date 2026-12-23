import { Result } from 'better-result';

import { songBpmTimeToSeconds } from '../beatmap/bpm';
import type { ReplayNoteEventType } from '../replay/types';

export interface HitsoundEvent {
  time: number;
  good: boolean;
}

interface HitsoundNote {
  beat: number;
  interactable?: boolean;
  replayEndTime?: number;
  replayEventType?: ReplayNoteEventType;
}

export function buildHitsoundEvents(notes: HitsoundNote[], songBpm: number) {
  const events = notes
    .flatMap((note): HitsoundEvent[] => {
      if (note.interactable === false) return [];
      if (note.replayEventType === 0 || note.replayEventType === 3 || note.replayEventType === 4) return [];
      if (note.replayEventType === 2) {
        return [{ time: note.replayEndTime ?? songBpmTimeToSeconds(note.beat, songBpm), good: false }];
      }
      return [{ time: songBpmTimeToSeconds(note.beat, songBpm), good: true }];
    })
    .sort((left, right) => left.time - right.time);
  const collapsed: HitsoundEvent[] = [];
  for (const event of events) {
    const previous = collapsed.at(-1);
    if (previous !== undefined && Math.abs(previous.time - event.time) <= 1e-6) {
      previous.good &&= event.good;
    } else {
      collapsed.push(event);
    }
  }
  return collapsed;
}

export function firstHitsoundAfter(events: HitsoundEvent[], time: number) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((events[middle]?.time ?? Infinity) <= time) low = middle + 1;
    else high = middle;
  }
  return low;
}

const SILENCE_THRESHOLD = 0.001;
/** Real seconds of sounds planned ahead; must outlast a slow frame. */
const HITSOUND_LOOKAHEAD = 0.25;
/** A sound this much (real seconds) late after a hitch still plays at once. */
const HITSOUND_LATE_GRACE = 0.05;
/** Song time (seconds) the clock may differ from its own progress before it counts as a jump. */
const HITSOUND_JUMP_TOLERANCE = 0.05;

interface HitsoundSink {
  play(good: boolean, delay: number, id: number): void;
  cancelPending(): number | null;
}

interface HitsoundTimeline {
  duration: number;
  currentTime(): number;
  getRate(): number;
  isPlaying(): boolean;
}

/** Plans each hitsound once, HITSOUND_LOOKAHEAD ahead, and replans when the song time or the plan changes. */
export class HitsoundPlanner {
  private events: HitsoundEvent[] = [];
  private index = 0;
  // Events at or before this song time never play
  private floor = 0;
  private last: { clock: HitsoundTimeline; time: number; at: number; rate: number; offset: number } | null = null;

  constructor(private readonly sink: HitsoundSink) {}

  load(events: HitsoundEvent[], scaledOffset: number) {
    this.sink.cancelPending();
    this.events = events;
    this.floor = 0;
    this.index = firstHitsoundAfter(events, -scaledOffset);
    this.last = null;
  }

  seek(time: number, scaledOffset: number) {
    this.sink.cancelPending();
    this.floor = time;
    this.index = firstHitsoundAfter(this.events, time - scaledOffset);
    this.last = null;
  }

  /** Plans the sounds that are not started again, for a changed volume or rate. */
  replan() {
    const first = this.sink.cancelPending();
    if (first !== null) this.index = Math.min(this.index, first);
  }

  /** now: seconds, on the same time base for every frame. allowed: false plans nothing and cancels what is planned. */
  frame(clock: HitsoundTimeline, audioOffset: number, running: boolean, allowed: boolean, now: number) {
    const currentTime = clock.currentTime();
    const rate = clock.getRate();
    const scaledOffset = audioOffset * rate;
    const events = this.events;
    if (!clock.isPlaying() || !running) {
      this.sink.cancelPending();
      this.floor = currentTime - 1e-6;
      this.index = firstHitsoundAfter(events, this.floor - scaledOffset);
      this.last = null;
      return;
    }

    const last = this.last;
    if (!allowed) this.sink.cancelPending();
    if (last !== null) {
      const elapsed = (now - last.at) * last.rate;
      const jumped =
        last.clock !== clock ||
        last.offset !== audioOffset ||
        Math.abs(currentTime - (last.time + elapsed)) > HITSOUND_JUMP_TOLERANCE * rate + 0.1 * Math.abs(elapsed);
      if (jumped) {
        this.sink.cancelPending();
        this.floor = currentTime - 1e-6;
        this.index = firstHitsoundAfter(events, this.floor - scaledOffset);
      } else if (last.rate !== rate) {
        this.replan();
      }
    }

    const lateLimit = currentTime - HITSOUND_LATE_GRACE * rate;
    if (lateLimit > this.floor) {
      this.floor = lateLimit;
      this.index = Math.max(this.index, firstHitsoundAfter(events, lateLimit - scaledOffset));
    }
    const horizon = Math.min(currentTime + HITSOUND_LOOKAHEAD * rate, clock.duration);
    let index = this.index;
    while (index < events.length) {
      const event = events[index];
      if (event === undefined || event.time + scaledOffset > horizon) break;
      if (allowed && event.time + scaledOffset > this.floor) {
        this.sink.play(event.good, (event.time + scaledOffset - currentTime) / rate, index);
      }
      index++;
    }
    this.index = index;
    this.last = { clock, time: currentTime, at: now, rate, offset: audioOffset };
  }
}

interface PlannedSound {
  gain: GainNode;
  start: number;
  id: number;
}

type HitsoundAudioState =
  | { kind: 'idle' }
  | {
      kind: 'active';
      context: AudioContext;
      sounds: Map<AudioScheduledSourceNode, PlannedSound>;
      goodBuffer: AudioBuffer | null;
      badBuffer: AudioBuffer | null;
    };

export class HitsoundPlayer {
  private state: HitsoundAudioState = { kind: 'idle' };
  private volume = 1;
  private customGoodCutArrayBuffer: ArrayBuffer | null = null;
  private customBadCutArrayBuffer: ArrayBuffer | null = null;
  private bufferGeneration = 0;

  setVolume(volume: number) {
    this.volume = Math.min(Math.max(volume, 0), 1);
  }

  async setBuffers(goodBuffer: ArrayBuffer | null, badBuffer: ArrayBuffer | null) {
    const generation = ++this.bufferGeneration;
    this.customGoodCutArrayBuffer = goodBuffer;
    this.customBadCutArrayBuffer = badBuffer;
    if (this.state.kind !== 'active') return Result.ok(undefined);

    const { context } = this.state;
    this.state.goodBuffer = null;
    this.state.badBuffer = null;

    const [goodDecoded, badDecoded] = await Promise.all([
      goodBuffer === null ? Result.ok(null) : decodeHitsoundBuffer(context, goodBuffer),
      badBuffer === null ? Result.ok(null) : decodeHitsoundBuffer(context, badBuffer),
    ]);
    if (generation !== this.bufferGeneration || this.state.kind !== 'active' || this.state.context !== context) {
      return Result.ok(undefined);
    }

    if (goodDecoded.isOk()) this.state.goodBuffer = goodDecoded.value;
    if (badDecoded.isOk()) this.state.badBuffer = badDecoded.value;
    if (goodDecoded.isErr()) return Result.err(goodDecoded.error);
    if (badDecoded.isErr()) return Result.err(badDecoded.error);
    return Result.ok(undefined);
  }

  resume() {
    if (this.state.kind === 'idle') {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
      const created = Result.try(() => new AudioContext());
      if (created.isErr()) {
        console.warn('Hitsound audio could not start', created.error);
        return;
      }
      this.state = {
        kind: 'active',
        context: created.value,
        sounds: new Map(),
        goodBuffer: null,
        badBuffer: null,
      };
      void this.setBuffers(this.customGoodCutArrayBuffer, this.customBadCutArrayBuffer).then((result) => {
        if (result.isErr()) console.warn(result.error);
      });
    }
    const { context } = this.state;
    void Result.tryPromise(() => context.resume()).then((result) => {
      if (result.isErr()) console.warn('Hitsound audio could not resume', result.error);
    });
  }

  suspend() {
    if (this.state.kind !== 'active') return;
    const { context } = this.state;
    this.stop();
    void Result.tryPromise(() => context.suspend());
  }

  running() {
    return this.state.kind === 'active' && this.state.context.state === 'running';
  }

  /** id tags the sound for cancelPending. */
  play(good: boolean, delay = 0, id = 0) {
    if (this.state.kind !== 'active' || this.volume === 0) return;

    const { context, sounds, goodBuffer, badBuffer } = this.state;
    const buffer = good ? goodBuffer : badBuffer;
    const start = context.currentTime + Math.max(delay, 0);
    const gain = context.createGain();
    gain.gain.setValueAtTime((good ? 1 : 0.67) * this.volume, start);

    let source: AudioScheduledSourceNode;
    let stopAt: number | undefined;
    if (buffer !== null) {
      const bufferSource = context.createBufferSource();
      bufferSource.buffer = buffer;
      source = bufferSource;
    } else {
      const oscillator = context.createOscillator();
      oscillator.type = good ? 'sine' : 'square';
      oscillator.frequency.setValueAtTime(good ? 880 : 180, start);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + (good ? 0.035 : 0.07));
      source = oscillator;
      stopAt = start + (good ? 0.04 : 0.075);
    }

    sounds.set(source, { gain, start, id });
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      sounds.delete(source);
    };
    source.connect(gain);
    gain.connect(context.destination);
    source.start(start);
    if (stopAt !== undefined) source.stop(stopAt);
  }

  stop() {
    if (this.state.kind !== 'active') return;
    for (const [source, sound] of this.state.sounds) dropSound(source, sound);
    this.state.sounds.clear();
  }

  /** Cancels the sounds that have not started. Returns the lowest id of them, or null. */
  cancelPending() {
    if (this.state.kind !== 'active') return null;
    const { context, sounds } = this.state;
    let first: number | null = null;
    for (const [source, sound] of sounds) {
      if (sound.start <= context.currentTime) continue;
      dropSound(source, sound);
      sounds.delete(source);
      first = first === null ? sound.id : Math.min(first, sound.id);
    }
    return first;
  }

  dispose() {
    this.bufferGeneration++;
    if (this.state.kind !== 'active') return;
    const { context } = this.state;
    this.stop();
    this.state = { kind: 'idle' };
    void Result.tryPromise(() => context.close()).then((result) => {
      if (result.isErr()) console.warn('Hitsound audio could not close', result.error);
    });
  }
}

function dropSound(source: AudioScheduledSourceNode, sound: PlannedSound) {
  source.onended = null;
  Result.try(() => source.stop());
  source.disconnect();
  sound.gain.disconnect();
}

function decodeHitsoundBuffer(context: AudioContext, arrayBuffer: ArrayBuffer) {
  return Result.tryPromise({
    try: async () => {
      const decoded = await context.decodeAudioData(arrayBuffer.slice(0));
      return trimLeadingSilence(decoded, context);
    },
    catch: (cause) => new Error('Hitsound audio could not be decoded', { cause }),
  });
}

function trimLeadingSilence(buffer: AudioBuffer, context: AudioContext): AudioBuffer {
  const { numberOfChannels, sampleRate, length } = buffer;
  let startSample = 0;
  outer: for (let i = 0; i < length; i++) {
    for (let c = 0; c < numberOfChannels; c++) {
      if (Math.abs(buffer.getChannelData(c)[i] ?? 0) > SILENCE_THRESHOLD) {
        startSample = i;
        break outer;
      }
    }
  }
  if (startSample === 0) return buffer;
  const trimmedLength = length - startSample;
  const trimmed = context.createBuffer(numberOfChannels, trimmedLength, sampleRate);
  for (let c = 0; c < numberOfChannels; c++) {
    trimmed.copyToChannel(buffer.getChannelData(c).subarray(startSample), c);
  }
  return trimmed;
}
