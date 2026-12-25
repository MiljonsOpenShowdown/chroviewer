import {
  Color,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  ShaderMaterial,
  TextureLoader,
  Vector3,
  Vector4,
  type BufferGeometry,
  type Camera,
  type Group,
  type Material,
  type Texture,
} from 'three';

import type { PointSampleContext } from '../../core/animation/point-definition';
import { secondsToSongBpmTime, songBpmTimeToSeconds } from '../../core/beatmap/bpm';
import { BOMB_COLOR, type ColorScheme, type Rgb } from '../../core/colors';
import type { NoodleBeatmapData, NoodleObjectData } from '../../core/noodle-data';
import { noodleTrackControlsTime, sampleNoodlePlayerTrack, type NoodleTransform } from '../../core/noodle-runtime';
import { NOTE_Y_OFFSET, Y_OFFSET, Z_OFFSET } from '../../core/placement/grid';
import {
  aheadDistance,
  isVisibleBeforeHit,
  jumpAtState,
  noteJumpAheadDistance,
  preJumpTravelBeats,
  spawnFlipProgress,
  spawnFlipYOffset,
  spawnProgress,
  spawnRotationProgress,
  wallAheadDistance,
  wallSpawnScale,
  type ObjectMotion,
} from '../../core/placement/jump-path';
import {
  arcEndOffsetY,
  type ArcHeadObject,
  type ArcInstance,
  type BombInstance,
  type ChainLinkInstance,
  type MapRenderData,
  type NoteInstance,
  type WallInstance,
} from '../../core/placement/map-render-data';
import type { ReplayPose } from '../../core/replay/types';
import { createSpawnState, type SpawnState } from '../../core/spawn/variable-njs';
import { vivifyCullingAccepts, type VivifyCulling } from '../../core/vivify-camera';
import type { FogUniforms } from '../bloomfog/pipeline';
import { arcAttracted, arcIntensity } from '../game-objects/arc-effects';
import {
  createGameArcMaterial,
  createGameArrowGlowMaterial,
  createGameArrowMaterial,
  createGameBombMaterial,
  createGameCircleGlowMaterial,
  createGameNoteMaterial,
  createGameSpawnFlashMaterial,
  createGameWallCoreLowMaterial,
  createGameWallCoreMaterial,
  createGameWallFrameMaterial,
  GAME_RENDER_ORDER,
} from '../game-objects/object-materials';
import { acquireObjectPack, type ObjectPack } from '../game-objects/object-pack';
import {
  sampleSpawnFlash,
  SPAWN_FLASH_DURATION,
  SPAWN_FLASH_Y_OFFSET,
  spawnFlashGeometry,
} from '../game-objects/spawn-flash';
import type { RendererLook } from '../look';
import {
  createArcMaterial,
  createArrowGlowMaterial,
  createBombMaterial,
  createCircleGlowMaterial,
  createDecorativeArrowGlowMaterial,
  createDecorativeDirectionalMaterial,
  createDirectionalMaterial,
  createHitLineMaterial,
  createLegacySolidObstacleMaterial,
  createNoteMaterial,
  createObstacleDisplacementMaterial,
  createObstacleFakeGlowMaterial,
  createObstacleMaterial,
  createObstacleOutlineMaterial,
} from '../materials/map-object-materials';
import { linearColor, shaderColorUniform, shaderNumberUniform, shaderUniformValue } from '../materials/shared';
import { AFTER_SCREEN_DISPLACEMENT_LAYER, SCREEN_DISPLACEMENT_LAYER } from '../mirror/planar-mirror';
import { NoteLookRotation } from '../note-look-rotation';
import { createNoteReflection } from '../note-reflection';
import {
  arcCrossedStripGeometry,
  arrowGeometry,
  arrowGlowGeometry,
  bombGeometry,
  chainLinkGeometry,
  circleGlowGeometry,
  noteBodyGeometry,
  wallCoreGeometry,
  wallFrameGeometry,
} from '../object-geometry';
import type { ReplayView } from '../replay/replay-view';
import type { DrawVivifyObject } from '../vivify/vivify-objects';
import { wallTransform } from '../wall-transform';
import { ActiveWindowIndex } from './active-window-index';
import { InstancedGroup } from './instanced-group';
import {
  animatedNoodleColor,
  noodleMovementBeat,
  noodleObjectVisible,
  sampleNoodleRenderObject,
} from './noodle-object-runtime';
import { NoodleObjectTransform } from './noodle-object-transform';
import { NoteHitboxes } from './note-hitboxes';

interface ArcEntry {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  arc: ArcInstance;
  head: ArcHeadObject | null;
}

type MovingObject = ObjectMotion & Pick<NoteInstance, 'noodle' | 'worldRotation'>;

const createMovingObject = (): MovingObject => ({
  beat: 0,
  enterBeat: 0,
  spawnBeat: 0,
  despawnBeat: 0,
  hjdBeats: 0,
  unitsPerBeat: 0,
});

interface NoteLookState {
  rotation: Quaternion;
  nextPreviewBeat: number;
  lastSampleTime: number;
  finished: boolean;
  usesReplayPoses: boolean;
}

interface WallCoreEntry {
  matrix: Matrix4;
  color: readonly [number, number, number, number?];
  dissolve: number;
  cutoutSeed: number;
  uvScale: Rgb;
  distance: number;
}

const zAxis = new Vector3(0, 0, 1);
const yAxis = new Vector3(0, 1, 0);
const mapPlayerCenter = new Vector3(0, 1.7, 0);
const degToRad = Math.PI / 180;
const previewRotationFps = 90;
const white: Rgb = [1, 1, 1];
const unitScale: Rgb = [1, 1, 1];
// BombNoteHD's _SimpleColor
const GAME_BOMB_COLOR: Rgb = [0.2509804, 0.2509804, 0.2509804];
const GAME_BOMB_FLASH_COLOR: Rgb = [0.1, 0.1, 0.1];
const GAME_FACE_Z = 0.2532;
// The dot of a chain link: the note's dot at a fifth of its size, on the link's own face
const chainLinkDotMatrix = new Matrix4().makeScale(0.2, 0.2, 0.2478 / GAME_FACE_Z);

function createWindowIndex<T extends { despawnBeat: number; noodle?: NoodleObjectData }>(
  items: readonly T[],
  noodle: NoodleBeatmapData,
  startBeat: (item: T) => number,
) {
  return new ActiveWindowIndex(
    items.length,
    (index) => {
      const item = items[index];
      return item === undefined ? Infinity : startBeat(item);
    },
    (index) => {
      const item = items[index];
      return noodleTrackControlsTime(item?.noodle, noodle) ? Infinity : (item?.despawnBeat ?? -Infinity);
    },
    true,
  );
}

export class MapObjectRenderer {
  private drawVivifyObject: DrawVivifyObject | undefined;
  private cameraCulling: VivifyCulling | null | undefined;
  private readonly hitLine = new Mesh(new PlaneGeometry(2.5, 0.025), createHitLineMaterial());
  private readonly hitboxes = new NoteHitboxes();
  private readonly noteReflection = createNoteReflection();
  private readonly sliderMistNoise = new TextureLoader().load(
    `${import.meta.env.BASE_URL}textures/slider-mist-noise.png`,
  );
  private readonly obstacleDisplacementNoise = new TextureLoader().load(
    `${import.meta.env.BASE_URL}textures/obstacle-displacement-noise.png`,
  );
  private readonly matrix = new Matrix4();
  private readonly wallRootMatrix = new Matrix4();
  private readonly wallGeometryMatrix = new Matrix4();
  private readonly position = new Vector3();
  private readonly wallOffset = new Vector3();
  private readonly spawnPosition = new Vector3();
  private readonly poseHeadPosition = new Vector3();
  private readonly cameraPosition = new Vector3();
  private readonly wallWorldPosition = new Vector3();
  private readonly quaternion = new Quaternion();
  private readonly noteLookRotation = new NoteLookRotation();
  private readonly scale = new Vector3();
  private readonly pose = {
    matrix: this.matrix,
    position: this.position,
    quaternion: this.quaternion,
    scale: this.scale,
  };
  private readonly noodleObjectTransform = new NoodleObjectTransform();
  private readonly arcColor = new Color();
  private readonly wallEdgeScale: [number, number, number] = [1, 1, 1];
  private readonly displacementViewProjection = new Matrix4();
  private readonly displacementClip = new Matrix4();
  private readonly displacementCorner = new Vector4();
  private readonly displacementRegion = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  private readonly noteLookStates = new Map<NoteInstance, NoteLookState>();

  private data: MapRenderData | null = null;
  private colors: ColorScheme | null = null;
  private noteBodies: InstancedGroup[] = [];
  private arrows: InstancedGroup[] = [];
  private decorativeArrows: InstancedGroup[] = [];
  private arrowGlows: InstancedGroup[] = [];
  private decorativeArrowGlows: InstancedGroup[] = [];
  private circleGlows: InstancedGroup[] = [];
  private bombs: InstancedGroup | null = null;
  private links: InstancedGroup[] = [];
  private wallCores: InstancedGroup | null = null;
  private legacySolidWallCores: InstancedGroup | null = null;
  private wallFrames: InstancedGroup | null = null;
  private wallFakeGlows: InstancedGroup | null = null;
  private wallCoreLowMaterial: Material | null = null;
  private wallCoreHighMaterial: ShaderMaterial | null = null;
  private wallCoreEntries: WallCoreEntry[] = [];
  private screenDisplacementEffects = false;
  private noteSpawnLight = true;
  private previewHitNotes = true;
  private previewHitLine = false;
  private previewNotesLookAtPlayer = false;
  private gameplayNotesVisible = true;
  private showHitboxes = false;
  private instanceGroups: InstancedGroup[] = [];
  private arcEntries: ArcEntry[] = [];
  private noteReplayWindows: ActiveWindowIndex | null = null;
  private bombWindows: ActiveWindowIndex | null = null;
  private linkReplayWindows: ActiveWindowIndex | null = null;
  private wallWindows: ActiveWindowIndex | null = null;
  private arcWindows: ActiveWindowIndex | null = null;
  private objectBeat = Number.NaN;
  // Only for a map with note jump speed events: the movement of this frame, and that of any other time
  private movement: SpawnState | null = null;
  private leadInBeats = 0;
  private readonly frameState = createSpawnState();
  private readonly sampleState = createSpawnState();
  private readonly frameMotion = createMovingObject();
  private readonly sampleMotion = createMovingObject();
  private readonly arcMotion: Pick<ArcInstance, 'noodle' | 'spawnBeat' | 'despawnBeat' | 'hjdBeats' | 'unitsPerBeat'> =
    {
      spawnBeat: 0,
      despawnBeat: 0,
      hjdBeats: 0,
      unitsPerBeat: 0,
    };
  private ownedMaterials: Material[] = [];
  private noteColorMaterials: ShaderMaterial[] = [];
  private obstacleColorMaterials: ShaderMaterial[] = [];
  // Game look only. Null until its objects are there, the classic ones are drawn so long
  private pack: ObjectPack | null = null;
  private releasePack: (() => void) | null = null;
  private chainHeads: InstancedGroup | null = null;
  private spawnFlashes: InstancedGroup | null = null;
  private readonly linkDotMatrix = new Matrix4();
  private readonly arcInverse = new Matrix4();
  private readonly attraction = new Vector3();
  private readonly flash = { x: 0, y: 0, offsetY: 0, alpha: 0 };
  private readonly flashColor: [number, number, number, number] = [0, 0, 0, 0];

  constructor(
    private readonly root: Group,
    private readonly fog: FogUniforms,
    private readonly screenDisplacementTexture: { value: Texture },
    private readonly camera: Camera,
    look: RendererLook = 'classic',
  ) {
    this.sliderMistNoise.wrapS = RepeatWrapping;
    this.sliderMistNoise.wrapT = RepeatWrapping;
    this.obstacleDisplacementNoise.wrapS = RepeatWrapping;
    this.obstacleDisplacementNoise.wrapT = RepeatWrapping;
    this.hitLine.name = 'preview-hit-line';
    this.hitLine.geometry.rotateX(-Math.PI / 2);
    this.hitLine.position.set(0, 0.01, -Z_OFFSET);
    this.hitLine.visible = false;
    this.root.add(this.hitLine, this.hitboxes.root);
    if (look === 'game') {
      this.releasePack = acquireObjectPack((pack) => {
        const { data, colors } = this;
        this.clear();
        this.pack = pack;
        if (data !== null && colors !== null) this.setMap(data, colors);
      });
    }
  }

  private createClassicGroups(data: MapRenderData, colors: ColorScheme) {
    const noteMaterials = [
      createNoteMaterial(this.fog, colors.leftNote, this.noteReflection),
      createNoteMaterial(this.fog, colors.rightNote, this.noteReflection),
    ];
    const directionalMaterials = [createDirectionalMaterial(this.fog), createDirectionalMaterial(this.fog)];
    const usesDecorativeArrows = data.notes.some((note) => note.noodle !== undefined && !note.interactable);
    const decorativeDirectionalMaterials = usesDecorativeArrows
      ? [createDecorativeDirectionalMaterial(this.fog), createDecorativeDirectionalMaterial(this.fog)]
      : [];
    const arrowGlowMaterials = [createArrowGlowMaterial(this.fog), createArrowGlowMaterial(this.fog)];
    const decorativeArrowGlowMaterials = usesDecorativeArrows
      ? [createDecorativeArrowGlowMaterial(this.fog), createDecorativeArrowGlowMaterial(this.fog)]
      : [];
    const circleGlowMaterials = [createCircleGlowMaterial(this.fog), createCircleGlowMaterial(this.fog)];
    const bombMaterial = createBombMaterial(this.fog, this.noteReflection);
    const wallCoreLowMaterial = createObstacleMaterial(this.fog, colors.obstacle);
    const wallCoreHighMaterial = createObstacleDisplacementMaterial(
      this.fog,
      colors.obstacle,
      this.screenDisplacementTexture,
      this.obstacleDisplacementNoise,
    );
    const legacySolidWallCoreMaterial = data.walls.some((wall) => wall.legacySolidCore === true)
      ? createLegacySolidObstacleMaterial(colors.obstacle)
      : null;
    this.wallCoreLowMaterial = wallCoreLowMaterial;
    this.wallCoreHighMaterial = wallCoreHighMaterial;
    const wallFrameMaterial = createObstacleOutlineMaterial(this.fog, colors.obstacle);
    const wallFakeGlowMaterial = createObstacleFakeGlowMaterial(this.fog, colors.obstacle);
    this.noteColorMaterials = noteMaterials;
    this.obstacleColorMaterials = [
      wallCoreLowMaterial,
      wallCoreHighMaterial,
      ...(legacySolidWallCoreMaterial === null ? [] : [legacySolidWallCoreMaterial]),
      wallFrameMaterial,
      wallFakeGlowMaterial,
    ];
    this.ownedMaterials = [
      ...noteMaterials,
      ...directionalMaterials,
      ...decorativeDirectionalMaterials,
      ...arrowGlowMaterials,
      ...decorativeArrowGlowMaterials,
      ...circleGlowMaterials,
      bombMaterial,
      wallCoreLowMaterial,
      wallCoreHighMaterial,
      ...(legacySolidWallCoreMaterial === null ? [] : [legacySolidWallCoreMaterial]),
      wallFrameMaterial,
      wallFakeGlowMaterial,
    ];

    this.noteBodies = noteMaterials.map(
      (material) => new InstancedGroup(noteBodyGeometry(), material, data.capacity.notes),
    );
    this.arrows = directionalMaterials.map(
      (material) => new InstancedGroup(arrowGeometry(), material, data.capacity.notes),
    );
    this.decorativeArrows = decorativeDirectionalMaterials.map(
      (material) => new InstancedGroup(arrowGeometry(), material, data.capacity.notes),
    );
    this.arrowGlows = arrowGlowMaterials.map(
      (material) => new InstancedGroup(arrowGlowGeometry(), material, data.capacity.notes),
    );
    this.decorativeArrowGlows = decorativeArrowGlowMaterials.map(
      (material) => new InstancedGroup(arrowGlowGeometry(), material, data.capacity.notes),
    );
    this.circleGlows = circleGlowMaterials.map(
      (material) => new InstancedGroup(circleGlowGeometry(), material, data.capacity.notes),
    );
    this.bombs = new InstancedGroup(bombGeometry(), bombMaterial, data.capacity.bombs);
    this.links = noteMaterials.map(
      (material) => new InstancedGroup(chainLinkGeometry(), material, data.capacity.chainLinks),
    );
    this.wallCores = new InstancedGroup(wallCoreGeometry(), wallCoreLowMaterial, data.capacity.walls);
    this.legacySolidWallCores =
      legacySolidWallCoreMaterial === null
        ? null
        : new InstancedGroup(wallCoreGeometry(), legacySolidWallCoreMaterial, data.capacity.walls);
    this.wallFrames = new InstancedGroup(wallFrameGeometry(), wallFrameMaterial, data.capacity.walls, true);
    this.wallFakeGlows = new InstancedGroup(wallFrameGeometry(), wallFakeGlowMaterial, data.capacity.walls, true);
    this.wallCores.mesh.userData.mirrorExcluded = true;
    if (this.legacySolidWallCores !== null) this.legacySolidWallCores.mesh.userData.mirrorExcluded = true;
    this.wallFakeGlows.mesh.userData.mirrorExcluded = true;
    for (const group of [...this.arrowGlows, ...this.decorativeArrowGlows]) {
      group.mesh.layers.set(AFTER_SCREEN_DISPLACEMENT_LAYER);
    }
    this.instanceGroups = [
      ...this.noteBodies,
      ...this.arrows,
      ...this.decorativeArrows,
      ...this.arrowGlows,
      ...this.decorativeArrowGlows,
      ...this.circleGlows,
      this.bombs,
      ...this.links,
      this.wallCores,
      ...(this.legacySolidWallCores === null ? [] : [this.legacySolidWallCores]),
      this.wallFrames,
      this.wallFakeGlows,
    ];
  }

  private createGameGroups(data: MapRenderData, colors: ColorScheme, pack: ObjectPack) {
    const noteMaterial = createGameNoteMaterial(this.fog, pack);
    const arrowMaterial = createGameArrowMaterial(this.fog, pack);
    const arrowGlowMaterial = createGameArrowGlowMaterial(this.fog, pack);
    const circleGlowMaterial = createGameCircleGlowMaterial(this.fog, pack);
    const bombMaterial = createGameBombMaterial(this.fog, pack);
    const wallFrameMaterial = createGameWallFrameMaterial(this.fog, pack);
    const spawnFlashMaterial = createGameSpawnFlashMaterial(pack);
    const legacySolidWallCoreMaterial = data.walls.some((wall) => wall.legacySolidCore === true)
      ? createLegacySolidObstacleMaterial(colors.obstacle)
      : null;
    this.wallCoreLowMaterial = createGameWallCoreLowMaterial(this.fog, pack);
    this.wallCoreHighMaterial = createGameWallCoreMaterial(this.fog, pack, this.screenDisplacementTexture);
    this.ownedMaterials = [
      noteMaterial,
      arrowMaterial,
      arrowGlowMaterial,
      circleGlowMaterial,
      bombMaterial,
      this.wallCoreLowMaterial,
      this.wallCoreHighMaterial,
      wallFrameMaterial,
      spawnFlashMaterial,
      ...(legacySolidWallCoreMaterial === null ? [] : [legacySolidWallCoreMaterial]),
    ];
    if (legacySolidWallCoreMaterial !== null) this.obstacleColorMaterials = [legacySolidWallCoreMaterial];

    const { notes, bombs, chainLinks, walls } = data.capacity;
    const group = (geometry: BufferGeometry, material: Material, capacity: number, renderOrder = 0, layer = 0) => {
      const created = new InstancedGroup(geometry, material, capacity);
      created.mesh.renderOrder = renderOrder;
      created.mesh.layers.set(layer);
      this.instanceGroups.push(created);
      return created;
    };
    // The colour is per instance, so both hands share one group
    const both = (created: InstancedGroup) => [created, created];
    this.noteBodies = both(group(pack.geometry('note_cube'), noteMaterial, notes));
    this.chainHeads = group(pack.geometry('chain_head'), noteMaterial, notes);
    this.arrows = this.decorativeArrows = both(group(pack.geometry('arrow'), arrowMaterial, notes));
    this.arrowGlows = this.decorativeArrowGlows = both(
      group(
        new PlaneGeometry(0.56, 0.28).translate(0, 0.1036, GAME_FACE_Z),
        arrowGlowMaterial,
        notes,
        GAME_RENDER_ORDER.glow,
        AFTER_SCREEN_DISPLACEMENT_LAYER,
      ),
    );
    this.circleGlows = both(
      group(new PlaneGeometry(0.5, 0.5).translate(0, 0, GAME_FACE_Z), circleGlowMaterial, notes + chainLinks),
    );
    this.bombs = group(pack.geometry('bomb'), bombMaterial, bombs);
    this.links = both(group(pack.geometry('chain_link'), noteMaterial, chainLinks));
    this.wallFrames = group(pack.geometry('wall_frame'), wallFrameMaterial, walls);
    this.wallCores = group(pack.geometry('wall_core'), this.wallCoreLowMaterial, walls);
    if (legacySolidWallCoreMaterial !== null) {
      this.legacySolidWallCores = group(wallCoreGeometry(), legacySolidWallCoreMaterial, walls);
      this.legacySolidWallCores.mesh.userData.mirrorExcluded = true;
    }
    this.spawnFlashes = group(
      spawnFlashGeometry(),
      spawnFlashMaterial,
      notes + bombs + chainLinks,
      GAME_RENDER_ORDER.spawnFlash,
    );
    this.spawnFlashes.mesh.visible = this.noteSpawnLight;
  }

  private createGameArcMesh(arc: ArcInstance, color: Rgb, pack: ObjectPack, songBpm: number) {
    const material = createGameArcMaterial(this.fog, pack, color, {
      ...arc,
      noodle: arc.noodle !== undefined,
      secondsPerBeat: 60 / songBpm,
    });
    const mesh = new Mesh(arcCrossedStripGeometry(arc.points), material);
    mesh.renderOrder = GAME_RENDER_ORDER.arc;
    mesh.layers.set(AFTER_SCREEN_DISPLACEMENT_LAYER);
    return mesh;
  }

  setMap(data: MapRenderData, colors: ColorScheme) {
    this.data = data;
    this.colors = colors;
    this.leadInBeats = preJumpTravelBeats(data.songBpm);
    const { pack } = this;
    const arcColors: Rgb[] = [colors.leftNote, colors.rightNote];
    if (pack === null) this.createClassicGroups(data, colors);
    else this.createGameGroups(data, colors, pack);
    for (const group of this.instanceGroups) this.root.add(group.mesh);
    // the game puts the box of a wall into the camera's depth, and not its frame
    if (this.wallCores !== null) this.wallCores.mesh.userData.castsDepth = true;
    if (this.wallFrames !== null) this.wallFrames.mesh.userData.castsDepth = false;
    this.hitboxes.setCapacity(data.capacity.notes + data.capacity.chainLinks, data.capacity.bombs);
    this.setScreenDisplacementEffects(this.screenDisplacementEffects);

    this.arcEntries = data.arcs.map((arc) => {
      const color = arc.customColor ?? arcColors[arc.colorIndex] ?? colors.leftNote;
      const mesh =
        pack === null ? this.createClassicArcMesh(arc, color) : this.createGameArcMesh(arc, color, pack, data.songBpm);
      this.ownedMaterials.push(mesh.material);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
      return { mesh, arc, head: arc.headObject ?? null };
    });
    this.noteReplayWindows = createWindowIndex(data.notes, data.noodle, (item) => item.enterBeat);
    this.bombWindows = createWindowIndex(data.bombs, data.noodle, (item) => item.enterBeat);
    this.linkReplayWindows = createWindowIndex(data.chainLinks, data.noodle, (item) => item.enterBeat);
    this.wallWindows = createWindowIndex(data.walls, data.noodle, (item) => item.enterBeat);
    this.arcWindows = createWindowIndex(data.arcs, data.noodle, (arc) => arc.spawnBeat);
  }

  private createClassicArcMesh(arc: ArcInstance, color: Rgb) {
    const material = createArcMaterial(this.fog, color, this.sliderMistNoise, {
      ...arc,
      noodle: arc.noodle !== undefined,
    });
    return new Mesh(arcCrossedStripGeometry(arc.points), material);
  }

  setColors(colors: ColorScheme) {
    this.colors = colors;
    [colors.leftNote, colors.rightNote].forEach((color, index) => {
      const material = this.noteColorMaterials[index];
      if (material !== undefined)
        shaderColorUniform(material, '_Color')
          ?.setRGB(...color)
          .convertSRGBToLinear();
    });
    for (const material of this.obstacleColorMaterials) {
      shaderColorUniform(material, '_Color')
        ?.setRGB(...colors.obstacle)
        .convertSRGBToLinear();
    }
    const arcColors = [linearColor(colors.leftNote), linearColor(colors.rightNote)];
    for (const { arc, mesh } of this.arcEntries) {
      if (arc.customColor !== undefined) continue;
      const color = arcColors[arc.colorIndex] ?? arcColors[0];
      if (color === undefined) continue;
      shaderUniformValue(mesh.material, '_ArcColor')?.set(color.r, color.g, color.b, 1);
    }
    this.invalidate();
  }

  setScreenDisplacementEffects(enabled: boolean) {
    this.screenDisplacementEffects = enabled;
    if (this.wallCores === null) return;
    const material = enabled ? this.wallCoreHighMaterial : this.wallCoreLowMaterial;
    if (material !== null) this.wallCores.mesh.material = material;
    this.wallCores.mesh.layers.set(enabled ? SCREEN_DISPLACEMENT_LAYER : 0);
    // Without displacement the scene copy of the shockwave holds the whole wall
    this.wallFakeGlows?.mesh.layers.set(enabled ? AFTER_SCREEN_DISPLACEMENT_LAYER : 0);
    if (this.pack === null) return;
    // Drawn after the shockwave, so not in its scene copy
    if (!enabled) this.wallCores.mesh.layers.set(AFTER_SCREEN_DISPLACEMENT_LAYER);
    this.wallCores.mesh.renderOrder = enabled ? GAME_RENDER_ORDER.wallCore : GAME_RENDER_ORDER.wallCoreLow;
  }

  setPreviewNotesLookAtPlayer(enabled: boolean) {
    if (enabled === this.previewNotesLookAtPlayer) return;
    this.previewNotesLookAtPlayer = enabled;
    this.invalidate();
  }

  /** Game look only: the light beam where a note, chain link or bomb appears. */
  setNoteSpawnLight(enabled: boolean) {
    if (enabled === this.noteSpawnLight) return;
    this.noteSpawnLight = enabled;
    if (this.spawnFlashes !== null) this.spawnFlashes.mesh.visible = enabled;
    this.invalidate();
  }

  setPreviewHitNotes(enabled: boolean) {
    if (enabled === this.previewHitNotes) return;
    this.previewHitNotes = enabled;
    this.invalidate();
  }

  setShowHitboxes(enabled: boolean) {
    if (enabled === this.showHitboxes) return;
    this.showHitboxes = enabled;
    this.hitboxes.root.visible = enabled;
    this.invalidate();
  }

  setPreviewHitLine(enabled: boolean) {
    if (enabled === this.previewHitLine) return;
    this.previewHitLine = enabled;
    this.invalidate();
  }

  setGameplayNotesVisible(visible: boolean) {
    if (visible === this.gameplayNotesVisible) return;
    this.gameplayNotesVisible = visible;
    this.invalidate();
  }

  invalidate() {
    this.objectBeat = Number.NaN;
    this.noteLookStates.clear();
  }

  wallDisplacementRegion(camera: Camera) {
    const walls = this.wallCores;
    const material = this.wallCoreHighMaterial;
    if (walls === null || material === null || walls.mesh.material !== material || walls.mesh.count === 0) return null;
    const region = this.displacementRegion;
    region.minX = region.minY = Number.POSITIVE_INFINITY;
    region.maxX = region.maxY = Number.NEGATIVE_INFINITY;
    const strength = shaderNumberUniform(material, '_WallDisplacementStrength') ?? 0;
    const tintToWhite = shaderNumberUniform(material, '_WallTintToWhite') ?? 0;
    const alphas = walls.mesh.geometry.getAttribute('instanceColorAlpha');
    const geometry = walls.mesh.geometry;
    if (geometry.boundingBox === null) geometry.computeBoundingBox();
    const bounds = geometry.boundingBox;
    if (bounds === null) return null;
    const viewProjection = this.displacementViewProjection.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    const corner = this.displacementCorner;
    for (let index = 0; index < walls.mesh.count; index++) {
      const clip = walls.mesh.getMatrixAt(index, this.displacementClip);
      clip.premultiply(walls.mesh.matrixWorld).premultiply(viewProjection);
      let minW = Number.POSITIVE_INFINITY;
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (let cornerIndex = 0; cornerIndex < 8; cornerIndex++) {
        corner
          .set(
            cornerIndex & 1 ? bounds.max.x : bounds.min.x,
            cornerIndex & 2 ? bounds.max.y : bounds.min.y,
            cornerIndex & 4 ? bounds.max.z : bounds.min.z,
            1,
          )
          .applyMatrix4(clip);
        if (!(corner.w > 0)) return this.fullDisplacementRegion();
        minW = Math.min(minW, corner.w);
        minX = Math.min(minX, corner.x / corner.w);
        minY = Math.min(minY, corner.y / corner.w);
        maxX = Math.max(maxX, corner.x / corner.w);
        maxY = Math.max(maxY, corner.y / corner.w);
      }
      const alpha = alphas.getX(index);
      const reach = (0.5 * strength * Math.abs(alpha + (1 - alpha) * tintToWhite)) / minW;
      region.minX = Math.min(region.minX, minX * 0.5 + 0.5 - reach);
      region.minY = Math.min(region.minY, minY * 0.5 + 0.5 - reach);
      region.maxX = Math.max(region.maxX, maxX * 0.5 + 0.5 + reach);
      region.maxY = Math.max(region.maxY, maxY * 0.5 + 0.5 + reach);
    }
    return region;
  }

  private fullDisplacementRegion() {
    const region = this.displacementRegion;
    region.minX = region.minY = 0;
    region.maxX = region.maxY = 1;
    return region;
  }

  setLaneYaw(yaw: number) {
    this.hitLine.position.set(0, 0.01, -Z_OFFSET).applyAxisAngle(yAxis, yaw);
    this.hitLine.quaternion.setFromAxisAngle(yAxis, yaw);
  }

  update(
    now: number,
    replayView: ReplayView,
    context?: PointSampleContext,
    vivify?: DrawVivifyObject,
    culling?: VivifyCulling | null,
  ) {
    const data = this.data;
    const colors = this.colors;
    if (data === null || colors === null) return;
    this.root.position.z = data.tracksPlayerZ && replayView.hasPoses ? replayView.trackedHeadZ : 0;
    if (
      now === this.objectBeat &&
      vivify === undefined &&
      this.drawVivifyObject === undefined &&
      culling === this.cameraCulling
    )
      return;
    this.drawVivifyObject = vivify;
    this.cameraCulling = culling;
    this.objectBeat = now;
    this.movement = data.variableNjs === true ? (data.movementStateAt?.(now, this.frameState) ?? null) : null;
    this.root.updateWorldMatrix(true, false);
    this.camera.getWorldPosition(this.cameraPosition);
    const replayTime = songBpmTimeToSeconds(now, data.songBpm);
    for (const group of this.instanceGroups) group.begin();
    this.hitboxes.begin();
    const replayLoaded = replayView.hasReplay;
    const hitPreviewNotes = !replayLoaded && this.previewHitNotes;
    this.hitLine.visible = this.gameplayNotesVisible && !replayLoaded && this.previewHitLine;

    this.updateNotes(now, replayTime, data, colors, replayView, replayLoaded, hitPreviewNotes, context);
    this.updateBombs(now, replayTime, data, context);
    this.updateChainLinks(now, replayTime, data, colors, hitPreviewNotes, context);
    this.updateWalls(now, data, colors, context);
    this.updateArcs(now, data, colors, context);
    if (this.spawnFlashes !== null && this.noteSpawnLight)
      this.updateSpawnFlashes(this.spawnFlashes, now, data, colors, replayView, context);
    if (this.pack !== null) this.updateArcAttraction(replayTime, data, replayView);

    for (const group of this.instanceGroups) group.end();
    this.hitboxes.end();
  }

  private updateNotes(
    now: number,
    replayTime: number,
    data: MapRenderData,
    colors: ColorScheme,
    replayView: ReplayView,
    replayLoaded: boolean,
    hitPreviewNotes: boolean,
    context?: PointSampleContext,
  ) {
    const activeNotes = this.noteReplayWindows?.at(now) ?? [];
    for (let colorIndex = 0; colorIndex < 2; colorIndex++) {
      for (const index of activeNotes) {
        const note = data.notes[index];
        if (note?.colorIndex !== colorIndex) continue;
        if (!vivifyCullingAccepts(this.cameraCulling, note.noodle?.tracks)) continue;
        if (!this.gameplayNotesVisible) continue;
        const motion = this.motionAt(note, now, this.movement, this.frameMotion);
        const duration = motion.hjdBeats * 2;
        const noodle = sampleNoodleRenderObject(motion, data.noodle, now, duration, context, data.leftHanded);
        const movementBeat = noodleMovementBeat(motion, now, noodle, duration);
        const jump = spawnProgress(motion, movementBeat);
        const x = note.startX + (note.x - note.startX) * spawnFlipProgress(motion, movementBeat);
        const y = note.noodle?.disableGravity
          ? note.y
          : note.startY + (note.y - note.startY) * jump + spawnFlipYOffset(motion, movementBeat, note.flipYSide);
        const rotation =
          note.rotationDeg * (note.noodle?.disableLook === true ? 1 : spawnRotationProgress(motion, movementBeat));
        const interactable = noodle.interactable === undefined ? note.interactable : noodle.interactable >= 1;
        const visible =
          noodleObjectVisible(motion, now, movementBeat, noodle) &&
          (!hitPreviewNotes || !interactable || isVisibleBeforeHit(motion, movementBeat));
        if (!visible || (note.replayEndTime !== undefined && replayTime >= note.replayEndTime)) continue;
        const bodyDissolve = noodle.dissolve ?? 1;
        const arrowDissolve = noodle.dissolveArrow ?? 1;
        const noteTime = songBpmTimeToSeconds(note.beat, data.songBpm);
        if (note.lookAtPlayer && !note.noodle?.disableLook && (replayLoaded || this.previewNotesLookAtPlayer)) {
          this.composeLookNoteAt(
            note,
            motion,
            movementBeat,
            x,
            y,
            noteTime,
            replayTime,
            data,
            replayView.poseFrames,
            replayView.headPosition,
            replayView,
            noodle.time !== undefined,
            noodle,
            context,
          );
        } else {
          this.composeAt(motion, movementBeat, x, y, rotation, true);
          const preJumpPosition =
            now < motion.spawnBeat && noodle.definitePosition !== undefined
              ? this.spawnPosition.set(note.startX, note.startY, -aheadDistance(motion, motion.spawnBeat))
              : undefined;
          this.noodleObjectTransform.apply(
            this.pose,
            note.noodle,
            noodle,
            note.x,
            note.y,
            data.leftHanded,
            note.worldRotation,
            preJumpPosition,
            true,
          );
        }
        const color = animatedNoodleColor(
          noodle.color,
          note.customColor ?? (note.colorIndex === 1 ? colors.rightNote : colors.leftNote),
        );
        // Only chain heads never look at the player
        const bodies = this.chainHeads !== null && !note.lookAtPlayer ? this.chainHeads : this.noteBodies[colorIndex];
        const hidden = this.drawVivifyObject?.({
          slot: !note.lookAtPlayer ? 'chainHead' : note.dot ? 'dotNote' : 'note',
          tracks: note.noodle?.tracks,
          root: this.root.matrixWorld,
          matrix: this.matrix,
          start: songBpmTimeToSeconds(motion.enterBeat, data.songBpm),
          color,
          dissolve: noodle.dissolve,
          seed: index * 4,
        });
        if (!hidden && bodyDissolve > 0) bodies?.push(this.matrix, color, bodyDissolve, index + 1);
        if (this.showHitboxes && interactable) this.hitboxes.pushNote(this.matrix, note.dot);
        const faceVisible = noodle.dissolveArrow !== undefined || movementBeat < motion.spawnBeat + duration * 0.75;
        if (!hidden && arrowDissolve > 0 && faceVisible) {
          if (note.dot) {
            this.circleGlows[colorIndex]?.push(this.matrix, color, arrowDissolve, -index - 1);
          } else {
            const decorative = !interactable && noodle.dissolveArrow !== undefined && arrowDissolve > bodyDissolve;
            const arrows = decorative ? this.decorativeArrows : this.arrows;
            const arrowGlows = decorative ? this.decorativeArrowGlows : this.arrowGlows;
            arrows[colorIndex]?.push(this.matrix, white, arrowDissolve, -index - 1);
            arrowGlows[colorIndex]?.push(this.matrix, color, arrowDissolve, -index - 1);
          }
        }
      }
    }
  }

  private updateBombs(now: number, replayTime: number, data: MapRenderData, context?: PointSampleContext) {
    for (const index of this.bombWindows?.at(now) ?? []) {
      const bomb = data.bombs[index];
      if (bomb === undefined) continue;
      if (!vivifyCullingAccepts(this.cameraCulling, bomb.noodle?.tracks)) continue;
      if (!this.gameplayNotesVisible) continue;
      const motion = this.motionAt(bomb, now, this.movement, this.frameMotion);
      const duration = motion.hjdBeats * 2;
      const noodle = sampleNoodleRenderObject(motion, data.noodle, now, duration, context, data.leftHanded);
      const movementBeat = noodleMovementBeat(motion, now, noodle, duration);
      if (
        !noodleObjectVisible(motion, now, movementBeat, noodle) ||
        (bomb.replayEndTime !== undefined && replayTime >= bomb.replayEndTime)
      ) {
        continue;
      }
      const y = bomb.noodle?.disableGravity
        ? bomb.y
        : bomb.startY + (bomb.y - bomb.startY) * spawnProgress(motion, movementBeat);
      const dissolve = noodle.dissolve ?? 1;
      if (dissolve <= 0 && this.drawVivifyObject === undefined) continue;
      this.composeAt(motion, movementBeat, bomb.x, y, 0, true);
      const preJumpPosition =
        now < motion.spawnBeat && noodle.definitePosition !== undefined
          ? this.spawnPosition.set(bomb.x, bomb.startY, -aheadDistance(motion, motion.spawnBeat))
          : undefined;
      this.noodleObjectTransform.apply(
        this.pose,
        bomb.noodle,
        noodle,
        bomb.x,
        bomb.y,
        data.leftHanded,
        bomb.worldRotation,
        preJumpPosition,
      );
      if (dissolve > 0 && this.showHitboxes && (noodle.interactable === undefined || noodle.interactable >= 1)) {
        this.hitboxes.pushBomb(this.matrix);
      }
      const color = animatedNoodleColor(
        noodle.color,
        bomb.customColor ?? (this.pack === null ? BOMB_COLOR : GAME_BOMB_COLOR),
      );
      const hidden = this.drawVivifyObject?.({
        slot: 'bomb',
        tracks: bomb.noodle?.tracks,
        root: this.root.matrixWorld,
        matrix: this.matrix,
        start: songBpmTimeToSeconds(motion.enterBeat, data.songBpm),
        color,
        dissolve: noodle.dissolve,
        seed: index * 4 + 2,
      });
      if (!hidden && dissolve > 0) this.bombs?.push(this.matrix, color, dissolve, index + 1);
    }
  }

  private updateChainLinks(
    now: number,
    replayTime: number,
    data: MapRenderData,
    colors: ColorScheme,
    hitPreviewNotes: boolean,
    context?: PointSampleContext,
  ) {
    const activeLinks = this.linkReplayWindows?.at(now) ?? [];
    for (let colorIndex = 0; colorIndex < 2; colorIndex++) {
      for (const index of activeLinks) {
        const link = data.chainLinks[index];
        if (link?.colorIndex !== colorIndex) continue;
        if (!vivifyCullingAccepts(this.cameraCulling, link.noodle?.tracks)) continue;
        if (!this.gameplayNotesVisible) continue;
        const motion = this.motionAt(link, now, this.movement, this.frameMotion);
        const duration = motion.hjdBeats * 2;
        const noodle = sampleNoodleRenderObject(motion, data.noodle, now, duration, context, data.leftHanded);
        const movementBeat = noodleMovementBeat(motion, now, noodle, duration);
        const jump = spawnProgress(motion, movementBeat);
        const y = link.noodle?.disableGravity ? link.y : Y_OFFSET + (link.y - Y_OFFSET) * jump;
        const rotation = link.rotationDeg * spawnRotationProgress(motion, movementBeat);
        const interactable = noodle.interactable === undefined ? link.interactable : noodle.interactable >= 1;
        const visible =
          noodleObjectVisible(motion, now, movementBeat, noodle) &&
          (!hitPreviewNotes || !interactable || isVisibleBeforeHit(motion, movementBeat));
        if (!visible || (link.replayEndTime !== undefined && replayTime >= link.replayEndTime)) continue;
        const dissolve = noodle.dissolve ?? 1;
        if (dissolve <= 0 && this.drawVivifyObject === undefined) continue;
        this.composeAt(motion, movementBeat, link.x, y, rotation);
        const preJumpPosition =
          now < motion.spawnBeat && noodle.definitePosition !== undefined
            ? this.spawnPosition.set(link.x, Y_OFFSET, -aheadDistance(motion, motion.spawnBeat))
            : undefined;
        this.noodleObjectTransform.apply(
          this.pose,
          link.noodle,
          noodle,
          link.x,
          link.y,
          data.leftHanded,
          link.worldRotation,
          preJumpPosition,
          true,
        );
        const color = animatedNoodleColor(
          noodle.color,
          link.customColor ?? (link.colorIndex === 1 ? colors.rightNote : colors.leftNote),
        );
        const hidden = this.drawVivifyObject?.({
          slot: 'chainLink',
          tracks: link.noodle?.tracks,
          root: this.root.matrixWorld,
          matrix: this.matrix,
          start: songBpmTimeToSeconds(motion.enterBeat, data.songBpm),
          color,
          dissolve: noodle.dissolve,
          seed: index * 4 + 3,
        });
        if (!hidden && dissolve > 0) this.links[colorIndex]?.push(this.matrix, color, dissolve, index + 1);
        if (!hidden && dissolve > 0 && this.pack !== null) {
          this.linkDotMatrix.multiplyMatrices(this.matrix, chainLinkDotMatrix);
          this.circleGlows[colorIndex]?.push(this.linkDotMatrix, color, noodle.dissolveArrow ?? 1);
        }
        if (dissolve > 0 && this.showHitboxes && interactable) {
          this.hitboxes.pushChainLink(this.matrix, motion.unitsPerBeat * link.timeToPrevColorNoteBeats);
        }
      }
    }
  }

  private updateWalls(now: number, data: MapRenderData, colors: ColorScheme, context?: PointSampleContext) {
    let wallCoreCount = 0;
    for (const index of this.wallWindows?.at(now) ?? []) {
      const wall = data.walls[index];
      if (wall === undefined) continue;
      if (!vivifyCullingAccepts(this.cameraCulling, wall.noodle?.tracks)) continue;
      if (!this.gameplayNotesVisible && wall.interactable) continue;
      const motion = this.motionAt(wall, now, this.movement, this.frameMotion);
      const duration = motion.hjdBeats * 2 + (wall.durationBeats ?? wall.pullBeat - wall.beat);
      const noodle = sampleNoodleRenderObject(motion, data.noodle, now, duration, context, data.leftHanded);
      const movementBeat = noodleMovementBeat(motion, now, noodle, duration);
      if (!noodleObjectVisible(motion, now, movementBeat, noodle)) continue;
      const reveal =
        wall.durationBeats !== undefined && wall.durationBeats < 0
          ? 1
          : wallSpawnScale(
              motion,
              movementBeat,
              (this.movement ?? data.movementStateAt?.(now))?.halfJumpDurationInBeats,
            );
      if (reveal === 0) continue;
      if ((noodle.dissolve ?? 1) <= 0) continue;
      const lengthUnits =
        motion === wall || wall.noodle?.obstacleSize?.[2] !== undefined
          ? wall.lengthUnits
          : (wall.durationBeats ?? 0) * motion.unitsPerBeat;
      const transform = wallTransform(
        wall,
        wallAheadDistance(motion, wall.pullBeat, movementBeat),
        reveal,
        lengthUnits,
      );
      this.setWallRootPosition(wall, transform.position, reveal, lengthUnits, this.position);
      this.quaternion.identity();
      this.noodleObjectTransform.applyWorldRotation(this.pose, wall.worldRotation);
      this.scale.set(1, 1, 1);
      const preJumpPosition =
        now < motion.spawnBeat && noodle.definitePosition !== undefined
          ? this.setWallRootPosition(
              wall,
              wallTransform(wall, wallAheadDistance(motion, wall.pullBeat, motion.spawnBeat), 1, lengthUnits).position,
              1,
              lengthUnits,
              this.spawnPosition,
            )
          : undefined;
      this.noodleObjectTransform.apply(
        this.pose,
        wall.noodle,
        noodle,
        wall.x,
        wall.y,
        data.leftHanded,
        wall.worldRotation,
        preJumpPosition,
      );
      let obstacleEdgeScale: Rgb | undefined;
      if (wall.legacyPrefabScaling === true) {
        this.wallEdgeScale[0] = Math.abs(this.scale.x);
        this.wallEdgeScale[1] = Math.abs(this.scale.y);
        this.wallEdgeScale[2] = Math.abs(this.scale.z);
        obstacleEdgeScale = this.wallEdgeScale;
      }
      this.wallRootMatrix.copy(this.matrix);
      this.wallOffset.set(0, (wall.height * reveal) / 2, -Math.abs(lengthUnits) / 2);
      this.quaternion.identity();
      this.scale.fromArray(transform.outlineScale);
      this.wallGeometryMatrix.compose(this.wallOffset, this.quaternion, this.scale);
      this.matrix.copy(this.wallRootMatrix).multiply(this.wallGeometryMatrix);
      const color = noodle.color ?? wall.customColor ?? colors.obstacle;
      if (wall.legacySolidCore === true && noodle.color === undefined) {
        this.legacySolidWallCores?.push(this.matrix, color, noodle.dissolve ?? 1, index + 1);
        continue;
      }
      const frameSize = this.pack === null ? unitScale : transform.outlineScale;
      this.wallFrames?.push(this.matrix, color, noodle.dissolve ?? 1, index + 1, frameSize, obstacleEdgeScale);
      this.scale.set(
        transform.outlineScale[0] + 0.01,
        transform.outlineScale[1] + 0.01,
        transform.outlineScale[2] + 0.01,
      );
      this.wallGeometryMatrix.compose(this.wallOffset, this.quaternion, this.scale);
      this.matrix.copy(this.wallRootMatrix).multiply(this.wallGeometryMatrix);
      this.wallFakeGlows?.push(this.matrix, color, noodle.dissolve ?? 1, index + 1, unitScale, obstacleEdgeScale);
      this.scale.fromArray(transform.coreScale);
      this.wallGeometryMatrix.compose(this.wallOffset, this.quaternion, this.scale);
      this.matrix.copy(this.wallRootMatrix).multiply(this.wallGeometryMatrix);
      let core = this.wallCoreEntries[wallCoreCount];
      if (core === undefined) {
        core = {
          matrix: new Matrix4(),
          color,
          dissolve: 1,
          cutoutSeed: 1,
          uvScale: transform.coreScale,
          distance: 0,
        };
        this.wallCoreEntries.push(core);
      }
      core.matrix.copy(this.matrix);
      core.color = color;
      core.dissolve = noodle.dissolve ?? 1;
      core.cutoutSeed = index + 1;
      core.uvScale = transform.coreScale;
      this.wallWorldPosition.setFromMatrixPosition(this.matrix).applyMatrix4(this.root.matrixWorld);
      core.distance = this.wallWorldPosition.distanceToSquared(this.cameraPosition);
      wallCoreCount++;
    }
    this.wallCoreEntries.length = wallCoreCount;
    this.wallCoreEntries.sort((left, right) => right.distance - left.distance);
    for (const core of this.wallCoreEntries) {
      this.wallCores?.push(core.matrix, core.color, core.dissolve, core.cutoutSeed, core.uvScale);
    }
  }

  private updateArcs(now: number, data: MapRenderData, colors: ColorScheme, context?: PointSampleContext) {
    for (const index of this.arcWindows?.current ?? []) {
      const entry = this.arcEntries[index];
      if (entry !== undefined) entry.mesh.visible = false;
    }
    for (const index of this.arcWindows?.at(now) ?? []) {
      const entry = this.arcEntries[index];
      if (entry === undefined) continue;
      const arc = entry.arc;
      if (!vivifyCullingAccepts(this.cameraCulling, arc.noodle?.tracks)) continue;
      if (!this.gameplayNotesVisible) continue;
      const motion = this.arcMotionNow(arc);
      const duration = motion.hjdBeats * 1.5 + arc.tailBeat - arc.headBeat;
      const noodle = sampleNoodleRenderObject(
        motion,
        data.noodle,
        now,
        duration,
        context,
        data.leftHanded,
        motion.spawnBeat,
      );
      const movementBeat = noodleMovementBeat(motion, now, noodle, duration);
      entry.mesh.visible = noodleObjectVisible(motion, now, movementBeat, noodle) && (noodle.dissolve ?? 1) > 0;
      if (!entry.mesh.visible) continue;
      const headAhead = Z_OFFSET + (arc.headBeat - movementBeat) * motion.unitsPerBeat;
      this.position.set(0, NOTE_Y_OFFSET, -headAhead);
      this.quaternion.identity();
      this.noodleObjectTransform.applyWorldRotation(this.pose, arc.worldRotation);
      this.scale.set(1, 1, 1);
      entry.mesh.scale.copy(this.scale);
      const preJumpPosition =
        now < motion.spawnBeat && noodle.definitePosition !== undefined
          ? this.spawnPosition.set(
              0,
              NOTE_Y_OFFSET,
              -(Z_OFFSET + (arc.headBeat - motion.spawnBeat) * motion.unitsPerBeat),
            )
          : undefined;
      this.noodleObjectTransform.apply(
        this.pose,
        arc.noodle,
        noodle,
        0,
        0,
        data.leftHanded,
        arc.worldRotation,
        preJumpPosition,
      );
      entry.mesh.position.copy(this.position);
      entry.mesh.quaternion.copy(this.quaternion);
      entry.mesh.scale.copy(this.scale);
      const dissolve = entry.mesh.material.uniforms._NoodleDissolve;
      if (dissolve !== undefined) dissolve.value = noodle.dissolve ?? 1;
      const color = animatedNoodleColor(
        noodle.color,
        arc.customColor ?? (arc.colorIndex === 1 ? colors.rightNote : colors.leftNote),
      );
      const intensity =
        this.pack === null
          ? 1
          : arcIntensity(
              arc,
              entry.head,
              songBpmTimeToSeconds(movementBeat, data.songBpm),
              60 / data.songBpm,
              motion.hjdBeats,
            );
      this.arcColor.setRGB(color[0] * intensity, color[1] * intensity, color[2] * intensity).convertSRGBToLinear();
      shaderUniformValue(entry.mesh.material, '_ArcColor')?.set(
        this.arcColor.r,
        this.arcColor.g,
        this.arcColor.b,
        (noodle.color?.[3] ?? 1) * intensity,
      );
      const nowBeat = entry.mesh.material.uniforms._PlaybackBeat;
      const timeSeconds = entry.mesh.material.uniforms._ClockSeconds;
      if (nowBeat !== undefined) nowBeat.value = movementBeat;
      this.setArcJump(entry, now, data);
      if (motion !== arc) {
        const { _JumpBeats: jumpBeats, _TravelPerBeat: travelPerBeat } = entry.mesh.material.uniforms;
        if (jumpBeats !== undefined) jumpBeats.value = motion.hjdBeats;
        if (travelPerBeat !== undefined) travelPerBeat.value = motion.unitsPerBeat;
      }
      if (timeSeconds !== undefined) timeSeconds.value = (now * 60) / data.songBpm;
    }
  }

  private setArcJump({ arc, mesh }: ArcEntry, now: number, data: MapRenderData) {
    const uniform = mesh.material.uniforms._ArcJump;
    if (uniform === undefined) return;
    const target: Vector4 = uniform.value;
    const head = arcEndOffsetY(data, arc.head, now);
    const tail = arcEndOffsetY(data, arc.tail, now);
    if (arc.noodle?.disableGravity) target.set(head, tail, 0, 0);
    else target.set(head, tail, arc.head.y + head - arc.head.startY, arc.tail.y + tail - arc.tail.startY);
  }

  // The saber's point in each arc's own space: it pulls the arc, and the arc fades around it
  private updateArcAttraction(time: number, data: MapRenderData, replayView: ReplayView) {
    const secondsPerBeat = 60 / data.songBpm;
    for (let hand = 0; hand < 2; hand++) {
      let found: boolean | null = null;
      for (const index of this.arcWindows?.current ?? []) {
        const entry = this.arcEntries[index];
        if (entry === undefined || !entry.mesh.visible || entry.arc.colorIndex !== hand) continue;
        found ??= replayView.saberAttractionPoint(hand, time, this.attraction);
        const uniform = entry.mesh.material.uniforms._Attraction;
        if (uniform === undefined) continue;
        const target: Vector4 = uniform.value;
        if (!found) {
          target.set(0, 0, -1000, 0);
          continue;
        }
        entry.mesh.updateWorldMatrix(false, false);
        this.position.copy(this.attraction).applyMatrix4(this.arcInverse.copy(entry.mesh.matrixWorld).invert());
        const attracted = arcAttracted(entry.arc, entry.head, time, secondsPerBeat);
        target.set(this.position.x, this.position.y, this.position.z, attracted ? 1 : 0);
      }
    }
  }

  private updateSpawnFlashes(
    flashes: InstancedGroup,
    now: number,
    data: MapRenderData,
    colors: ColorScheme,
    replayView: ReplayView,
    context?: PointSampleContext,
  ) {
    if (!this.gameplayNotesVisible) return;
    const duration = secondsToSongBpmTime(SPAWN_FLASH_DURATION * replayView.songSpeed, data.songBpm);
    const noteColor = (item: { customColor?: Rgb; colorIndex: number }) =>
      item.customColor ?? (item.colorIndex === 1 ? colors.rightNote : colors.leftNote);
    for (const index of this.noteReplayWindows?.current ?? []) {
      const note = data.notes[index];
      if (note === undefined) continue;
      if (!vivifyCullingAccepts(this.cameraCulling, note.noodle?.tracks)) continue;
      const start = note.jumpStartBeat ?? note.spawnBeat;
      if (now < start || now >= start + duration) continue;
      this.composeSpawnPose(note, note.startX, note.startY, note.x, note.y, data, context);
      this.pushSpawnFlash(flashes, (now - start) / duration, noteColor(note));
    }
    for (const index of this.linkReplayWindows?.current ?? []) {
      const link = data.chainLinks[index];
      if (link === undefined) continue;
      if (!vivifyCullingAccepts(this.cameraCulling, link.noodle?.tracks)) continue;
      const start = link.jumpStartBeat ?? link.spawnBeat;
      if (now < start || now >= start + duration) continue;
      this.composeSpawnPose(link, link.x, Y_OFFSET, link.x, link.y, data, context);
      this.pushSpawnFlash(flashes, (now - start) / duration, noteColor(link));
    }
    for (const index of this.bombWindows?.current ?? []) {
      const bomb = data.bombs[index];
      if (bomb === undefined) continue;
      if (!vivifyCullingAccepts(this.cameraCulling, bomb.noodle?.tracks)) continue;
      const start = bomb.jumpStartBeat ?? bomb.spawnBeat;
      if (now < start || now >= start + duration) continue;
      this.composeSpawnPose(bomb, bomb.x, bomb.startY, bomb.x, bomb.y, data, context);
      this.pushSpawnFlash(flashes, (now - start) / duration, bomb.customColor ?? GAME_BOMB_FLASH_COLOR);
    }
  }

  /** The unscaled place where the object starts its jump, in `position` and `quaternion`. */
  private composeSpawnPose(
    item: NoteInstance | BombInstance | ChainLinkInstance,
    startX: number,
    startY: number,
    x: number,
    y: number,
    data: MapRenderData,
    context?: PointSampleContext,
  ) {
    const motion = this.motionAtBeat(item, item.jumpStartBeat ?? item.spawnBeat, data);
    this.composeAt(motion, motion.spawnBeat, startX, startY, 0);
    if (item.noodle === undefined) return;
    const noodle = sampleNoodleRenderObject(
      motion,
      data.noodle,
      motion.spawnBeat,
      motion.hjdBeats * 2,
      context,
      data.leftHanded,
    );
    this.noodleObjectTransform.apply(this.pose, item.noodle, noodle, x, y, data.leftHanded, item.worldRotation);
  }

  private pushSpawnFlash(flashes: InstancedGroup, progress: number, color: Rgb) {
    const { flash, flashColor } = this;
    sampleSpawnFlash(progress, flash);
    this.position.y += SPAWN_FLASH_Y_OFFSET;
    this.wallOffset.set(0, flash.offsetY, 0).applyQuaternion(this.quaternion);
    this.position.add(this.wallOffset);
    this.scale.set(flash.x, flash.y, 1);
    this.matrix.compose(this.position, this.quaternion, this.scale);
    flashColor[0] = color[0];
    flashColor[1] = color[1];
    flashColor[2] = color[2];
    flashColor[3] = flash.alpha;
    flashes.push(this.matrix, flashColor);
  }

  clear() {
    for (const group of this.instanceGroups) {
      this.root.remove(group.mesh);
      group.dispose();
    }
    for (const entry of this.arcEntries) {
      this.root.remove(entry.mesh);
      entry.mesh.geometry.dispose();
    }
    for (const material of this.ownedMaterials) material.dispose();
    this.noteBodies = this.arrows = this.decorativeArrows = this.arrowGlows = this.decorativeArrowGlows = [];
    this.circleGlows = this.links = [];
    this.bombs = this.wallCores = this.legacySolidWallCores = this.wallFrames = this.wallFakeGlows = null;
    this.chainHeads = this.spawnFlashes = null;
    this.wallCoreLowMaterial = this.wallCoreHighMaterial = null;
    this.wallCoreEntries = [];
    this.instanceGroups = [];
    this.arcEntries = [];
    this.noteReplayWindows = this.bombWindows = null;
    this.linkReplayWindows = null;
    this.wallWindows = this.arcWindows = null;
    this.ownedMaterials = [];
    this.noteColorMaterials = [];
    this.obstacleColorMaterials = [];
    this.noteLookStates.clear();
    this.hitLine.visible = false;
    this.hitboxes.begin();
    this.hitboxes.end();
    this.data = null;
    this.colors = null;
    this.objectBeat = Number.NaN;
  }

  dispose() {
    this.clear();
    this.releasePack?.();
    this.root.remove(this.hitLine, this.hitboxes.root);
    this.hitboxes.dispose();
    this.hitLine.geometry.dispose();
    this.hitLine.material.dispose();
    this.noteReflection.dispose();
    this.sliderMistNoise.dispose();
    this.obstacleDisplacementNoise.dispose();
  }

  /** The motion of an object at the movement `state` of a beat: the object itself while it keeps its own jump. */
  private motionAt(object: MovingObject, beat: number, state: SpawnState | null, target: MovingObject) {
    if (state === null || object.followsNjsUntil === undefined || beat >= object.followsNjsUntil) return object;
    jumpAtState(object, state, target);
    target.beat = object.beat;
    target.enterBeat = target.spawnBeat - this.leadInBeats;
    target.noodle = object.noodle;
    target.worldRotation = object.worldRotation;
    return target;
  }

  private motionAtBeat(object: MovingObject, beat: number, data: MapRenderData) {
    if (object.followsNjsUntil === undefined) return object;
    return this.motionAt(object, beat, data.movementStateAt?.(beat, this.sampleState) ?? null, this.sampleMotion);
  }

  private arcMotionNow(arc: ArcInstance) {
    if (this.movement === null || arc.followsNjsUntil === undefined) return arc;
    jumpAtState(arc, this.movement, this.arcMotion);
    this.arcMotion.noodle = arc.noodle;
    return this.arcMotion;
  }

  private composeAt(
    motion: MovingObject,
    now: number,
    x: number,
    y: number,
    rotationDeg: number,
    terminalRetreat = false,
  ) {
    const distance = terminalRetreat ? noteJumpAheadDistance(motion, now) : aheadDistance(motion, now);
    this.position.set(x, y, -distance);
    this.quaternion.setFromAxisAngle(zAxis, rotationDeg * degToRad);
    this.noodleObjectTransform.applyWorldRotation(this.pose, motion.worldRotation);
    this.scale.set(1, 1, 1);
    this.matrix.compose(this.position, this.quaternion, this.scale);
  }

  private composeLookNoteAt(
    note: NoteInstance,
    motion: MovingObject,
    now: number,
    x: number,
    y: number,
    noteTime: number,
    replayTime: number,
    data: MapRenderData,
    poseFrames: readonly ReplayPose[],
    currentHeadPosition: Vector3,
    replayView: ReplayView,
    timeControlled: boolean,
    noodle: NoodleTransform,
    context?: PointSampleContext,
  ) {
    const state = this.noteLookState(note, poseFrames);
    if (timeControlled) {
      if (replayTime < state.lastSampleTime) this.resetNoteLookState(state, note, poseFrames.length > 0);
    } else if (poseFrames.length > 0) {
      this.advanceReplayNoteLook(state, note, noteTime, replayTime, data, poseFrames, replayView, context);
    } else {
      this.advancePreviewNoteLook(state, note, noteTime, now, data, context);
    }

    this.composeAt(motion, now, x, y, 0, true);
    const preJumpPosition =
      now < motion.spawnBeat && noodle.definitePosition !== undefined
        ? this.spawnPosition.set(note.startX, note.startY, -aheadDistance(motion, motion.spawnBeat))
        : undefined;
    this.noodleObjectTransform.apply(
      this.pose,
      note.noodle,
      noodle,
      note.x,
      note.y,
      data.leftHanded,
      note.worldRotation,
      preJumpPosition,
      true,
    );
    const sampleTime = poseFrames.length > 0 ? replayTime : songBpmTimeToSeconds(now, data.songBpm);
    if (Math.abs(sampleTime - state.lastSampleTime) < 1e-6) {
      this.quaternion.copy(state.rotation);
    } else {
      this.noteLookRotation.apply(
        this.quaternion,
        state.rotation,
        this.quaternion,
        note.rotationDeg,
        noteTime,
        note.x,
        this.position,
        note.y,
        poseFrames.length > 0
          ? this.poseHeadPosition.set(
              currentHeadPosition.x,
              currentHeadPosition.y,
              currentHeadPosition.z - this.root.position.z,
            )
          : mapPlayerCenter,
        this.noodleObjectTransform.worldCorrection,
        (now - motion.spawnBeat) / (motion.hjdBeats * 2),
      );
      if (timeControlled) {
        state.rotation.copy(this.quaternion);
        state.lastSampleTime = replayTime;
      }
    }
    this.noodleObjectTransform.applyChildRotation(this.pose, this.quaternion);
  }

  private noteLookState(note: NoteInstance, poseFrames: readonly ReplayPose[]) {
    let state = this.noteLookStates.get(note);
    const usesReplayPoses = poseFrames.length > 0;
    if (state !== undefined) {
      if (state.usesReplayPoses !== usesReplayPoses) this.resetNoteLookState(state, note, usesReplayPoses);
      return state;
    }
    state = {
      rotation: new Quaternion(),
      nextPreviewBeat: note.jumpStartBeat ?? note.spawnBeat,
      lastSampleTime: Number.NEGATIVE_INFINITY,
      finished: false,
      usesReplayPoses,
    };
    this.noteLookStates.set(note, state);
    return state;
  }

  private advanceReplayNoteLook(
    state: NoteLookState,
    note: NoteInstance,
    noteTime: number,
    replayTime: number,
    data: MapRenderData,
    poseFrames: readonly ReplayPose[],
    replayView: ReplayView,
    context?: PointSampleContext,
  ) {
    if (replayTime < state.lastSampleTime) this.resetNoteLookState(state, note, true);
    let poseIndex =
      state.lastSampleTime === Number.NEGATIVE_INFINITY
        ? findPoseIndex(poseFrames, songBpmTimeToSeconds(note.jumpStartBeat ?? note.spawnBeat, data.songBpm), false)
        : findPoseIndex(poseFrames, state.lastSampleTime, true);
    while (!state.finished) {
      const frame = poseFrames[poseIndex];
      if (frame === undefined || frame.time > replayTime) return;
      if (frame.time >= noteTime) {
        state.finished = true;
        return;
      }
      const beat = secondsToSongBpmTime(frame.time, data.songBpm);
      const motion = this.motionAtBeat(note, beat, data);
      this.composeLookNoteBaseAt(note, motion, beat, data, context);
      replayView.headPositionForPose(
        frame.head,
        this.poseHeadPosition,
        {
          root: sampleNoodlePlayerTrack(data.noodle, 'Root', beat, context, data.leftHanded),
          head: sampleNoodlePlayerTrack(data.noodle, 'Head', beat, context, data.leftHanded),
        },
        data.leftHanded,
      );
      this.poseHeadPosition.z -= this.root.position.z;
      this.noteLookRotation.apply(
        state.rotation,
        state.rotation,
        this.quaternion,
        note.rotationDeg,
        noteTime,
        note.x,
        this.position,
        note.y,
        this.poseHeadPosition,
        this.noodleObjectTransform.worldCorrection,
        (beat - motion.spawnBeat) / (motion.hjdBeats * 2),
      );
      state.lastSampleTime = frame.time;
      poseIndex += 1;
    }
  }

  private resetNoteLookState(state: NoteLookState, note: NoteInstance, usesReplayPoses: boolean) {
    state.rotation.identity();
    state.nextPreviewBeat = note.jumpStartBeat ?? note.spawnBeat;
    state.lastSampleTime = Number.NEGATIVE_INFINITY;
    state.finished = false;
    state.usesReplayPoses = usesReplayPoses;
  }

  private advancePreviewNoteLook(
    state: NoteLookState,
    note: NoteInstance,
    noteTime: number,
    now: number,
    data: MapRenderData,
    context?: PointSampleContext,
  ) {
    const step = secondsToSongBpmTime(1 / previewRotationFps, data.songBpm);
    while (!state.finished && state.nextPreviewBeat <= now) {
      if (state.nextPreviewBeat >= note.beat) {
        state.finished = true;
        return;
      }
      const motion = this.motionAtBeat(note, state.nextPreviewBeat, data);
      this.composeLookNoteBaseAt(note, motion, state.nextPreviewBeat, data, context);
      this.noteLookRotation.apply(
        state.rotation,
        state.rotation,
        this.quaternion,
        note.rotationDeg,
        noteTime,
        note.x,
        this.position,
        note.y,
        mapPlayerCenter,
        this.noodleObjectTransform.worldCorrection,
        (state.nextPreviewBeat - motion.spawnBeat) / (motion.hjdBeats * 2),
      );
      state.lastSampleTime = songBpmTimeToSeconds(state.nextPreviewBeat, data.songBpm);
      state.nextPreviewBeat += step;
    }
  }

  private composeLookNoteBaseAt(
    note: NoteInstance,
    motion: MovingObject,
    now: number,
    data: MapRenderData,
    context?: PointSampleContext,
  ) {
    const duration = motion.hjdBeats * 2;
    const noodle = sampleNoodleRenderObject(motion, data.noodle, now, duration, context, data.leftHanded);
    const movementBeat = noodleMovementBeat(motion, now, noodle, duration);
    const jump = spawnProgress(motion, movementBeat);
    const x = note.startX + (note.x - note.startX) * spawnFlipProgress(motion, movementBeat);
    const y = note.noodle?.disableGravity
      ? note.y
      : note.startY + (note.y - note.startY) * jump + spawnFlipYOffset(motion, movementBeat, note.flipYSide);
    this.composeAt(motion, movementBeat, x, y, 0, true);
    const preJumpPosition =
      now < motion.spawnBeat && noodle.definitePosition !== undefined
        ? this.spawnPosition.set(note.startX, note.startY, -aheadDistance(motion, motion.spawnBeat))
        : undefined;
    this.noodleObjectTransform.apply(
      this.pose,
      note.noodle,
      noodle,
      note.x,
      note.y,
      data.leftHanded,
      note.worldRotation,
      preJumpPosition,
      true,
    );
  }

  private setWallRootPosition(
    wall: WallInstance,
    center: readonly [number, number, number],
    reveal: number,
    lengthUnits: number,
    target: Vector3,
  ) {
    this.wallOffset.set(0, (wall.height * reveal) / 2, -Math.abs(lengthUnits) / 2);
    return target.fromArray(center).sub(this.wallOffset);
  }
}

function findPoseIndex(frames: readonly ReplayPose[], time: number, strict: boolean) {
  let low = 0;
  let high = frames.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const frame = frames[middle];
    if (frame !== undefined && (strict ? frame.time <= time : frame.time < time)) low = middle + 1;
    else high = middle;
  }
  return low;
}
