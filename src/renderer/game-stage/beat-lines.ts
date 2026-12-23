// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/objects/beat_lines.rs, changed for
// WebGL2/three.js: the lines on the floor below the notes of a 90 or 360 degree map
import { Euler, type Object3D } from 'three';

import { secondsToSongBpmTime, songBpmTimeToSeconds } from '../../core/beatmap/bpm';
import { Y_OFFSET } from '../../core/placement/grid';
import { turnWithLane } from '../../core/placement/lane-rotation';
import type { MapRenderData } from '../../core/placement/map-render-data';
import { evaluateAnimationCurve, type AnimationCurveData } from '../environment/animation-curve';
import { buildEnvironmentLighting } from '../environment/environment-lighting';
import type { LoadedEnvironment } from '../environment/environment-runtime';
import { buildEnvironmentScene } from '../environment/environment-scene-builder';
import type { EnvironmentMaterialContext } from '../environment/materials/material-context';
import type { EnvironmentData, EnvironmentObjectData } from '../environment/types';
import { allFrames, MOVE_DURATION } from './spawn-rotation';
import { countFrames, type StageClock } from './stage-clock';

/** The game draws no more lines than this at a time. */
const MAX_LINES = 64;
const MISS = 3;

export interface BeatLineFade {
  alphaMultiplier: number;
  maxAlpha: number;
  arriveCurve: AnimationCurveData;
  jumpCurve: AnimationCurveData;
}

export interface BeatLineData extends BeatLineFade {
  /** Meters above the floor. */
  height: number;
  /** The tube light of one line. References count from its first object. */
  objects: EnvironmentObjectData[];
  materials: EnvironmentData['materials'];
}

interface BeatLineNote {
  seconds: number;
  duration: number;
  rotation: number;
  spawnSeconds: number;
  jumpSeconds: number;
  endSeconds: number;
  /** Whether a replay has its cut. */
  recorded: boolean;
  pool: number;
  place: readonly [x: number, along: number];
}

interface Highlight {
  seconds: number;
  spawnSeconds: number;
  rotation: number;
  x: number;
  along: number;
}

function notesOf(data: MapRenderData): BeatLineNote[] {
  const { notes, bombs, chainLinks, songBpm } = data;
  const all = [...notes, ...bombs, ...chainLinks];
  const lastEvent = all.reduce((last, { replayEndTime = -Infinity }) => Math.max(last, replayEndTime), -Infinity);
  const note = (
    object: (typeof all)[number],
    pool: number,
    place: BeatLineNote['place'],
    missed: boolean,
  ): BeatLineNote => {
    const { beat, enterBeat, worldRotation, replayEndTime } = object;
    const seconds = songBpmTimeToSeconds(beat, songBpm);
    const halfJump = data.movementStateAt?.(beat).halfJumpDuration ?? 0;
    const recorded = replayEndTime !== undefined && !missed;
    // Nobody tells yet what becomes of the notes after the last event: they count as cut in time
    const played = !missed && seconds > lastEvent;
    return {
      seconds,
      duration: 0,
      rotation: (((worldRotation?.[1] ?? 0) % 360) + 360) % 360,
      spawnSeconds: songBpmTimeToSeconds(enterBeat, songBpm),
      jumpSeconds: seconds - halfJump,
      endSeconds: recorded ? replayEndTime : played ? seconds : seconds + halfJump,
      recorded,
      pool,
      place,
    };
  };
  return [
    ...notes.map((object) =>
      note(
        object,
        object.lookAtPlayer ? 0 : 1,
        [(object.startX + object.x) / 2, object.startY],
        object.replayEventType === MISS,
      ),
    ),
    ...bombs.map((object) => note(object, 3, [object.x, object.startY], object.replayEndTime === undefined)),
    ...chainLinks.map((object) => note(object, 2, [object.x, Y_OFFSET], object.replayEventType === MISS)),
  ];
}

/** The game reads the place of a line from the note object before it moves: it is where that object was last used. */
function highlightsOf(data: MapRenderData, clock: StageClock): Highlight[] {
  const notes = notesOf(data);
  const frames = allFrames(clock, notes);
  const steps = notes
    .flatMap((note, index) => [
      { frame: countFrames(frames, note.spawnSeconds, false), spawn: 1, time: note.spawnSeconds, index, note },
      {
        frame: countFrames(frames, note.endSeconds, false) + (note.recorded ? 1 : 0),
        spawn: 0,
        time: note.endSeconds,
        index,
        note,
      },
    ])
    .sort((a, b) => a.frame - b.frame || a.spawn - b.spawn || a.time - b.time || a.index - b.index);
  const pools: BeatLineNote['place'][][] = [[], [], [], []];
  const held = new Map<BeatLineNote, BeatLineNote['place']>();
  const highlights: Highlight[] = [];
  for (const { spawn, note } of steps) {
    const { seconds, spawnSeconds, jumpSeconds, endSeconds, rotation, pool, place } = note;
    if (spawn === 1) {
      const last = pools[pool]?.pop() ?? [0, 0];
      held.set(note, last);
      highlights.push({ seconds, spawnSeconds, rotation, x: last[0], along: last[1] });
      continue;
    }
    const last = held.get(note);
    if (last !== undefined) pools[pool]?.push(endSeconds > jumpSeconds ? place : last);
  }
  return highlights.sort((a, b) => a.seconds - b.seconds);
}

/** The lines that are on the floor at a song time. */
export class BeatLines {
  count = 0;
  readonly alphas = new Float32Array(MAX_LINES);
  /** Degrees */
  readonly rotations = new Float64Array(MAX_LINES);
  readonly x = new Float64Array(MAX_LINES);
  readonly along = new Float64Array(MAX_LINES);
  /** The most lines at a time in this map. */
  readonly capacity: number;
  private readonly highlights: Highlight[];
  private readonly maxLead: number;

  constructor(
    private readonly data: MapRenderData,
    private readonly fade: BeatLineFade,
    clock: StageClock,
  ) {
    this.highlights = highlightsOf(data, clock);
    this.maxLead = this.highlights.reduce(
      (lead, { seconds, spawnSeconds }) => Math.max(lead, seconds - spawnSeconds),
      0,
    );
    let capacity = 0;
    for (const { spawnSeconds } of this.highlights) {
      this.update(spawnSeconds);
      capacity = Math.max(capacity, this.count);
    }
    this.capacity = capacity;
  }

  update(seconds: number) {
    const { highlights, alphas } = this;
    this.count = 0;
    let low = 0;
    let high = highlights.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((highlights[middle]?.seconds ?? Infinity) <= seconds) low = middle + 1;
      else high = middle;
    }
    if ((highlights[low]?.seconds ?? Infinity) > seconds + this.maxLead) return;
    const beat = secondsToSongBpmTime(seconds, this.data.songBpm);
    const halfJump = this.data.movementStateAt?.(beat).halfJumpDuration ?? 0;
    for (let index = low; index < highlights.length; index++) {
      const highlight = highlights[index];
      if (highlight === undefined || highlight.seconds > seconds + this.maxLead) break;
      if (highlight.spawnSeconds > seconds) continue;
      const line = this.lineOf(highlight);
      if (line < 0) continue;
      alphas[line] =
        (alphas[line] ?? 0) + this.alphaAt(seconds - highlight.seconds + MOVE_DURATION + halfJump, halfJump);
    }
    for (let line = 0; line < this.count; line++) alphas[line] = Math.min(alphas[line] ?? 0, this.fade.maxAlpha);
  }

  /** Notes with one place and one direction share a line. */
  private lineOf({ x, along, rotation }: Highlight) {
    for (let line = 0; line < this.count; line++) {
      if (this.x[line] === x && this.along[line] === along && this.rotations[line] === rotation) return line;
    }
    if (this.count === MAX_LINES) return -1;
    this.x[this.count] = x;
    this.along[this.count] = along;
    this.rotations[this.count] = rotation;
    this.alphas[this.count] = 0;
    return this.count++;
  }

  private alphaAt(elapsed: number, halfJump: number) {
    const { arriveCurve, jumpCurve, alphaMultiplier } = this.fade;
    const alpha =
      elapsed < MOVE_DURATION
        ? evaluateAnimationCurve(arriveCurve, elapsed / MOVE_DURATION)
        : evaluateAnimationCurve(jumpCurve, (elapsed - MOVE_DURATION) / halfJump);
    return alpha * alphaMultiplier;
  }
}

/** The tube lights of the lines. A stage only has them while a map with lines plays. */
export class BeatLineObjects {
  /** Where the lights of the lines start in the light segments of the stage. */
  readonly firstSegment: number;
  private readonly firstMaterialLight: number;
  private nodes: Object3D[] = [];
  private scene: ReturnType<typeof buildEnvironmentScene> | null = null;
  private readonly angles = new Euler(-Math.PI / 2, 0, 0, 'YXZ');

  constructor(
    private readonly data: EnvironmentData,
    private readonly lines: BeatLineData,
    private readonly materialContext: EnvironmentMaterialContext,
    private readonly stage: Pick<LoadedEnvironment, 'root' | 'lightSegments' | 'materialLights'>,
  ) {
    this.firstSegment = stage.lightSegments.length;
    this.firstMaterialLight = stage.materialLights.length;
  }

  resize(count: number) {
    if (count === this.nodes.length) return;
    this.dispose();
    if (count === 0) return;
    const objects = Array.from({ length: count }, (_, line) => this.lineObjects(line)).flat();
    const data: EnvironmentData = {
      ...this.data,
      objects,
      materials: this.lines.materials,
      particleSystems: undefined,
      worldParticles: undefined,
    };
    const scene = buildEnvironmentScene(data, this.materialContext, false);
    const { lightSegments, materialLights } = buildEnvironmentLighting(data, this.materialContext, scene);
    this.scene = scene;
    this.nodes = scene.nodes.filter((_, index) => index % this.lines.objects.length === 0);
    this.stage.root.add(scene.root);
    this.stage.lightSegments.push(...lightSegments);
    this.stage.materialLights.push(...materialLights);
  }

  update(lines: BeatLines | undefined) {
    for (let line = 0; line < this.nodes.length; line++) {
      const node = this.nodes[line];
      if (node === undefined) continue;
      node.visible = lines !== undefined && line < lines.count;
      if (lines === undefined || !node.visible) continue;
      const rotation = lines.rotations[line] ?? 0;
      const { x, y, z } = turnWithLane(
        { x: lines.x[line] ?? 0, y: this.lines.height, z: lines.along[line] ?? 0 },
        rotation,
      );
      node.position.set(x, y, -z);
      this.angles.y = (-rotation * Math.PI) / 180;
      node.quaternion.setFromEuler(this.angles);
    }
  }

  dispose() {
    if (this.scene === null) return;
    this.stage.root.remove(this.scene.root);
    for (const material of this.scene.materialInstances) material.dispose();
    this.stage.lightSegments.length = this.firstSegment;
    this.stage.materialLights.length = this.firstMaterialLight;
    this.scene = null;
    this.nodes = [];
  }

  private lineObjects(line: number) {
    const first = line * this.lines.objects.length;
    return this.lines.objects.map((object): EnvironmentObjectData => ({
      ...object,
      parent: object.parent < 0 ? -1 : object.parent + first,
      components: {
        ...object.components,
        ParametricBloomFogLightController: object.components?.ParametricBloomFogLightController?.map((light) => ({
          ...light,
          BoxLight: light.BoxLight && { ...light.BoxLight, obj: light.BoxLight.obj + first },
          StageLight: light.StageLight?.kind === 'tube' ? { ...light.StageLight, beatLine: line } : light.StageLight,
        })),
      },
    }));
  }
}
