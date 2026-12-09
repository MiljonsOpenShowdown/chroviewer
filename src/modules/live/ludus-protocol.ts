import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Result } from 'better-result';

import { env } from '../../env';
import { LivePlayerPlatform, LudusClientType } from './generated/proto/scoresaber/live/v1/common_pb';
import { LudusEnvelopeSchema } from './generated/proto/scoresaber/live/v1/ludus_pb';
import { LudusRoomContextType } from './generated/proto/scoresaber/live/v1/room_actions_pb';
import type {
  WatchPartyMap,
  WatchPartyPlaybackState,
  WatchPartyViewerSettings,
} from './generated/proto/scoresaber/live/v1/watch_party_pb';

const protocolVersion = 1;

interface EnvelopeOptions {
  connectionId?: string;
  messageId?: string;
  sequence: bigint;
}

type LudusEnvelopeInit = NonNullable<Parameters<typeof create<typeof LudusEnvelopeSchema>>[1]>;

function encodeEnvelope(body: NonNullable<LudusEnvelopeInit['body']>, options: EnvelopeOptions) {
  return toBinary(
    LudusEnvelopeSchema,
    create(LudusEnvelopeSchema, {
      protocolVersion,
      messageId: options.messageId ?? crypto.randomUUID(),
      connectionId: options.connectionId,
      sequence: options.sequence,
      clientTimeUnixMs: BigInt(Date.now()),
      body,
    }),
  );
}

export function decodeLudusEnvelope(bytes: ArrayBuffer) {
  return Result.try(() => fromBinary(LudusEnvelopeSchema, new Uint8Array(bytes)));
}

export function encodeConnectEnvelope(
  input: { authToken?: string; playerId?: string; tournamentId?: string },
  sequence: bigint,
) {
  return encodeEnvelope(
    {
      case: 'connectRequest',
      value: {
        authToken: input.authToken,
        playerId: input.playerId,
        tournamentId: input.tournamentId,
        platform: LivePlayerPlatform.UNSPECIFIED,
        clientType: LudusClientType.SPECTATOR,
        initialRoomContext:
          input.tournamentId === undefined ? LudusRoomContextType.PUBLIC_PRESENCE : LudusRoomContextType.TOURNAMENT,
      },
    },
    { sequence },
  );
}

export function encodeWatchPartyConnectEnvelope(authToken: string, playerId: string | undefined, sequence: bigint) {
  return encodeEnvelope(
    {
      case: 'connectRequest',
      value: {
        authToken,
        playerId,
        clientType: LudusClientType.WEBSITE,
        initialRoomContext: LudusRoomContextType.WATCH_PARTY,
      },
    },
    { sequence },
  );
}

export function encodeFollowRoomEnvelope(matchId: string, playerId: string, sequence: bigint, connectionId: string) {
  return encodeEnvelope(
    {
      case: 'followRoomRequest',
      value: { matchId, playerId },
    },
    { sequence, connectionId },
  );
}

export function encodeHeartbeatEnvelope(lastReceivedSequence: bigint, sequence: bigint, connectionId: string) {
  return encodeEnvelope(
    {
      case: 'heartbeat',
      value: { lastReceivedSequence },
    },
    { sequence, connectionId },
  );
}

export function encodeChatEnvelope(
  matchId: string,
  text: string,
  sequence: bigint,
  connectionId: string,
  messageId: string,
) {
  return encodeEnvelope(
    {
      case: 'chatMessageRequest',
      value: { matchId, text },
    },
    { sequence, connectionId, messageId },
  );
}

export function encodeSetWatchPartyMapEnvelope(map: WatchPartyMap, sequence: bigint, connectionId: string) {
  return encodeEnvelope(
    {
      case: 'setWatchPartyMapRequest',
      value: { map },
    },
    { sequence, connectionId },
  );
}

export function encodeClearWatchPartyMapEnvelope(sequence: bigint, connectionId: string) {
  return encodeEnvelope(
    {
      case: 'clearWatchPartyMapRequest',
      value: {},
    },
    { sequence, connectionId },
  );
}

export function encodeSetWatchPartyPlaybackStateEnvelope(
  playbackState: WatchPartyPlaybackState,
  sequence: bigint,
  connectionId: string,
) {
  return encodeEnvelope(
    {
      case: 'setWatchPartyPlaybackStateRequest',
      value: { playbackState },
    },
    { sequence, connectionId },
  );
}

export function encodeSetWatchPartyViewerSettingsEnvelope(
  viewerSettings: WatchPartyViewerSettings,
  sequence: bigint,
  connectionId: string,
) {
  return encodeEnvelope(
    {
      case: 'setWatchPartyViewerSettingsRequest',
      value: { viewerSettings },
    },
    { sequence, connectionId },
  );
}

export function encodeMuteWatchPartyParticipantEnvelope(
  participantConnectionId: string,
  sequence: bigint,
  connectionId: string,
) {
  return encodeEnvelope(
    {
      case: 'muteWatchPartyParticipantRequest',
      value: { connectionId: participantConnectionId },
    },
    { sequence, connectionId },
  );
}

export function encodeUnmuteWatchPartyParticipantEnvelope(
  participantConnectionId: string,
  sequence: bigint,
  connectionId: string,
) {
  return encodeEnvelope(
    {
      case: 'unmuteWatchPartyParticipantRequest',
      value: { connectionId: participantConnectionId },
    },
    { sequence, connectionId },
  );
}

const LUDUS_NODE_HOST = /^ludus-(\d+)\.scoresaber\.com$/i;

export function resolveLudusWebSocketUrl(baseUrl: string, relayOrigin: string | undefined) {
  const url = new URL(baseUrl === 'same-origin' && relayOrigin ? relayOrigin : baseUrl);
  const node = relayOrigin ? LUDUS_NODE_HOST.exec(url.hostname)?.[1] : undefined;
  const path = url.pathname === '' || url.pathname === '/' ? '/v1/connect' : url.pathname;
  if (node && relayOrigin) {
    const relay = new URL(relayOrigin);
    relay.protocol = relay.protocol === 'http:' ? 'ws:' : 'wss:';
    relay.pathname = `/ludus/${node}${path}`;
    relay.search = url.search;
    return relay.toString();
  }
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  url.pathname = path;
  return url.toString();
}

export function ludusWebSocketUrl(baseUrl: string) {
  const relay = baseUrl === 'same-origin' || env.VITE_LUDUS_URL === 'same-origin';
  return resolveLudusWebSocketUrl(baseUrl, relay ? window.location.origin : undefined);
}
