import { quaternionFromEuler } from '../animation/point-definition';
import { secondsToSongBpmTime, songBpmTimeToSeconds } from '../beatmap/bpm';
import type { Chain, Difficulty, Note } from '../beatmap/types';
import { NoteType } from '../beatmap/types';
import { chromaColor, type ChromaColor } from '../chroma';
import type { Rgb } from '../colors';
import { noodleTailCoordinates, type NoodleWorldRotation } from '../noodle';
import type { NoodleObjectData } from '../noodle-data';
import { noodleTrackControlsTime, sampleNoodleObject } from '../noodle-runtime';
import { replayCutScore } from '../replay/scoring';
import type { ReplayHeightEvent, ReplayNoteEvent, ReplayNoteEventType } from '../replay/types';
import { legacyNoodleTimingObjects } from '../spawn/legacy-noodle-jump';
import { createSpawnProvider, createSpawnState, type SpawnState } from '../spawn/variable-njs';
import { arcPath, type ArcPathPoint } from './arc-spline';
import { chainLinks } from './chain-links';
import { gridPosition, LANE_SIZE, NOTE_Y_OFFSET, obstacleBounds, obstaclePlacement, Y_OFFSET } from './grid';
import { HeckPlacement } from './heck-placement';
import { maxConcurrent, preJumpTravelBeats, wallTailGraceBeats, type ObjectMotion } from './jump-path';
import { buildNoteFormation } from './note-formation';

export interface NoteInstance extends ObjectMotion {
  x: number;
  y: number;
  lineLayer: number;
  startX: number;
  startY: number;
  flipYSide: number;
  rotationDeg: number;
  colorIndex: number;
  dot: boolean;
  lookAtPlayer: boolean;
  interactable: boolean;
  tracksPlayerHeight: boolean;
  worldRotation?: NoodleWorldRotation;
  noodle?: NoodleObjectData;
  customColor?: Rgb;
  replayEndTime?: number;
  replayEventType?: ReplayNoteEventType;
  replayIdentity?: NoteReplayIdentity;
}

export interface BombInstance extends ObjectMotion {
  x: number;
  y: number;
  lineLayer: number;
  startY: number;
  tracksPlayerHeight: boolean;
  worldRotation?: NoodleWorldRotation;
  noodle?: NoodleObjectData;
  customColor?: Rgb;
  replayEndTime?: number;
  replayIdentity?: BombReplayIdentity;
}

export interface WallInstance extends ObjectMotion {
  x: number;
  y: number;
  interactable: boolean;
  width: number;
  height: number;
  lengthUnits: number;
  durationBeats?: number;
  pullBeat: number;
  worldRotation?: NoodleWorldRotation;
  noodle?: NoodleObjectData;
  customColor?: ChromaColor;
  legacyPrefabScaling?: boolean;
  legacySolidCore?: boolean;
}

export interface ChainLinkInstance extends ObjectMotion {
  x: number;
  y: number;
  rotationDeg: number;
  colorIndex: number;
  interactable: boolean;
  worldRotation?: NoodleWorldRotation;
  noodle?: NoodleObjectData;
  customColor?: Rgb;
  replayEndTime?: number;
  replayEventType?: ReplayNoteEventType;
  replayIdentity?: ChainReplayIdentity;
  timeToPrevColorNoteBeats: number;
}

interface NoteReplayIdentity {
  time: number;
  lineLayer: number;
  lineIndex: number;
  colorType: number;
  cutDirection: number;
}

interface BombReplayIdentity {
  time: number;
  lineLayer: number;
  lineIndex: number;
}

interface ChainReplayIdentity {
  time: number;
  colorType: number;
}

/** The jump of one end of an arc, the same as the one of its note. */
interface ArcEnd {
  /** The peak without the offset for the player height. */
  y: number;
  startY: number;
  /** The player height is fixed from this beat on. Absent when the end does not follow it. */
  heightBeat?: number;
}

export type ArcHeadObject = Pick<NoteInstance, 'replayEndTime' | 'replayEventType'>;

export interface ArcInstance {
  headBeat: number;
  tailBeat: number;
  spawnBeat: number;
  despawnBeat: number;
  hjdBeats: number;
  unitsPerBeat: number;
  followsNjsUntil?: number;
  zDistance: number;
  pathLength: number;
  headFadeLength: number;
  tailFadeLength: number;
  head: ArcEnd;
  tail: ArcEnd;
  hasHeadNote: boolean;
  /** The note of the head, or the last link of the chain that the arc starts on. A chain can be without links. */
  headObject?: ArcHeadObject;
  random: number;
  colorIndex: number;
  worldRotation?: NoodleWorldRotation;
  noodle?: NoodleObjectData;
  customColor?: Rgb;
  points: ArcPathPoint[];
}

/** Where the lane is for one object. */
interface LaneObjectBeat {
  beat: number;
  /** 0 for all but walls. */
  durationBeats: number;
  /** Degrees, positive turns right. */
  rotation: number;
  isNote: boolean;
}

export interface MapRenderData {
  notes: NoteInstance[];
  bombs: BombInstance[];
  walls: WallInstance[];
  chainLinks: ChainLinkInstance[];
  arcs: ArcInstance[];
  laneObjects: LaneObjectBeat[];
  /** A 90 or 360 degree map: the lane, the HUD and the camera can turn. */
  rotationMode: boolean;
  capacity: { notes: number; bombs: number; walls: number; chainLinks: number };
  endBeat: number;
  songBpm: number;
  lightEvents: Difficulty['events'];
  bpmEvents: Difficulty['bpmEvents'];
  lightColorEventBoxGroups: Difficulty['lightColorEventBoxGroups'];
  lightRotationEventBoxGroups: Difficulty['lightRotationEventBoxGroups'];
  lightTranslationEventBoxGroups: Difficulty['lightTranslationEventBoxGroups'];
  fxEventBoxGroups: Difficulty['fxEventBoxGroups'];
  environmentRemoval: string[];
  chromaEnvironment?: Difficulty['chromaEnvironment'];
  noodle: Difficulty['noodle'];
  leftHanded: boolean;
  tracksPlayerZ: boolean;
  initialPlayerHeight: number;
  replayHeights: ReplayHeightEvent[];
  legacyNoodleV2Semantics?: boolean;
  noteJumpSpeed?: number;
  noteStartBeatOffset?: number;
  /** The map has note jump speed events. */
  variableNjs?: boolean;
  movementStateAt?: (beat: number, target?: SpawnState) => SpawnState;
  vivify?: Difficulty['vivify'];
  cinema?: Difficulty['cinema'];
  /** Matches replay cuts to the tracks and colour of their map objects for Vivify debris. */
  vivifyDebrisNotes?: WeakMap<ReplayNoteEvent, NoteInstance | ChainLinkInstance>;
}

export interface MapRenderOptions {
  noteJumpSpeed: number;
  noteStartBeatOffset: number;
  songBpm: number;
  legacyNoodleV2Semantics?: boolean;
  recordedJumpDistance?: number;
  leftHanded?: boolean;
  replayNotes?: ReplayNoteEvent[];
  initialPlayerHeight?: number;
  replayHeights?: ReplayHeightEvent[];
  environmentRemoval?: string[];
  modifiers?: string[];
  rotationMode?: boolean;
}

/** What one player did with one map object, derived from the replay event type. */
export type ReplayPlayerOutcome = 'hit' | 'badCut' | 'miss' | 'bombCut';

/** One player's replay event matched to a map object (`index` points into the matching `MapRenderData` array). */
export interface ReplayPlayerObjectResult {
  kind: 'note' | 'bomb' | 'chainLink';
  index: number;
  outcome: ReplayPlayerOutcome;
  /** Cut score of a hit (before + after + accuracy), 0 for every other outcome. */
  score: number;
  event: ReplayNoteEvent;
}

export interface MultiReplayMapRenderData {
  data: MapRenderData;
  /** One list per player, in the order the players were given, each sorted by event time. */
  playerResults: ReplayPlayerObjectResult[][];
}

const anyCutDirection = 8;
const chainLinkScoringTypes = new Set([5, 8]);
const defaultPlayerHeight = 1.8;
const jumpStartStepSeconds = 1 / 90;

export function buildMapRenderData(difficulty: Difficulty, options: MapRenderOptions): MapRenderData {
  return buildMapRenderDataForPlayers(difficulty, options, [options.replayNotes ?? []]).data;
}

/**
 * Builds the map from `options` (taken from the primary replay) and matches the note events of every player to the
 * same objects. An object ends at the earliest cut by any player (a miss only counts when nobody cut it), and
 * `playerResults` keeps what each player did with it. `options.replayNotes` is ignored in favour of `playerNotes`.
 * Players whose replay is left-handed must be mirrored first (see `mirrorLeftHandedReplay`).
 */
export function buildMultiReplayMapRenderData(
  difficulty: Difficulty,
  options: MapRenderOptions,
  playerNotes: readonly (readonly ReplayNoteEvent[])[],
): MultiReplayMapRenderData {
  return buildMapRenderDataForPlayers(difficulty, options, playerNotes);
}

function buildMapRenderDataForPlayers(
  difficulty: Difficulty,
  options: MapRenderOptions,
  playerNotes: readonly (readonly ReplayNoteEvent[])[],
): MultiReplayMapRenderData {
  const rotationMode = options.rotationMode === true;
  const heck = new HeckPlacement(difficulty, options.leftHanded === true, rotationMode);
  const provider = createSpawnProvider(
    difficulty.njsEvents,
    options.noteJumpSpeed,
    options.noteStartBeatOffset,
    options.songBpm,
    options.recordedJumpDistance,
  );
  const majorVersion = heck.majorVersion;
  const leadInBeats = preJumpTravelBeats(options.songBpm);
  const formedNotes = buildNoteFormation(difficulty, options.songBpm, heck, options.modifiers);
  const remainingNotes = playerNotes.map((events) => [...events]);
  const playerResults = playerNotes.map((): ReplayPlayerObjectResult[] => []);
  const initialPlayerHeight = options.initialPlayerHeight ?? defaultPlayerHeight;
  const replayHeights = [...(options.replayHeights ?? [])];
  const objectProviders = new Map<string, ReturnType<typeof createSpawnProvider>>();
  const legacyTiming = legacyNoodleTimingObjects(difficulty, {
    noteJumpSpeed: options.noteJumpSpeed,
    noteStartBeatOffset: options.noteStartBeatOffset,
    songBpm: options.songBpm,
    oldMap: options.legacyNoodleV2Semantics === true,
  });
  function stateAt(beat: number, noodle: NoodleObjectData | undefined, legacyJumpDuration = false) {
    if (noodle?.noteJumpSpeed === undefined && noodle?.noteSpawnOffset === undefined) return provider.stateAt(beat);
    const speed = noodle.noteJumpSpeed ?? options.noteJumpSpeed;
    const offset = noodle.noteSpawnOffset ?? options.noteStartBeatOffset;
    const key = `${String(speed)}:${String(offset)}:${String(legacyJumpDuration)}`;
    let objectProvider = objectProviders.get(key);
    if (objectProvider === undefined) {
      objectProvider = createSpawnProvider(
        noodle.noteJumpSpeed === undefined ? difficulty.njsEvents : [],
        speed,
        offset,
        options.songBpm,
        undefined,
        legacyJumpDuration ? 1 : undefined,
      );
      objectProviders.set(key, objectProvider);
    }
    return objectProvider.stateAt(beat);
  }
  const variableNjs = difficulty.njsEvents.length > 0;
  const followsNjs = (noodle: NoodleObjectData | undefined) =>
    variableNjs && noodle?.noteJumpSpeed === undefined && noodle?.noteSpawnOffset === undefined;
  const scanState = createSpawnState();
  const jumpStarts = new Map<number, number>();
  // The first frame at which the object has come to the start of its jump
  function jumpStartOf(beat: number) {
    let start = jumpStarts.get(beat);
    if (start !== undefined) return start;
    start = beat - provider.maxHalfJumpDurationInBeats;
    const step = secondsToSongBpmTime(jumpStartStepSeconds, options.songBpm);
    while (start < beat - provider.stateAt(start, scanState).halfJumpDurationInBeats) start += step;
    jumpStarts.set(beat, start);
    return start;
  }
  // An object that follows the events has its last jump here, and enters as early as the slowest speed needs
  function motionOf(
    beat: number,
    endBeat: number,
    noodle: NoodleObjectData | undefined,
    legacyJumpDuration = false,
    lastBeat = endBeat,
  ): ObjectMotion {
    if (!followsNjs(noodle)) return motionFor(stateAt(beat, noodle, legacyJumpDuration), beat, leadInBeats, endBeat);
    const followsNjsUntil = lastBeat + wallTailGraceBeats(options.songBpm);
    return {
      ...motionFor(provider.stateAt(followsNjsUntil), beat, leadInBeats, endBeat),
      enterBeat: beat - provider.maxHalfJumpDurationInBeats - leadInBeats,
      followsNjsUntil,
      jumpStartBeat: jumpStartOf(beat),
    };
  }
  // Takes the matching event from every player and returns the earliest cut. A miss only wins when nobody cut the
  // object, and the lower player index wins a tie. With one player this is the first matching event.
  function takeReplayEvent(
    kind: ReplayPlayerObjectResult['kind'],
    index: number,
    worldRotation: NoodleWorldRotation | undefined,
    matches: (event: ReplayNoteEvent) => boolean,
  ) {
    let earliest: ReplayNoteEvent | undefined;
    for (const [playerIndex, events] of remainingNotes.entries()) {
      const eventIndex = events.findIndex(matches);
      if (eventIndex < 0) continue;
      const event = events.splice(eventIndex, 1)[0];
      if (event === undefined) continue;
      fillWorldRotation(event, worldRotation);
      const outcome = replayOutcomes[event.eventType];
      if (outcome !== undefined) {
        playerResults[playerIndex]?.push({ kind, index, outcome, score: replayCutScore(event)?.total ?? 0, event });
      }
      if (earliest === undefined || endsBefore(event, earliest)) earliest = event;
    }
    return earliest;
  }

  const notes: NoteInstance[] = [];
  const noteIndices = new Map<Note, number>();
  const bombs: BombInstance[] = [];
  const laneObjects: LaneObjectBeat[] = [];
  function isChainHead(note: Difficulty['notes'][number]) {
    const notePosition = heck.position(note);
    return difficulty.chains.some(
      (chain) =>
        chain.color === note.type &&
        approximately(chain.songBpmTime, note.songBpmTime) &&
        samePosition(heck.position(chain), notePosition),
    );
  }
  for (const { note, cutDirection: formedCutDirection, formation } of formedNotes) {
    const extension = heck.resolve(note);
    const { noodle, coordinates, laneRotation, worldRotation } = extension;
    laneObjects.push({
      beat: note.songBpmTime,
      durationBeats: 0,
      rotation: laneRotation,
      isNote: note.type !== NoteType.Bomb,
    });
    const interactable = !note.customFake && noodle?.uninteractable !== true;
    const replayable = !note.customFake && heck.canBecomeInteractable(note);
    const motion = motionOf(note.songBpmTime, note.songBpmTime, noodle, legacyTiming.notes.has(note));
    const grid = heck.position(note);
    const x = options.leftHanded === true ? -grid.x : grid.x;
    const startGrid = gridPosition(formation.startLineIndex, formation.startLineLayer);
    const startPositionX = formation.flipYSide === 0 && coordinates !== undefined ? grid.x : startGrid.x;
    const startX = options.leftHanded === true ? -startPositionX : startPositionX;
    const startY = startGrid.y + Y_OFFSET;
    const noteTime = songBpmTimeToSeconds(note.songBpmTime, options.songBpm);
    const customColor = objectColor(note.customData);
    const y =
      coordinates?.[1] === undefined
        ? objectJumpY({ ...motion, lineLayer: note.posY }, options.songBpm, initialPlayerHeight, replayHeights)
        : grid.y + NOTE_Y_OFFSET;
    if (note.type === NoteType.Bomb) {
      const lineIndex = options.leftHanded === true ? 3 - note.posX : note.posX;
      const replayEvent = !replayable
        ? undefined
        : takeReplayEvent(
            'bomb',
            bombs.length,
            worldRotation,
            (event) =>
              event.eventType === 4 &&
              approximately(event.noteId.time, noteTime) &&
              event.noteId.lineIndex === lineIndex &&
              event.noteId.lineLayer === note.posY,
          );
      bombs.push({
        ...motion,
        x,
        y,
        lineLayer: note.posY,
        startY,
        tracksPlayerHeight: coordinates?.[1] === undefined,
        worldRotation,
        noodle,
        customColor,
        replayEndTime: replayEvent?.time,
        replayIdentity: replayable ? { time: noteTime, lineIndex, lineLayer: note.posY } : undefined,
      });
    } else {
      const lineIndex = options.leftHanded === true ? 3 - note.posX : note.posX;
      const colorType = options.leftHanded === true ? 1 - note.type : note.type;
      const sourceCutDirection = replayCutDirection(note, majorVersion, formedCutDirection);
      const cutDirection = options.leftHanded === true ? mirrorCutDirection(sourceCutDirection) : sourceCutDirection;
      const replayEvent = !replayable
        ? undefined
        : takeReplayEvent(
            'note',
            notes.length,
            worldRotation,
            (event) =>
              event.eventType >= 1 &&
              event.eventType <= 3 &&
              (event.noteId.scoringType === undefined || !chainLinkScoringTypes.has(event.noteId.scoringType)) &&
              approximately(event.noteId.time, noteTime) &&
              event.noteId.lineIndex === lineIndex &&
              event.noteId.lineLayer === note.posY &&
              event.noteId.colorType === colorType &&
              event.noteId.cutDirection === cutDirection,
          );
      noteIndices.set(note, notes.length);
      notes.push({
        ...motion,
        x,
        y,
        lineLayer: note.posY,
        startX,
        startY,
        flipYSide: formation.flipYSide,
        rotationDeg: formation.rotationDeg * (options.leftHanded === true ? -1 : 1),
        colorIndex:
          options.leftHanded === true ? (note.type === NoteType.Blue ? 0 : 1) : note.type === NoteType.Blue ? 1 : 0,
        dot: formedCutDirection === anyCutDirection,
        lookAtPlayer:
          replayEvent?.noteId.gameplayType === undefined ? !isChainHead(note) : replayEvent.noteId.gameplayType === 0,
        interactable,
        tracksPlayerHeight: coordinates?.[1] === undefined,
        worldRotation,
        noodle,
        customColor,
        replayEndTime: replayEvent?.time,
        replayEventType: replayEvent?.eventType,
        replayIdentity: !replayable
          ? undefined
          : {
              time: noteTime,
              lineIndex,
              lineLayer: note.posY,
              colorType,
              cutDirection,
            },
      });
    }
  }

  const walls: WallInstance[] = [];
  for (const obstacle of difficulty.obstacles) {
    const extension = heck.resolve(obstacle);
    const { noodle, laneRotation, worldRotation } = extension;
    laneObjects.push({
      beat: obstacle.songBpmTime,
      durationBeats: obstacle.durationSongBpmTime,
      rotation: laneRotation,
      isNote: false,
    });
    const motion = motionOf(
      obstacle.songBpmTime,
      obstacle.songBpmTime + obstacle.durationSongBpmTime,
      noodle,
      legacyTiming.obstacles.has(obstacle),
    );
    const bounds = heck.obstacleBounds(obstacle, obstacleBounds(obstacle, majorVersion));
    const placement = obstaclePlacement(bounds);
    const customColor = chromaColor(obstacle.customData);
    walls.push({
      ...motion,
      x: options.leftHanded === true ? -placement.x : placement.x,
      y: placement.y,
      interactable: !obstacle.customFake && heck.canBecomeInteractable(obstacle),
      width: placement.width,
      height: placement.height,
      lengthUnits:
        noodle?.obstacleSize?.[2] === undefined
          ? obstacle.durationSongBpmTime * motion.unitsPerBeat
          : noodle.obstacleSize[2] * 0.6,
      durationBeats: obstacle.durationSongBpmTime,
      pullBeat: obstacle.songBpmTime + obstacle.durationSongBpmTime + wallTailGraceBeats(options.songBpm),
      worldRotation,
      noodle,
      customColor,
      legacyPrefabScaling: majorVersion === 2 && noodle !== undefined,
      legacySolidCore: usesLegacySolidObstacleCore(customColor, options.legacyNoodleV2Semantics),
    });
  }

  const links: ChainLinkInstance[] = [];
  const lastLinks = new Map<Chain, ChainLinkInstance>();
  for (const chain of difficulty.chains) {
    const extension = heck.resolve(chain);
    const { noodle, laneRotation, worldRotation } = extension;
    laneObjects.push({ beat: chain.songBpmTime, durationBeats: 0, rotation: laneRotation, isNote: false });
    const interactable = !chain.customFake && noodle?.uninteractable !== true;
    const replayable = !chain.customFake && heck.canBecomeInteractable(chain);
    const head = heck.position(chain);
    const tail = heck.tailPosition(chain);
    const colorIndex = chain.color === 1 ? 1 : 0;
    for (const link of chainLinks(chain, { head, tail })) {
      const beat = chain.songBpmTime + (chain.tailSongBpmTime - chain.songBpmTime) * link.t;
      const noteTime = songBpmTimeToSeconds(beat, options.songBpm);
      const replayColorType = options.leftHanded === true ? 1 - chain.color : chain.color;
      const replayEvent = !replayable
        ? undefined
        : takeReplayEvent(
            'chainLink',
            links.length,
            worldRotation,
            (event) =>
              event.eventType >= 1 &&
              event.eventType <= 3 &&
              (event.noteId.scoringType === undefined || chainLinkScoringTypes.has(event.noteId.scoringType)) &&
              approximately(event.noteId.time, noteTime) &&
              event.noteId.colorType === replayColorType,
          );
      const instance: ChainLinkInstance = {
        ...motionOf(chain.songBpmTime, chain.tailSongBpmTime, noodle, false, beat),
        beat,
        x: (head.x + link.x) * (options.leftHanded === true ? -1 : 1),
        y: head.y + NOTE_Y_OFFSET + link.y,
        rotationDeg: link.rotationDeg * (options.leftHanded === true ? -1 : 1),
        colorIndex: options.leftHanded === true ? 1 - colorIndex : colorIndex,
        interactable,
        worldRotation,
        noodle,
        customColor: objectColor(chain.customData),
        replayEndTime: replayEvent?.time,
        replayEventType: replayEvent?.eventType,
        replayIdentity: replayable ? { time: noteTime, colorType: replayColorType } : undefined,
        timeToPrevColorNoteBeats: (link.t * (chain.tailSongBpmTime - chain.songBpmTime)) / 2,
      };
      links.push(instance);
      lastLinks.set(chain, instance);
    }
  }

  const arcs: ArcInstance[] = [];
  for (const [index, arc] of difficulty.arcs.entries()) {
    const extension = heck.resolve(arc);
    const { noodle, laneRotation, worldRotation } = extension;
    laneObjects.push({ beat: arc.songBpmTime, durationBeats: 0, rotation: laneRotation, isNote: false });
    const variable = followsNjs(noodle);
    const spawnHjdBeats = provider.maxHalfJumpDurationInBeats;
    // The game makes the curve at the speed of the moment when the arc spawns
    const state = variable
      ? provider.stateAt(arc.songBpmTime - spawnHjdBeats - leadInBeats)
      : stateAt(arc.songBpmTime, noodle);
    const hjdBeats = variable ? spawnHjdBeats : state.halfJumpDurationInBeats;
    const unitsPerBeat = state.halfJumpDistance / state.halfJumpDurationInBeats;
    const zDistance = (arc.tailSongBpmTime - arc.songBpmTime) * unitsPerBeat;
    const head = heck.position(arc);
    const tail = heck.tailPosition(arc);
    function noteAt(beat: number, position: { x: number; y: number }) {
      const source = difficulty.notes.find(
        (note) =>
          note.type === arc.color &&
          approximately(note.songBpmTime, beat) &&
          samePosition(position, heck.position(note)),
      );
      return source === undefined ? undefined : notes[noteIndices.get(source) ?? -1];
    }
    const headNote = noteAt(arc.songBpmTime, head);
    const tailNote = noteAt(arc.tailSongBpmTime, tail);
    const headChain =
      headNote === undefined
        ? difficulty.chains.find(
            (chain) =>
              chain.color === arc.color &&
              approximately(chain.tailSongBpmTime, arc.songBpmTime) &&
              samePosition(heck.tailPosition(chain), head),
          )
        : undefined;
    const headLink = headChain === undefined ? undefined : lastLinks.get(headChain);
    const hasHeadNote = headNote !== undefined || headChain !== undefined;
    const hasTailNote = tailNote !== undefined;
    // The links of a chain start on the lowest layer and do not follow the player height
    const headEnd =
      headChain !== undefined
        ? { y: headLink?.y ?? head.y + NOTE_Y_OFFSET, startY: Y_OFFSET }
        : arcEnd(headNote, arc.posY, extension.coordinates?.[1], arc.songBpmTime - hjdBeats - leadInBeats);
    const tailEnd = arcEnd(
      tailNote,
      arc.tailPosY,
      noodleTailCoordinates(arc.customData)?.[1],
      arc.tailSongBpmTime - hjdBeats - leadInBeats,
    );
    // With squish, the last link is not on the tail position of its chain. The curve is mirrored after this
    const headX = headLink === undefined ? head.x : headLink.x * (options.leftHanded === true ? -1 : 1);
    const path = arcPath(arc, zDistance, hasHeadNote, hasTailNote, {
      head: { x: headX, y: headEnd.y - NOTE_Y_OFFSET },
      tail: { x: tail.x, y: tailEnd.y - NOTE_Y_OFFSET },
    });
    const points =
      options.leftHanded === true
        ? path.points.map((point) => ({
            ...point,
            x: -point.x,
            tangent: { ...point.tangent, x: -point.tangent.x },
            normal: { ...point.normal, x: -point.normal.x },
          }))
        : path.points;
    arcs.push({
      headBeat: arc.songBpmTime,
      tailBeat: arc.tailSongBpmTime,
      spawnBeat: arc.songBpmTime - hjdBeats,
      despawnBeat: arc.tailSongBpmTime + hjdBeats,
      hjdBeats,
      unitsPerBeat,
      ...(variable ? { followsNjsUntil: Infinity } : undefined),
      zDistance,
      pathLength: path.length,
      headFadeLength: hasHeadNote ? 0.4 : 1,
      tailFadeLength: hasTailNote ? 0.4 : 1,
      head: headEnd,
      tail: tailEnd,
      hasHeadNote,
      headObject: headNote ?? headLink,
      random: (index * 0.61803398875) % 1,
      colorIndex: options.leftHanded === true ? (arc.color === 1 ? 0 : 1) : arc.color === 1 ? 1 : 0,
      worldRotation,
      noodle,
      customColor: objectColor(arc.customData),
      points,
    });
  }

  let endBeat = 0;
  for (const list of [notes, bombs, walls, links]) {
    for (const item of list) endBeat = Math.max(endBeat, item.despawnBeat);
  }
  for (const arc of arcs) endBeat = Math.max(endBeat, arc.despawnBeat);

  propagateInitialLinkedCuts(notes, bombs, options.songBpm, difficulty.noodle);

  const data: MapRenderData = {
    notes,
    bombs,
    walls,
    chainLinks: links,
    arcs,
    laneObjects,
    rotationMode,
    capacity: {
      notes: notes.some((note) => noodleTrackControlsTime(note.noodle, difficulty.noodle))
        ? notes.length
        : maxConcurrent(notes),
      bombs: bombs.some((bomb) => noodleTrackControlsTime(bomb.noodle, difficulty.noodle))
        ? bombs.length
        : maxConcurrent(bombs),
      walls: walls.some((wall) => noodleTrackControlsTime(wall.noodle, difficulty.noodle))
        ? walls.length
        : maxConcurrent(walls),
      chainLinks: links.some((link) => noodleTrackControlsTime(link.noodle, difficulty.noodle))
        ? links.length
        : maxConcurrent(links),
    },
    endBeat,
    songBpm: options.songBpm,
    lightEvents: difficulty.events,
    bpmEvents: difficulty.bpmEvents,
    lightColorEventBoxGroups: difficulty.lightColorEventBoxGroups,
    lightRotationEventBoxGroups: difficulty.lightRotationEventBoxGroups,
    lightTranslationEventBoxGroups: difficulty.lightTranslationEventBoxGroups,
    fxEventBoxGroups: difficulty.fxEventBoxGroups,
    environmentRemoval: options.environmentRemoval ?? [],
    chromaEnvironment: difficulty.chromaEnvironment,
    noodle: difficulty.noodle,
    leftHanded: options.leftHanded === true,
    tracksPlayerZ: !rotationMode,
    initialPlayerHeight,
    replayHeights,
    legacyNoodleV2Semantics: options.legacyNoodleV2Semantics === true,
    noteJumpSpeed: options.noteJumpSpeed,
    noteStartBeatOffset: options.noteStartBeatOffset,
    variableNjs,
    movementStateAt: (beat, target) => provider.stateAt(beat, target),
    vivify: difficulty.vivify,
    cinema: difficulty.cinema,
  };
  if (difficulty.vivify?.assigns.some(({ slot }) => slot.endsWith('Debris')) === true) {
    data.vivifyDebrisNotes = new WeakMap();
    for (const { kind, index, event } of playerResults.flat()) {
      const object = kind === 'note' ? notes[index] : kind === 'chainLink' ? links[index] : undefined;
      if (object !== undefined) data.vivifyDebrisNotes.set(event, object);
    }
  }
  for (const results of playerResults) results.sort((left, right) => left.event.time - right.event.time);
  return { data, playerResults };
}

export function applyReplayHeightEvents(data: MapRenderData, events: ReplayHeightEvent[]) {
  if (events.length === 0) return;
  data.replayHeights.push(...events);
  for (const object of [...data.notes, ...data.bombs]) {
    if (object.tracksPlayerHeight) {
      object.y = objectJumpY(object, data.songBpm, data.initialPlayerHeight, data.replayHeights);
    }
  }
}

export function applyReplayNoteEvents(data: MapRenderData, events: ReplayNoteEvent[]) {
  let linkedObjects: Map<string, (NoteInstance | BombInstance)[]> | undefined;
  const propagate = (source: NoteInstance | BombInstance, time: number, eventType: ReplayNoteEventType | undefined) => {
    if (source.noodle?.link === undefined) return;
    linkedObjects ??= indexLinkedObjects(data.notes, data.bombs);
    propagateLinkedCut(linkedObjects, source, time, eventType, data.songBpm, data.noodle);
  };
  for (const event of events) {
    const identity = event.noteId;
    if (event.eventType === 4) {
      const bomb = data.bombs.find((candidate) => {
        const target = candidate.replayIdentity;
        return (
          target !== undefined &&
          candidate.replayEndTime === undefined &&
          approximately(target.time, identity.time) &&
          target.lineIndex === identity.lineIndex &&
          target.lineLayer === identity.lineLayer
        );
      });
      if (bomb !== undefined) {
        bomb.replayEndTime = event.time;
        fillWorldRotation(event, bomb.worldRotation);
        propagate(bomb, event.time, undefined);
      }
      continue;
    }
    if (event.eventType < 1 || event.eventType > 3) continue;

    if (identity.scoringType !== undefined && chainLinkScoringTypes.has(identity.scoringType)) {
      const link = data.chainLinks.find((candidate) => {
        const target = candidate.replayIdentity;
        return (
          target !== undefined &&
          candidate.replayEndTime === undefined &&
          approximately(target.time, identity.time) &&
          target.colorType === identity.colorType
        );
      });
      if (link !== undefined) {
        link.replayEndTime = event.time;
        data.vivifyDebrisNotes?.set(event, link);
        fillWorldRotation(event, link.worldRotation);
        link.replayEventType = event.eventType;
      }
      continue;
    }

    const note = data.notes.find((candidate) => {
      const target = candidate.replayIdentity;
      return (
        target !== undefined &&
        candidate.replayEndTime === undefined &&
        approximately(target.time, identity.time) &&
        target.lineIndex === identity.lineIndex &&
        target.lineLayer === identity.lineLayer &&
        target.colorType === identity.colorType &&
        target.cutDirection === identity.cutDirection
      );
    });
    if (note === undefined) continue;
    note.replayEndTime = event.time;
    data.vivifyDebrisNotes?.set(event, note);
    note.replayEventType = event.eventType;
    fillWorldRotation(event, note.worldRotation);
    propagate(note, event.time, event.eventType);
    if (identity.gameplayType !== undefined) note.lookAtPlayer = identity.gameplayType === 0;
  }
}

/** Most replays do not have the rotation of a note, and the effects of a cut need it. */
function fillWorldRotation(event: ReplayNoteEvent, rotation: NoodleWorldRotation | undefined) {
  if (event.worldRotation !== undefined || rotation === undefined) return;
  const [x, y, z, w] = quaternionFromEuler(rotation);
  event.worldRotation = { x, y, z, w };
}

function propagateInitialLinkedCuts(
  notes: NoteInstance[],
  bombs: BombInstance[],
  songBpm: number,
  noodle: Difficulty['noodle'],
) {
  const cuts = [
    ...notes.flatMap((object) =>
      object.replayEndTime === undefined
        ? []
        : [
            {
              object,
              time: object.replayEndTime,
              eventType: object.replayEventType,
            },
          ],
    ),
    ...bombs.flatMap((object) =>
      object.replayEndTime === undefined ? [] : [{ object, time: object.replayEndTime, eventType: undefined }],
    ),
  ].sort((left, right) => left.time - right.time);
  let linkedObjects: Map<string, (NoteInstance | BombInstance)[]> | undefined;
  for (const cut of cuts) {
    if (cut.object.noodle?.link === undefined) continue;
    linkedObjects ??= indexLinkedObjects(notes, bombs);
    propagateLinkedCut(linkedObjects, cut.object, cut.time, cut.eventType, songBpm, noodle);
  }
}

function indexLinkedObjects(notes: NoteInstance[], bombs: BombInstance[]) {
  const linked = new Map<string, (NoteInstance | BombInstance)[]>();
  for (const objects of [notes, bombs]) {
    for (const object of objects) {
      const link = object.noodle?.link;
      if (link === undefined) continue;
      const group = linked.get(link);
      if (group === undefined) linked.set(link, [object]);
      else group.push(object);
    }
  }
  return linked;
}

function linkedObjectIsActive(
  object: NoteInstance | BombInstance,
  time: number,
  songBpm: number,
  noodle: Difficulty['noodle'],
) {
  const beat = secondsToSongBpmTime(time, songBpm);
  if (beat < object.enterBeat) return false;
  const duration = object.hjdBeats * 2;
  const pathTime = (beat - object.spawnBeat) / duration;
  const override = sampleNoodleObject(object.noodle, noodle, beat, pathTime).time;
  const movementBeat = override === undefined ? beat : object.spawnBeat + override * duration;
  return movementBeat <= object.despawnBeat;
}

function propagateLinkedCut(
  linkedObjects: ReadonlyMap<string, (NoteInstance | BombInstance)[]>,
  source: NoteInstance | BombInstance,
  time: number,
  eventType: ReplayNoteEventType | undefined,
  songBpm: number,
  noodle: Difficulty['noodle'],
) {
  const link = source.noodle?.link;
  if (link === undefined) return;
  for (const object of linkedObjects.get(link) ?? []) {
    if (
      !linkedObjectIsActive(object, time, songBpm, noodle) ||
      (object.replayEndTime !== undefined && object.replayEndTime <= time)
    ) {
      continue;
    }
    object.replayEndTime = time;
    if ('replayEventType' in object) object.replayEventType = eventType;
  }
}

function motionFor(state: SpawnState, beat: number, leadInBeats: number, endBeat: number): ObjectMotion {
  const spawnBeat = beat - state.halfJumpDurationInBeats;
  return {
    beat,
    enterBeat: spawnBeat - leadInBeats,
    spawnBeat,
    despawnBeat: endBeat + state.halfJumpDurationInBeats,
    hjdBeats: state.halfJumpDurationInBeats,
    unitsPerBeat: state.halfJumpDistance / state.halfJumpDurationInBeats,
  };
}

const replayOutcomes: Partial<Record<ReplayNoteEventType, ReplayPlayerOutcome>> = {
  1: 'hit',
  2: 'badCut',
  3: 'miss',
  4: 'bombCut',
};

function endsBefore(candidate: ReplayNoteEvent, current: ReplayNoteEvent) {
  const candidateMissed = candidate.eventType === 3;
  if (candidateMissed !== (current.eventType === 3)) return !candidateMissed;
  return candidate.time < current.time;
}

function arcEnd(
  note: NoteInstance | undefined,
  lineLayer: number,
  customLayer: number | undefined,
  heightBeat: number,
): ArcEnd {
  if (note !== undefined) {
    return note.tracksPlayerHeight
      ? { y: noteJumpY(note.lineLayer, 0), startY: note.startY, heightBeat: note.enterBeat }
      : { y: note.y, startY: note.startY };
  }
  // Without a note, Noodle leaves the start on the lowest layer and the game takes the layer of the arc
  if (customLayer !== undefined) return { y: customLayer * LANE_SIZE + NOTE_Y_OFFSET, startY: Y_OFFSET };
  return { y: noteJumpY(lineLayer, 0), startY: gridPosition(0, lineLayer).y + Y_OFFSET, heightBeat };
}

/** How far the player height moves an end of an arc at `beat`. From the spawn of its note on, the two stay joined. */
export function arcEndOffsetY(data: MapRenderData, { heightBeat }: ArcEnd, beat: number) {
  if (heightBeat === undefined) return 0;
  const time = songBpmTimeToSeconds(Math.min(beat, heightBeat), data.songBpm);
  return jumpOffsetYForPlayerHeight(playerHeightAt(data.replayHeights, time, data.initialPlayerHeight));
}

function objectJumpY(
  object: Pick<NoteInstance | BombInstance, 'enterBeat' | 'lineLayer'>,
  songBpm: number,
  initialHeight: number,
  heightEvents: readonly ReplayHeightEvent[],
) {
  const spawnTime = songBpmTimeToSeconds(object.enterBeat, songBpm);
  return noteJumpY(
    object.lineLayer,
    jumpOffsetYForPlayerHeight(playerHeightAt(heightEvents, spawnTime, initialHeight)),
  );
}

function noteJumpY(lineLayer: number, jumpOffsetY: number) {
  if (lineLayer === 0) return 0.85 + jumpOffsetY;
  if (lineLayer === 1) return 1.4 + jumpOffsetY;
  if (lineLayer === 2) return 1.9 + jumpOffsetY;
  return gridPosition(0, lineLayer).y + NOTE_Y_OFFSET + jumpOffsetY;
}

function jumpOffsetYForPlayerHeight(playerHeight: number) {
  return Math.min(Math.max((playerHeight - defaultPlayerHeight) * 0.5, -0.2), 0.6);
}

function playerHeightAt(events: readonly ReplayHeightEvent[], time: number, initialHeight: number) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const event = events[middle];
    if (event !== undefined && event.time <= time) low = middle + 1;
    else high = middle;
  }
  return events[low - 1]?.height ?? initialHeight;
}

function usesLegacySolidObstacleCore(color: ChromaColor | undefined, legacyPrefabScaling: boolean | undefined) {
  return (
    legacyPrefabScaling === true && color !== undefined && Math.max(color[0], color[1], color[2]) > 1 && color[3] < 0
  );
}

function approximately(left: number, right: number) {
  return Math.abs(left - right) < Math.max(1e-6 * Math.max(Math.abs(left), Math.abs(right)), Number.EPSILON * 8);
}

function samePosition(left: { x: number; y: number }, right: { x: number; y: number }) {
  return approximately(left.x, right.x) && approximately(left.y, right.y);
}

function objectColor(customData: Difficulty['notes'][number]['customData']): Rgb | undefined {
  const color = chromaColor(customData);
  return color === undefined ? undefined : [color[0], color[1], color[2]];
}

export function mirrorCutDirection(cutDirection: number) {
  if (cutDirection === 2) return 3;
  if (cutDirection === 3) return 2;
  if (cutDirection === 4) return 5;
  if (cutDirection === 5) return 4;
  if (cutDirection === 6) return 7;
  if (cutDirection === 7) return 6;
  return cutDirection;
}

function replayCutDirection(note: Difficulty['notes'][number], majorVersion: number, cutDirection: number) {
  return majorVersion === 2 && cutDirection !== anyCutDirection && note.customData?._cutDirection != null
    ? 1
    : cutDirection;
}
