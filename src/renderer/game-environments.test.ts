import { expect, test } from 'vite-plus/test';

import { resolveEnvironmentId } from './environment/environment-catalog';
import { environmentsForLook } from './game-environments';

test('the 17 extra stages are listed and resolve in the game look only', () => {
  const classic = new Set(environmentsForLook('classic').map(({ id }) => id));
  const game = environmentsForLook('game').map(({ id }) => id);
  const extra = game.filter((id) => !classic.has(id));
  expect(new Set(game).size).toBe(game.length);
  expect(extra).toHaveLength(17);
  expect(game.map((id) => resolveEnvironmentId(id, 'game'))).toEqual(game);
  expect(new Set(extra.map((id) => resolveEnvironmentId(id)))).toEqual(new Set(['DefaultEnvironment']));
});
