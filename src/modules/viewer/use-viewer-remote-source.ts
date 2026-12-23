import { useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';

import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Result } from 'better-result';
import { useTranslations } from 'use-intl';

import { difficultyRank } from '../../core/beatmap/info';
import { isBeatLeaderReplay } from '../../core/replay/parse-beatleader';
import { isScoreSaberReplay } from '../../core/replay/parse-scoresaber';
import type { Replay } from '../../core/replay/types';
import { applySharedViewerSettings } from '../../core/share-link';
import type { ViewerSettings } from '../../core/viewer-settings';
import { extractMapArchive } from '../../sources/archive';
import {
  beatLeaderReference,
  fetchBeatLeaderLeaderboards,
  fetchTopBeatLeaderScore,
} from '../../sources/beatleader/provider';
import { fetchBeatSaverHash, fetchBeatSaverMap } from '../../sources/beatsaver/provider';
import { requestArrayBuffer } from '../../sources/http';
import {
  fetchScoreSaberLeaderboards,
  fetchTopScoreSaberScore,
  lookupScoreSaber,
  scoreSaberReference,
} from '../../sources/scoresaber/provider';
import { isViewerSourceEnabled } from '../../sources/source-config';
import { SourceError } from '../../sources/source-error';
import type {
  BeatLeaderLeaderboard,
  BeatSaverMapSource,
  DownloadProgress,
  MapLookup,
  MapSourceFile,
  ScoreSaberLeaderboard,
  SourceResult,
} from '../../sources/source-types';
import { isAllowedLocalMapUrl, urlOrigin } from './embed-map-protocol';
import {
  loadBeatLeaderReplay,
  loadReplayData,
  loadReplayUrl,
  loadScoreSaberReplay,
  sourceDownloadUrl,
} from './replay-loaders';
import { sourceErrorMessage } from './source-error-message';
import { lookSearch, useRendererLook } from './use-renderer-look';
import type { LoadedSourceContext, PendingSharedView } from './use-viewer-file-source';
import { isRemoteSourceUrl, type ViewerSearch } from './viewer-search';
import type { DifficultyRow, MapIdentity, ViewerSource, ViewerSourceLink } from './viewer-types';

type RemoteSourceCommand =
  | { type: 'lookup'; lookup: MapLookup }
  | { type: 'input'; input: string; source: ViewerSource }
  | { type: 'shared-map'; mapSource: string; pending: PendingSharedView }
  | { type: 'local-map'; mapZip: string; pending: PendingSharedView }
  | {
      type: 'shared-preview';
      mapSource: string;
      previewSource: 'map' | 'scoresaber' | 'beatleader';
      difficulty?: number;
      characteristic?: string;
      startSeconds?: number;
      autoplay?: boolean;
    }
  | { type: 'shared-replay'; replayUrl: string; pending: PendingSharedView }
  | { type: 'shared-score'; scoreId: string; pending: PendingSharedView }
  | { type: 'shared-beatleader'; scoreId: string; pending: PendingSharedView };

export interface SourceDownload {
  kind: ViewerSource | 'replay';
  progress: DownloadProgress;
}

function sharedSource(
  search: Omit<ViewerSearch, 'replayUrl'> & { replayUrl?: string | string[] },
  replayUrlOverride: string | undefined,
): { input: string; command: RemoteSourceCommand } | null {
  const pending: PendingSharedView = {
    autoplay: search.autoplay,
    beat: search.beat,
    time: search.time,
    speed: search.speed,
    loop: search.loop,
  };
  if (search.mapZip !== undefined) {
    return {
      input: search.mapZip,
      command: {
        type: 'local-map',
        mapZip: search.mapZip,
        pending: {
          autoplay: search.autoplay,
          time: search.time,
          difficultyRank: search.mapDifficulty === undefined ? undefined : difficultyRank(search.mapDifficulty),
          characteristic: search.mapCharacteristic,
        },
      },
    };
  }
  // Only /br repeats replayUrl into an array; the viewer's own search always has a string
  const replayUrl = replayUrlOverride ?? (typeof search.replayUrl === 'string' ? search.replayUrl : undefined);
  if (replayUrl !== undefined) {
    return { input: replayUrl, command: { type: 'shared-replay', replayUrl, pending } };
  }
  if (search.scoreId !== undefined) {
    return {
      input: `scoresaber:${search.scoreId}`,
      command: { type: 'shared-score', scoreId: search.scoreId, pending },
    };
  }
  if (search.scoreIdBL !== undefined) {
    return {
      input: `beatleader:${search.scoreIdBL}`,
      command: { type: 'shared-beatleader', scoreId: search.scoreIdBL, pending },
    };
  }
  if (search.map !== undefined && search.previewSource !== undefined) {
    return {
      input: search.map,
      command: {
        type: 'shared-preview',
        mapSource: search.map,
        previewSource: search.previewSource,
        difficulty: search.previewDifficulty,
        characteristic: search.previewCharacteristic,
        startSeconds: search.previewStartSeconds,
        autoplay: search.autoplay,
      },
    };
  }
  if (search.map !== undefined) {
    return {
      input: search.map,
      command: {
        type: 'shared-map',
        mapSource: search.map,
        pending: { ...pending, difficultyIndex: search.difficulty },
      },
    };
  }
  return null;
}

interface UseViewerRemoteSourceOptions {
  beginSourceRequest: () => number;
  enabled: boolean;
  isSourceRequestCurrent: (requestId: number) => boolean;
  replayUrl?: string;
  mapIdentity: MapIdentity | null;
  loadSourceFiles: (
    requestId: number,
    files: MapSourceFile[],
    replay?: Replay | null,
    context?: LoadedSourceContext,
  ) => Promise<SourceResult<DifficultyRow[]>>;
  parseReplay: (data: ArrayBuffer, source?: SourceError['source']) => Promise<SourceResult<Replay>>;
  pendingSharedViewRef: RefObject<PendingSharedView | null>;
  setError: (message: string) => void;
  setSettings: Dispatch<SetStateAction<ViewerSettings>>;
  setSourceChoices: Dispatch<SetStateAction<MapLookup[]>>;
}

export function useViewerRemoteSource({
  beginSourceRequest,
  enabled,
  isSourceRequestCurrent,
  replayUrl: replayUrlOverride,
  mapIdentity,
  loadSourceFiles,
  parseReplay,
  pendingSharedViewRef,
  setError,
  setSettings,
  setSourceChoices,
}: UseViewerRemoteSourceOptions) {
  const t = useTranslations('viewer');
  const sourceT = useTranslations('source');
  const navigate = useNavigate({ from: '/' });
  // Not strict: the overlay route shares this search schema
  const search = useSearch({ strict: false });
  const look = useRendererLook();
  const [sourceInput, setSourceInput] = useState('');
  const [sourceDownload, setSourceDownload] = useState<SourceDownload | null>(null);

  function disabledSource(source: 'beatleader' | 'beatsaver' | 'scoresaber') {
    return Result.err(
      new SourceError({
        message: t('errors.sourceDisabled'),
        source,
        operation: 'validate-source-enabled',
      }),
    );
  }

  function downloadOptions(kind: SourceDownload['kind'], requestId: number) {
    if (isSourceRequestCurrent(requestId)) setSourceDownload({ kind, progress: null });
    return {
      onProgress: (progress: DownloadProgress) => {
        if (isSourceRequestCurrent(requestId)) setSourceDownload({ kind, progress });
      },
    };
  }

  async function loadBeatSaverSource(
    requestId: number,
    fetchSource: Promise<SourceResult<BeatSaverMapSource>>,
    pending: PendingSharedView,
  ) {
    return Result.gen(async function* () {
      const source = yield* Result.await(fetchSource);
      if (!isSourceRequestCurrent(requestId)) return Result.ok(null);
      pendingSharedViewRef.current = pending;
      yield* Result.await(
        loadSourceFiles(requestId, source.files, null, { identity: { key: source.key, hash: source.hash } }),
      );
      return Result.ok(source);
    });
  }

  async function loadLookupSource(requestId: number, lookup: MapLookup) {
    if (!isViewerSourceEnabled('beatsaver')) return disabledSource('beatsaver');
    return loadBeatSaverSource(requestId, fetchBeatSaverHash(lookup.hash, downloadOptions('beatsaver', requestId)), {});
  }

  function replayLoadOptions(requestId: number) {
    return {
      messages: {
        beatleaderReplayMapMismatch: t('errors.beatleaderReplayMapMismatch'),
        replayDifficultyMismatch: t('errors.replayDifficultyMismatch'),
        replayMapMismatch: t('errors.replayMapMismatch'),
        replayMissingHash: t('errors.replayMissingHash'),
        sourceDisabled: t('errors.sourceDisabled'),
      },
      parseReplay,
      withMap: true as const,
      isCurrent: () => isSourceRequestCurrent(requestId),
      onDownload: (kind: SourceDownload['kind'], progress: DownloadProgress) => {
        if (isSourceRequestCurrent(requestId)) setSourceDownload({ kind, progress });
      },
    };
  }

  async function loadScoreSaberScore(requestId: number, scoreId: string, pending: PendingSharedView = {}) {
    return Result.gen(async function* () {
      const loaded = yield* Result.await(loadScoreSaberReplay(scoreId, replayLoadOptions(requestId)));
      if (loaded === null) return Result.ok(undefined);
      pendingSharedViewRef.current = pending;
      yield* Result.await(
        loadSourceFiles(requestId, loaded.map.files, loaded.replay, {
          identity: { key: loaded.map.key, hash: loaded.map.hash },
          scoreId: loaded.scoreId,
          player: loaded.player,
        }),
      );
      return Result.ok(undefined);
    });
  }

  async function loadBeatLeaderScore(requestId: number, scoreId: string, pending: PendingSharedView = {}) {
    return Result.gen(async function* () {
      const loaded = yield* Result.await(loadBeatLeaderReplay(scoreId, replayLoadOptions(requestId)));
      if (loaded === null) return Result.ok(undefined);
      pendingSharedViewRef.current = pending;
      yield* Result.await(
        loadSourceFiles(requestId, loaded.map.files, loaded.replay, {
          identity: { key: loaded.map.key, hash: loaded.map.hash },
          scoreIdBL: loaded.scoreId,
          player: loaded.player,
        }),
      );
      return Result.ok(undefined);
    });
  }

  async function loadReplayWithMap(
    requestId: number,
    loadReplay: (options: ReturnType<typeof replayLoadOptions>) => ReturnType<typeof loadReplayData<true>>,
    pending: PendingSharedView,
    sourceLink: ViewerSourceLink,
  ) {
    return Result.gen(async function* () {
      const loaded = yield* Result.await(loadReplay(replayLoadOptions(requestId)));
      if (loaded === null) return Result.ok(undefined);
      pendingSharedViewRef.current = pending;
      yield* Result.await(
        loadSourceFiles(requestId, loaded.map.files, loaded.replay, {
          identity: { key: loaded.map.key, hash: loaded.map.hash },
          sourceLink,
        }),
      );
      return Result.ok(undefined);
    });
  }

  async function loadReplayUrlSource(requestId: number, replayUrl: string, pending: PendingSharedView = {}) {
    return loadReplayWithMap(requestId, (options) => loadReplayUrl(replayUrl, options), pending, {
      type: 'replay',
      url: replayUrl,
    });
  }

  async function loadMapUrl(requestId: number, mapUrl: string, pending: PendingSharedView) {
    return Result.gen(async function* () {
      const data = yield* Result.await(
        requestArrayBuffer(sourceDownloadUrl(mapUrl), {
          source: 'local',
          label: 'Map',
          operation: 'download-map',
          ...downloadOptions('link', requestId),
        }),
      );
      if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
      const files = yield* Result.await(extractMapArchive(new Uint8Array(data)));
      if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
      pendingSharedViewRef.current = pending;
      yield* Result.await(loadSourceFiles(requestId, files, null, { sourceLink: { type: 'map', url: mapUrl } }));
      return Result.ok(undefined);
    });
  }

  async function loadLocalMapZip(requestId: number, mapZip: string, pending: PendingSharedView) {
    if (!isAllowedLocalMapUrl(mapZip)) {
      return Result.err(
        new SourceError({
          message: t('errors.localMapOriginBlocked', { origin: urlOrigin(mapZip) }),
          source: 'local',
          operation: 'validate-map-zip-origin',
        }),
      );
    }
    return Result.gen(async function* () {
      const data = yield* Result.await(
        requestArrayBuffer(mapZip, {
          source: 'local',
          label: 'Map zip',
          operation: 'download-map-zip',
          // Direct and uncached: the zip is a fresh local build, never one for the /api/source proxy
          request: (input, init) => fetch(input, { ...init, cache: 'no-store' }),
          ...downloadOptions('link', requestId),
        }),
      );
      if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
      const files = yield* Result.await(extractMapArchive(new Uint8Array(data)));
      if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
      pendingSharedViewRef.current = pending;
      yield* Result.await(loadSourceFiles(requestId, files, null));
      return Result.ok(undefined);
    });
  }

  async function loadSharedMap(requestId: number, mapSource: string, pending: PendingSharedView) {
    if (!isViewerSourceEnabled('beatsaver')) return disabledSource('beatsaver');
    if (isRemoteSourceUrl(mapSource)) return loadMapUrl(requestId, mapSource, pending);
    return loadBeatSaverSource(
      requestId,
      fetchBeatSaverMap(mapSource, downloadOptions('beatsaver', requestId)),
      pending,
    );
  }

  async function loadSharedPreview(
    requestId: number,
    command: Extract<RemoteSourceCommand, { type: 'shared-preview' }>,
  ) {
    if (!isViewerSourceEnabled('beatsaver')) return disabledSource('beatsaver');
    if (isRemoteSourceUrl(command.mapSource)) return loadSharedMap(requestId, command.mapSource, {});
    return Result.gen(async function* () {
      const map = yield* Result.await(fetchBeatSaverMap(command.mapSource, downloadOptions('beatsaver', requestId)));
      if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
      const pending = {
        autoplay: command.autoplay,
        startSeconds: command.startSeconds,
        difficultyRank: command.difficulty,
        characteristic: command.characteristic,
      };
      if (command.previewSource === 'map') {
        pendingSharedViewRef.current = pending;
        yield* Result.await(
          loadSourceFiles(requestId, map.files, null, { identity: { key: map.key, hash: map.hash } }),
        );
        return Result.ok(undefined);
      }

      const characteristic = command.characteristic?.toLowerCase();
      const matches = (candidate: ScoreSaberLeaderboard | BeatLeaderLeaderboard) =>
        (command.difficulty === undefined || candidate.difficulty === command.difficulty) &&
        (characteristic === undefined ||
          candidate.gameMode.toLowerCase() === characteristic ||
          candidate.gameMode.toLowerCase() === `solo${characteristic}`);
      if (command.previewSource === 'scoresaber') {
        if (!isViewerSourceEnabled('scoresaber')) return disabledSource('scoresaber');
        const leaderboards = yield* Result.await(fetchScoreSaberLeaderboards(map.hash));
        const leaderboard = leaderboards.find(matches);
        if (leaderboard === undefined) {
          return Result.err(
            new SourceError({
              message: 'No score available for use',
              source: 'scoresaber',
              operation: 'load-top-score',
            }),
          );
        }
        const scoreId = yield* Result.await(fetchTopScoreSaberScore(leaderboard.id));
        yield* Result.await(loadScoreSaberScore(requestId, scoreId, pending));
        return Result.ok(undefined);
      }

      if (!isViewerSourceEnabled('beatleader')) return disabledSource('beatleader');
      const leaderboards = yield* Result.await(fetchBeatLeaderLeaderboards(map.hash));
      const leaderboard = leaderboards.find(matches);
      if (leaderboard === undefined) {
        return Result.err(
          new SourceError({ message: 'No score available for use', source: 'beatleader', operation: 'load-top-score' }),
        );
      }
      const scoreId = yield* Result.await(fetchTopBeatLeaderScore(leaderboard.id));
      yield* Result.await(loadBeatLeaderScore(requestId, scoreId, pending));
      return Result.ok(undefined);
    });
  }

  async function loadLink(requestId: number, link: string) {
    const linkUrl = link.trim();
    if (!isRemoteSourceUrl(linkUrl)) {
      return Result.err(
        new SourceError({
          message: sourceT('invalidLink'),
          source: 'local',
          operation: 'parse-link',
        }),
      );
    }
    return Result.gen(async function* () {
      const pathname = new URL(linkUrl).pathname.toLowerCase();
      const replayByName = pathname.endsWith('.dat') || pathname.endsWith('.bsor');
      const data = yield* Result.await(
        requestArrayBuffer(sourceDownloadUrl(linkUrl), {
          source: 'local',
          label: 'Link',
          operation: 'download-link',
          ...downloadOptions(replayByName ? 'replay' : 'link', requestId),
        }),
      );
      if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
      const bytes = new Uint8Array(data);
      if (isScoreSaberReplay(bytes) || isBeatLeaderReplay(bytes)) {
        yield* Result.await(
          loadReplayWithMap(
            requestId,
            (options) => loadReplayData(data, options),
            {},
            { type: 'replay', url: linkUrl },
          ),
        );
        if (isSourceRequestCurrent(requestId)) {
          await navigate({ to: '/', search: { replayUrl: linkUrl, ...lookSearch(look) }, replace: true });
        }
        return Result.ok(undefined);
      }
      const files = yield* Result.await(extractMapArchive(new Uint8Array(data)));
      if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
      pendingSharedViewRef.current = {};
      yield* Result.await(loadSourceFiles(requestId, files, null, { sourceLink: { type: 'map', url: linkUrl } }));
      if (isSourceRequestCurrent(requestId))
        await navigate({ to: '/', search: { map: linkUrl, ...lookSearch(look) }, replace: true });
      return Result.ok(undefined);
    });
  }

  async function loadSourceInput(requestId: number, input: string, sourceType: ViewerSource) {
    if (sourceType !== 'link' && !isViewerSourceEnabled(sourceType)) return disabledSource(sourceType);
    return Result.gen(async function* () {
      if (sourceType === 'link') {
        yield* Result.await(loadLink(requestId, input));
        return Result.ok(undefined);
      }
      if (sourceType === 'scoresaber') {
        const scoreId = input.trim();
        if (!/^\d+$/.test(scoreId)) {
          return Result.err(
            new SourceError({
              message: sourceT('invalidScoreId'),
              source: 'scoresaber',
              operation: 'parse-score-id',
            }),
          );
        }
        yield* Result.await(loadScoreSaberScore(requestId, scoreId));
        return Result.ok(undefined);
      }
      if (sourceType === 'beatleader') {
        const scoreId = input.trim();
        if (!/^\d+$/.test(scoreId)) {
          return Result.err(
            new SourceError({
              message: sourceT('invalidBeatLeaderScoreId'),
              source: 'beatleader',
              operation: 'parse-score-id',
            }),
          );
        }
        yield* Result.await(loadBeatLeaderScore(requestId, scoreId));
        return Result.ok(undefined);
      }
      const scoreSaber = isViewerSourceEnabled('scoresaber') ? scoreSaberReference(input) : null;
      if (scoreSaber?.kind === 'score') {
        yield* Result.await(loadScoreSaberScore(requestId, scoreSaber.id));
        return Result.ok(undefined);
      }
      if (scoreSaber !== null) {
        const choices = yield* Result.await(lookupScoreSaber(input));
        if (!isSourceRequestCurrent(requestId)) return Result.ok(undefined);
        if (choices.length !== 1 || choices[0] === undefined) {
          setSourceChoices(choices);
          return Result.ok(undefined);
        }
        yield* Result.await(loadLookupSource(requestId, choices[0]));
        return Result.ok(undefined);
      }
      const beatLeader = isViewerSourceEnabled('beatleader') ? beatLeaderReference(input) : null;
      if (beatLeader?.kind === 'score') {
        yield* Result.await(loadBeatLeaderScore(requestId, beatLeader.id));
        return Result.ok(undefined);
      }
      const source = yield* Result.await(
        loadBeatSaverSource(requestId, fetchBeatSaverMap(input, downloadOptions('beatsaver', requestId)), {}),
      );
      if (source !== null && isSourceRequestCurrent(requestId)) {
        await navigate({ to: '/', search: { map: source.key, ...lookSearch(look) }, replace: true });
      }
      return Result.ok(undefined);
    });
  }

  async function runRemoteSourceCommand(requestId: number, command: RemoteSourceCommand) {
    if (!enabled) return Result.ok(undefined);
    switch (command.type) {
      case 'lookup':
        return loadLookupSource(requestId, command.lookup);
      case 'input':
        return loadSourceInput(requestId, command.input, command.source);
      case 'shared-map':
        return loadSharedMap(requestId, command.mapSource, command.pending);
      case 'local-map':
        return loadLocalMapZip(requestId, command.mapZip, command.pending);
      case 'shared-preview':
        return loadSharedPreview(requestId, command);
      case 'shared-replay':
        return loadReplayUrlSource(requestId, command.replayUrl, command.pending);
      case 'shared-score':
        return loadScoreSaberScore(requestId, command.scoreId, command.pending);
      case 'shared-beatleader':
        return loadBeatLeaderScore(requestId, command.scoreId, command.pending);
    }
  }

  const sourceMutation = useMutation({
    mutationFn: async ({ requestId, command }: { requestId: number; command: RemoteSourceCommand }) => {
      const result = await runRemoteSourceCommand(requestId, command);
      if (result.isErr()) throw result.error;
    },
    onMutate: ({ requestId }) => {
      if (isSourceRequestCurrent(requestId)) setError('');
    },
    onError: (error: SourceError, { requestId }) => {
      if (!isSourceRequestCurrent(requestId)) return;
      pendingSharedViewRef.current = null;
      setError(sourceErrorMessage(error, t('errors.failedSource'), t('errors.missingInfo')));
    },
    onSettled: (_data, _error, { requestId }) => {
      if (isSourceRequestCurrent(requestId)) setSourceDownload(null);
    },
  });

  const mapHash = mapIdentity?.hash;
  const { data: scoreSaberLeaderboards = [] } = useQuery({
    queryKey: ['scoresaber', 'leaderboards', enabled, mapHash],
    queryFn:
      !enabled || mapHash === undefined || !isViewerSourceEnabled('scoresaber')
        ? skipToken
        : async ({ signal }): Promise<ScoreSaberLeaderboard[]> => {
            const result = await fetchScoreSaberLeaderboards(mapHash, { signal });
            if (result.isErr()) throw result.error;
            return result.value;
          },
  });

  const { data: beatLeaderLeaderboards = [] } = useQuery({
    queryKey: ['beatleader', 'leaderboards', mapHash],
    queryFn:
      !enabled || mapHash === undefined || !isViewerSourceEnabled('beatleader')
        ? skipToken
        : async ({ signal }): Promise<BeatLeaderLeaderboard[]> => {
            const result = await fetchBeatLeaderLeaderboards(mapHash, { signal });
            if (result.isErr()) throw result.error;
            return result.value;
          },
  });

  function loadLookup(lookup: MapLookup) {
    if (!enabled) return;
    const requestId = beginSourceRequest();
    pendingSharedViewRef.current = null;
    sourceMutation.mutate({ requestId, command: { type: 'lookup', lookup } });
  }

  function loadLocalMap(mapZip: string, pending: PendingSharedView) {
    if (!enabled) return;
    const requestId = beginSourceRequest();
    pendingSharedViewRef.current = null;
    sourceMutation.mutate({ requestId, command: { type: 'local-map', mapZip, pending } });
  }

  function loadSource(source: ViewerSource) {
    if (!enabled) return;
    const requestId = beginSourceRequest();
    pendingSharedViewRef.current = null;
    sourceMutation.mutate({ requestId, command: { type: 'input', input: sourceInput, source } });
  }

  useEffect(() => {
    if (!enabled) return;
    const shared = sharedSource(search, replayUrlOverride);
    if (shared === null) return;
    const requestId = beginSourceRequest();
    const sharedSettings = search.settings;
    if (sharedSettings !== undefined) setSettings((current) => applySharedViewerSettings(current, sharedSettings));
    setSourceInput(shared.input);
    sourceMutation.mutate({ requestId, command: shared.command });
  }, [enabled]);

  return {
    loadLocalMap,
    loadLookup,
    loadSource,
    resolveReplayMap: fetchBeatSaverHash,
    scoreSaberLeaderboards,
    beatLeaderLeaderboards,
    sourceInput,
    sourceDownload,
    sourceLoading: sourceMutation.isPending && mapIdentity === null,
    setSourceInput,
  };
}
