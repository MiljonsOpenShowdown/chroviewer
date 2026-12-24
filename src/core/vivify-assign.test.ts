import { expect, test } from 'vite-plus/test';

import { parseVivifyAssign, VivifyAssignments, type VivifyObjectSlot } from './vivify-assign';

function assignments(events: [time: number, data: Record<string, unknown>][], missing: string[] = []) {
  const assigns = events.flatMap(([time, data]) => parseVivifyAssign(data, time));
  const all = new VivifyAssignments(assigns, (asset) => !missing.includes(asset));
  return (slot: VivifyObjectSlot | 'leftTrail', time: number, tracks?: string[]) => {
    const { assets, hide, since } = all.at(slot, time, tracks);
    return { assets: assets.map(({ asset }) => asset), hide, since };
  };
}

test('an assignment replaces the notes of its tracks until the next one', () => {
  const at = assignments([
    [1, { colorNotes: { track: ['a', 'b'], asset: 'N.prefab', anyDirectionAsset: 'dot.prefab' } }],
    [2, { loadMode: 'Additive', colorNotes: { track: 'b', asset: null } }],
    [3, { colorNotes: { track: 'a', asset: null } }],
  ]);
  expect(at('note', 0.5, ['a'])).toEqual({ assets: [], hide: false, since: 0 });
  expect(at('note', 1, ['a'])).toEqual({ assets: ['n.prefab'], hide: true, since: 1 });
  expect(at('dotNote', 1, ['a']).assets).toEqual(['dot.prefab']);
  expect(at('note', 1, ['other']).assets).toEqual([]);
  // the game's own note joins the prefab
  expect(at('note', 2, ['b'])).toEqual({ assets: ['n.prefab'], hide: false, since: 2 });
  expect(at('note', 2, ['a', 'b'])).toEqual({ assets: ['n.prefab'], hide: true, since: 2 });
  expect(at('note', 3, ['a'])).toEqual({ assets: [], hide: false, since: 3 });
});

test('sabers and trails have a hand and no track', () => {
  const at = assignments(
    [
      [1, { loadMode: 'Additive', saber: { type: 'Left', asset: 's.prefab', trailAsset: 't.mat' } }],
      [2, { saber: { type: 'Both', asset: 'missing.prefab' } }],
    ],
    ['missing.prefab'],
  );
  expect(at('leftSaber', 1)).toEqual({ assets: ['s.prefab'], hide: false, since: 1 });
  expect(at('rightSaber', 1).assets).toEqual([]);
  // an asset that the bundle lacks is the game's own saber
  expect(at('leftSaber', 2)).toEqual({ assets: [], hide: false, since: 2 });
  expect(at('leftTrail', 2).assets).toEqual(['t.mat']);
});

test('trail defaults, and events that the mod drops', () => {
  const [assign] = parseVivifyAssign({ saber: { type: 'Right', trailAsset: 'T.mat', trailTopPos: [0, 0, 0.5] } }, 0);
  expect(assign).toMatchObject({
    slot: 'rightTrail',
    asset: 't.mat',
    trail: { top: 0.5, bottom: 0, duration: 0.4, samplingFrequency: 50, granularity: 60 },
  });
  expect(parseVivifyAssign({ saber: { type: 'Middle', asset: 'x' } }, 0)).toEqual([]);
  expect(parseVivifyAssign({ loadMode: 'Other', colorNotes: { track: 'a', asset: 'x' } }, 0)).toEqual([]);
});
