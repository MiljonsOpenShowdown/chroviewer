import { expect, test } from 'vite-plus/test';

import { cinemaVideoTime, createCinemaMap } from './cinema';

const parse = (config: object, environment = 'NiceEnvironment') => createCinemaMap(JSON.stringify(config), environment);

test('takes the video from a valid ID, a YouTube link or an https media file only', () => {
  const proxied = 'https://ytproxy.beatleader.pro/dQw4w9WgXcQ?quality=720';
  expect(parse({ videoID: ' dQw4w9WgXcQ ' })?.url).toBe(proxied);
  expect(parse({ videoUrl: 'https://www.youtube.com/watch?t=1&v=dQw4w9WgXcQ&x=y' })?.url).toBe(proxied);
  expect(parse({ videoID: '../../secret', videoUrl: 'https://youtu.be/dQw4w9WgXcQ?si=1' })?.url).toBe(proxied);
  expect(parse({ videoUrl: 'https://example.com/a.mp4?b' })?.url).toBe('https://example.com/a.mp4?b');
  expect(parse({ videoUrl: 'http://example.com/a.mp4' })).toBeUndefined();
  expect(parse({ videoID: '../../secret' })).toBeUndefined();
});

test('a broken file or field does not stop the map', () => {
  expect(createCinemaMap('{ broken', 'NiceEnvironment')).toBeUndefined();
  expect(createCinemaMap('null', 'NiceEnvironment')).toBeUndefined();
  const map = parse({
    videoID: 'dQw4w9WgXcQ',
    offset: 'soon',
    screenPosition: { x: 1, y: null },
    colorCorrection: { gamma: 9, hue: 'red' },
    vignette: 7,
    environment: [5, { name: 'Copy', cloneFrom: 'Laser' }, { name: 'Laser', active: false, scale: { x: 1 } }],
  });
  expect(map).toMatchObject({
    offset: 0,
    playbackSpeed: 1,
    edits: [{ name: 'Laser', active: false, scale: undefined }],
    screen: { position: [1, 0, 0], colorCorrection: { gamma: 5, hue: 0 }, vignette: { radius: 1, softness: 0.005 } },
  });
});

test('loads Big Mirror for an environment without a Cinema layout, unless the config changes it', () => {
  const video = { videoID: 'dQw4w9WgXcQ' };
  expect(parse(video)?.environmentId).toBe('BigMirrorEnvironment');
  expect(parse(video, 'BTSEnvironment')?.environmentId).toBe('BTSEnvironment');
  expect(parse({ ...video, screenHeight: 10 })?.environmentId).toBe('NiceEnvironment');
  expect(parse({ ...video, environmentName: 'KDAEnvironment' })?.environmentId).toBe('KDAEnvironment');
});

test('maps the song time to the video', () => {
  const timing = { offset: -2000, playbackSpeed: 1.5, loop: false, duration: 90 };
  expect(cinemaVideoTime(timing, 1, Number.NaN)).toEqual({ time: -0.5, end: 90 });
  expect(cinemaVideoTime(timing, 10, 60)).toEqual({ time: 13, end: 60 });
  expect(cinemaVideoTime({ ...timing, endVideoAt: 20 }, 10, 60).end).toBe(20);
  expect(cinemaVideoTime({ ...timing, loop: true }, 50, 60)).toEqual({ time: 13, end: Infinity });
  expect(cinemaVideoTime({ ...timing, loop: true }, 0, 60).time).toBe(58);
});
