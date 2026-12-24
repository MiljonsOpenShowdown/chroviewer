import type { VivifyMap } from '../../core/vivify-data';
import { readVivifyPack, type VivifyPack } from './pack';
import type { VivifyWorkerRequest, VivifyWorkerResponse } from './vivify-worker';

interface CachedPack {
  refs: number;
  promise: Promise<VivifyPack | null>;
  error?: unknown;
  partial?: boolean;
}

/** A download that failed for this viewer only, so it says nothing about the map. */
export class VivifyDownloadError extends Error {}

// keyed by CRC and request; a map without a CRC shares only with itself
const packs = new Map<string | VivifyMap, CachedPack>();

const bundleSignatures = new Set(['UnityFS', 'UnityRaw', 'UnityWeb', 'UnityArchive']);

// statuses that another viewer, or a later try, does not get
const isPassing = (status: number) => status >= 500 || status === 408 || status === 429;

async function fetchBundle(url: URL, lost: () => void) {
  try {
    const response = await fetch(url);
    if (isPassing(response.status)) lost();
    if (!response.ok) return null;
    const bytes = await response.arrayBuffer();
    // A missing static asset may return the viewer's HTML with a 200 status.
    const header = new TextDecoder().decode(bytes.slice(0, 13)).split('\0', 1)[0];
    return header !== undefined && bundleSignatures.has(header) ? bytes : null;
  } catch {
    lost();
    return null;
  }
}

async function officialBundle(crc: number, base: URL, lost: () => void) {
  const proxy = (target: string) => {
    const url = new URL('api/source', base);
    url.searchParams.set('url', target);
    return url;
  };
  try {
    const response = await fetch(proxy(`https://repo.totalbs.dev/api/v1/bundles/${String(crc)}`));
    if (isPassing(response.status)) lost();
    if (!response.ok) return null;
    const metadata: unknown = await response.json();
    const url = `https://cdn.repo.totalbs.dev/${String(crc)}.vivify`;
    if (
      typeof metadata !== 'object' ||
      metadata === null ||
      !('downloadUrl' in metadata) ||
      metadata.downloadUrl !== url
    )
      return null;
    return fetchBundle(proxy(url), lost);
  } catch {
    lost();
    return null;
  }
}

/** `lost` is called when there is no bundle and a source could not be asked. */
async function bundle(own: VivifyMap['bundles']['windows'], crc: number | null, lost: () => void) {
  // a copy: the buffer goes to the worker, and the map's files are read again later
  if (own !== undefined) return (await own()).slice(0);
  if (crc === null || !Number.isInteger(crc) || crc < 0 || crc > 0xffffffff) return null;
  const base = new URL(import.meta.env.BASE_URL, location.href);
  const name = `${String(crc)}.vivify`;
  let failed = false;
  const fail = () => {
    failed = true;
  };
  const found =
    (await fetchBundle(new URL(`game-assets/vivify/${name}`, base), fail)) ??
    (await fetchBundle(new URL(`https://cdn.maps.beatleader.com/vivify/${name}`), fail)) ??
    (await officialBundle(crc, base, fail));
  if (found === null && failed) lost();
  return found;
}

async function convert(map: VivifyMap) {
  // a bundle is missing for this viewer only: what is converted then says less about the map
  let partial = false;
  const lost = () => {
    partial = true;
  };
  let windowsCrc = map.request.windows_crc;
  let windows = await bundle(map.bundles.windows, windowsCrc, lost);
  if (windows === null) {
    windowsCrc = map.windows2019Crc ?? null;
    windows = await bundle(map.bundles.windows2019, windowsCrc, lost);
  }
  if (windows === null) {
    const Failure = partial ? VivifyDownloadError : Error;
    throw new Failure('there is no Vivify bundle for this map');
  }
  const worker = new Worker(new URL('./vivify-worker.ts', import.meta.url), { type: 'module' });
  const send = (message: VivifyWorkerRequest, buffer: ArrayBuffer | null) => {
    worker.postMessage(message, buffer === null ? [] : [buffer]);
  };
  return new Promise<{ output: ArrayBuffer; pointShadows: string }>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<VivifyWorkerResponse>) => {
      const { data } = event;
      if (data.type === 'done') resolve(data);
      else if (data.type === 'error') reject(new (data.download ? VivifyDownloadError : Error)(data.error));
      else
        bundle(map.bundles.android, map.request.android_crc, lost).then((android) => {
          send({ type: 'android', android }, android);
        }, reject);
    };
    // a script that did not load has no message
    worker.onerror = (event) =>
      reject(event.message ? new Error(event.message) : new VivifyDownloadError('Vivify worker failed'));
    worker.onmessageerror = () => reject(new Error('Vivify worker returned unreadable data'));
    send({ type: 'begin', windows, request: JSON.stringify({ ...map.request, windows_crc: windowsCrc }) }, windows);
  })
    .then(
      ({ output, pointShadows }) => ({ output, pointShadows, partial }),
      (error: unknown) => {
        throw partial ? new VivifyDownloadError(String(error), { cause: error }) : error;
      },
    )
    .finally(() => worker.terminate());
}

/**
 * The converted bundle of a map, shared by every view that shows it. Null (with one console warning) where the map
 * has to show without Vivify. Call release once.
 */
export async function loadVivify(
  map: VivifyMap,
  failed?: (error: unknown) => void,
): Promise<{ pack: VivifyPack; partial: boolean | undefined; release: () => void } | null> {
  // An embedded 2021 bundle can change which version is picked even with the same pair of CRCs.
  const canFallBack = map.windows2019Crc !== undefined || map.bundles.windows2019 !== undefined;
  const key = canFallBack || map.request.windows_crc === null ? map : JSON.stringify(map.request);
  let entry = packs.get(key);
  if (entry === undefined) {
    const created: CachedPack = {
      refs: 0,
      promise: convert(map)
        .then(({ output, pointShadows, partial }) => {
          created.partial = partial;
          return readVivifyPack(output, pointShadows);
        })
        .catch((error: unknown) => {
          console.warn('Vivify is off for this map:', error);
          created.error = error;
          packs.delete(key);
          return null;
        }),
    };
    entry = created;
    packs.set(key, entry);
  }
  const cached = entry;
  cached.refs += 1;
  const pack = await cached.promise;
  if (pack === null) {
    if (!(cached.error instanceof VivifyDownloadError)) failed?.(cached.error);
    return null;
  }
  let released = false;
  return {
    pack,
    partial: cached.partial,
    release() {
      if (released) return;
      released = true;
      cached.refs -= 1;
      if (cached.refs === 0 && packs.get(key) === cached) packs.delete(key);
    },
  };
}
