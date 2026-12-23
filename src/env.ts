import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

import { enabledViewerSourcesSchema } from './sources/source-options';

const localHostnames = new Set(['localhost', '0.0.0.0', '127.0.0.1', '[::1]']);

const publicApiUrl = z
  .url()
  .refine(
    (value) => {
      const url = new URL(value);
      return url.protocol === 'https:' || (url.protocol === 'http:' && localHostnames.has(url.hostname));
    },
    { message: 'must be https, or localhost http' },
  )
  .transform((value) => (value.endsWith('/') ? value.slice(0, -1) : value));
const publicWebSocketUrl = z
  .url()
  .refine(
    (value) => {
      const url = new URL(value);
      return url.protocol === 'wss:' || (url.protocol === 'ws:' && localHostnames.has(url.hostname));
    },
    { message: 'must be wss, or localhost ws' },
  )
  .transform((value) => (value.endsWith('/') ? value.slice(0, -1) : value));

function originList(fallback: string) {
  return z
    .string()
    .default(fallback)
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin !== ''),
    )
    .pipe(
      z.array(
        z
          .url()
          .refine((value) => new URL(value).origin === value, { message: 'must be an origin like https://host:port' }),
      ),
    );
}

export const env = createEnv({
  isServer: false,
  clientPrefix: 'VITE_',
  client: {
    VITE_BEATSAVER_API_URL: publicApiUrl.default('https://api.beatsaver.com'),
    VITE_SCORESABER_API_URL: publicApiUrl.default('https://scoresaber.com'),
    VITE_BEATLEADER_API_URL: publicApiUrl.default('https://api.beatleader.com'),
    // 'same-origin': connect to the host that served the page, for a proxy
    // that forwards /v1/connect (works on localhost, LAN, Tailscale or a tunnel).
    VITE_LUDUS_URL: z.union([z.literal('same-origin'), publicApiUrl]).default('https://ludus-1.scoresaber.com'),
    VITE_TA_LIVE_SOCKET_URL: publicWebSocketUrl.default('wss://server.tournamentassistant.net:8676'),
    VITE_COCU_LIVE_SOCKET_URL: publicWebSocketUrl.default('wss://ws.compcube.net'),
    VITE_ENABLED_SOURCES: enabledViewerSourcesSchema,
    VITE_CAPTURE_PARENT_ORIGINS: originList(''),
    // Origins a mapZip= URL may point at (the Mapping tool's local API)
    VITE_LOCAL_MAP_ORIGINS: originList('http://localhost:3501,http://127.0.0.1:3501'),
    // Origins allowed as parentOrigin= for the embedded mapZip control protocol
    VITE_PARENT_ORIGINS: originList('http://localhost:3500'),
  },
  runtimeEnvStrict: {
    VITE_BEATSAVER_API_URL: import.meta.env.VITE_BEATSAVER_API_URL,
    VITE_SCORESABER_API_URL: import.meta.env.VITE_SCORESABER_API_URL,
    VITE_BEATLEADER_API_URL: import.meta.env.VITE_BEATLEADER_API_URL,
    VITE_LUDUS_URL: import.meta.env.VITE_LUDUS_URL,
    VITE_TA_LIVE_SOCKET_URL: import.meta.env.VITE_TA_LIVE_SOCKET_URL,
    VITE_COCU_LIVE_SOCKET_URL: import.meta.env.VITE_COCU_LIVE_SOCKET_URL,
    VITE_ENABLED_SOURCES: import.meta.env.VITE_ENABLED_SOURCES,
    VITE_CAPTURE_PARENT_ORIGINS: import.meta.env.VITE_CAPTURE_PARENT_ORIGINS,
    VITE_LOCAL_MAP_ORIGINS: import.meta.env.VITE_LOCAL_MAP_ORIGINS,
    VITE_PARENT_ORIGINS: import.meta.env.VITE_PARENT_ORIGINS,
  },
  emptyStringAsUndefined: true,
});

// Public configuration name used by the live viewer. Vite supplies it from
// VITE_TA_LIVE_SOCKET_URL at build time.
export const TALiveSocketUrl = env.VITE_TA_LIVE_SOCKET_URL;
export const CoCuLiveSocketUrl = env.VITE_COCU_LIVE_SOCKET_URL;
