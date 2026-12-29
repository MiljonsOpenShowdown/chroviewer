// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/audio/audio_link/evaluate.rs, changed for WebGL2/three.js
use super::{
    AudioLink, Eval, Pcm, State, AUTOGAIN_DERATE, CHECKPOINT, CONTRAST_OFFSET, CONTRAST_SLOPE,
    DFT_KEEP, DFT_WARMUP, FADE_EXP_FALLOFF, FADE_LENGTH, HEIGHT, LOG_ATTENUATION, SAMPLES,
    TARGET_RATE, THRESHOLD, WAVE_IN_CLAMP, WIDTH,
};
use std::collections::VecDeque;

impl AudioLink {
    pub(super) fn step(&self, pcm: Pcm, s: &mut State, k: Option<usize>, dt: f32) {
        let gain = 1.0 / (s.autogain[0] + AUTOGAIN_DERATE);
        s.gain = gain;
        let raw = k
            .map(|k| self.raw[k].expect("a prepared frame"))
            .unwrap_or_default();
        let clamps = raw.absmax * gain > WAVE_IN_CLAMP;
        let (band_now, peak, sq) = if clamps {
            let (band, peak, sq, _) =
                self.exact(pcm, k.expect("silence never clamps"), gain, false);
            (band, peak, sq)
        } else {
            (
                raw.band.map(|v| v * gain),
                raw.peak.map(|v| v * gain),
                raw.sq.map(|v| v * gain * gain),
            )
        };
        for b in 0..4 {
            s.band_filt[b] = band_now[b] + (s.band_filt[b] - band_now[b]) * DFT_KEEP;
        }
        let tan = (1.57f32 * CONTRAST_SLOPE).tan();
        let mut head = [0.0f32; 4];
        for (b, h) in head.iter_mut().enumerate() {
            let m = s.band_filt[b];
            let m = (m * (1.1f32.ln() / (1.1 + LOG_ATTENUATION.powi(4) * (1.0 - m)).ln()))
                .clamp(0.0, 1.0)
                / (THRESHOLD[b] * THRESHOLD[b]);
            let m = (m * tan + m + CONTRAST_OFFSET * tan - tan).clamp(0.0, 1.0);
            let mut last = s.bands[b][0];
            last -= -(FADE_LENGTH - 1.0).powi(3);
            let last = (last * (1.0 + (last - 1.0).powi(4) * FADE_EXP_FALLOFF - FADE_EXP_FALLOFF))
                .clamp(0.0, 1.0);
            *h = last.max(m);
        }
        let acc = s.timing + dt * TARGET_RATE;
        let roll = acc.floor() as i64;
        for b in 0..4 {
            let prev = s.bands[b];
            let row = &mut s.bands[b];
            if roll > 0 {
                let r = roll as usize;
                for x in 1..WIDTH {
                    row[x] = if x > r {
                        prev[x - r]
                    } else {
                        prev[0] + (prev[1] - prev[0]) * ((x - 1) as f32 / r as f32)
                    };
                }
            }
            row[0] = head[b];
        }
        s.timing = acc - roll as f32;
        let rms = [(sq[0] / 1024.0).sqrt(), (sq[1] / 1024.0).sqrt()];
        let rp = [rms[0], peak[0], rms[1], peak[1]];
        for i in 0..4 {
            s.marker_time[i] += dt;
            if s.marker[i] < rp[i] || s.marker_time[i] > 1.0 {
                s.marker_time[i] = 0.0;
                s.marker[i] = rp[i];
            }
        }
        let derate_peak = peak[0] * (s.autogain[0] + AUTOGAIN_DERATE);
        s.autogain[0] = if derate_peak > s.autogain[0] {
            derate_peak + (s.autogain[0] - derate_peak) * 0.5
        } else {
            derate_peak + (s.autogain[0] - derate_peak) * 0.995
        };
        s.autogain[1] = peak[0] + (s.autogain[1] - peak[0]) * 0.95;
        s.rms_peak = rp;
        s.frames += 1.0;
        let prev_f = s.filtered;
        let f055 = 0.55f32.powf(dt);
        for b in 0..4 {
            let base = s.bands[b][0];
            for x in 0..16 {
                s.filtered[b][x] = base + (prev_f[b][x] - base) * f055.powi(x as i32 + 1);
            }
            for x in 0..8 {
                let comparing = if x & 1 == 1 { prev_f[b][4] } else { base };
                let diff = comparing - prev_f[b][0];
                let v = match x / 2 {
                    0 => diff.max(0.0),
                    1 => diff,
                    2 => (-diff).max(0.0),
                    _ => {
                        if x & 1 == 1 {
                            (-(base - 0.05)).max(0.0) * 2.0
                        } else {
                            (base - 0.05).max(0.0) * 0.5
                        }
                    }
                };
                let sum = s.chrono[b][x] as f32 + v * dt * 1_048_576.0;
                s.chrono[b][x] = sum as u32;
            }
        }
        let prev_v = s.fvu;
        let f046 = 0.046f32.powf(dt);
        for x in 0..4 {
            let f = rp[0] + (prev_v[0][x] - rp[0]) * f046.powi(x as i32 + 1);
            let marker = prev_v[2][x];
            let timer = prev_v[3][x];
            let peak_now = f > marker || timer > 0.5;
            let speed = 0.1 + (0.05 - 0.1) * (prev_v[1][x] - marker).abs();
            let res = prev_v[1][x] + (marker - prev_v[1][x]) * speed;
            s.fvu[0][x] = f;
            s.fvu[1][x] = f.max(res);
            s.fvu[2][x] = if peak_now { f } else { marker };
            s.fvu[3][x] = if peak_now { 0.0 } else { timer + dt };
        }
        for b in 0..4 {
            let prev = s.beat[b];
            let nowv = s.bands[b][0];
            let (mut z, mut dist) = (prev[2], 0.0);
            if prev[0] > prev[1] && prev[0] > nowv {
                dist = prev[2];
                z = 0.0;
            }
            s.beat[b] = [nowv, prev[0], z + 1.0, dist];
        }
    }

    #[allow(clippy::type_complexity)]
    pub(super) fn exact(
        &self,
        pcm: Pcm,
        k: usize,
        gain: f32,
        notes: bool,
    ) -> ([f32; 4], [f32; 2], [f32; 2], Vec<[f32; 2]>) {
        let mut x = [0.0f32; SAMPLES / 2];
        let mut w = [0.0f32; SAMPLES / 2];
        self.waveform(pcm, self.times[k], &mut x, &mut w, None);
        for v in x.iter_mut().chain(w.iter_mut()) {
            *v = (*v * gain).clamp(-WAVE_IN_CLAMP, WAVE_IN_CLAMP);
        }
        self.analyze(&x, &w, notes)
    }

    pub(super) fn state_at(
        &mut self,
        pcm: Pcm,
        t: f32,
        paused: Option<u32>,
    ) -> (State, usize, VecDeque<(usize, f32)>) {
        let (from, need) = self.window_frames(t);
        let last = match paused {
            Some(_) => need.saturating_sub(1),
            None => need,
        };
        let exact = self.prefix >= last;
        let near = |f: usize| {
            if exact {
                f + CHECKPOINT + DFT_WARMUP + 1 >= last
            } else {
                f >= from
            }
        };
        let mut e = match self.eval.take() {
            Some(e) if e.exact == exact && e.f <= last && near(e.f) => e,
            _ if exact => {
                let k = (last.saturating_sub(DFT_WARMUP + 1) / CHECKPOINT)
                    .min(self.checkpoints.len() - 1);
                Eval {
                    exact,
                    origin: 0,
                    f: k * CHECKPOINT,
                    state: self.checkpoints[k].clone(),
                    gains: VecDeque::new(),
                }
            }
            _ => Eval {
                exact,
                origin: from,
                f: from,
                state: State::init(),
                gains: VecDeque::new(),
            },
        };
        while e.f < last {
            let f = e.f;
            let dt = if f == 0 || (!exact && f == e.origin) {
                0.0
            } else {
                self.times[f] - self.times[f - 1]
            };
            self.step(pcm, &mut e.state, Some(f), dt);
            if e.gains.len() > DFT_WARMUP + 1 {
                e.gains.pop_front();
            }
            e.gains.push_back((f, e.state.gain));
            e.f += 1;
        }
        let mut s = e.state.clone();
        let gains = e.gains.clone();
        self.eval = Some(e);
        if let Some(n) = paused {
            let dt = if last > 0 && last < self.times.len() {
                self.times[last] - self.times[last - 1]
            } else {
                0.0
            };
            self.step(pcm, &mut s, None, dt);
            for _ in 0..n {
                self.step(pcm, &mut s, None, 0.0);
            }
        }
        (s, last, gains)
    }

    /// The texture at `t` as AudioLink's rows (row 0 first, RGBA); not ported: ColorChord
    #[allow(clippy::too_many_arguments)]
    pub fn texture(
        &mut self,
        pcm: Pcm,
        t: f32,
        paused: Option<u32>,
        song_length: f32,
        theme: &[[f32; 4]; 4],
        out: &mut Vec<f32>,
    ) {
        let (s, k, gains) = self.state_at(pcm, t, paused);
        out.clear();
        out.resize(WIDTH * HEIGHT * 4, 0.0);
        let mut put = |x: usize, y: usize, v: [f32; 4]| {
            out[(y * WIDTH + x) * 4..(y * WIDTH + x) * 4 + 4].copy_from_slice(&v)
        };
        for b in 0..4 {
            for x in 0..WIDTH {
                let v = s.bands[b][x];
                put(x, b, [v, v, v, 1.0]);
            }
        }
        let frame = (paused.is_none() && k > 0).then(|| k - 1);
        let mut x = [0.0f32; SAMPLES / 2];
        let mut w = [0.0f32; SAMPLES / 2];
        let mut y = [0.0f32; SAMPLES];
        let gain = s.gain;
        if let Some(f) = frame {
            self.waveform(pcm, self.times[f], &mut x, &mut w, Some(&mut y));
        }
        for i in 0..2048 {
            let xv = if i < SAMPLES / 2 {
                (x[i] * gain).clamp(-2.0, 2.0)
            } else {
                0.0
            };
            let wv = if i < SAMPLES / 2 {
                (w[i] * gain).clamp(-2.0, 2.0)
            } else {
                0.0
            };
            let yv = (y[i] * gain).clamp(-2.0, 2.0);
            let zv = if i < 1023 {
                ((y[4 * i] + y[4 * i + 1] + y[4 * i + 2] + y[4 * i + 3]) / 4.0 * gain)
                    .clamp(-2.0, 2.0)
            } else {
                0.0
            };
            put(i % WIDTH, 6 + i / WIDTH, [xv, yv, zv, wv]);
        }
        let end = frame.unwrap_or(k);
        let gain_of = |f: usize| {
            gains
                .iter()
                .find(|(g, _)| *g == f)
                .map_or(gain, |(_, g)| *g)
        };
        let mut iir = vec![0.0f32; 2 * WIDTH];
        let gained = |al: &mut AudioLink, f: usize, g: f32| -> Vec<[f32; 2]> {
            let clamps = al.raw[f].is_some_and(|r| r.absmax * g > WAVE_IN_CLAMP);
            if clamps {
                return al
                    .exact(pcm, f, g, true)
                    .3
                    .iter()
                    .zip(&al.notes)
                    .map(|(v, n)| [v[0] * n.scale, v[1]])
                    .collect();
            }
            let i = al.full_dft(pcm, f);
            al.recent[i]
                .1
                .iter()
                .zip(&al.notes)
                .map(|(v, n)| [v[0] * g * n.scale, v[1]])
                .collect()
        };
        for f in end.saturating_sub(DFT_WARMUP)..end {
            let g = gain_of(f);
            for (note, v) in gained(self, f, g).iter().enumerate() {
                iir[note] = v[0] + (iir[note] - v[0]) * DFT_KEEP;
            }
        }
        let now: Vec<[f32; 2]> = match frame {
            Some(f) => gained(self, f, gain),
            None => vec![[0.0, f32::NAN]; 2 * WIDTH],
        };
        let steps = paused.map_or(1, |p| p as i32 + 1);
        for (note, n) in self.notes.iter().enumerate() {
            let (mag, phase) = (now[note][0], now[note][1]);
            let f = mag + (iir[note] - mag) * DFT_KEEP.powi(steps);
            put(note % WIDTH, 4 + note / WIDTH, [mag, f * n.eq, f, phase]);
        }
        let fps = 60.0;
        put(0, 22, [3.02, 3.0, fps, 1.02]);
        put(1, 22, [s.frames, 0.0, fps, t]);
        put(
            5,
            22,
            [
                1.0,
                (t / song_length.max(1e-3)).clamp(0.0, 1.0),
                if paused.is_some() { 3.0 } else { 1.0 },
                0.0,
            ],
        );
        put(7, 22, [0.0, 0.0, s.marker_time[1], 1.0]);
        put(8, 22, s.rms_peak);
        put(9, 22, s.marker);
        put(10, 22, s.marker_time);
        put(11, 22, [s.autogain[0], s.autogain[1], 0.0, 1.0]);
        for (i, c) in theme.iter().enumerate() {
            put(i, 23, *c);
        }
        put(4, 23, [s.timing, 0.0, 0.0, 1.0]);
        for b in 0..4 {
            for x in 0..16 {
                let v = s.filtered[b][x];
                put(x, 28 + b, [v, v, v, v]);
            }
            for x in 0..8 {
                let v = s.chrono[b][x];
                put(
                    16 + x,
                    28 + b,
                    [
                        (v & 0x3ff) as f32,
                        ((v >> 10) & 0x3ff) as f32,
                        ((v >> 20) & 0x3ff) as f32,
                        ((v >> 30) & 0x3ff) as f32,
                    ],
                );
            }
            for x in 0..4 {
                let v = s.fvu[b][x];
                put(24 + x, 28 + b, [v, v, v, v]);
            }
            put(28, 28 + b, [1.0; 4]);
            put(29, 28 + b, s.beat[b]);
            for x in 30..40 {
                put(x, 28 + b, [1.0; 4]);
            }
        }
    }
}
