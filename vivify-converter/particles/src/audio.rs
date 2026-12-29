// SPDX-License-Identifier: GPL-3.0-or-later
//! AudioLink analysis over the same plain ABI as the particle module. Run in its own worker.
use std::cell::RefCell;
use crate::audio_link::{AudioLink, Pcm};

struct Audio { analysis: AudioLink, left: Vec<f32>, right: Vec<f32>, rate: f32, texture: Vec<f32> }
thread_local! { static AUDIO: RefCell<Option<Audio>> = const { RefCell::new(None) }; }

#[no_mangle]
pub unsafe extern "C" fn audio_pcm(left: *const f32, right: *const f32, len: usize, rate: f32) {
    let mut analysis = AudioLink::new();
    let duration = len as f32 / rate;
    let frames: Vec<_> = (0..=(duration * 90.0).ceil() as usize).map(|i| i as f32 / 90.0).collect();
    analysis.set_frames(&frames);
    AUDIO.with_borrow_mut(|state| *state = Some(Audio {
        analysis, left: std::slice::from_raw_parts(left, len).to_vec(),
        right: std::slice::from_raw_parts(right, len).to_vec(), rate, texture: Vec::new(),
    }));
}

#[no_mangle]
pub extern "C" fn audio_sample(time: f32) -> *const f32 {
    AUDIO.with_borrow_mut(|state| {
        let Some(audio) = state else { return std::ptr::null(); };
        let pcm = Pcm { left: &audio.left, right: &audio.right, rate: audio.rate };
        // Complete the prefix before sampling. The same song time gets the same texture after a seek.
        audio.analysis.prepare(pcm, time, &mut || true);
        audio.analysis.texture(pcm, time, None, audio.left.len() as f32 / audio.rate, &[[0.0; 4]; 4], &mut audio.texture);
        audio.texture.as_ptr()
    })
}
