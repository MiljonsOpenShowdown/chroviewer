import { useEffect, useRef, type RefObject } from 'react';

import { useTranslations } from 'use-intl';

import type { SongClock } from '../../core/clock/song-clock';
import {
  isAllowedLocalMapUrl,
  isAllowedParentOrigin,
  parseEmbedParentMessage,
  reloadPendingView,
  urlOrigin,
  type EmbedViewerMessage,
} from './embed-map-protocol';
import type { PendingSharedView } from './use-viewer-file-source';

export type EmbedMapStatus = 'loading' | 'ready' | 'error';

interface EmbedTransport {
  clockRef: RefObject<SongClock | null>;
  pause: () => unknown;
  play: () => unknown;
  seek: (time: number) => void;
  setPlaybackRate: (rate: number) => void;
}

interface UseEmbedMapControlOptions {
  enabled: boolean;
  parentOrigin: string | undefined;
  status: EmbedMapStatus;
  error: string;
  transport: EmbedTransport;
  selected: { difficulty: string; characteristic: string } | undefined;
  loadLocalMap: (mapZip: string, pending: PendingSharedView) => void;
  pendingViewRef: RefObject<PendingSharedView | null>;
  setError: (message: string) => void;
}

function postToParent(origin: string, message: EmbedViewerMessage) {
  if (window.parent !== window) window.parent.postMessage(message, origin);
}

// The Mapping tool's embed protocol (embed=true with mapZip and parentOrigin): the parent page
// is the master clock and drives play, pause, seek, rate and map reloads.
export function useEmbedMapControl(options: UseEmbedMapControlOptions) {
  const t = useTranslations('viewer');
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const playbackRef = useRef({ time: 0, playing: false, rate: 1 });
  const commandedRef = useRef(false);
  const { enabled, parentOrigin, status, error } = options;
  const requested = enabled && parentOrigin !== undefined;
  const allowedOrigin = requested && isAllowedParentOrigin(parentOrigin) ? parentOrigin : null;

  useEffect(() => {
    if (requested && allowedOrigin === null && status !== 'error') {
      optionsRef.current.setError(t('errors.parentOriginBlocked', { origin: parentOrigin }));
    }
  }, [allowedOrigin, requested, status]);

  useEffect(() => {
    if (allowedOrigin === null) return;
    postToParent(
      allowedOrigin,
      status === 'error'
        ? { type: 'chroviewer:error', message: error }
        : status === 'ready'
          ? { type: 'chroviewer:ready' }
          : { type: 'chroviewer:loading' },
    );
  }, [allowedOrigin, error, status]);

  useEffect(() => {
    if (allowedOrigin === null || status !== 'ready') return;
    const { transport } = optionsRef.current;
    const clock = transport.clockRef.current;
    // A play or pause that arrived while the map was loading
    if (commandedRef.current && clock !== null && clock.isPlaying() !== playbackRef.current.playing) {
      if (playbackRef.current.playing) transport.play();
      else transport.pause();
    }
    let last: { time: number; playing: boolean } | null = null;
    const timer = window.setInterval(() => {
      const clock = optionsRef.current.transport.clockRef.current;
      if (clock === null) return;
      const time = clock.currentTime();
      const playing = clock.isPlaying();
      playbackRef.current = { time, playing, rate: clock.getRate() };
      if (!playing && last !== null && !last.playing && last.time === time) return;
      last = { time, playing };
      postToParent(allowedOrigin, { type: 'chroviewer:time', time, playing });
    }, 100);
    return () => {
      window.clearInterval(timer);
    };
  }, [allowedOrigin, status]);

  useEffect(() => {
    if (allowedOrigin === null) return;
    const origin = allowedOrigin;

    function receive(event: MessageEvent) {
      if (event.source !== window.parent) return;
      const message = parseEmbedParentMessage(event, origin);
      if (message === null) return;
      const { transport, selected, loadLocalMap, pendingViewRef } = optionsRef.current;
      if (
        message.type === 'chroviewer:play' ||
        message.type === 'chroviewer:pause' ||
        message.type === 'chroviewer:seek'
      ) {
        const playing =
          message.type === 'chroviewer:seek' ? playbackRef.current.playing : message.type === 'chroviewer:play';
        playbackRef.current = { ...playbackRef.current, time: message.time, playing };
        commandedRef.current = true;
        // Still loading: the next build starts from the latest requested state
        const pending = pendingViewRef.current;
        if (transport.clockRef.current === null && pending !== null) {
          pendingViewRef.current = { ...pending, time: message.time, autoplay: playing, beat: undefined };
        }
      }
      switch (message.type) {
        case 'chroviewer:play':
          transport.seek(message.time);
          transport.play();
          return;
        case 'chroviewer:pause':
          transport.pause();
          transport.seek(message.time);
          return;
        case 'chroviewer:seek':
          transport.seek(message.time);
          return;
        case 'chroviewer:rate':
          transport.setPlaybackRate(message.rate);
          return;
        case 'chroviewer:reload': {
          if (!isAllowedLocalMapUrl(message.mapZip)) {
            postToParent(origin, {
              type: 'chroviewer:error',
              message: t('errors.localMapOriginBlocked', { origin: urlOrigin(message.mapZip) }),
            });
            return;
          }
          const clock = transport.clockRef.current;
          if (clock !== null) {
            playbackRef.current = { time: clock.currentTime(), playing: clock.isPlaying(), rate: clock.getRate() };
          }
          loadLocalMap(message.mapZip, reloadPendingView({ ...playbackRef.current, ...selected }));
        }
      }
    }

    window.addEventListener('message', receive);
    return () => {
      window.removeEventListener('message', receive);
    };
  }, [allowedOrigin]);
}
