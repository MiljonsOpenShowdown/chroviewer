// Ported from BeatLeader-Replayer (GPL-3.0-or-later), site/src/app/cinema/cinema.ts and crates/bsr-shell-play/src/cinema/sync.rs, changed for WebGL2/three.js
import { cinemaVideoTime, type CinemaMap } from '../../core/cinema';
import type { FogUniforms } from '../bloomfog/pipeline';
import { resolveEnvironmentId } from '../environment/environment-catalog';
import type { EnvironmentData } from '../environment/types';
import type { RendererLook } from '../look';
import { SongRate } from '../song-rate';
import { editCinemaEnvironment } from './cinema-environment';
import { CinemaGlow } from './cinema-glow';
import { CinemaScreen } from './cinema-screen';
import { CinemaVideo } from './cinema-video';

const FADE_IN_SECONDS = 0.4;
const FADE_OUT_SECONDS = 1;
/** A larger step of the video than the clock explains is a seek of the song. */
const JUMP_SECONDS = 0.3;

/** The video of a map in one view. */
export class CinemaPlayer {
  private readonly video: CinemaVideo;
  private readonly screen: CinemaScreen;
  private readonly screenGlow: CinemaGlow | null;
  private readonly song = new SongRate();
  private fade = 0;
  private updatedAt = performance.now();
  private previousTime = Number.NaN;
  private wasPlaying = false;

  constructor(
    private readonly map: CinemaMap,
    fog: FogUniforms,
    private readonly look: RendererLook,
  ) {
    const { screen } = map;
    this.video = CinemaVideo.acquire(map.url);
    this.video.element.loop = map.loop;
    this.screen = new CinemaScreen(screen, this.video.texture, fog, look);
    this.screenGlow =
      screen.bloom > 0 && screen.additional.length === 0 ? new CinemaGlow(this.screen, screen.bloom) : null;
  }

  get root() {
    return this.screen.root;
  }

  /** The video has a picture, so the environment can make room for it. */
  get ready() {
    return this.video.ready;
  }

  get glow() {
    return this.root.visible ? this.screenGlow : null;
  }

  /** The environment that Cinema loads for the map; one that the viewer or the replay chose stays. */
  environmentFor(id: string) {
    const { mapEnvironmentId, environmentId } = this.map;
    const isMapsOwn = id === resolveEnvironmentId(mapEnvironmentId, this.look);
    return isMapsOwn && resolveEnvironmentId(environmentId, this.look) === environmentId ? environmentId : id;
  }

  editEnvironment(data: EnvironmentData) {
    return editCinemaEnvironment(data, this.map);
  }

  /** Call before a frame of the song time is drawn. `environmentId` is null while the environment is not there yet. */
  update(songTime: number, environmentId: string | null) {
    const now = performance.now();
    const seconds = (now - this.updatedAt) / 1000;
    this.updatedAt = now;
    const { video, song } = this;
    const { element } = video;
    song.measure(songTime, now);
    const { time, end } = cinemaVideoTime(this.map, songTime, element.duration);
    const rate = song.measured * this.map.playbackSpeed;
    const expected = this.previousTime + (this.wasPlaying ? seconds * rate : 0);
    // Also for the first frame, where nothing is expected yet
    const jumped = !(Math.abs(video.difference(time, expected)) <= JUMP_SECONDS);
    // A jump of a paused song is not the start of playback
    const playing = song.isMoving(now) && (this.wasPlaying || (!jumped && time !== this.previousTime));
    this.previousTime = time;
    this.wasPlaying = playing;
    video.sync(this, { time, end, playing, jumped, rate });

    if (!video.ready || environmentId === null || time < 0 || time >= end) this.fade = 0;
    else if (!playing) this.fade ||= 1;
    else if (!element.paused) this.fade = Math.min(this.fade + seconds / FADE_IN_SECONDS, 1);
    if (this.fade > 0 && environmentId !== null) {
      this.screen.place(environmentId, element.videoWidth / element.videoHeight || 16 / 9);
    }
    this.screen.setFade(this.fade * Math.min((end - time) / FADE_OUT_SECONDS, 1));
  }

  dispose() {
    this.root.removeFromParent();
    this.screenGlow?.dispose();
    this.screen.dispose();
    this.video.release(this);
  }
}
