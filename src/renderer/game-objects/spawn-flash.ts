// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/objects/beat_effects.rs, changed for
// three.js
import { PlaneGeometry } from 'three';

import { evaluateAnimationCurve, type AnimationCurveData } from '../environment/animation-curve';

/** Real seconds from the start of the note's jump. */
export const SPAWN_FLASH_DURATION = 0.4;
export const SPAWN_FLASH_Y_OFFSET = -0.15;
const SPRITE_WIDTH = 28 / 128;
const SPRITE_HEIGHT = 140 / 128;
const SPRITE_Y = 0.029;

const key = (time: number, value: number, inSlope: number, outSlope: number) => ({ time, value, inSlope, outSlope });
const xScale: AnimationCurveData = { keys: [key(0, 2.5, -2.5944483, -2.5944483), key(0.9, 0, 0, 0)] };
const yScale: AnimationCurveData = { keys: [key(0, 0, 20, 20), key(1, 20, 0, 0)] };
const alpha: AnimationCurveData = {
  keys: [key(0, 0, 0, 0), key(0.051426698, 0.59898376, 0.024424182, 0.024424182), key(0.2, 0.2, 0, 0), key(1, 0, 0, 0)],
};

export function spawnFlashGeometry() {
  return new PlaneGeometry(SPRITE_WIDTH, SPRITE_HEIGHT).translate(0, SPRITE_HEIGHT / 2, 0);
}

/** The sprite at `progress` (0-1) of the flash. */
export function sampleSpawnFlash(progress: number, target: { x: number; y: number; offsetY: number; alpha: number }) {
  target.x = evaluateAnimationCurve(xScale, progress);
  target.y = evaluateAnimationCurve(yScale, progress);
  target.offsetY = SPRITE_Y;
  target.alpha = evaluateAnimationCurve(alpha, progress);
}
