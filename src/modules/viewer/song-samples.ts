import { decodeSongAudio, type SongAudio } from '../../core/clock/song-clock';

interface SharedSong {
  users: number;
  audio: SongAudio | null;
}

const songs = new Map<string, SharedSong>();

// Tiles of one map read the song on their own, so the bytes tell that it is the same one
function songKey(audioData: ArrayBuffer) {
  const bytes = new Uint8Array(audioData);
  const step = Math.max(Math.floor(bytes.length / 65_536), 1);
  let hash = 0x811c9dc5;
  for (let index = 0; index < bytes.length; index += step) hash = Math.imul(hash ^ (bytes[index] ?? 0), 0x01000193);
  return `${String(bytes.length)}:${String(hash >>> 0)}`;
}

async function decode(song: SharedSong, audioData: ArrayBuffer) {
  const result = await decodeSongAudio(audioData);
  if (result.isOk() && song.users > 0) song.audio = result.value;
}

/** The samples of a song that nobody hears, for what moves with it. Every user of the song shares one decode. */
export function acquireSongSamples(audioData: ArrayBuffer) {
  const key = songKey(audioData);
  const shared = songs.get(key) ?? { users: 0, audio: null };
  shared.users++;
  if (!songs.has(key)) {
    songs.set(key, shared);
    void decode(shared, audioData);
  }
  return {
    audio: () => shared.audio,
    release: () => {
      shared.users--;
      if (shared.users > 0) return;
      shared.audio = null;
      if (songs.get(key) === shared) songs.delete(key);
    },
  };
}
