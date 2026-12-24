// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-shell-play/src/cinema/sync.rs, changed for WebGL2/three.js
import { VideoTexture } from 'three';

const SEEK_ERROR = 0.25;
const SEEK_GAP_MS = 1500;
const QUICK_SEEK_GAP_MS = 200;
const NUDGE_ON = 0.008;
const NUDGE_OFF = 0.004;
const NUDGE_MAX = 0.05;
/** Until a lag is learned; BeatLeader measured 0.45 to 1.13 s to a decoded frame through the proxy. */
const FIRST_SEEK_LAG = 0.6;
const MAX_SEEK_LAG = 3;
const SEEK_LAG_SAMPLES = 5;
const SEEK_CHECK_MS = 1500;
const REST_TOLERANCE = 0.05;
const PAUSED_TOLERANCE = 0.04;
const RETRY_MS = 1500;
/** A view that is not drawn for this long no longer steers the video, and without any view the video pauses. */
const IDLE_MS = 500;

interface CinemaVideoState {
  /** Seconds, from cinemaVideoTime. */
  time: number;
  end: number;
  playing: boolean;
  jumped: boolean;
  /** Seconds of the video in a second. */
  rate: number;
}

const videos = new Map<string, CinemaVideo>();

/** One element and one texture for all views that show the same video; the first view steers it. */
export class CinemaVideo {
  readonly element = document.createElement('video');
  readonly texture: VideoTexture;
  private failed = false;
  private users = 0;
  private leader: object | null = null;
  private ledAt = -Infinity;
  private retry: number | undefined;
  private readonly idleCheck: number;
  private seekedAt = -Infinity;
  /** The lag that the last seek was made with, until it is checked. */
  private seekLag: number | null = null;
  private readonly seekLags: number[] = [];
  private nudge = 0;

  static acquire(url: string) {
    const video = videos.get(url) ?? new CinemaVideo(url);
    videos.set(url, video);
    video.users++;
    return video;
  }

  private constructor(private readonly url: string) {
    const { element } = this;
    // Sends no credentials
    element.crossOrigin = 'anonymous';
    element.muted = true;
    element.playsInline = true;
    element.disablePictureInPicture = true;
    element.preload = 'auto';
    // The screen's shader decodes the sRGB values
    this.texture = new VideoTexture(element);
    element.addEventListener('loadeddata', () => (this.texture.needsUpdate = true));
    element.addEventListener('error', () => {
      if (this.retry === undefined) {
        this.retry = window.setTimeout(() => {
          element.load();
        }, RETRY_MS);
        return;
      }
      this.failed = true;
      console.warn('The Cinema video cannot be played:', element.error?.message);
    });
    element.src = url;
    this.idleCheck = window.setInterval(() => {
      if (performance.now() - this.ledAt > IDLE_MS) element.pause();
    }, IDLE_MS);
  }

  release(view: object) {
    if (this.leader === view) this.ledAt = -Infinity;
    if (--this.users > 0) return;
    videos.delete(this.url);
    window.clearTimeout(this.retry);
    window.clearInterval(this.idleCheck);
    this.element.pause();
    this.element.removeAttribute('src');
    this.element.load();
    this.texture.dispose();
  }

  /** The texture has a picture. The last one stays during a seek. */
  get ready() {
    return !this.failed && this.texture.version > 0;
  }

  sync(view: object, { time, end, playing, jumped, rate }: CinemaVideoState) {
    const now = performance.now();
    if (view !== this.leader && now - this.ledAt < IDLE_MS) return;
    this.leader = view;
    this.ledAt = now;
    const { element } = this;
    if (element.readyState < element.HAVE_METADATA) return;
    const sinceSeek = now - this.seekedAt;
    if (time < 0 || time >= end || !playing) {
      element.pause();
      const rest = Math.min(Math.max(time, 0), end);
      const tolerance = playing ? REST_TOLERANCE : PAUSED_TOLERANCE;
      if (!element.seeking && sinceSeek > QUICK_SEEK_GAP_MS && Math.abs(element.currentTime - rest) > tolerance) {
        this.seek(rest, now);
      }
      return;
    }
    // Rejected when a pause or a seek comes first
    if (element.paused && !element.ended) element.play().catch(() => undefined);
    if (element.seeking) return;
    const error = this.difference(element.currentTime, time);
    if (this.seekLag !== null && sinceSeek >= SEEK_CHECK_MS && !jumped) {
      if (!element.paused && element.readyState >= element.HAVE_FUTURE_DATA) {
        this.seekLags.push(Math.min(Math.max(this.seekLag - error / Math.max(rate, 0.05), 0), MAX_SEEK_LAG));
        if (this.seekLags.length > SEEK_LAG_SAMPLES) this.seekLags.shift();
      }
      this.seekLag = null;
    }
    const hurry = jumped || element.ended;
    if ((Math.abs(error) > SEEK_ERROR || hurry) && sinceSeek > (hurry ? QUICK_SEEK_GAP_MS : SEEK_GAP_MS)) {
      const lag = this.seekLags.toSorted((a, b) => a - b)[this.seekLags.length >> 1] ?? FIRST_SEEK_LAG;
      this.seek(time + lag * rate, now);
      this.seekLag = lag;
      this.setRate(rate);
      return;
    }
    if (Math.abs(error) > NUDGE_ON) this.nudge = -Math.sign(error);
    else if (Math.abs(error) < NUDGE_OFF) this.nudge = 0;
    this.setRate(rate * (1 + this.nudge * Math.min(Math.abs(error), NUDGE_MAX)));
  }

  /** From one video time to another, the short way around for a loop. */
  difference(time: number, from: number) {
    const { loop, duration } = this.element;
    const difference = time - from;
    return loop && Number.isFinite(duration) ? difference - duration * Math.round(difference / duration) : difference;
  }

  private seek(time: number, now: number) {
    this.element.currentTime = time;
    this.seekedAt = now;
    this.seekLag = null;
  }

  private setRate(rate: number) {
    const playable = Math.min(Math.max(rate, 0.0625), 16);
    if (Math.abs(this.element.playbackRate - playable) > 0.001) this.element.playbackRate = playable;
  }
}
