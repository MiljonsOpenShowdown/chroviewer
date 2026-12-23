// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/rng.rs, changed for WebGL2/three.js.
// The game draws these at random: with the same draws a stage moves the same way in both viewers

/** A Mulberry32 stream. */
export class GameRandom {
  constructor(public state: number) {}

  /** The next draw, from 0 to 1. */
  sample() {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let value = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  }
}

/** The draws of a laser at a time. The two lasers of a pair share the id. */
export function laserRandom(id: number, seconds: number) {
  return new GameRandom(Math.imul(id + 1, 0x9e3779b9) ^ Math.floor(seconds * 1000 + 0.5));
}

/** Where on the circle a pair of swinging lasers starts, in radians. */
export function swingStart(seconds: number, pairId: number) {
  const value = Math.sin(seconds * 12.9898 + (pairId + 1) * 78.233) * 43_758.545_3;
  return (value - Math.floor(value)) * Math.PI * 2;
}
