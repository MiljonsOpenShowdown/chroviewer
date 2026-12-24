import { describe, expect, it } from 'vite-plus/test';

import { formatScore, songClock } from './primitives';

describe('replay HUD texts', () => {
  it('shows the song time like the game', () => {
    expect(songClock(67.9, 182)).toEqual(['1', '07']);
    expect(songClock(200, 182)).toEqual(['3', '02']);
    expect(songClock(67, 600)).toEqual(['01', '07']);
  });

  it('groups the score with spaces', () => {
    expect([formatScore(999), formatScore(1234567)]).toEqual(['999', '1 234 567']);
  });
});
