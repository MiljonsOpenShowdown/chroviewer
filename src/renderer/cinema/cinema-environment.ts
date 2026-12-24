// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/lights/cinema/{mod,defaults}.rs, changed for WebGL2/three.js
import { Euler, Quaternion, Vector3 } from 'three';

import type { CinemaMap } from '../../core/cinema';
import { decomposeTransform } from '../../core/noodle-runtime';
import {
  objectWorldMatrix,
  setWorldPosition,
  setWorldRotation,
  trackWrapperPrefix,
} from '../environment/chroma-environment';
import type { EnvironmentData } from '../environment/types';

type Vector = [number, number, number];
type Match = (name: string, parent: string | undefined) => boolean;

const RAD_TO_DEG = 180 / Math.PI;
/** Positions and rotations are world space of version 3 maps: Unity's. */
const VERSION = 3;

const contains =
  (part: string): Match =>
  (name) =>
    name.includes(part);
const mainConstruction: Match = (name, parent) => name === 'Construction' && parent !== 'PlayersPlace';

class Edits {
  constructor(private readonly data: EnvironmentData) {}

  private object(index: number) {
    return this.data.objects[index];
  }

  /** Chroma puts an object with a track into a wrapper, which has its transform. */
  private transformOf(index: number) {
    const parent = this.object(index)?.parent ?? -1;
    return this.object(parent)?.name.startsWith(trackWrapperPrefix) === true ? parent : index;
  }

  private parentOf(index: number) {
    return this.object(this.transformOf(index))?.parent ?? -1;
  }

  private isActive(index: number): boolean {
    const object = this.object(index);
    return object === undefined || (object.active && this.isActive(object.parent));
  }

  nameOf(index: number) {
    return this.object(index)?.name ?? '';
  }

  find(match: Match, activeOnly = true) {
    return this.data.objects.flatMap(({ name }, index) =>
      !name.startsWith(trackWrapperPrefix) &&
      match(name, this.object(this.parentOf(index))?.name) &&
      (!activeOnly || this.isActive(index))
        ? [index]
        : [],
    );
  }

  last(match: string | Match, activeOnly = true) {
    return this.find(typeof match === 'string' ? (name) => name === match : match, activeOnly).slice(-1);
  }

  childrenOf(index: number) {
    return this.data.objects.flatMap((_, child) => (this.parentOf(child) === index ? [child] : []));
  }

  position(index: number): Vector {
    const { x, y, z } = new Vector3().setFromMatrixPosition(objectWorldMatrix(this.data, this.transformOf(index)));
    return [x, y, -z];
  }

  euler(index: number): Vector {
    const rotation = new Quaternion();
    decomposeTransform(objectWorldMatrix(this.data, this.transformOf(index)), new Vector3(), rotation, new Vector3());
    const { x, y, z } = new Euler().setFromQuaternion(rotation, 'YXZ');
    return [-x * RAD_TO_DEG, -y * RAD_TO_DEG, z * RAD_TO_DEG];
  }

  /** The ring system places the rings, so only their scale can change. */
  private isRing(index: number) {
    return this.object(index)?.components?.TrackLaneRing !== undefined;
  }

  setPosition(index: number, position: Vector) {
    if (!this.isRing(index)) setWorldPosition(this.data, this.transformOf(index), position, VERSION);
  }

  setEuler(index: number, rotation: Vector) {
    if (!this.isRing(index)) setWorldRotation(this.data, this.transformOf(index), rotation);
  }

  setScale(index: number, scale: Vector) {
    const object = this.object(this.transformOf(index));
    if (object !== undefined) object.scale = scale;
  }

  raiseLocally(index: number, up: number) {
    const object = this.object(this.transformOf(index));
    if (object !== undefined) object.position = [object.position[0], object.position[1] + up, object.position[2]];
  }

  setActive(index: number, active: boolean) {
    const object = this.object(index);
    if (object !== undefined) object.active = active;
  }

  hide(...indices: number[]) {
    for (const index of indices) this.setActive(index, false);
  }

  /** Keeps the coordinates that are left out. */
  move(indices: number[], { x, y, z }: { x?: number; y?: number; z?: number }) {
    for (const index of indices) {
      const position = this.position(index);
      this.setPosition(index, [x ?? position[0], y ?? position[1], z ?? position[2]]);
    }
  }

  spread(indices: number[], x: number) {
    for (const index of indices) this.move([index], { x: this.position(index)[0] < 0 ? -x : x });
  }

  place(name: string, position: Vector, scale?: Vector, rotation?: Vector) {
    for (const index of this.last(name)) {
      this.setPosition(index, position);
      if (scale !== undefined) this.setScale(index, scale);
      if (rotation !== undefined) this.setEuler(index, rotation);
    }
  }

  spreadLasers(x: number) {
    for (const pair of this.find(contains('RotatingLasersPair'))) this.spread(this.childrenOf(pair), x);
  }
}

/** The digit of "name (digit)", 0 for the name alone. */
function copyNumber(name: string, base: string) {
  const digit = new RegExp(`${base}(?: \\((\\d)\\))?$`).exec(name);
  return digit === null ? undefined : Number(digit[1] ?? 0);
}

const spectrogram: Match = (name) => name === 'Spectrogram';

/** What Cinema changes in its environments to make room for the screen. */
function applyDefaults(edits: Edits, environment: string) {
  edits.hide(...edits.last((name) => name === 'FrontLights' || name === 'FrontLight'));
  edits.hide(...edits.last((name, parent) => name === 'DirectionalLight' && parent === 'CoreLighting', false));

  switch (environment) {
    case 'NiceEnvironment':
    case 'BigMirrorEnvironment':
      for (const index of edits.find(contains('DoubleColorLaser'))) {
        const copy = copyNumber(edits.nameOf(index), '^DoubleColorLaser');
        if (copy === undefined) continue;
        const [x, y, z] = edits.position(index);
        edits.setPosition(index, [x + (copy % 2 === 0 ? -18 : 18), y, z - 28.5]);
      }
      edits.spreadLasers(20);
      break;
    case 'BTSEnvironment':
      edits.hide(...edits.last('MagicDoorSprite'));
      for (const pair of edits.find(contains('PillarPair'))) {
        const name = edits.nameOf(pair);
        const copy = copyNumber(name, 'PillarPair');
        if (copy === undefined) continue;
        for (const pillar of edits.find((child, parent) => child.includes('Pillar') && parent === name)) {
          edits.move([pillar], { x: (16 + copy * 2.3) * (edits.nameOf(pillar) === 'PillarL' ? -1 : 1) });
        }
        edits.move([pair], { y: edits.position(pair)[1] - 2 });
      }
      break;
    case 'OriginsEnvironment':
      edits.spread(edits.find(spectrogram), 12);
      break;
    case 'KDAEnvironment':
      for (const index of edits.last(mainConstruction)) edits.setScale(index, [1, 2, 1]);
      for (const index of edits.find(contains('Tentacle'))) {
        const side = edits.position(index)[0] < 0 ? -1 : 1;
        const [x, , z] = edits.euler(index);
        edits.move([index], { x: 15 * side });
        edits.setEuler(index, [x, -135 * side, z]);
      }
      edits.spread(
        edits.find((name) => name.includes('Laser') && !name.includes('RotatingLasersPair')),
        10,
      );
      edits.move(edits.find(contains('GlowTopLine')), { y: 20 });
      edits.spreadLasers(18);
      break;
    case 'RocketEnvironment':
      edits.spread(edits.find(contains('RocketCar')), 16);
      for (const index of edits.last('RocketArena')) edits.setScale(index, [2.38, 2, 1]);
      edits.place('RocketArenaLight', [0, 5.8, 42.4], [2.38, 1, 1], [90, 180, 0]);
      edits.place('RocketGateLight', [0, -3, 64], [2.6, 1, 4.5]);
      break;
    case 'DragonsEnvironment':
      edits.spread(edits.find(spectrogram), 16);
      edits.spreadLasers(20);
      edits.move(edits.find(contains('TopConstruction')), { y: 27 });
      edits.move(edits.last('HallConstruction'), { y: 22 });
      edits.hide(...edits.find(contains('PanelsTrackLaneRing')));
      break;
    case 'Dragons2Environment':
      for (const side of ['Left', 'Right']) {
        edits.hide(...edits.last((name, parent) => name === side && parent === 'CoreLighting', false));
      }
      for (const index of edits.find(spectrogram)) {
        const left = edits.position(index)[0] < 0;
        edits.move([index], { x: left ? -18 : 18 });
        edits.setEuler(index, [0, left ? 170 : 10, 0]);
      }
      for (const index of edits.last('HallConstruction')) {
        edits.move([index], { y: 17.2 });
        edits.setScale(index, [1, 0.7, 1]);
      }
      edits.hide(...edits.find(contains('PanelsTrackLaneRing')));
      break;
    case 'LinkinParkEnvironment': {
      edits.hide(...edits.last((name, parent) => name === 'Logo' && parent === 'Environment'));
      for (const index of edits.last('Environment')) edits.setScale(index, [4, 3, 3]);
      const unscaled: Vector = [1 / 4, 1 / 3, 1 / 3];
      edits.place('TrackConstruction', [0.9, 0, 106.5], unscaled);
      edits.place('TrackMirror', [0.3, 0, 6.55], unscaled);
      edits.place('TrackShadow', [0, -0.3, 126.1], unscaled);
      for (const name of ['PlayersPlace', 'PlayersPlaceShadow']) {
        for (const index of edits.last(name)) edits.setScale(index, unscaled);
      }
      break;
    }
    case 'KaleidoscopeEnvironment':
      edits.hide(...edits.last(mainConstruction), ...edits.last('TrackMirror'));
      for (const [cone, up] of [
        ['Cone', 2.5],
        ['Cone (1)', -2.5],
      ] as const) {
        for (const index of edits.find((name, parent) => name === cone && parent === 'ConeRing(Clone)')) {
          edits.raiseLocally(index, up);
        }
      }
      break;
    case 'InterscopeEnvironment':
      edits.hide(...edits.last('Plane (1)'), ...edits.last('Plane (4)'), ...edits.find(contains('NeonTop')));
      break;
    case 'CrabRaveEnvironment':
    case 'MonstercatEnvironment':
      for (const index of edits.find((name) => name === 'SmallTrackLaneRing(Clone)')) edits.setScale(index, [3, 3, 1]);
      edits.place('GlowLineL', [-10, -1.5, 9.5]);
      edits.place('GlowLineR', [10, -1.5, 9.5]);
      edits.place('GlowLineL (1)', [-12, 1.5, -20]);
      edits.place('GlowLineR (1)', [12, 1.5, -20]);
      edits.hide(...edits.find(contains('MonstercatLogo')));
      for (const index of edits.find(contains('GlowTopLine'))) edits.setScale(index, [2, 2, 2]);
      [0, -3, 3, -6, 6, -9, 9].forEach((x, line) => {
        edits.place(`GlowTopLine (${String(line + 5)})`, [x, 12, Math.abs(x) === 9 ? 1 : 0]);
      });
      for (const index of edits.find(contains('RotatingLasersPair'))) edits.setEuler(index, [-15, 0, 180]);
      edits.place('FarBuildings', [0, -5, -30], [1.1, 1, 1]);
      for (const index of edits.last(mainConstruction)) {
        edits.setPosition(index, [0, -1, 2]);
        edits.setScale(index, [1.5, 1, 1]);
      }
      edits.place('VConstruction', [0, 2, -1], [1, 1, 0.7]);
      edits.place('TrackMirror', [0, -1, 9.75], [1.8, 1, 1]);
      [9.9, 9.7, 9.5, 9.3].forEach((z, pair) => {
        const right = pair === 0 ? 4 : pair * 2 + 5;
        edits.place(`Laser (${String(right)})`, [12.4, 10, z], undefined, [0, 0, -30]);
        edits.place(`Laser (${String(right + 1)})`, [-12.4, 10, z], undefined, [0, 0, 30]);
      });
      break;
    case 'SkrillexEnvironment':
      edits.place('SkrillexLogo', [-0.23, 15.5, 60]);
      edits.place('SkrillexLogo (1)', [-0.23, -15.5, 60]);
      break;
    case 'PyroEnvironment':
      edits.hide(...edits.last('PyroLogo'));
      edits.place('LightGroupLeft', [-11.1, 0.99, 59], [0.7, 0.7, 0.7]);
      edits.place('LightGroupRight', [11.1, 0.99, 59], [0.7, 0.7, 0.7]);
      edits.hide(...edits.last('Video'), ...edits.find(contains('ScreenSetup')));
      edits.place('LightBoxesScaffoldingLeft', [-37.65, -2.92, 50.54]);
      edits.place('LightBoxesScaffoldingRight', [37.65, -2.92, 50.54]);
      edits.place('LightGroupCloserLeft', [-35.13, -0.02, 66.74]);
      edits.place('LightGroupCloserRight', [35.13, -0.02, 66.74]);
      edits.place('Stairs', [0, -1, 51.31]);
      edits.place('CrowdFlipbookGroup', [-4.83, -0.4, -1.8]);
      break;
    case 'LizzoEnvironment':
      edits.place('Rainbow', [0, 2.1, 65.51], [2, 2, 2]);
      edits.place('BehindRainbowSpotlights', [0, 2.1, 62.24], [2, 2, 2]);
      break;
    case 'WeaveEnvironment':
      edits.place('LightGroup14', [-3.85, 1.5, 20.9]);
      edits.place('LightGroup15', [3.85, 1.5, 20.9]);
      break;
    case 'EDMEnvironment':
      edits.place('Spectrograms', [0, -2, 1.2]);
      break;
  }
}

/** Old names in configs, as Cinema translates them. */
const RENAMED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  BigMirrorEnvironment: {
    GlowLineL: 'NeonTubeDirectionalL',
    GlowLineL2: 'NeonTubeDirectionalFL',
    GlowLineR: 'NeonTubeDirectionalR',
    GlowLineR2: 'NeonTubeDirectionalFR',
  },
  NiceEnvironment: { 'TrackLaneRing(Clone)': 'SmallTrackLaneRing(Clone)' },
};

/** A copy of an environment with Cinema's own changes and those of the map's config. */
export function editCinemaEnvironment(source: EnvironmentData, map: CinemaMap): EnvironmentData {
  // Only fields of the objects are written
  const data = { ...source, objects: source.objects.map((object) => ({ ...object })) };
  const edits = new Edits(data);
  if (map.defaultEdits) applyDefaults(edits, data.id);
  for (const { name: configName, parentName, active, position, rotation, scale } of map.edits) {
    const name = RENAMED[data.id]?.[configName] ?? configName;
    const parentOf = data.id === 'BigMirrorEnvironment' && parentName === 'Buildings' ? 'Environment' : parentName;
    const found = edits.find(
      (candidate, parent) => candidate === name && (parentOf === undefined || parent === parentOf),
      false,
    );
    for (const index of found) {
      if (
        data.id === 'PyroEnvironment' &&
        name.startsWith('LightGroup') &&
        position !== undefined &&
        Math.abs(position[1] - 1.99) < 0.1
      )
        continue;
      if (active !== undefined) edits.setActive(index, active);
      if (position !== undefined) edits.setPosition(index, position);
      if (rotation !== undefined) edits.setEuler(index, rotation);
      if (scale !== undefined) edits.setScale(index, scale);
    }
  }
  return data;
}
