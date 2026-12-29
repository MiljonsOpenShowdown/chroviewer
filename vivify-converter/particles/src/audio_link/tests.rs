// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/audio/audio_link/tests.rs, changed for WebGL2/three.js
use super::*;

fn px(tex: &[f32], x: usize, y: usize) -> [f32; 4] {
    let i = (y * WIDTH + x) * 4;
    [tex[i], tex[i + 1], tex[i + 2], tex[i + 3]]
}

fn all() -> impl FnMut() -> bool {
    || true
}

fn budget(n: usize) -> impl FnMut() -> bool {
    let mut left = n;
    move || {
        if left == 0 {
            return false;
        }
        left -= 1;
        true
    }
}

/// A 1 kHz tone lands in band 2 (AudioLink assumes 48 kHz: it reads as ~1088 Hz, note ~151)
#[test]
fn tone_bands_freeze_and_seek() {
    let rate = 44_100.0f32;
    let n = (rate * 3.0) as usize;
    let tone: Vec<f32> = (0..n)
        .map(|i| 0.5 * (std::f32::consts::TAU * 1000.0 * i as f32 / rate).sin())
        .collect();
    let pcm = Pcm {
        left: &tone,
        right: &tone,
        rate,
    };
    let times: Vec<f32> = (0..=270).map(|i| i as f32 / 90.0).collect();
    let theme = [[0.0; 4]; 4];
    let mut a = AudioLink::new();
    a.set_frames(&times);
    let mut tex = Vec::new();
    assert!(a.prepare(pcm, 2.0, &mut all()) && a.exact_at(2.0));
    a.texture(pcm, 2.0, None, 3.0, &theme, &mut tex);
    let head: Vec<f32> = (0..4).map(|b| px(&tex, 0, b)[0]).collect();
    assert!(
        head[2] > 0.5 && head[2] > head[0] && head[2] > head[3],
        "{head:?}"
    );
    assert!(
        px(&tex, 0, 30)[0] > 0.3,
        "filtered band 2 {:?}",
        px(&tex, 0, 30)
    );
    let chrono = |tex: &[f32], x: usize, y: usize| {
        let v = px(tex, x, y);
        v[0] as u32 + v[1] as u32 * 1024 + v[2] as u32 * 1_048_576 + v[3] as u32 * 1_073_741_824
    };
    assert!(chrono(&tex, 16, 30) > 1 << 30, "chronotensity grows");
    assert!(px(&tex, 40, 2)[0] > 0.5, "history {:?}", px(&tex, 40, 2));
    let mut frozen = Vec::new();
    a.texture(pcm, 2.0, Some(20), 3.0, &theme, &mut frozen);
    assert!(px(&frozen, 0, 2)[0] < 0.01, "head {:?}", px(&frozen, 0, 2));
    assert_eq!(px(&frozen, 40, 2), px(&tex, 40, 2), "the history holds");
    let mut b = AudioLink::new();
    b.set_frames(&times);
    let mut other = Vec::new();
    b.prepare(pcm, 1.0, &mut all());
    b.texture(pcm, 1.0, None, 3.0, &theme, &mut other);
    b.prepare(pcm, 2.0, &mut all());
    b.texture(pcm, 2.0, None, 3.0, &theme, &mut other);
    assert_eq!(other, tex);
    b.prepare(pcm, 1.5, &mut all());
    b.texture(pcm, 1.5, None, 3.0, &theme, &mut other);
    b.texture(pcm, 2.0, None, 3.0, &theme, &mut other);
    assert_eq!(other, tex);
    let long: Vec<f32> = (0..=1800).map(|i| i as f32 / 90.0).collect();
    let n = (rate * 21.0) as usize;
    let tone2: Vec<f32> = (0..n)
        .map(|i| 0.5 * (std::f32::consts::TAU * 1000.0 * i as f32 / rate).sin())
        .collect();
    let pcm2 = Pcm {
        left: &tone2,
        right: &tone2,
        rate,
    };
    let mut c = AudioLink::new();
    c.set_frames(&long);
    let mut steps = 0;
    while !c.prepare(pcm2, 19.0, &mut budget(100)) {
        steps += 1;
    }
    assert!(
        steps >= 5 && !c.exact_at(19.0),
        "the window takes {steps} budgets; the prefix is not filled"
    );
    let mut window = Vec::new();
    c.texture(pcm2, 19.0, None, 21.0, &theme, &mut window);
    let mut d = AudioLink::new();
    d.set_frames(&long);
    d.prepare(pcm2, 19.0, &mut all());
    let mut exact = Vec::new();
    d.texture(pcm2, 19.0, None, 21.0, &theme, &mut exact);
    for x in [0, 10, 100] {
        assert!(
            (px(&window, x, 2)[0] - px(&exact, x, 2)[0]).abs() < 1e-3,
            "history x {x}"
        );
    }
    assert!(
        (px(&window, 0, 30)[0] - px(&exact, 0, 30)[0]).abs() < 0.02,
        "filtered"
    );
    while !c.exact_at(19.0) {
        c.fill_ahead(pcm2, &mut budget(500));
    }
    c.texture(pcm2, 19.0, None, 21.0, &theme, &mut window);
    assert_eq!(window, exact);
}

/// The table DFT equals the direct evaluation (double, AudioLink.shader's sum) to f32 precision
#[test]
fn table_dft_and_rows_match_the_direct_sums() {
    let rate = 44_100.0f32;
    let n = (rate * 2.0) as usize;
    let mut seed = 12345u32;
    let sig: Vec<f32> = (0..n)
        .map(|i| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let t = i as f32 / rate;
            0.3 * (std::f32::consts::TAU * (50.0 + 2000.0 * t) * t).sin()
                + 0.05 * ((seed >> 8) as f32 / 16_777_216.0 - 0.5)
        })
        .collect();
    let right: Vec<f32> = sig.iter().map(|v| v * 0.7).collect();
    let pcm = Pcm {
        left: &sig,
        right: &right,
        rate,
    };
    let a = AudioLink::new();
    let mut x = [0.0f32; SAMPLES / 2];
    let mut w = [0.0f32; SAMPLES / 2];
    a.waveform(pcm, 1.3, &mut x, &mut w, None);
    let mut worst = 0.0f64;
    for note in 0..2 * WIDTH {
        let pd = (2.0f64).powf(note as f64 / EXPBINS as f64) * BOTTOM_FREQUENCY as f64 / SPS as f64
            * std::f64::consts::TAU
            * 2.0;
        let pd = pd as f32 as f64;
        let h = (DFT_Q as f64 / (pd / std::f64::consts::TAU)) as f32 as f64;
        let (mut re, mut im) = (0.0f64, 0.0f64);
        for (idx, &v) in x.iter().enumerate().take(DFT_FRAMES) {
            let win = (h - (idx as f64 - (DFT_FRAMES as f64 - h)).abs()).max(0.0);
            let phase = -pd * SAMPHIST as f64 / 2.0 + idx as f64 * pd;
            re += phase.sin() * v as f64 * win;
            im += phase.cos() * v as f64 * win;
        }
        let direct = (re * re + im * im).sqrt();
        let (m, _) = a.dft(note, &x);
        let scale = x
            .iter()
            .take(DFT_FRAMES)
            .map(|v| v.abs() as f64)
            .sum::<f64>()
            * h.min(DFT_FRAMES as f64);
        worst = worst.max((m as f64 - direct).abs() / scale.max(1e-9));
    }
    assert!(
        worst < 1e-5,
        "table DFT vs direct, relative to the window's mass: {worst}"
    );
    // the rows' IIR against the per-frame recursion from frame 0
    let times: Vec<f32> = (0..=150).map(|i| i as f32 / 90.0).collect();
    let mut al = AudioLink::new();
    al.set_frames(&times);
    let mut tex = Vec::new();
    al.prepare(pcm, times[150], &mut all());
    al.texture(pcm, times[150], None, 2.0, &[[0.0; 4]; 4], &mut tex);
    let mut s = State::init();
    let mut iir = vec![0.0f32; 2 * WIDTH];
    for f in 0..=150 {
        let dt = if f == 0 { 0.0 } else { times[f] - times[f - 1] };
        al.step(pcm, &mut s, Some(f), dt);
        al.waveform(pcm, times[f], &mut x, &mut w, None);
        let clamped = (al.raw[f].unwrap().absmax * s.gain > WAVE_IN_CLAMP)
            .then(|| al.exact(pcm, f, s.gain, true).3);
        for (note, nt) in al.notes.iter().enumerate() {
            let mag = match &clamped {
                Some(c) => c[note][0] * nt.scale,
                None => al.dft(note, &x).0 * s.gain * nt.scale,
            };
            iir[note] = mag + (iir[note] - mag) * DFT_KEEP;
        }
    }
    let mut worst = 0.0f32;
    for note in 0..2 * WIDTH {
        let got = px(&tex, note % WIDTH, 4 + note / WIDTH)[2];
        worst = worst.max((got - iir[note]).abs() / iir[note].abs().max(1e-3));
    }
    assert!(
        worst < 1e-3,
        "the rows' magFilt vs every frame's recursion: {worst}"
    );
}

#[test]
#[ignore]
fn cost() {
    let rate = 44_100.0f32;
    let secs = 30.0;
    let n = (rate * secs) as usize;
    let mut seed = 7u32;
    let sig: Vec<f32> = (0..n)
        .map(|i| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            0.3 * (i as f32 * 0.05).sin() + 0.1 * ((seed >> 8) as f32 / 16_777_216.0 - 0.5)
        })
        .collect();
    let pcm = Pcm {
        left: &sig,
        right: &sig,
        rate,
    };
    let times: Vec<f32> = (0..(secs * 90.0) as usize)
        .map(|i| i as f32 / 90.0)
        .collect();
    let mut a = AudioLink::new();
    a.set_frames(&times);
    let c = std::time::Instant::now();
    a.fill_ahead(pcm, &mut all());
    let whole = c.elapsed().as_secs_f64() * 1000.0;
    println!(
        "whole {secs} s: {whole:.1} ms, {} DFTs, {:.4} ms each (band notes), heap {:.2} MB",
        a.dfts,
        whole / a.dfts as f64,
        a.heap_bytes() as f64 / 1e6
    );
    let mut tex = Vec::new();
    let c = std::time::Instant::now();
    let mut k = 0;
    let mut t = 10.0f32;
    while t < 20.0 {
        a.prepare(pcm, t, &mut all());
        a.texture(pcm, t, None, secs, &[[0.0; 4]; 4], &mut tex);
        t += 1.0 / 60.0;
        k += 1;
    }
    println!(
        "texture while playing: {:.4} ms per rendered frame ({k} frames, {} DFTs in all)",
        c.elapsed().as_secs_f64() * 1000.0 / k as f64,
        a.dfts
    );
    let mut b = AudioLink::new();
    b.set_frames(&times);
    let mut frames = Vec::new();
    let mut t = 20.0f32;
    while t < 29.0 {
        let c = std::time::Instant::now();
        let mut more = || c.elapsed().as_secs_f64() * 1000.0 < 2.0;
        if b.prepare(pcm, t, &mut more) {
            b.fill_ahead(pcm, &mut more);
            b.texture(pcm, t, None, secs, &[[0.0; 4]; 4], &mut tex);
        }
        frames.push((c.elapsed().as_secs_f64() * 1000.0, b.exact_at(t)));
        t += 1.0 / 60.0;
    }
    let catch: Vec<f64> = frames.iter().filter(|f| !f.1).map(|f| f.0).collect();
    let exact: Vec<f64> = frames.iter().filter(|f| f.1).map(|f| f.0).collect();
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len().max(1) as f64;
    let max = |v: &[f64]| v.iter().cloned().fold(0.0, f64::max);
    println!("page loop after a seek: {} frames catching up: mean {:.3} ms max {:.3}; {} exact: mean {:.3} ms max {:.3}", catch.len(), mean(&catch), max(&catch), exact.len(), mean(&exact), max(&exact));
}
