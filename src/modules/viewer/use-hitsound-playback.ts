import { useEffect, useRef, useState, type RefObject } from 'react';

import { Result } from 'better-result';

import { HitsoundPlanner, HitsoundPlayer, type HitsoundEvent } from '../../core/clock/hitsounds';
import type { SongClock } from '../../core/clock/song-clock';
import { loadCustomHitsound } from '../../core/hitsound-storage';
import { isForcedLightshowMode, type LightshowMode } from '../../core/lighting/basic-light';
import type { HitsoundPreset, ViewerSettings } from '../../core/viewer-settings';

interface HitsoundPlaybackOptions {
  enabled: boolean;
  audioOffset: number;
  clockRef: RefObject<SongClock | null>;
  lightshowModeRef: RefObject<LightshowMode>;
  settingsRef: RefObject<ViewerSettings>;
  volume: number;
  hitsoundPreset: HitsoundPreset;
  customGoodHitsound: string | null;
  customBadHitsound: string | null;
}

export function useHitsoundPlayback({
  enabled,
  audioOffset,
  clockRef,
  lightshowModeRef,
  settingsRef,
  volume,
  hitsoundPreset,
  customGoodHitsound,
  customBadHitsound,
}: HitsoundPlaybackOptions) {
  const [player] = useState(() => new HitsoundPlayer());
  const [planner] = useState(() => new HitsoundPlanner(player));
  const volumeRef = useRef(volume);
  const transitionGainRef = useRef(1);

  useEffect(() => {
    volumeRef.current = volume;
    player.setVolume(volume * transitionGainRef.current);
    planner.replan();
  }, [planner, player, volume]);

  useEffect(() => {
    const controller = new AbortController();
    void player.setBuffers(null, null);

    if (!enabled) return () => controller.abort();

    void (async () => {
      let goodBuffer: ArrayBuffer | null = null;
      let badBuffer: ArrayBuffer | null = null;

      if (hitsoundPreset === 'custom') {
        const results = await Promise.all([
          customGoodHitsound === null ? Result.ok(null) : loadCustomHitsound('good'),
          customBadHitsound === null ? Result.ok(null) : loadCustomHitsound('bad'),
        ]);
        if (controller.signal.aborted) return;
        const buffers = Result.all(results);
        if (buffers.isErr()) {
          console.warn(buffers.error);
          return;
        }
        [goodBuffer, badBuffer] = buffers.value;
      } else if (hitsoundPreset !== 'default') {
        const response = await Result.tryPromise({
          try: () => fetch(`${import.meta.env.BASE_URL}hitsounds/${hitsoundPreset}.wav`, { signal: controller.signal }),
          catch: (cause) => new Error(`Hitsound preset ${hitsoundPreset} could not be loaded`, { cause }),
        });
        if (controller.signal.aborted) return;
        if (response.isErr()) {
          console.warn(response.error);
          return;
        }
        if (!response.value.ok) {
          console.warn(
            new Error(`Hitsound preset ${hitsoundPreset} could not be loaded (${String(response.value.status)})`),
          );
          return;
        }
        const buffer = await Result.tryPromise({
          try: () => response.value.arrayBuffer(),
          catch: (cause) => new Error(`Hitsound preset ${hitsoundPreset} could not be read`, { cause }),
        });
        if (buffer.isErr()) {
          console.warn(buffer.error);
          return;
        }
        goodBuffer = buffer.value;
      }

      if (controller.signal.aborted) return;
      const updated = await player.setBuffers(goodBuffer, badBuffer);
      if (updated.isErr()) console.warn(updated.error);
    })();
    return () => {
      controller.abort();
    };
  }, [customBadHitsound, customGoodHitsound, enabled, hitsoundPreset, player]);

  useEffect(() => {
    if (!enabled) {
      player.stop();
      return;
    }
    let frame = 0;

    function schedule() {
      const clock = clockRef.current;
      if (clock !== null) {
        const allowed = settingsRef.current.hitsounds && !isForcedLightshowMode(lightshowModeRef.current);
        planner.frame(clock, audioOffset, player.running(), allowed, performance.now() / 1000);
      }
      frame = requestAnimationFrame(schedule);
    }

    frame = requestAnimationFrame(schedule);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [audioOffset, clockRef, enabled, lightshowModeRef, planner, player, settingsRef]);

  useEffect(
    () => () => {
      player.dispose();
    },
    [player],
  );

  function clear() {
    planner.load([], 0);
  }

  function disable() {
    clear();
    player.dispose();
  }

  function load(events: HitsoundEvent[]) {
    const rate = clockRef.current?.getRate() ?? 1;
    planner.load(events, audioOffset * rate);
  }

  function resume() {
    player.resume();
  }

  function suspend() {
    player.suspend();
    // The stopped sounds are gone, so plan again from the paused time
    seek(clockRef.current?.currentTime() ?? 0);
  }

  function running() {
    return player.running();
  }

  function seek(time: number) {
    const rate = clockRef.current?.getRate() ?? 1;
    planner.seek(time, audioOffset * rate);
  }

  function setTransitionGain(gain: number) {
    transitionGainRef.current = Math.min(Math.max(gain, 0), 1);
    player.setVolume(volumeRef.current * transitionGainRef.current);
    planner.replan();
  }

  return {
    clear,
    disable,
    load,
    resume,
    running,
    seek,
    setTransitionGain,
    suspend,
  };
}
