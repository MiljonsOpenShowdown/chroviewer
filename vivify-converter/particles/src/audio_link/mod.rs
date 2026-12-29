// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/audio/audio_link/mod.rs, changed for WebGL2/three.js
//! AudioLink (llealloo/vrc-udon-audio-link 3.1.2 via Aeroluna/BSAudioLink 1.1.1, both MIT).

use std::collections::VecDeque;

pub(crate) const WIDTH: usize = 128;
pub(crate) const HEIGHT: usize = 64;

// AudioLink.cginc
const SAMPHIST: usize = 3069;
const EXPBINS: f32 = 24.0;
const EXPOCT: f32 = 10.0;
const ETOTALBINS: usize = 240;
const SPS: f32 = 48000.0;
const FREQFLOOR: f32 = 0.123;
const FREQCEILING: f32 = 1.0;
const BOTTOM_FREQUENCY: f32 = 13.75;
const BASE_AMPLITUDE: f32 = 2.5;
const DELAY_COEFFICIENT_MIN: f32 = 0.3;
const DELAY_COEFFICIENT_MAX: f32 = 0.9;
const DFT_Q: f32 = 4.0;
const TREBLE_CORRECTION: f32 = 5.0;
const TARGET_RATE: f32 = 90.0;
#[rustfmt::skip]
const LUT: [f32; 240] = [
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.001, 0.002, 0.003, 0.004, 0.005, 0.006,
    0.008, 0.01, 0.012, 0.014, 0.017, 0.02, 0.022, 0.025, 0.029, 0.032, 0.036,
    0.04, 0.044, 0.048, 0.053, 0.057, 0.062, 0.067, 0.072, 0.078, 0.083, 0.089,
    0.095, 0.101, 0.107, 0.114, 0.121, 0.128, 0.135, 0.142, 0.149, 0.157, 0.164,
    0.172, 0.18, 0.188, 0.196, 0.205, 0.213, 0.222, 0.23, 0.239, 0.248, 0.257,
    0.266, 0.276, 0.285, 0.294, 0.304, 0.313, 0.323, 0.333, 0.342, 0.352, 0.362,
    0.372, 0.381, 0.391, 0.401, 0.411, 0.421, 0.431, 0.441, 0.451, 0.46, 0.47,
    0.48, 0.49, 0.499, 0.509, 0.519, 0.528, 0.538, 0.547, 0.556, 0.565, 0.575,
    0.584, 0.593, 0.601, 0.61, 0.619, 0.627, 0.636, 0.644, 0.652, 0.66, 0.668,
    0.676, 0.684, 0.691, 0.699, 0.706, 0.713, 0.72, 0.727, 0.734, 0.741, 0.747,
    0.754, 0.76, 0.766, 0.772, 0.778, 0.784, 0.79, 0.795, 0.801, 0.806, 0.811,
    0.816, 0.821, 0.826, 0.831, 0.835, 0.84, 0.844, 0.848, 0.853, 0.857, 0.861,
    0.864, 0.868, 0.872, 0.875, 0.879, 0.882, 0.885, 0.888, 0.891, 0.894, 0.897,
    0.899, 0.902, 0.904, 0.906, 0.909, 0.911, 0.913, 0.914, 0.916, 0.918, 0.919,
    0.921, 0.922, 0.924, 0.925, 0.926, 0.927, 0.928, 0.928, 0.929, 0.929, 0.93,
    0.93, 0.93, 0.931, 0.931, 0.93, 0.93, 0.93, 0.93, 0.929, 0.929, 0.928, 0.927,
    0.926, 0.925, 0.924, 0.923, 0.922, 0.92, 0.919, 0.917, 0.915, 0.913, 0.911,
    0.909, 0.907, 0.905, 0.903, 0.9,
];
// AudioLink.shader
const LOG_ATTENUATION: f32 = 0.68;
const CONTRAST_SLOPE: f32 = 0.63;
const CONTRAST_OFFSET: f32 = 0.62;
const WAVE_IN_CLAMP: f32 = 2.0;
// AudioLink.cs field defaults
const GAIN: f32 = 1.0;
const BASS: f32 = 1.0;
const TREBLE: f32 = 1.0;
const CROSSOVER: [f32; 4] = [0.0, 0.25, 0.5, 0.75];
const THRESHOLD: [f32; 4] = [0.45; 4];
const FADE_LENGTH: f32 = 0.25;
const FADE_EXP_FALLOFF: f32 = 0.75;
const AUTOGAIN_DERATE: f32 = 0.1;
const DFT_KEEP: f32 =
    DELAY_COEFFICIENT_MIN + (DELAY_COEFFICIENT_MAX - DELAY_COEFFICIENT_MIN) * FADE_LENGTH;
/// GetOutputData's sample count per channel (4 x 1023).
const SAMPLES: usize = 4092;
const DFT_FRAMES: usize = SAMPHIST / 2;
/// The AudioSource's play position advances in whole mixer blocks (as in spectrogram.rs).
const DSP_BUFFER_SIZE: f64 = 512.0;
/// FMOD's mixer rate: GetOutputData returns the source's output at it.
const MIXER_RATE: f64 = 44_100.0;
pub(crate) const CHECKPOINT: usize = 64;
const DFT_WARMUP: usize = 12;
pub(crate) const RECENT: usize = DFT_WARMUP + 4;
pub(crate) const CATCH_UP_FREE: usize = 48;
const WINDOW_SECONDS: f32 = 8.0;

#[derive(Clone, Copy, Debug)]
struct Note {
    first: usize,
    off: usize,
    scale: f32,
    eq: f32,
}

#[derive(Clone, Copy, Debug, Default)]
struct FrameRaw {
    band: [f32; 4],
    peak: [f32; 2],
    sq: [f32; 2],
    absmax: f32,
}

#[derive(Clone, Debug)]
struct State {
    bands: [[f32; WIDTH]; 4],
    band_filt: [f32; 4],
    timing: f32,
    autogain: [f32; 2],
    marker: [f32; 4],
    marker_time: [f32; 4],
    rms_peak: [f32; 4],
    filtered: [[f32; 16]; 4],
    chrono: [[u32; 8]; 4],
    fvu: [[f32; 4]; 4],
    beat: [[f32; 4]; 4],
    frames: f32,
    gain: f32,
}

impl State {
    fn init() -> State {
        // CustomRenderTexture initialization: (0, 0, 0, 1) everywhere
        State {
            bands: [[0.0; WIDTH]; 4],
            band_filt: [0.0; 4],
            timing: 0.0,
            autogain: [0.0, 0.0],
            marker: [0.0; 4],
            marker_time: [0.0; 4],
            rms_peak: [0.0; 4],
            filtered: [[0.0; 16]; 4],
            chrono: [[1 << 30; 8]; 4],
            fvu: [[0.0; 4]; 4],
            beat: [[0.0, 0.0, 0.0, 1.0]; 4],
            frames: 0.0,
            gain: 1.0 / AUTOGAIN_DERATE,
        }
    }
}

/// The song's samples: both channels at `rate` Hz
#[derive(Clone, Copy, Debug)]
pub struct Pcm<'a> {
    pub left: &'a [f32],
    pub right: &'a [f32],
    pub rate: f32,
}

#[derive(Clone, Debug)]
struct Eval {
    exact: bool,
    origin: usize,
    f: usize,
    state: State,
    gains: VecDeque<(usize, f32)>,
}

pub struct AudioLink {
    notes: Vec<Note>,
    wsin: Vec<f32>,
    wcos: Vec<f32>,
    band_of: Vec<Option<u8>>,
    band_count: [f32; 4],
    times: Vec<f32>,
    raw: Vec<Option<FrameRaw>>,
    prefix: usize,
    cursor: State,
    checkpoints: Vec<State>,
    /// GetOutputData's order: true when the newest sample is the array's last.
    pub newest_last: bool,
    recent: VecDeque<(i64, Vec<[f32; 2]>)>,
    eval: Option<Eval>,
    pub dfts: u64,
}

impl Default for AudioLink {
    fn default() -> AudioLink {
        AudioLink::new()
    }
}

impl AudioLink {
    pub fn new() -> AudioLink {
        let mut notes = Vec::with_capacity(2 * WIDTH);
        let total = ETOTALBINS as f32;
        let mut band_of = vec![None; 2 * WIDTH];
        let mut band_count = [0.0f32; 4];
        let remap =
            |x: f32| (x * (FREQCEILING * total - FREQFLOOR * total) + FREQFLOOR * total) as u32;
        for b in 0..4 {
            let start = remap(CROSSOVER[b]);
            let end = if b != 3 {
                remap(CROSSOVER[b + 1])
            } else {
                (FREQCEILING * total) as u32
            };
            for i in start..end {
                band_of[i as usize] = Some(b as u8);
            }
            band_count[b] = (end - start) as f32;
        }
        let (mut wsin, mut wcos) = (Vec::new(), Vec::new());
        for note in 0..2 * WIDTH {
            let pd = (2.0f32).powf(note as f32 / EXPBINS);
            let pd = ((pd * BOTTOM_FREQUENCY) / SPS) * std::f32::consts::TAU * 2.0;
            let h = DFT_Q / (pd / std::f32::consts::TAU);
            let mut total_window = 0.0f32;
            let mut first = DFT_FRAMES;
            for idx in 0..DFT_FRAMES {
                let w = (h - (idx as f32 - (DFT_FRAMES as f32 - h)).abs()).max(0.0);
                if w > 0.0 && first == DFT_FRAMES {
                    first = idx;
                }
                total_window += w;
            }
            let off = wsin.len();
            let base = DFT_FRAMES as f64 - h as f64;
            for idx in first..DFT_FRAMES {
                let win = (h as f64 - (idx as f64 - base).abs()).max(0.0);
                let (s, c) =
                    (-(pd as f64) * SAMPHIST as f64 / 2.0 + idx as f64 * pd as f64).sin_cos();
                wsin.push((s * win) as f32);
                wcos.push((c * win) as f32);
            }
            let f = note as f32 / (EXPOCT * EXPBINS);
            let scale = BASE_AMPLITUDE * GAIN * (LUT[note.min(239)] * TREBLE_CORRECTION + 1.0)
                / total_window;
            notes.push(Note {
                first,
                off,
                scale,
                eq: (1.0 - f) * BASS + f * TREBLE,
            });
        }
        AudioLink {
            notes,
            wsin,
            wcos,
            band_of,
            band_count,
            times: Vec::new(),
            raw: Vec::new(),
            prefix: 0,
            cursor: State::init(),
            checkpoints: vec![State::init()],
            newest_last: true,
            recent: VecDeque::with_capacity(RECENT + 1),
            eval: None,
            dfts: 0,
        }
    }

    pub fn set_frames(&mut self, times: &[f32]) {
        let keep = self
            .times
            .iter()
            .zip(times)
            .take_while(|(a, b)| a == b)
            .count();
        self.times = times.to_vec();
        self.raw.truncate(keep);
        self.raw.resize(times.len(), None);
        if self.prefix > keep {
            let k = keep / CHECKPOINT;
            self.checkpoints.truncate(k + 1);
            self.prefix = k * CHECKPOINT;
            self.cursor = self.checkpoints[k].clone();
        }
        if self.eval.as_ref().is_some_and(|e| e.f > keep) {
            self.eval = None;
        }
    }

    pub fn exact_at(&self, t: f32) -> bool {
        self.prefix >= self.times.partition_point(|&f| f <= t)
    }

    pub fn frame_count(&self) -> usize {
        self.times.len()
    }

    pub fn prefix(&self) -> usize {
        self.prefix
    }

    pub fn computed(&self) -> usize {
        self.raw.iter().filter(|r| r.is_some()).count()
    }

    pub fn heap_bytes(&self) -> usize {
        (self.wsin.capacity() + self.wcos.capacity()) * 4
            + self.raw.capacity() * std::mem::size_of::<Option<FrameRaw>>()
            + self.times.capacity() * 4
            + (self.checkpoints.capacity() + 2) * std::mem::size_of::<State>()
            + self
                .recent
                .iter()
                .map(|(_, v)| v.capacity() * 8 + 16)
                .sum::<usize>()
    }

    fn window(&self, t: f32) -> i64 {
        let f = (t as f64 * MIXER_RATE).max(0.0);
        let end = ((f / DSP_BUFFER_SIZE).floor() + 1.0) * DSP_BUFFER_SIZE;
        end as i64 - SAMPLES as i64
    }

    /// The raw waveform of frame time `t`: x (24 k mono), w (24 k left - right), y (48 k mono)
    fn waveform(
        &self,
        pcm: Pcm,
        t: f32,
        x: &mut [f32; SAMPLES / 2],
        w: &mut [f32; SAMPLES / 2],
        y: Option<&mut [f32; SAMPLES]>,
    ) {
        let start = self.window(t);
        let (l, r) = (pcm.left, pcm.right);
        let idx = |k: usize| {
            if self.newest_last {
                start + k as i64
            } else {
                start + (SAMPLES - 1 - k) as i64
            }
        };
        let ratio = pcm.rate as f64 / MIXER_RATE;
        let at = |v: &[f32], f: i64| -> f32 {
            if ratio == 1.0 {
                return at(v, f);
            }
            let p = f as f64 * ratio;
            let i = p.floor() as i64;
            let k = (p - i as f64) as f32;
            at(v, i) + (at(v, i + 1) - at(v, i)) * k
        };
        for i in 0..SAMPLES / 2 {
            let (a, b) = (idx(2 * i), idx(2 * i + 1));
            let (la, ra, lb, rb) = (at(l, a), at(r, a), at(l, b), at(r, b));
            x[i] = (la + ra + lb + rb) / 4.0;
            w[i] = (la - ra + lb - rb) / 4.0;
        }
        if let Some(y) = y {
            for (k, v) in y.iter_mut().enumerate() {
                let a = idx(k);
                *v = (at(l, a) + at(r, a)) / 2.0;
            }
        }
    }

    #[inline]
    fn dft(&self, note: usize, x: &[f32]) -> (f32, f32) {
        let n = &self.notes[note];
        let len = DFT_FRAMES - n.first;
        let (re, im) = dot2(
            &self.wsin[n.off..n.off + len],
            &self.wcos[n.off..n.off + len],
            &x[n.first..DFT_FRAMES],
        );
        ((re * re + im * im).sqrt(), im.atan2(re))
    }

    #[allow(clippy::type_complexity)]
    fn analyze(
        &self,
        x: &[f32; SAMPLES / 2],
        w: &[f32; SAMPLES / 2],
        notes: bool,
    ) -> ([f32; 4], [f32; 2], [f32; 2], Vec<[f32; 2]>) {
        let mut band = [0.0f32; 4];
        let mut all = if notes {
            Vec::with_capacity(2 * WIDTH)
        } else {
            Vec::new()
        };
        for (note, n) in self.notes.iter().enumerate() {
            let b = self.band_of[note];
            if b.is_none() && !notes {
                continue;
            }
            let (m, phase) = self.dft(note, x);
            if let Some(b) = b {
                band[b as usize] += m * n.scale * n.eq;
            }
            if notes {
                all.push([m, phase]);
            }
        }
        for b in 0..4 {
            band[b] /= self.band_count[b];
        }
        let (mut peak, mut sq) = ([0.0f32; 2], [0.0f32; 2]);
        for i in 0..1024 {
            let (lf, rt) = (x[i] + w[i], x[i] - w[i]);
            peak[0] = peak[0].max(lf.abs());
            peak[1] = peak[1].max(rt.abs());
            sq[0] += lf * lf;
            sq[1] += rt * rt;
        }
        (band, peak, sq, all)
    }

    fn raw_frame(&mut self, pcm: Pcm, k: usize, full: bool) -> FrameRaw {
        let mut x = [0.0f32; SAMPLES / 2];
        let mut w = [0.0f32; SAMPLES / 2];
        self.waveform(pcm, self.times[k], &mut x, &mut w, None);
        let (band, peak, sq, all) = self.analyze(&x, &w, full);
        let absmax = x[..DFT_FRAMES]
            .iter()
            .chain(&w[..1024])
            .fold(0.0f32, |m, v| m.max(v.abs()));
        self.dfts += 1;
        if full {
            let start = self.window(self.times[k]);
            if self.recent.len() >= RECENT {
                if let Some(i) =
                    (0..self.recent.len()).max_by_key(|&i| (self.recent[i].0 - start).abs())
                {
                    self.recent.remove(i);
                }
            }
            self.recent.push_back((start, all));
        }
        FrameRaw {
            band,
            peak,
            sq,
            absmax,
        }
    }

    fn full_dft(&mut self, pcm: Pcm, k: usize) -> usize {
        let start = self.window(self.times[k]);
        if let Some(i) = self.recent.iter().position(|(s, _)| *s == start) {
            return i;
        }
        let r = self.raw_frame(pcm, k, true);
        self.raw[k] = Some(r);
        self.recent.len() - 1
    }

    fn window_frames(&self, t: f32) -> (usize, usize) {
        let need = self.times.partition_point(|&f| f <= t);
        (
            self.times
                .partition_point(|&f| f < t - WINDOW_SECONDS)
                .min(need),
            need,
        )
    }

    fn compute(&mut self, pcm: Pcm, k: usize, full: bool, more: &mut dyn FnMut() -> bool) -> bool {
        let start = self.window(self.times[k]);
        let has_full = !full || self.recent.iter().any(|(s, _)| *s == start);
        if self.raw[k].is_some() && has_full {
            return true;
        }
        if has_full {
            let twin = [k.checked_sub(1), Some(k + 1)]
                .into_iter()
                .flatten()
                .filter(|&j| j < self.times.len())
                .find(|&j| self.raw[j].is_some() && self.window(self.times[j]) == start);
            if let Some(j) = twin {
                self.raw[k] = self.raw[j];
                return true;
            }
        }
        if !more() {
            return false;
        }
        let r = self.raw_frame(pcm, k, full);
        self.raw[k] = Some(r);
        true
    }

    pub fn prepare(&mut self, pcm: Pcm, t: f32, more: &mut dyn FnMut() -> bool) -> bool {
        let (from, need) = self.window_frames(t);
        let missing = (from..need).filter(|&k| self.raw[k].is_none()).count();
        let mut free = || true;
        let window_more: &mut dyn FnMut() -> bool = if missing <= CATCH_UP_FREE {
            &mut free
        } else {
            &mut *more
        };
        for k in from..need {
            if !self.compute(pcm, k, k + RECENT >= need, window_more) {
                return false;
            }
        }
        self.fill_prefix(pcm, need, more);
        true
    }

    fn fill_prefix(&mut self, pcm: Pcm, end: usize, more: &mut dyn FnMut() -> bool) {
        let end = end.min(self.times.len());
        while self.prefix < end {
            let p = self.prefix;
            if !self.compute(pcm, p, false, more) {
                return;
            }
            let dt = if p == 0 {
                0.0
            } else {
                self.times[p] - self.times[p - 1]
            };
            let mut s = std::mem::replace(&mut self.cursor, State::init());
            self.step(pcm, &mut s, Some(p), dt);
            self.cursor = s;
            self.prefix += 1;
            if self.prefix % CHECKPOINT == 0 && self.prefix / CHECKPOINT == self.checkpoints.len() {
                self.checkpoints.push(self.cursor.clone());
            }
        }
    }

    pub fn fill_ahead(&mut self, pcm: Pcm, more: &mut dyn FnMut() -> bool) {
        self.fill_prefix(pcm, self.times.len(), more);
    }
}

mod dft;
mod evaluate;
#[cfg(test)]
mod tests;
use dft::{at, dot2};
