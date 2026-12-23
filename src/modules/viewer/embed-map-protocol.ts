import * as z from 'zod/mini';

import { difficultyRank } from '../../core/beatmap/info';
import { env } from '../../env';
import type { PendingSharedView } from './use-viewer-file-source';

const timeSchema = z.number().check(z.nonnegative());

const parentMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('chroviewer:play'), time: timeSchema }),
  z.object({ type: z.literal('chroviewer:pause'), time: timeSchema }),
  z.object({ type: z.literal('chroviewer:seek'), time: timeSchema }),
  z.object({ type: z.literal('chroviewer:rate'), rate: z.number().check(z.minimum(0.25), z.maximum(2)) }),
  z.object({ type: z.literal('chroviewer:reload'), mapZip: z.string().check(z.maxLength(4096)) }),
]);

export type EmbedParentMessage = z.infer<typeof parentMessageSchema>;

export type EmbedViewerMessage =
  | { type: 'chroviewer:ready' }
  | { type: 'chroviewer:loading' }
  | { type: 'chroviewer:error'; message: string }
  | { type: 'chroviewer:time'; time: number; playing: boolean };

export function isAllowedLocalMapUrl(url: string, allowedOrigins: readonly string[] = env.VITE_LOCAL_MAP_ORIGINS) {
  if (!URL.canParse(url)) return false;
  const { origin, protocol } = new URL(url);
  return (protocol === 'http:' || protocol === 'https:') && allowedOrigins.includes(origin);
}

export function isAllowedParentOrigin(origin: string, allowedOrigins: readonly string[] = env.VITE_PARENT_ORIGINS) {
  return allowedOrigins.includes(origin);
}

export function urlOrigin(url: string) {
  return URL.canParse(url) ? new URL(url).origin : url;
}

export function parseEmbedParentMessage(event: Pick<MessageEvent, 'data' | 'origin'>, parentOrigin: string) {
  if (event.origin !== parentOrigin) return null;
  const parsed = parentMessageSchema.safeParse(event.data);
  return parsed.success ? parsed.data : null;
}

export interface EmbedPlaybackState {
  time: number;
  playing: boolean;
  rate: number;
  difficulty?: string;
  characteristic?: string;
}

// A reload rebuilds the song clock, so the new build resumes from the old clock's state.
export function reloadPendingView(state: EmbedPlaybackState): PendingSharedView {
  return {
    time: state.time,
    autoplay: state.playing,
    speed: state.rate,
    difficultyRank: state.difficulty === undefined ? undefined : difficultyRank(state.difficulty),
    characteristic: state.characteristic,
  };
}
