import { describe, expect, test } from 'vite-plus/test';

import { resolveLudusWebSocketUrl } from './ludus-protocol';

describe('resolveLudusWebSocketUrl', () => {
  test('direct mode converts https to wss and defaults the path', () => {
    expect(resolveLudusWebSocketUrl('https://ludus-1.scoresaber.com', undefined)).toBe(
      'wss://ludus-1.scoresaber.com/v1/connect',
    );
  });

  test('direct mode leaves ludus node urls unrewritten', () => {
    expect(resolveLudusWebSocketUrl('wss://ludus-2.scoresaber.com/v1/connect', undefined)).toBe(
      'wss://ludus-2.scoresaber.com/v1/connect',
    );
  });

  test('same-origin literal uses the page origin', () => {
    expect(resolveLudusWebSocketUrl('same-origin', 'https://viewer.example.com')).toBe(
      'wss://viewer.example.com/v1/connect',
    );
  });

  test('relay rewrites a ludus node url', () => {
    expect(resolveLudusWebSocketUrl('wss://ludus-2.scoresaber.com/v1/connect', 'https://viewer.example.com')).toBe(
      'wss://viewer.example.com/ludus/2/v1/connect',
    );
  });

  test('relay rewrites a bare ludus node url', () => {
    expect(resolveLudusWebSocketUrl('https://ludus-3.scoresaber.com', 'https://viewer.example.com')).toBe(
      'wss://viewer.example.com/ludus/3/v1/connect',
    );
  });

  test('relay keeps the query string', () => {
    expect(
      resolveLudusWebSocketUrl('wss://ludus-2.scoresaber.com/v1/connect?token=abc', 'https://viewer.example.com'),
    ).toBe('wss://viewer.example.com/ludus/2/v1/connect?token=abc');
  });

  test('relay leaves non-ludus hosts unchanged apart from the protocol', () => {
    expect(resolveLudusWebSocketUrl('https://other.example.org/v1/connect', 'https://viewer.example.com')).toBe(
      'wss://other.example.org/v1/connect',
    );
  });

  test('http page origin relays over ws', () => {
    expect(resolveLudusWebSocketUrl('wss://ludus-2.scoresaber.com/v1/connect', 'http://localhost:3000')).toBe(
      'ws://localhost:3000/ludus/2/v1/connect',
    );
  });
});
