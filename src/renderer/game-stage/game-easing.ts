// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/unity_math.rs, changed for WebGL2/three.js:
// the easings of the game where they differ from the ones of the classic look
import { easingFromId, type EasingFunction } from '../../core/easing';

const TURN_IN_OUT = 1.3963;
const TURN = 2.0944;

const elasticIn: EasingFunction = (k) =>
  k === 0 || k === 1 ? k : -(2 ** (10 * k - 10)) * Math.sin((k * 10 - 10.75) * TURN);
const elasticOut: EasingFunction = (k) =>
  k === 0 || k === 1 ? k : 2 ** (-10 * k) * Math.sin((k * 10 - 0.75) * TURN) + 1;

function elasticInOut(k: number) {
  if (k === 0 || k === 1) return k;
  const wave = Math.sin((20 * k - 11.125) * TURN_IN_OUT) / 2;
  return k >= 0.5 ? 2 ** (-20 * k + 10) * wave + 1 : -(2 ** (20 * k - 10)) * wave;
}

export function gameEasing(id: number): EasingFunction {
  if (id === 25) return elasticIn;
  if (id === 26) return elasticOut;
  return id === 27 ? elasticInOut : easingFromId(id);
}

/** The game steps for every easing that it does not know. */
export const knownEasing = (id: number) =>
  (id >= 0 && id <= 3) || (id >= 19 && id <= 30) || (id >= 100 && id <= 102) ? id : -1;
