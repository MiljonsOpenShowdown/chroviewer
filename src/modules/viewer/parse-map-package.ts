import {
  colorSchemeForDifficulty,
  difficultyRank,
  environmentNameForDifficulty,
  type InfoDifficulty,
  type MapInfo,
  usesLegacyNoodleV2Semantics,
} from '../../core/beatmap/info';
import type { Difficulty } from '../../core/beatmap/types';
import { createCinemaMap } from '../../core/cinema';
import { convertLegacyScoreSaberReplay } from '../../core/replay/legacy-scoresaber';
import type { Replay } from '../../core/replay/types';
import { createVivifyMap } from '../../core/vivify-data';
import type { MapCover } from '../../renderer/game-stage/video-screen';
import type { MapSourceFile } from '../../sources/source-types';
import type { DifficultyRow, MapMeta } from './viewer-types';

export interface MapPackageParser {
  parseInfo: (text: string) => Promise<MapInfo>;
  parseDifficulty: (
    text: string,
    songBpm: number,
    options: {
      lightshowText?: string;
      audioDataText?: string;
      bookmarkText?: string;
    },
  ) => Promise<Difficulty>;
}

export interface ParsedMapPackage {
  mapMeta: MapMeta;
  songBpm: number;
  rows: DifficultyRow[];
  cover: MapCover | null;
  audioData: ArrayBuffer | null;
}

function coverMimeType(name: string) {
  const extension = name.toLowerCase().split('.').at(-1);
  if (extension === 'png') return 'image/png';
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'webp') return 'image/webp';
  return '';
}

function difficultyLabel(difficulty: InfoDifficulty) {
  const customLabel = difficulty.customLabel.trim();
  if (customLabel !== '') return customLabel;
  return difficulty.difficulty === 'ExpertPlus' ? 'Expert+' : difficulty.difficulty;
}

export async function parseMapPackage(
  files: MapSourceFile[],
  parser: MapPackageParser,
  replay: Replay | null,
): Promise<ParsedMapPackage> {
  const texts = new Map<string, string>();
  const infoFile = files.findLast((file) => file.name.toLowerCase() === 'info.dat');
  if (infoFile === undefined) throw new Error('drop an Info.dat together with its difficulty .dat files');
  const infoText = await infoFile.text();
  texts.set('info.dat', infoText);

  const info = await parser.parseInfo(infoText);
  const legacyNoodleV2 = usesLegacyNoodleV2Semantics(info) || undefined;
  const mapper =
    info.levelAuthorName !== ''
      ? info.levelAuthorName
      : [
          ...new Set(
            info.difficultySets.flatMap((set) => set.difficulties.flatMap((difficulty) => difficulty.mappers)),
          ),
        ].join(', ');
  const mapMeta = {
    title: info.songName,
    subtitle: info.songSubName,
    author: info.songAuthorName,
    mapper,
  };

  const fileNames = new Set(files.map((file) => file.name.toLowerCase()));
  const replayDifficulty = replay?.metadata.difficulty;
  const replayCharacteristic = replay?.metadata.characteristic.toLowerCase();
  const replayTextFiles = new Set<string>();
  for (const set of info.difficultySets) {
    for (const difficulty of set.difficulties) {
      if (
        difficultyRank(difficulty.difficulty) !== replayDifficulty ||
        set.characteristic.toLowerCase() !== replayCharacteristic ||
        !/\.(dat|json)$/i.test(difficulty.beatmapFilename) ||
        !fileNames.has(difficulty.beatmapFilename.toLowerCase())
      )
        continue;
      replayTextFiles.add(difficulty.beatmapFilename.toLowerCase());
      replayTextFiles.add(difficulty.lightshowFilename.toLowerCase());
      replayTextFiles.add(difficulty.bookmarkFilename.toLowerCase());
      replayTextFiles.add(info.audioDataFilename.toLowerCase());
    }
  }
  const hasPlayableReplayDifficulty = replayTextFiles.size > 0;
  const textFiles = files.filter(
    (file) =>
      file !== infoFile &&
      /\.(dat|json)$/i.test(file.name) &&
      (!hasPlayableReplayDifficulty || replayTextFiles.has(file.name.toLowerCase())),
  );
  const fileTexts = await Promise.all(textFiles.map(async (file) => ({ name: file.name, text: await file.text() })));
  for (const { name, text } of fileTexts) texts.set(name.toLowerCase(), text);

  // Not among the files that are read for a replay
  const cinemaFile = files.find((file) => /^(?:cinema|theater)-video\.json$/i.test(file.name));
  const cinemaText = await cinemaFile?.text().catch(() => undefined);
  const cinemaListed = info.difficultySets.some((set) => set.difficulties.some((entry) => entry.listsCinema));

  const coverFile =
    info.coverImageFilename === ''
      ? undefined
      : files.find((file) => file.name.toLowerCase() === info.coverImageFilename.toLowerCase());
  const coverPromise =
    coverFile?.arrayBuffer === undefined
      ? Promise.resolve(null)
      : coverFile.arrayBuffer().then((data) => ({ data, type: coverMimeType(coverFile.name) }));

  const audioFile = files.find((file) => file.name.toLowerCase() === info.songFilename.toLowerCase());
  const audioDataPromise = audioFile?.arrayBuffer === undefined ? Promise.resolve(null) : audioFile.arrayBuffer();
  const audioDataText = texts.get(info.audioDataFilename.toLowerCase());
  const rowsPromise = Promise.all(
    info.difficultySets.flatMap((set) =>
      set.difficulties.map(async (infoDifficulty): Promise<DifficultyRow> => {
        const label = difficultyLabel(infoDifficulty);
        const key = `${set.characteristic}/${infoDifficulty.difficulty}/${infoDifficulty.beatmapFilename}`;
        const text = texts.get(infoDifficulty.beatmapFilename.toLowerCase());
        const replayMatch =
          replay !== null &&
          replay.metadata.difficulty === difficultyRank(infoDifficulty.difficulty) &&
          replay.metadata.characteristic.toLowerCase() === set.characteristic.toLowerCase();
        if (hasPlayableReplayDifficulty && !replayMatch) return { key, label, infoDifficulty, replayMatch };
        if (text === undefined) return { key, label, infoDifficulty };
        const difficulty = await parser.parseDifficulty(text, info.beatsPerMinute, {
          lightshowText: texts.get(infoDifficulty.lightshowFilename.toLowerCase()),
          audioDataText,
          bookmarkText: texts.get(infoDifficulty.bookmarkFilename.toLowerCase()),
        });
        if (replayMatch) convertLegacyScoreSaberReplay(replay, difficulty, info.beatsPerMinute);
        if (infoDifficulty.requiresVivify)
          difficulty.vivify = createVivifyMap(text, difficulty.bpmEvents, info, files, difficulty.noodle);
        const environmentId = environmentNameForDifficulty(info, infoDifficulty);
        if (cinemaText !== undefined && (!cinemaListed || infoDifficulty.listsCinema === true))
          difficulty.cinema = createCinemaMap(cinemaText, environmentId);
        const mapScheme = colorSchemeForDifficulty(info, infoDifficulty);
        return {
          key,
          label,
          difficulty,
          infoDifficulty,
          environmentId,
          replayEnvironmentId:
            replayMatch && replay.metadata.environment !== '' ? replay.metadata.environment : undefined,
          colorScheme: mapScheme,
          replayMatch,
          legacyNoodleV2Semantics: legacyNoodleV2,
        };
      }),
    ),
  );

  const [rows, cover, audioData] = await Promise.all([rowsPromise, coverPromise, audioDataPromise]);
  return { mapMeta, songBpm: info.beatsPerMinute, rows, cover, audioData };
}
