// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/audio_link.rs, changed for WebGL2/three.js
import { ClampToEdgeWrapping, DataTexture, FloatType, NearestFilter, NoColorSpace, RGBAFormat } from 'three';

import type { SongAudio } from '../../core/clock/song-clock';
import type { ColorScheme } from '../../core/colors';

/** AudioLink's 128 x 64 data texture. Analysis runs in a worker and never plays sound. */
export class VivifyAudioLink {
  private readonly data = new Float32Array(128 * 64 * 4);
  readonly texture = new DataTexture(this.data, 128, 64, RGBAFormat, FloatType);
  private readonly theme = new Float32Array(16);
  private worker: Worker | undefined;
  private source: SongAudio | null = null;
  private serial = 0;
  private pending = false;
  private time = Number.NaN;
  private shown = Number.NaN;
  private failed = false;

  constructor(private readonly problem: (message: string) => void) {
    this.texture.name = 'Vivify AudioLink';
    this.texture.colorSpace = NoColorSpace;
    this.texture.minFilter = this.texture.magFilter = NearestFilter;
    this.texture.wrapS = this.texture.wrapT = ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  setScheme(scheme: ColorScheme) {
    const colors = [
      scheme.environmentLeft,
      scheme.environmentRight,
      scheme.environmentLeftBoost,
      scheme.environmentRightBoost,
    ];
    colors.forEach((color, i) => {
      color.forEach((value, c) => {
        this.theme[i * 4 + c] = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      this.theme[i * 4 + 3] = 1;
    });
    this.uploadTheme();
  }

  private uploadTheme() {
    this.data.set(this.theme, 23 * 128 * 4);
    this.texture.needsUpdate = true;
  }

  update(source: SongAudio | null, time: number) {
    this.time = time;
    if (source !== this.source) {
      this.source = source;
      this.serial++;
      this.shown = Number.NaN;
      this.pending = false;
      this.worker?.terminate();
      this.worker = undefined;
      this.data.fill(0);
      this.uploadTheme();
      if (source !== null && !this.failed) {
        try {
          const worker = new Worker(new URL('./vivify-audio-worker.ts', import.meta.url), { type: 'module' });
          this.worker = worker;
          worker.onmessage = ({
            data,
          }: MessageEvent<{ serial: number; time: number; texels: Float32Array; error?: string }>) => {
            if (data.serial !== this.serial) return;
            this.pending = false;
            if (data.error !== undefined) {
              this.fail(data.error);
              return;
            }
            this.shown = data.time;
            // A seek must never show the analysis of the time before it.
            if (Math.abs(data.time - this.time) < 0.1) {
              this.data.set(data.texels);
              this.uploadTheme();
            }
            this.request();
          };
          worker.onerror = (error) => this.fail(error.message);
          const samples = source.samples.slice();
          const right = source.right?.slice();
          worker.postMessage(
            { samples, right, rate: source.rate, serial: this.serial },
            right === undefined ? [samples.buffer] : [samples.buffer, right.buffer],
          );
        } catch (error) {
          this.fail(String(error));
        }
      }
    }
    if (Number.isFinite(this.shown) && Math.abs(time - this.shown) > 0.25) {
      this.data.fill(0);
      this.uploadTheme();
    }
    this.request();
  }

  private request() {
    if (this.worker === undefined || this.pending || this.shown === this.time) return;
    this.pending = true;
    this.worker.postMessage({ time: this.time, serial: this.serial });
  }

  private fail(error: string) {
    this.failed = true;
    this.worker?.terminate();
    this.worker = undefined;
    this.problem(`AudioLink analysis: ${error}`);
  }

  dispose() {
    this.worker?.terminate();
    this.texture.dispose();
  }
}
