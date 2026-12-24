import { afterEach, expect, test, vi } from 'vite-plus/test';

import { vivifyReporter } from './vivify-report';

afterEach(() => vi.unstubAllGlobals());

test('sends a map once, without addresses, and nothing without a map ID', () => {
  const fetch = vi.fn<(url: string, init: { body: string }) => Promise<Response>>(() => Promise.reject(new Error()));
  vi.stubGlobal('fetch', fetch);
  expect(vivifyReporter(undefined)).toBeUndefined();
  vivifyReporter('1a2b')?.(['Vivify is off: could not load https://viewer.example/assets/worker.js']);
  vivifyReporter('1a2b')?.(['again']);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body ?? '')).toEqual({
    map: '1a2b',
    messages: ['Vivify is off: could not load (address)'],
  });
});
