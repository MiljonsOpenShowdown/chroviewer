// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-particles/src/shape.rs, changed for WebGL2/three.js
import { Euler, Quaternion, Vector3 } from 'three';

import type { ParticleShape } from './particles-data';
import { hashRandom, type GameStreams } from './particles-random';

/** The channels of hashRandom. */
const SHAPE_CHANNEL = 11;
const DIRECTION_CHANNEL = 16;

const bits = new DataView(new ArrayBuffer(4));

/** The cube root of the player, a polynomial log2 and exp2: up to 0.55 % high between the powers of 8. */
function playerCbrt(x: number) {
  bits.setFloat32(0, x);
  const word = bits.getInt32(0);
  bits.setInt32(0, (word & 0x807f_ffff) | 0x3f80_0000);
  const t = bits.getFloat32(0) - 1;
  const log2 =
    (word >> 23) - 127 + 1.437_907_099_723_816 * t + t * t * (0.194_381_132_721_900_94 * t - 0.632_288_217_544_555_7);
  const y = Math.max(log2 * 0.333_333_343_267_440_8, -127);
  const whole = Math.floor(y);
  const f = y - whole;
  return (1 + 0.682_270_109_653_472_9 * f + 0.317_729_920_148_849_5 * f * f) * 2 ** whole;
}

/** Where the draws of a particle are: block `block` of the stream of `seed`. */
interface ShapeStream {
  streams: GameStreams;
  seed: number;
  block: number;
}

export class ShapeSampler {
  private readonly rotation: Quaternion;
  private readonly randoms = [0, 0, 0, 0, 0];

  constructor(private readonly shape: ParticleShape) {
    const [x, y, z] = shape.m_Rotation.map((angle) => (angle * Math.PI) / 180) as [number, number, number];
    this.rotation = new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ'));
  }

  /** The draws of the ShapeModule, then those of the random direction. */
  private readStream({ streams, seed, block }: ShapeStream) {
    const { type, arc, randomDirectionAmount } = this.shape;
    const count = type === 10 || type === 18 ? 2 : 3;
    const at = (count + (randomDirectionAmount === 0 ? 0 : 2)) * block;
    const [u0, u1, u2] = [
      streams.draw(seed, at),
      streams.draw(seed, at + 1),
      count === 3 ? streams.draw(seed, at + 2) : 0,
    ];
    const { randoms } = this;
    if (type === 0 || type === 2) {
      randoms[0] = type === 0 ? u1 : (1 + u1) / 2;
      randoms[1] = (u0 * arc.value) / 360;
      randoms[2] = 1 - u2;
    } else {
      randoms[0] = u0;
      randoms[1] = u1;
      randoms[2] = u2;
    }
    if (randomDirectionAmount === 0) return;
    randoms[4] = streams.draw(seed, at + count);
    randoms[3] = streams.draw(seed, at + count + 1);
  }

  sample(seed: number, index: number, stream: ShapeStream | undefined, position: Vector3, direction: Vector3) {
    const { randoms, shape } = this;
    if (stream === undefined || stream.block < 0) {
      for (let draw = 0; draw < 3; draw++) randoms[draw] = hashRandom(seed, index, SHAPE_CHANNEL + draw);
      for (let draw = 0; draw < 2; draw++) randoms[3 + draw] = hashRandom(seed, index, DIRECTION_CHANNEL + draw);
    } else {
      this.readStream(stream);
    }
    const [r0 = 0, r1 = 0, r2 = 0, directionZ = 0, directionTurn = 0] = randoms;
    const inner = 1 - shape.radiusThickness;
    const radius = shape.radius.value;
    if (shape.type === 0 || shape.type === 2) {
      const z = 2 * r0 - 1;
      const turn = 2 * Math.PI * r1;
      const ring = Math.sqrt(Math.max(1 - z * z, 0));
      direction.set(ring * Math.cos(turn), ring * Math.sin(turn), shape.type === 2 ? Math.abs(z) : z);
      position.copy(direction).multiplyScalar(radius * playerCbrt(inner ** 3 + (1 - inner ** 3) * r2));
    } else if (shape.type === 10) {
      const turn = ((shape.arc.value * Math.PI) / 180) * r0;
      direction.set(Math.cos(turn), Math.sin(turn), 0);
      position.copy(direction).multiplyScalar(Math.sqrt(inner * inner + (1 - inner * inner) * r1) * radius);
    } else {
      position.set(r0 - 0.5, r1 - 0.5, shape.type === 18 ? 0 : r2 - 0.5);
      direction.set(0, 0, 1);
    }
    direction.normalize();
    if (shape.randomDirectionAmount !== 0) {
      const z = 2 * directionZ - 1;
      const turn = 2 * Math.PI * directionTurn;
      const ring = Math.sqrt(Math.max(1 - z * z, 0));
      const amount = shape.randomDirectionAmount;
      direction.x += (ring * Math.cos(turn) - direction.x) * amount;
      direction.y += (ring * Math.sin(turn) - direction.y) * amount;
      direction.z += (z - direction.z) * amount;
    }
    const [scaleX, scaleY, scaleZ] = shape.m_Scale;
    const [x, y, z] = shape.m_Position;
    position.set(position.x * scaleX, position.y * scaleY, position.z * scaleZ).applyQuaternion(this.rotation);
    position.set(position.x + x, position.y + y, position.z + z);
    direction.set(direction.x * scaleX, direction.y * scaleY, direction.z * scaleZ).normalize();
    direction.applyQuaternion(this.rotation);
  }
}
