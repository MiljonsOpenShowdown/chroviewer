import type { MirrorQuality } from './quality';

/** game: BeatLeader-style rendering, classic: the original look */
export type RendererLook = 'classic' | 'game';

/** The game look's reflection size, for a quality other than none. */
export const gameMirrorSize = (quality: MirrorQuality) => (quality === 'high' ? 1024 : 512);
