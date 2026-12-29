// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-game/src/audio/audio_link/dft.rs, changed for WebGL2/three.js
#[inline]
pub(super) fn at(v: &[f32], i: i64) -> f32 {
    if i >= 0 && (i as usize) < v.len() {
        v[i as usize]
    } else {
        0.0
    }
}

/// Dot products of `x` with the sine and cosine tables: four partial sums each
#[inline]
pub(super) fn dot2(ws: &[f32], wc: &[f32], x: &[f32]) -> (f32, f32) {
    #[cfg(target_arch = "wasm32")]
    {
        // SAFETY: simd128 is part of every engine that runs this module's WebGPU
        unsafe { dot2_simd(ws, wc, x) }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        dot2_scalar(ws, wc, x)
    }
}

#[cfg(target_arch = "wasm32")]
#[target_feature(enable = "simd128")]
pub(super) unsafe fn dot2_simd(ws: &[f32], wc: &[f32], x: &[f32]) -> (f32, f32) {
    use core::arch::wasm32::*;
    let n = x.len().min(ws.len()).min(wc.len());
    let (mut re, mut im) = (f32x4_splat(0.0), f32x4_splat(0.0));
    let mut j = 0;
    while j + 4 <= n {
        // SAFETY: j + 4 <= n, each slice holds at least n floats (unaligned loads are allowed)
        let v = v128_load(x.as_ptr().add(j) as *const v128);
        re = f32x4_add(
            re,
            f32x4_mul(v128_load(ws.as_ptr().add(j) as *const v128), v),
        );
        im = f32x4_add(
            im,
            f32x4_mul(v128_load(wc.as_ptr().add(j) as *const v128), v),
        );
        j += 4;
    }
    let mut r = [
        f32x4_extract_lane::<0>(re),
        f32x4_extract_lane::<1>(re),
        f32x4_extract_lane::<2>(re),
        f32x4_extract_lane::<3>(re),
    ];
    let mut m = [
        f32x4_extract_lane::<0>(im),
        f32x4_extract_lane::<1>(im),
        f32x4_extract_lane::<2>(im),
        f32x4_extract_lane::<3>(im),
    ];
    for k in j..n {
        r[0] += ws[k] * x[k];
        m[0] += wc[k] * x[k];
    }
    ((r[0] + r[1]) + (r[2] + r[3]), (m[0] + m[1]) + (m[2] + m[3]))
}

#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
pub(super) fn dot2_scalar(ws: &[f32], wc: &[f32], x: &[f32]) -> (f32, f32) {
    let n = x.len().min(ws.len()).min(wc.len());
    let (ws, wc, x) = (&ws[..n], &wc[..n], &x[..n]);
    let (mut re, mut im) = ([0.0f32; 4], [0.0f32; 4]);
    for ((s, c), v) in ws
        .chunks_exact(4)
        .zip(wc.chunks_exact(4))
        .zip(x.chunks_exact(4))
    {
        for j in 0..4 {
            re[j] += s[j] * v[j];
            im[j] += c[j] * v[j];
        }
    }
    let tail = n - n % 4;
    for j in tail..n {
        re[0] += ws[j] * x[j];
        im[0] += wc[j] * x[j];
    }
    (
        (re[0] + re[1]) + (re[2] + re[3]),
        (im[0] + im[1]) + (im[2] + im[3]),
    )
}
