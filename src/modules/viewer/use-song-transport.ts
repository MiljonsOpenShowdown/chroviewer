import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

import { songBpmTimeToSeconds } from '../../core/beatmap/bpm';
import type { HitsoundEvent } from '../../core/clock/hitsounds';
import {
  createAudioClock,
  createSilentClock,
  loopWindow,
  oggVorbisDuration,
  type SongClock,
} from '../../core/clock/song-clock';
import type { LightshowMode } from '../../core/lighting/basic-light';
import type { ViewerSettings } from '../../core/viewer-settings';
import { acquireSongSamples } from './song-samples';
import { useHitsoundPlayback } from './use-hitsound-playback';

interface LoadSongOptions {
  audioEnabled: boolean;
  audioData: ArrayBuffer | null;
  fallbackDuration: number;
  hitsoundEvents: HitsoundEvent[];
  onAudioDecodeError: () => void;
  shouldCommit?: () => boolean;
  songBpm: number;
  volume: number;
}

function createTransportTime() {
  let time = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => time,
    set: (next: number) => {
      if (next === time) return;
      time = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type TransportTime = ReturnType<typeof createTransportTime>;

export function useTransportTime(time: TransportTime) {
  return useSyncExternalStore(time.subscribe, time.get, time.get);
}

interface UseSongTransportOptions {
  lightshowModeRef: RefObject<LightshowMode>;
  settings: ViewerSettings;
  settingsRef: RefObject<ViewerSettings>;
}

interface RetainedAudioSource {
  audioData: ArrayBuffer | null;
  hitsoundEvents: HitsoundEvent[];
  onAudioDecodeError: () => void;
  songBpm: number;
}

export function useSongTransport({ lightshowModeRef, settings, settingsRef }: UseSongTransportOptions) {
  const clockRef = useRef<SongClock | null>(null);
  const autoplayRef = useRef(false);
  const loadGenerationRef = useRef(0);
  const audioSwitchGenerationRef = useRef(0);
  const audioActiveRef = useRef(false);
  const audioProcessingEnabledRef = useRef(settings.masterVolume > 0);
  const transitionGainRef = useRef(1);
  const transitionFadeGenerationRef = useRef(0);
  const retainedAudioRef = useRef<RetainedAudioSource | null>(null);
  const mutedSamplesRef = useRef<ReturnType<typeof acquireSongSamples> | null>(null);
  // Song effects (setAudioEffects), kept for every clock this transport creates
  const audioEffectsRef = useRef<{ volume: number; lowpassHz: number | null }>({ volume: 1, lowpassHz: null });
  const songBpmRef = useRef(120);
  const [duration, setDuration] = useState(0);
  const [time] = useState(createTransportTime);
  const [started, setStarted] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [beatStepNumerator, setBeatStepNumerator] = useState(1);
  const [beatStepDenominator, setBeatStepDenominator] = useState(4);
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [looping, setLoopingState] = useState(false);
  // songVolume() reads this, so transition fades keep the song silent while a slow motion loop plays
  const loopingRef = useRef(false);
  const endedSnapshot = () => duration > 0 && time.get() >= duration && !playing;
  const ended = useSyncExternalStore(time.subscribe, endedSnapshot, endedSnapshot);
  const muted = looping || settings.masterMuted;
  const hitsounds = useHitsoundPlayback({
    enabled: settings.masterVolume > 0,
    audioOffset: settings.audioOffsetMs / 1000,
    clockRef,
    lightshowModeRef,
    settingsRef,
    volume: muted ? 0 : settings.masterVolume * settings.hitsoundVolume,
    hitsoundPreset: settings.hitsoundPreset,
    customGoodHitsound: settings.customGoodHitsound,
    customBadHitsound: settings.customBadHitsound,
  });
  const hitsoundsRef = useRef(hitsounds);
  hitsoundsRef.current = hitsounds;

  useEffect(() => {
    applyTransitionGain(transitionGainRef.current);
  }, [muted, settings.masterVolume, settings.songMuted, settings.songVolume]);

  useEffect(() => {
    clockRef.current?.setAudioOffset(settings.audioOffsetMs / 1000);
  }, [settings.audioOffsetMs]);

  useEffect(() => {
    const enabled = settings.masterVolume > 0;
    if (enabled === audioProcessingEnabledRef.current) return;
    audioProcessingEnabledRef.current = enabled;
    void setAudioProcessingEnabled(enabled);
  }, [settings.masterVolume]);

  useEffect(() => {
    let interval: number | null = null;

    function updateTransportState() {
      const clock = clockRef.current;
      if (clock === null) return;
      const currentSettings = settingsRef.current;
      time.set(clock.currentTime());
      setPlaying(clock.isPlaying());
      setAudioBlocked(
        autoplayRef.current &&
          !currentSettings.masterMuted &&
          !currentSettings.songMuted &&
          currentSettings.masterVolume > 0 &&
          currentSettings.songVolume > 0 &&
          clock.isPlaying() &&
          clock.audioBlocked(),
      );
    }

    function stopPolling() {
      if (interval === null) return;
      window.clearInterval(interval);
      interval = null;
    }

    function startPolling() {
      if (interval !== null || document.hidden) return;
      updateTransportState();
      interval = window.setInterval(updateTransportState, 100);
    }

    function handleVisibilityChange() {
      if (document.hidden) stopPolling();
      else startPolling();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    startPolling();
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(
    () => () => {
      disposeClock();
      releaseMutedSamples();
    },
    [],
  );

  function disposeClock() {
    clockRef.current?.dispose();
    clockRef.current = null;
  }

  function releaseMutedSamples() {
    mutedSamplesRef.current?.release();
    mutedSamplesRef.current = null;
  }

  /** The decoded song, also while the clock is silent. `wanted`: whether something moves with it at the moment. */
  function songAudio(wanted: boolean) {
    const clock = clockRef.current;
    const audio = clock?.songAudio() ?? null;
    const audioData = retainedAudioRef.current?.audioData ?? null;
    if (!wanted || clock === null || audio !== null || audioData === null) {
      releaseMutedSamples();
      return audio;
    }
    mutedSamplesRef.current ??= acquireSongSamples(audioData);
    return mutedSamplesRef.current.audio();
  }

  function resetPlayback(nextDuration: number) {
    autoplayRef.current = false;
    setLooping(false);
    setDuration(nextDuration);
    time.set(0);
    setStarted(false);
    setAudioBlocked(false);
    setPlaying(false);
  }

  function setLooping(next: boolean) {
    loopingRef.current = next;
    setLoopingState(next);
  }

  function songVolume(gain = transitionGainRef.current) {
    const currentSettings = settingsRef.current;
    return currentSettings.masterMuted || currentSettings.songMuted || loopingRef.current
      ? 0
      : currentSettings.masterVolume * currentSettings.songVolume * gain;
  }

  function applyTransitionGain(gain: number) {
    const clamped = Math.min(Math.max(gain, 0), 1);
    transitionGainRef.current = clamped;
    clockRef.current?.setVolume(songVolume(clamped));
    hitsoundsRef.current.setTransitionGain(clamped);
  }

  function setTransitionGain(gain: number) {
    transitionFadeGenerationRef.current++;
    applyTransitionGain(gain);
  }

  function fadeTransitionGain(target: number, durationMs: number) {
    const generation = ++transitionFadeGenerationRef.current;
    const from = transitionGainRef.current;
    const to = Math.min(Math.max(target, 0), 1);
    if (durationMs <= 0 || from === to) {
      applyTransitionGain(to);
      return Promise.resolve(true);
    }
    const startedAt = performance.now();
    return new Promise<boolean>((resolve) => {
      function step(now: number) {
        if (generation !== transitionFadeGenerationRef.current) {
          resolve(false);
          return;
        }
        const progress = Math.min(1, Math.max(0, (now - startedAt) / durationMs));
        const eased = progress * progress * (3 - 2 * progress);
        applyTransitionGain(from + (to - from) * eased);
        if (progress >= 1) resolve(true);
        else requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });
  }

  function clear() {
    loadGenerationRef.current++;
    audioSwitchGenerationRef.current++;
    audioActiveRef.current = false;
    retainedAudioRef.current = null;
    releaseMutedSamples();
    hitsounds.clear();
    disposeClock();
    resetPlayback(0);
  }

  async function load(options: LoadSongOptions) {
    const generation = ++loadGenerationRef.current;
    audioSwitchGenerationRef.current++;
    songBpmRef.current = options.songBpm;
    releaseMutedSamples();
    retainedAudioRef.current = {
      audioData: options.audioData,
      hitsoundEvents: options.hitsoundEvents,
      onAudioDecodeError: options.onAudioDecodeError,
      songBpm: options.songBpm,
    };
    let clock: SongClock;
    let audioDecodeFailed = false;
    const audioData = options.audioEnabled ? options.audioData : null;
    if (audioData === null) {
      // Muted (e.g. a multiview tile without the audio): the song's own length,
      // so it plays out to the end like the tile with the audio
      const songLength = options.audioData === null ? null : oggVorbisDuration(options.audioData);
      clock = createSilentClock(songLength ?? options.fallbackDuration, options.songBpm);
    } else {
      const result = await createAudioClock({
        audioData,
        songBpm: options.songBpm,
        volume: options.volume,
      });
      if (result.isErr()) {
        clock = createSilentClock(options.fallbackDuration, options.songBpm);
        audioDecodeFailed = true;
      } else {
        clock = result.value;
      }
    }
    if (generation !== loadGenerationRef.current || options.shouldCommit?.() === false) {
      clock.dispose();
      return null;
    }
    const audioStillEnabled = settingsRef.current.masterVolume > 0;
    if (!audioStillEnabled && audioData !== null && !audioDecodeFailed) {
      clock.dispose();
      clock = createSilentClock(clock.duration, options.songBpm);
    }
    audioActiveRef.current = audioStillEnabled && audioData !== null && !audioDecodeFailed;
    disposeClock();
    if (audioDecodeFailed) options.onAudioDecodeError();
    clock.setAudioOffset(settingsRef.current.audioOffsetMs / 1000);
    clock.setRate(playbackRate);
    clock.setVolume(
      settingsRef.current.masterMuted || settingsRef.current.songMuted
        ? 0
        : settingsRef.current.masterVolume * settingsRef.current.songVolume * transitionGainRef.current,
    );
    clock.setEffects(audioEffectsRef.current.volume, audioEffectsRef.current.lowpassHz, 0);
    clockRef.current = clock;
    hitsounds.load(audioActiveRef.current ? options.hitsoundEvents : []);
    resetPlayback(clock.duration);
    return clock;
  }

  async function setAudioProcessingEnabled(enabled: boolean) {
    const generation = ++audioSwitchGenerationRef.current;
    const current = clockRef.current;
    if (!enabled) {
      hitsoundsRef.current.disable();
      setAudioBlocked(false);
      if (current === null || !audioActiveRef.current) return;
      const silent = createSilentClock(current.duration, songBpmRef.current);
      copyClockState(current, silent);
      clockRef.current = silent;
      audioActiveRef.current = false;
      current.dispose();
      return;
    }

    if (current === null || audioActiveRef.current) return;
    const source = retainedAudioRef.current;
    if (source?.audioData === null || source?.audioData === undefined) return;
    const currentSettings = settingsRef.current;
    const result = await createAudioClock({
      audioData: source.audioData,
      songBpm: source.songBpm,
      volume:
        currentSettings.masterMuted || currentSettings.songMuted
          ? 0
          : currentSettings.masterVolume * currentSettings.songVolume * transitionGainRef.current,
    });
    if (
      generation !== audioSwitchGenerationRef.current ||
      retainedAudioRef.current !== source ||
      settingsRef.current.masterVolume === 0
    ) {
      if (result.isOk()) result.value.dispose();
      return;
    }
    if (result.isErr()) {
      source.onAudioDecodeError();
      return;
    }
    const previous = clockRef.current;
    if (previous === null) {
      result.value.dispose();
      return;
    }
    copyClockState(previous, result.value);
    result.value.setEffects(audioEffectsRef.current.volume, audioEffectsRef.current.lowpassHz, 0);
    clockRef.current = result.value;
    audioActiveRef.current = true;
    previous.dispose();
    setDuration(result.value.duration);
    hitsoundsRef.current.load(source.hitsoundEvents);
    hitsoundsRef.current.seek(result.value.currentTime());
    if (result.value.isPlaying() && settingsRef.current.hitsounds) hitsoundsRef.current.resume();
  }

  function copyClockState(source: SongClock, target: SongClock) {
    const time = source.currentTime();
    const wasPlaying = source.isPlaying();
    target.setRate(source.getRate());
    target.setAudioOffset(settingsRef.current.audioOffsetMs / 1000);
    target.seek(time);
    if (wasPlaying) target.play();
  }

  function play({ autoplay = false }: { autoplay?: boolean } = {}) {
    const clock = clockRef.current;
    if (clock === null) return undefined;
    autoplayRef.current = autoplay;
    if (clock.isPlaying()) return true;
    if (clock.currentTime() >= clock.duration) {
      clock.seek(0);
      hitsounds.seek(0);
      time.set(0);
    }
    if (settings.masterVolume > 0 && settings.hitsounds) hitsounds.resume();
    clock.play();
    const nextPlaying = clock.isPlaying();
    setStarted(true);
    setAudioBlocked(false);
    setPlaying(nextPlaying);
    return nextPlaying;
  }

  function endLoop(clock: SongClock) {
    clock.setLoop(null);
    hitsounds.seek(clock.currentTime());
    setLooping(false);
  }

  function startLoop(center: number, length: number) {
    const clock = clockRef.current;
    if (clock === null) return;
    const loop = loopWindow(center, length, clock.duration);
    seek(loop.start);
    clock.setVolume(0);
    play();
    clock.setLoop(loop);
    setLooping(true);
  }

  function pause() {
    const clock = clockRef.current;
    if (clock === null) return false;
    endLoop(clock);
    if (clock.isPlaying()) clock.pause();
    hitsounds.suspend();
    autoplayRef.current = false;
    setAudioBlocked(false);
    setPlaying(false);
    return false;
  }

  function stop() {
    const clock = clockRef.current;
    if (clock === null) return;
    pause();
    clock.seek(0);
    hitsounds.seek(0);
    time.set(0);
    setStarted(false);
  }

  function togglePlay() {
    const clock = clockRef.current;
    if (clock === null) return undefined;
    return clock.isPlaying() ? pause() : play();
  }

  async function unlockAudio() {
    const clock = clockRef.current;
    if (clock === null) return false;
    const unlocked = await clock.unlockAudio();
    if (unlocked) autoplayRef.current = false;
    setAudioBlocked(!unlocked || clock.audioBlocked());
    return unlocked;
  }

  useEffect(() => {
    function unlockOnInteraction(event: Event) {
      const clock = clockRef.current;
      if (!event.isTrusted || clock === null) return;
      // Autoplay starts the hitsound context before any gesture, so it stays suspended until resumed in one
      const currentSettings = settingsRef.current;
      if (clock.isPlaying() && currentSettings.masterVolume > 0 && currentSettings.hitsounds && !hitsounds.running()) {
        hitsounds.resume();
      }
      if (clock.audioBlocked()) void unlockAudio();
    }

    window.addEventListener('pointerdown', unlockOnInteraction, true);
    window.addEventListener('keydown', unlockOnInteraction, true);
    return () => {
      window.removeEventListener('pointerdown', unlockOnInteraction, true);
      window.removeEventListener('keydown', unlockOnInteraction, true);
    };
  });

  function seek(target: number) {
    const clock = clockRef.current;
    if (clock === null) return;
    endLoop(clock);
    const next = Math.min(Math.max(target, 0), clock.duration);
    clock.seek(next);
    hitsounds.seek(next);
    time.set(next);
  }

  function seekBeats(beats: number, songBpm: number) {
    const clock = clockRef.current;
    if (clock === null) return;
    seek(clock.currentTime() + songBpmTimeToSeconds(beats, songBpm));
  }

  function setHitsoundEvents(events: HitsoundEvent[]) {
    // Same object: setAudioProcessingEnabled compares its identity after an await
    if (retainedAudioRef.current !== null) retainedAudioRef.current.hitsoundEvents = events;
    hitsounds.load(settingsRef.current.masterVolume > 0 ? events : []);
    hitsounds.seek(clockRef.current?.currentTime() ?? 0);
  }

  function setPlaybackRate(rate: number) {
    setPlaybackRateState(rate);
    const clock = clockRef.current;
    if (clock === null) return;
    endLoop(clock);
    clock.setRate(rate);
  }

  /** Fades the song (not hitsounds) to volume and a low-pass cutoff (null: open); kept across seeks and new song clocks. */
  function setAudioEffects(volume: number, lowpassHz: number | null, rampMs: number) {
    audioEffectsRef.current = { volume, lowpassHz };
    clockRef.current?.setEffects(volume, lowpassHz, rampMs / 1000);
  }

  return {
    audioBlocked,
    beatStepDenominator,
    beatStepNumerator,
    clear,
    clockRef,
    duration,
    ended,
    fadeTransitionGain,
    load,
    looping,
    playbackRate,
    pause,
    play,
    playing,
    seek,
    seekBeats,
    setBeatStepDenominator,
    setBeatStepNumerator,
    setHitsoundEvents,
    setAudioEffects,
    setPlaybackRate,
    setTransitionGain,
    songAudio,
    startLoop,
    started,
    stop,
    time,
    togglePlay,
    unlockAudio,
  };
}
