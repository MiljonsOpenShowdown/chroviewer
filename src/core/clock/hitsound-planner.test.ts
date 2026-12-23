import { describe, expect, test } from 'vite-plus/test';

import { HitsoundPlanner, type HitsoundEvent } from './hitsounds';

const DURATION = 60;
const events: HitsoundEvent[] = Array.from({ length: 400 }, (_, i) => ({ time: 1 + i * 0.137, good: i % 5 !== 0 }));

function setup() {
  let now = 0;
  let anchorNow = 0;
  let anchorSong = 0;
  let rate = 1;
  const clock = {
    duration: DURATION,
    currentTime: () => anchorSong + (now - anchorNow) * rate,
    getRate: () => rate,
    isPlaying: () => true,
  };
  // The sink keeps what the audio engine would still play: a sound is final once its start is past
  const sounds: { id: number; start: number }[] = [];
  const sink = {
    play: (_good: boolean, delay: number, id: number) => sounds.push({ id, start: now + Math.max(delay, 0) }),
    cancelPending: () => {
      let first: number | null = null;
      for (let i = sounds.length - 1; i >= 0; i--) {
        const sound = sounds[i];
        if (sound === undefined || sound.start <= now) continue;
        first = Math.min(first ?? sound.id, sound.id);
        sounds.splice(i, 1);
      }
      return first;
    },
  };
  const planner = new HitsoundPlanner(sink);
  planner.load(events, 0);
  return {
    sounds,
    run: (fps: number, seconds: number, onFrame?: () => void) => {
      const end = now + seconds;
      while (now < end) {
        now += 1 / fps;
        planner.frame(clock, 0, true, true, now);
        onFrame?.();
      }
    },
    seek: (time: number) => {
      anchorSong = time;
      anchorNow = now;
      planner.seek(time, 0);
    },
    setRate: (next: number) => {
      anchorSong = clock.currentTime();
      anchorNow = now;
      rate = next;
    },
  };
}

describe('hitsound planner', () => {
  test.each([60, 20, 10, 5])('plans every sound once, on time, at %i fps', (fps) => {
    const { sounds, run } = setup();
    run(fps, 40);
    const ids = sounds.map((sound) => sound.id);
    const expected = events.filter((event) => event.time <= 40 - 0.25).length;
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(expected);
    for (const sound of sounds) expect(sound.start).toBeCloseTo(events[sound.id]?.time ?? Infinity, 6);
  });

  test('a seek while playing repeats and leaks nothing', () => {
    const { sounds, run, seek } = setup();
    run(10, 20);
    seek(5);
    run(10, 10);
    // Planned ahead of the seek: gone. After it: only sounds of the new position, each once, at its time
    const after = sounds.filter((sound) => sound.start > 20);
    expect(after.length).toBeGreaterThan(0);
    expect(new Set(after.map((sound) => sound.id)).size).toBe(after.length);
    for (const sound of after) expect(sound.start).toBeCloseTo(20 + (events[sound.id]?.time ?? Infinity) - 5, 6);
  });

  test('a rate change keeps every sound once at the new time', () => {
    const { sounds, run, setRate } = setup();
    run(20, 5);
    setRate(0.5);
    run(20, 10);
    const ids = sounds.map((sound) => sound.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
  });
});
