import { afterEach, expect, test, vi } from 'vite-plus/test';

import { parseInfo } from '../../core/beatmap/info';
import { createVivifyMap, type VivifyMap } from '../../core/vivify-data';
import { loadVivify } from './vivify-assets';
import type { VivifyWorkerRequest } from './vivify-worker';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bundleBytes = (tag: number) => new Uint8Array([...new TextEncoder().encode('UnityFS\0'), tag]);

function trackConversion() {
  const converted: { tag: number | undefined; crc: unknown }[] = [];
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: { type: 'error'; error: string } }) => void;
      postMessage(message: VivifyWorkerRequest) {
        if (message.type === 'begin') {
          const request: unknown = JSON.parse(message.request);
          const crc =
            typeof request === 'object' && request !== null && 'windows_crc' in request
              ? request.windows_crc
              : undefined;
          converted.push({ tag: new Uint8Array(message.windows).at(-1), crc });
        }
        this.onmessage?.({ data: { type: 'error', error: 'no converter here' } });
      }
      terminate() {}
    },
  );
  vi.stubGlobal('location', { href: 'https://viewer.test/' });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return converted;
}

test('tries the embedded, local, mirrored and official bundles in that order', async () => {
  const converted = trackConversion();
  const fetched = vi.fn((url: URL) => {
    const target = url.searchParams.get('url') ?? url.href;
    switch (target) {
      case 'https://viewer.test/game-assets/vivify/7.vivify':
        return Promise.resolve(new Response(bundleBytes(2)));
      case 'https://viewer.test/game-assets/vivify/8.vivify':
        return Promise.resolve(new Response('<!doctype html>'));
      case 'https://cdn.maps.beatleader.com/vivify/8.vivify':
        return Promise.resolve(new Response(bundleBytes(3)));
      case 'https://cdn.maps.beatleader.com/vivify/9.vivify':
        return Promise.reject(new TypeError('Network error'));
      case 'https://repo.totalbs.dev/api/v1/bundles/9':
        return Promise.resolve(Response.json({ downloadUrl: 'https://cdn.repo.totalbs.dev/9.vivify' }));
      case 'https://cdn.repo.totalbs.dev/9.vivify':
        return Promise.resolve(new Response(bundleBytes(4)));
      case 'https://repo.totalbs.dev/api/v1/bundles/10':
        return Promise.resolve(Response.json({ downloadUrl: 'https://example.test/10.vivify' }));
      default:
        return Promise.resolve(new Response(null, { status: 404 }));
    }
  });
  vi.stubGlobal('fetch', fetched);
  const map = (crc: number, windows?: VivifyMap['bundles']['windows']) =>
    ({ request: { windows_crc: crc }, bundles: { windows } }) as VivifyMap;

  await loadVivify(map(7, () => Promise.resolve(new Uint8Array([1]).buffer)));
  expect(fetched).not.toHaveBeenCalled();
  await loadVivify(map(7));
  await loadVivify(map(8));
  await loadVivify(map(9));
  expect(await loadVivify(map(10))).toBeNull();
  expect(await loadVivify(map(2 ** 32))).toBeNull();
  expect(converted.map(({ tag }) => tag)).toEqual([1, 2, 3, 4]);
  expect(fetched.mock.calls.map(([url]) => url.searchParams.get('url') ?? url.href)).toEqual([
    'https://viewer.test/game-assets/vivify/7.vivify',
    'https://viewer.test/game-assets/vivify/8.vivify',
    'https://cdn.maps.beatleader.com/vivify/8.vivify',
    'https://viewer.test/game-assets/vivify/9.vivify',
    'https://cdn.maps.beatleader.com/vivify/9.vivify',
    'https://repo.totalbs.dev/api/v1/bundles/9',
    'https://cdn.repo.totalbs.dev/9.vivify',
    'https://viewer.test/game-assets/vivify/10.vivify',
    'https://cdn.maps.beatleader.com/vivify/10.vivify',
    'https://repo.totalbs.dev/api/v1/bundles/10',
  ]);
  expect(fetched.mock.calls.filter(([url]) => url.searchParams.has('url')).map(([url]) => url.pathname)).toEqual([
    '/api/source',
    '/api/source',
    '/api/source',
  ]);
});

test('reports a bundle that does not exist, not one that did not download', async () => {
  trackConversion();
  const map = (crc: number) => ({ request: { windows_crc: crc }, bundles: {} }) as VivifyMap;
  const failed = vi.fn();
  for (const answer of [
    () => Promise.reject(new TypeError('Network error')),
    () => Promise.resolve(new Response(null, { status: 503 })),
  ]) {
    vi.stubGlobal('fetch', answer);
    expect(await loadVivify(map(11), failed)).toBeNull();
  }
  expect(failed).not.toHaveBeenCalled();
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 404 })));
  await loadVivify(map(11), failed);
  expect(failed).toHaveBeenCalledTimes(1);
});

test('uses the CRC of the Windows Unity version selected for conversion', async () => {
  const converted = trackConversion();
  const fetched = vi.fn((url: URL) =>
    Promise.resolve(
      url.href === 'https://viewer.test/game-assets/vivify/19.vivify'
        ? new Response(bundleBytes(19))
        : new Response(null, { status: 404 }),
    ),
  );
  vi.stubGlobal('fetch', fetched);
  const map = (has2021: boolean, ...files: { name: string; arrayBuffer(): Promise<ArrayBuffer> }[]) => {
    const info = parseInfo(
      JSON.stringify({
        _version: '2.1.0',
        _beatsPerMinute: 60,
        _customData: { _assetBundle: { _windows2019: 19, _windows2021: has2021 ? 21 : undefined } },
      }),
    );
    return createVivifyMap('{}', [], info, files);
  };
  const legacy = { name: 'bundleWindows2019.vivify', arrayBuffer: () => Promise.resolve(bundleBytes(1).buffer) };
  const modern = { name: 'bundleWindows2021.vivify', arrayBuffer: () => Promise.resolve(bundleBytes(2).buffer) };

  await loadVivify(map(true, legacy, modern));
  await loadVivify(map(false, legacy));
  expect(fetched).not.toHaveBeenCalled();
  await loadVivify(map(true, legacy));
  expect(fetched.mock.calls.map(([url]) => url.searchParams.get('url') ?? url.href)).toEqual([
    'https://viewer.test/game-assets/vivify/21.vivify',
    'https://cdn.maps.beatleader.com/vivify/21.vivify',
    'https://repo.totalbs.dev/api/v1/bundles/21',
  ]);
  await loadVivify(map(false));
  expect(converted).toEqual([
    { tag: 2, crc: 21 },
    { tag: 1, crc: 19 },
    { tag: 1, crc: 19 },
    { tag: 19, crc: 19 },
  ]);
});
