// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-particles/src/sim/{mod,build,emission,game_random,particle_init,motion,noise_path,state,sub_emitter}.rs, changed for WebGL2/three.js
import { Vector3 } from 'three';

import { ByteGradient, colorByte, constantMaxAbs, curveAt, secondIntegralTable, tableAt } from './particles-curves';
import type { PackParticleSystem, ParticleCurve } from './particles-data';
import { curlNoise, generateRandom, hashRandom, type GameStreams } from './particles-random';
import { ShapeSampler } from './particles-shape';

/** The channels of hashRandom. */
const CHANNEL = {
  life: 1,
  speed: 2,
  size: 3,
  rotation: 6,
  rotationX: 7,
  rotationY: 8,
  color: 10,
  velocity: 21,
  rotationSpeed: 27,
  uvFrame: 34,
  uvStart: 35,
  uvRow: 36,
  randomSeed: 37,
};

/** The constants of GenerateRandom per module. */
const GAME_HASH = {
  startSpeed: 0x96aa_4de3,
  rotation: 0x6aed_452e,
  velocity: 0xe0fb_d834,
  uvFrame: 0x1374_0583,
  uvStart: 0x56b3_dbb0,
  uvRow: 0xaf50_2044,
};

/** A lane of four particles draws from its own stream. */
const LANE_SEED_STEP = 367;
const PREWARM_STEP = 0.02;
const BURST_INDEX_BASE = 2 ** 22;
const GATE_INDEX_STEP = 2 ** 24;
const CHILD_INDEX_STEP = 4096;
// The only noise of the stages (BTS) is strong enough for the fine steps
const NOISE_STEP = 0.02;
const NOISE_MAX_STEPS = 6000;
const EPSILON = 1e-6;

const { fround } = Math;

/** From, to and the index of the first particle. */
type Segment = [start: number, end: number, firstIndex: number];
type Visit = (index: number, birth: number, life: number) => void;

/** The particles that a prewarmed system has when it starts, with their places in the streams. */
interface PrewarmPlan {
  indices: number[];
  lanes: number[];
  drawBases: number[];
  shapePlaces: number[];
  indexEnd: number;
  drawsEnd: number;
  shapeEnd: number;
}

interface StreamPlace {
  seed: number;
  /** The first draw of the particle. */
  base: number;
  seedDraw: number;
  lifeDraw: number;
  shapeSeed: number;
  shapeBlock: number;
}

export interface Particle {
  index: number;
  birth: number;
  origin: Vector3;
  direction: Vector3;
  speed: number;
  size: number;
  rotation: Vector3;
  startColor: Uint8Array;
  velocityRandom: [number, number, number];
  rotationRandom: number;
  uvFrameRandom: number;
  uvStartRandom: number;
  uvRowRandom: number;
  /** The path of the noise, a point per step. */
  noise: number[];
  /** The last frame that showed it. */
  seen: number;
}

/** The first index whose value is not below `value`. */
function lowerBound(values: readonly number[], value: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((values[middle] ?? 0) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * One ParticleSystem in its own frame. Every particle is a function of the time, so a seek needs no run up. It has what
 * the systems of the stages that emit use: constants or two constants as start values, one burst, constant velocities.
 */
export class ParticleSim {
  readonly prewarmSpan: number;
  readonly lifeMax: number;
  readonly rate: number;
  readonly rotation3D: boolean;
  /** Replaces the start color of all particles, bytes. */
  colorOverride: Uint8Array | null = null;

  private readonly streamSeed: number;
  private readonly hashSeed: number;
  private readonly maxParticles: number;
  private readonly burst: { time: number; count: number } | undefined;
  /** More particles are born than there may be: a birth waits for a death. */
  private readonly limited: boolean;
  private readonly emissionDisabled: boolean;
  private readonly burstStream: boolean;
  private readonly shape: ShapeSampler | undefined;
  private readonly forces: [Float32Array, Float32Array, Float32Array] | undefined;
  private readonly colors: ByteGradient | undefined;
  /** Draws per particle in the stream. */
  private readonly blockLength: number;
  private segments: Segment[];
  private sequence: { offset: number; plan: PrewarmPlan } | undefined;
  private schedule: { births: number[]; lives: number[]; indices: number[]; until: number } | undefined;
  private readonly particles = new Map<number, Particle>();
  private readonly gradientBytes = new Uint8Array(4);
  private readonly noisePoint = new Vector3();
  private readonly noiseSlope = new Vector3();
  private frame = 0;

  constructor(
    readonly system: PackParticleSystem,
    /** The game's seed, and whether it is the same in every run. */
    { seed, fixed }: { seed: number; fixed: boolean },
    /** Emits when a particle of another system is born. */
    private readonly isChild: boolean,
    private readonly streams: GameStreams,
  ) {
    const { InitialModule: initial, EmissionModule: emission, ShapeModule, ForceModule, ColorModule } = system.modules;
    this.streamSeed = seed;
    // FNV-1a of 'psys', the stand-in for the systems without a known stream
    this.hashSeed = (seed ^ 0x67e2_ea6c) >>> 0;
    this.lifeMax = constantMaxAbs(initial.startLifetime);
    this.prewarmSpan = system.prewarm && system.looping ? this.lifeMax : 0;
    this.rate = emission === undefined ? 0 : Math.max(curveAt(emission.rateOverTime, 0, 0.5), 0);
    this.maxParticles = initial.maxNumParticles;
    const burst = emission?.m_Bursts?.[0];
    this.burst = burst && { time: burst.time, count: Math.floor(curveAt(burst.countCurve, 0, 0.5) + 0.5) };
    const burstCount = this.burst?.count ?? 0;
    this.limited =
      (this.rate > 0 || burstCount > 0) &&
      (this.rate * this.lifeMax + burstCount > this.maxParticles || this.lifeMax > system.lengthInSec * 50);
    this.emissionDisabled = emission === undefined || emission.enabled === false;
    this.burstStream = fixed && !isChild && !system.looping && this.rate === 0 && burst !== undefined;
    this.shape = ShapeModule && new ShapeSampler(ShapeModule);
    this.forces = ForceModule && [
      secondIntegralTable(ForceModule.x),
      secondIntegralTable(ForceModule.y),
      secondIntegralTable(ForceModule.z),
    ];
    this.colors = ColorModule && new ByteGradient(ColorModule.gradient.g);
    this.rotation3D = initial.rotation3D;
    this.blockLength = initial.rotation3D ? 7 : 5;
    this.segments = system.playOnAwake ? [[0, Number.POSITIVE_INFINITY, 0]] : [];
  }

  /** The most particles at a time. */
  capacity(parent: ParticleSim | undefined) {
    if (this.limited || this.rate === 0) return this.maxParticles;
    const steady = ({ rate, lifeMax }: ParticleSim) => Math.ceil(rate * (lifeMax + 0.1)) + 2;
    const parents = parent === undefined ? 1 : parent.limited ? parent.maxParticles : steady(parent);
    return Math.min(this.maxParticles, (steady(this) + (this.burst?.count ?? 0)) * parents);
  }

  /** The order of the draws in the game is known only for a slow, steady emission: a frame then gives one particle. */
  startSequence(playTime: number, clockOffset: number) {
    if (!(this.rate > 0 && this.rate <= 30) || this.isChild) return;
    this.sequence = {
      offset: Math.floor((playTime - clockOffset) * this.rate + 0.5),
      plan: this.prewarmPlan(),
    };
  }

  /** ParticleSystemContinuousEventEffect: a stop lets the live particles finish. */
  setGate(events: readonly (readonly [time: number, plays: boolean])[]) {
    this.segments = [];
    let start = this.system.playOnAwake ? 0 : undefined;
    let firstIndex = 0;
    for (const [time, plays] of events) {
      if (plays) {
        start ??= time;
        continue;
      }
      if (start !== undefined && time > start) {
        this.segments.push([start, time, firstIndex]);
        firstIndex += GATE_INDEX_STEP;
      }
      start = undefined;
    }
    if (start !== undefined) this.segments.push([start, Number.POSITIVE_INFINITY, firstIndex]);
    this.schedule = undefined;
    this.particles.clear();
  }

  /** The prewarm of the game in its 32 bit steps. */
  private prewarmPlan(): PrewarmPlan {
    const plan: PrewarmPlan = {
      indices: [],
      lanes: [],
      drawBases: [],
      shapePlaces: [],
      indexEnd: 0,
      drawsEnd: 0,
      shapeEnd: 0,
    };
    const { modules, moveWithTransform, lengthInSec } = this.system;
    // Else the game runs the prewarm step by step
    const procedural = moveWithTransform === 0 && modules.NoiseModule === undefined && modules.SubModule === undefined;
    if (this.prewarmSpan === 0 || !procedural) return plan;
    const rate = fround(this.rate);
    const duration = fround(lengthInSec);
    let time = fround(-this.lifeMax);
    time = fround(time + fround(Math.ceil(fround(-time / duration)) * duration));
    time = fround(time % duration);
    let remaining = fround(this.lifeMax);
    let step = PREWARM_STEP;
    let left = 0;
    let total = 0;
    const batches: { first: number; count: number; age: number; left: number; spacing: number }[] = [];
    while (remaining >= step) {
      if (remaining > 10) step = step > 1 ? step : Math.min(duration, 1);
      else if (remaining > 5) step = step > 0.2 ? step : Math.min(duration, fround(0.2));
      else step = Math.min(remaining, PREWARM_STEP);
      let from = Math.min(time, duration);
      if (!(duration > step)) from = fround(from + 1e-6);
      time = fround(step + time);
      while (time >= duration) time = fround(time - duration);
      for (const batch of batches) batch.age = fround(batch.age + step);
      const continuous =
        from > time
          ? fround(fround(rate * time) + fround(rate * fround(duration - from)))
          : fround(rate * fround(time - from));
      const sum = fround(continuous + left);
      const emitted = Math.trunc(sum);
      left = fround(sum - emitted);
      if (emitted > 0) {
        const count = Math.min(total + emitted, this.maxParticles) - total;
        const spacing = fround(step * (continuous >= 1e-4 ? fround(1 / continuous) : 1));
        if (count > 0) batches.push({ first: plan.indexEnd, count, age: 0, left, spacing });
        total += count;
        plan.indexEnd += emitted;
      }
      remaining = fround(remaining - step);
    }
    let shapes = 0;
    for (const { first, count, age, left: rest, spacing } of batches) {
      for (let start = 0; start < count; start += 4) {
        const alive = [0, 1, 2, 3].some((lane) => {
          const draw = this.streams.draw(this.streamSeed + LANE_SEED_STEP * lane, plan.drawsEnd);
          const life = curveAt(this.system.modules.InitialModule.startLifetime, 0, draw);
          const offset = start + lane < count ? fround(fround(start + lane + rest) * spacing) : 0;
          return life - age - offset > 0;
        });
        // Four that are dead already take one draw
        if (!alive) {
          plan.drawsEnd += 1;
          continue;
        }
        const lanes = Math.min(count - start, 4);
        for (let lane = 0; lane < lanes; lane++) {
          plan.indices.push(first + start + lane);
          plan.lanes.push(lane);
          plan.drawBases.push(plan.drawsEnd);
          plan.shapePlaces.push(shapes + lane);
        }
        shapes += lanes;
        plan.drawsEnd += this.blockLength;
      }
    }
    plan.shapeEnd = (shapes + 3) >> 2;
    return plan;
  }

  private streamPlace(index: number, order?: number): StreamPlace | undefined {
    const { blockLength, sequence, streamSeed } = this;
    if (this.burstStream) {
      const place = index - BURST_INDEX_BASE;
      const seed = streamSeed + LANE_SEED_STEP * (place & 3);
      const block = place >> 2;
      const base = blockLength * block;
      return { seed, base, seedDraw: base, lifeDraw: base + 1, shapeSeed: seed, shapeBlock: block };
    }
    if (sequence === undefined) return undefined;
    if (order === undefined) {
      if (this.limited) {
        const indices = this.schedule?.indices ?? [];
        order = lowerBound(indices, index);
        if (indices[order] !== index) return undefined;
      } else {
        order = index;
      }
    }
    const { plan, offset } = sequence;
    const planned = plan.drawBases[order];
    if (planned === undefined) {
      const after = order - plan.indices.length + offset;
      const base = plan.drawsEnd + after * blockLength;
      if (base < 0) return undefined;
      return {
        seed: streamSeed,
        base,
        seedDraw: base,
        lifeDraw: base + 1,
        shapeSeed: streamSeed,
        shapeBlock: plan.shapeEnd + after,
      };
    }
    const base = planned + offset * blockLength;
    if (base < 0) return undefined;
    const shapePlace = plan.shapePlaces[order] ?? 0;
    return {
      seed: streamSeed + LANE_SEED_STEP * (plan.lanes[order] ?? 0),
      base,
      seedDraw: base + 1,
      lifeDraw: base,
      shapeSeed: streamSeed + LANE_SEED_STEP * (shapePlace & 3),
      shapeBlock: (shapePlace >> 2) + offset,
    };
  }

  private lifeOf(index: number, order?: number) {
    const place = this.streamPlace(index, order);
    const draw = place === undefined ? -1 : this.streams.draw(place.seed, place.lifeDraw);
    const random = draw < 0 ? hashRandom(this.hashSeed, index, CHANNEL.life) : draw;
    return curveAt(this.system.modules.InitialModule.startLifetime, 0, random);
  }

  /** The births in a time window: one steady count from the start of the segment, then the burst. */
  private births(
    [start, end, firstIndex]: Segment,
    from: number,
    to: number,
    visit: (index: number, birth: number) => void,
  ) {
    const { burst, rate, system } = this;
    const last = Math.min(to, (system.looping ? end : Math.min(end, start + system.lengthInSec)) - 1e-9);
    const first = Math.max(from, start);
    if (first > last) return;
    if (rate > 0) {
      const lastCount = Math.floor((last - start) * rate - 1 + 1e-7);
      for (let count = Math.max(Math.ceil((first - start) * rate - 1 - 1e-7), 0); count <= lastCount; count++) {
        visit(firstIndex + count, start + (count + 1) / rate);
      }
    }
    if (burst === undefined || start + burst.time < first || start + burst.time > last) return;
    // The rest of a burst that is over the limit is lost
    for (let count = 0; count < Math.min(burst.count, this.maxParticles); count++) {
      visit(firstIndex + BURST_INDEX_BASE + count, start + burst.time);
    }
  }

  /** The births of a limited system, from the start to `time` or later. */
  private scheduleTo(time: number) {
    if (this.schedule !== undefined && time <= this.schedule.until) return this.schedule;
    const until = Math.max(time + 60, (this.schedule?.until ?? 0) * 2, 600);
    const schedule = { births: [] as number[], lives: [] as number[], indices: [] as number[], until };
    // In order; a particle that dies frees its place for the next
    const deaths: number[] = [];
    const add = (index: number, birth: number) => {
      const life = this.lifeOf(index, schedule.births.length);
      deaths.splice(lowerBound(deaths, birth + life), 0, birth + life);
      schedule.births.push(birth);
      schedule.lives.push(fround(life));
      schedule.indices.push(index);
    };
    const plan = this.sequence?.plan;
    for (const index of plan?.indices ?? []) add(index, (index + 1) / this.rate);
    const planned = plan?.indexEnd ?? 0;
    for (const segment of this.segments) {
      this.births(segment, segment[0], until, (index, birth) => {
        if (index < planned) return;
        while (deaths[0] !== undefined && deaths[0] <= birth + 1e-9) deaths.shift();
        if (deaths.length < this.maxParticles) add(index, birth);
      });
    }
    this.schedule = schedule;
    return schedule;
  }

  /** The particles born in a time window. */
  visitBorn(from: number, to: number, visit: Visit) {
    if (this.limited) {
      const { births, lives, indices } = this.scheduleTo(to);
      for (let at = lowerBound(births, from); at < births.length; at++) {
        const birth = births[at] ?? 0;
        if (birth > to) return;
        visit(indices[at] ?? 0, birth, lives[at] ?? 0);
      }
      return;
    }
    for (const segment of this.segments) {
      this.births(segment, from, to, (index, birth) => visit(index, birth, this.lifeOf(index)));
    }
  }

  visitAlive(time: number, visit: Visit) {
    this.visitBorn(time - this.lifeMax - EPSILON, time, (index, birth, life) => {
      if (time - birth < life) visit(index, birth, life);
    });
  }

  /** The live particles that the birth of a particle of the parent system started. */
  visitChildren(time: number, parentIndex: number, parentBirth: number, parentLife: number, visit: Visit) {
    const firstIndex = parentIndex * CHILD_INDEX_STEP;
    const child = (index: number, birth: number) => {
      const life = this.lifeOf(index);
      if (time - birth < life) visit(index, birth, life);
    };
    // Without an emission of its own the game gives one particle per birth
    if (this.emissionDisabled) child(firstIndex, parentBirth);
    else {
      const segment: Segment = [parentBirth, parentBirth + parentLife, firstIndex];
      this.births(segment, time - this.lifeMax - EPSILON, time, child);
    }
  }

  particle(index: number, birth: number) {
    let particle = this.particles.get(index);
    if (particle?.birth !== birth) {
      particle = this.createParticle(index, birth);
      this.particles.set(index, particle);
    }
    particle.seen = this.frame;
    return particle;
  }

  /** Forgets particles that are gone. */
  endFrame(live: number) {
    if (this.particles.size > 2 * live + 512) {
      for (const [index, { seen }] of this.particles) if (seen !== this.frame) this.particles.delete(index);
    }
    this.frame++;
  }

  private createParticle(index: number, birth: number): Particle {
    const { blockLength, hashSeed, streams } = this;
    const { InitialModule: initial } = this.system.modules;
    const place = this.streamPlace(index);
    const randomSeed =
      place === undefined
        ? Math.floor(hashRandom(hashSeed, index, CHANNEL.randomSeed) * 4_294_967_296)
        : (streams.raw(place.seed, place.seedDraw) ?? 0);
    const draw = (slot: number, channel: number) =>
      place === undefined ? hashRandom(hashSeed, index, channel) : streams.draw(place.seed, place.base + slot);
    const moduleDraw = (constant: number, channel: number, output = 0) =>
      place === undefined
        ? hashRandom(hashSeed, index, channel + output)
        : generateRandom(randomSeed, constant, output);
    const origin = new Vector3();
    const direction = new Vector3(0, 0, 1);
    const stream = place && { streams, seed: place.shapeSeed, block: place.shapeBlock };
    this.shape?.sample(hashSeed, index, stream, origin, direction);
    const { a: color, b: colorMin = color, m: colorMode } = initial.startColor;
    const colorRandom = colorMode === 2 ? draw(blockLength - 1, CHANNEL.color) : 1;
    return {
      index,
      birth,
      origin,
      direction,
      speed: curveAt(initial.startSpeed, 0, moduleDraw(GAME_HASH.startSpeed, CHANNEL.speed)),
      size: curveAt(initial.startSize, 0, draw(2, CHANNEL.size)),
      rotation: new Vector3(
        initial.rotation3D ? curveAt(initial.startRotationX, 0, draw(4, CHANNEL.rotationX)) : 0,
        initial.rotation3D ? curveAt(initial.startRotationY, 0, draw(5, CHANNEL.rotationY)) : 0,
        curveAt(initial.startRotation, 0, draw(3, CHANNEL.rotation)),
      ),
      startColor: Uint8Array.from(color, (high, channel) => {
        const low = colorMin[channel] ?? high;
        return colorByte(low + (high - low) * colorRandom);
      }),
      velocityRandom: [
        moduleDraw(GAME_HASH.velocity, CHANNEL.velocity),
        moduleDraw(GAME_HASH.velocity, CHANNEL.velocity, 1),
        moduleDraw(GAME_HASH.velocity, CHANNEL.velocity, 2),
      ],
      rotationRandom: moduleDraw(GAME_HASH.rotation, CHANNEL.rotationSpeed),
      uvFrameRandom: moduleDraw(GAME_HASH.uvFrame, CHANNEL.uvFrame),
      uvStartRandom: moduleDraw(GAME_HASH.uvStart, CHANNEL.uvStart),
      uvRowRandom: moduleDraw(GAME_HASH.uvRow, CHANNEL.uvRow),
      noise: [0, 0, 0],
      seen: this.frame,
    };
  }

  /** The position without the noise. */
  private motion(particle: Particle, age: number, life: number, gravity: Vector3, out: Vector3) {
    const { VelocityModule: velocity, InitialModule } = this.system.modules;
    const x = Math.min(age / life, 1);
    out.copy(particle.origin).addScaledVector(particle.direction, particle.speed * age);
    if (velocity !== undefined) {
      const [randomX, randomY, randomZ] = particle.velocityRandom;
      out.x += curveAt(velocity.x, 0, randomX) * x * life;
      out.y += curveAt(velocity.y, 0, randomY) * x * life;
      out.z += curveAt(velocity.z, 0, randomZ) * x * life;
    }
    if (this.forces !== undefined) {
      out.x += tableAt(this.forces[0], x) * life * life;
      out.y += tableAt(this.forces[1], x) * life * life;
      out.z += tableAt(this.forces[2], x) * life * life;
    }
    out.addScaledVector(gravity, InitialModule.gravityModifier.s * 0.5 * age * age);
  }

  positionAt(particle: Particle, age: number, life: number, gravity: Vector3, out: Vector3) {
    this.motion(particle, age, life, gravity, out);
    const { NoiseModule: noise } = this.system.modules;
    if (noise === undefined) return;
    const path = particle.noise;
    const maxSteps = Math.min(Math.ceil(life / NOISE_STEP) + 1, NOISE_MAX_STEPS);
    const step = Math.min(Math.floor(age / NOISE_STEP), maxSteps - 1);
    const { noisePoint: point, noiseSlope: slope } = this;
    const seed = this.sequence === undefined ? this.hashSeed : this.streamSeed;
    const strength = noise.strength.s * noise.positionAmount.s * (noise.damping ? 1 / noise.frequency : 1);
    for (let at = path.length / 3 - 1; at <= step; at++) {
      const [x = 0, y = 0, z = 0] = path.slice(at * 3);
      this.motion(particle, (at + 0.5) * NOISE_STEP, life, gravity, point);
      point.x += x + 100 * generateRandom(seed, 0, 0);
      point.y += y + 100 * generateRandom(seed, 0, 1);
      point.z += z + 100 * generateRandom(seed, 0, 2);
      curlNoise(point, noise.frequency, slope).multiplyScalar(strength * NOISE_STEP);
      path.push(fround(x + slope.x), fround(y + slope.y), fround(z + slope.z));
    }
    const factor = Math.min(age / NOISE_STEP - step, 1);
    const at = (axis: number) => {
      const from = path[step * 3 + axis] ?? 0;
      return from + ((path[step * 3 + 3 + axis] ?? 0) - from) * factor;
    };
    out.set(out.x + at(0), out.y + at(1), out.z + at(2));
  }

  sizeAt(particle: Particle, x: number, out: Vector3) {
    const { SizeModule } = this.system.modules;
    out.setScalar(particle.size);
    if (SizeModule === undefined) return out;
    const { curve, y, z, separateAxes } = SizeModule;
    const factor = curveAt(curve, x, 0);
    if (!separateAxes) return out.multiplyScalar(factor);
    return out.set(out.x * factor, out.y * curveAt(y, x, 0), out.z * curveAt(z, x, 0));
  }

  /** The turn about Z. */
  rotationAt(particle: Particle, age: number) {
    const { RotationModule } = this.system.modules;
    const speed: ParticleCurve | undefined = RotationModule?.curve;
    return particle.rotation.z + (speed === undefined ? 0 : curveAt(speed, 0, particle.rotationRandom) * age);
  }

  colorAt(particle: Particle, x: number, out: Uint8Array, offset: number) {
    const start = this.colorOverride ?? particle.startColor;
    this.colors?.at(x, this.gradientBytes);
    for (let channel = 0; channel < 4; channel++) {
      const value = start[channel] ?? 0;
      const product = value * (this.gradientBytes[channel] ?? 0) + 128;
      out[offset + channel] = this.colors === undefined ? value : (product + (product >> 8)) >> 8;
    }
  }

  /** The tile of the texture sheet, -1 without. */
  frameAt(particle: Particle, age: number, x: number) {
    const { UVModule: sheet } = this.system.modules;
    if (sheet === undefined) return -1;
    const { tilesX, tilesY } = sheet;
    const row = sheet.animationType === 1;
    const count = row ? tilesX : tilesX * tilesY;
    const start = curveAt(sheet.startFrame, 0, particle.uvStartRandom);
    const raw =
      sheet.timeMode === 2
        ? start * count + age * sheet.fps
        : (curveAt(sheet.frameOverTime, (x * sheet.cycles) % 1, particle.uvFrameRandom) + start) * count;
    const frame = Math.floor(raw) % count;
    if (!row) return frame;
    const rowIndex = sheet.rowMode === 1 ? Math.floor(particle.uvRowRandom * tilesY) : sheet.rowIndex;
    return Math.min(rowIndex, tilesY - 1) * tilesX + frame;
  }
}
