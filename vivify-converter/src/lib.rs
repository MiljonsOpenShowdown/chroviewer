// SPDX-License-Identifier: GPL-3.0-or-later
//! Vivify map bundles to a BSRVIVPK pack plus GLSL ES 3.00 programs, over a plain C ABI.

mod components;
mod container;
mod geometry;
mod glsl;
mod point_shadows;
mod renderers;
mod samplers;
mod sprites;
mod tessellation;
mod text_mesh;

use std::cell::RefCell;

use bsr_vivify::convert::{self, Conversion};
use bsr_vivify::pack::{GeometryProgram, Pack, Request};
use components::Components;
use point_shadows::PointShadows;
use serde_json::{json, Value};

#[derive(Default)]
struct State {
    conversion: Option<(Conversion, Components)>,
    point_shadows: PointShadows,
    output: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

// the converter only uses the clock for the timings it puts in the pack stats
fn now() -> f64 {
    0.0
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` are one earlier `alloc`.
#[no_mangle]
pub unsafe extern "C" fn free(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
}

/// # Safety
/// `ptr` and `len` are bytes in this module's memory, or both 0.
unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    }
}

fn status(state: &mut State, result: Result<(), String>) -> u32 {
    match result {
        Ok(()) => 0,
        Err(error) => {
            state.output = error.into_bytes();
            1
        }
    }
}

/// # Safety
/// Both pairs are bytes in this module's memory.
#[no_mangle]
pub unsafe extern "C" fn begin(
    win_ptr: *const u8,
    win_len: usize,
    req_ptr: *const u8,
    req_len: usize,
) -> u32 {
    let (win, request) = (input(win_ptr, win_len), input(req_ptr, req_len));
    STATE.with_borrow_mut(|state| {
        *state = State::default();
        let result = serde_json::from_slice::<Request>(request)
            .map_err(|e| format!("Vivify request: {e}"))
            .and_then(|request| {
                let (components, point_shadows) = Components::read(win, &request);
                state.point_shadows = point_shadows;
                let named = components.renderers.name_assets(win, &request);
                let named = named.and_then(|(win, request)| convert::begin(&win, &request, &now).ok());
                let conversion = match named {
                    Some(conversion) => conversion,
                    None => convert::begin(win, &request, &now)?,
                };
                Ok((conversion, components))
            })
            .map(|conversion| state.conversion = Some(conversion));
        status(state, result)
    })
}

#[no_mangle]
pub extern "C" fn android_wanted() -> u32 {
    STATE.with_borrow(|state| {
        state
            .conversion
            .as_ref()
            .map_or(0, |(c, _)| c.android_wanted() as u32)
    })
}

/// # Safety
/// The pair is bytes in this module's memory, or both 0 for no Android bundle.
#[no_mangle]
pub unsafe extern "C" fn finish(android_ptr: *const u8, android_len: usize) -> u32 {
    let android = input(android_ptr, android_len);
    STATE.with_borrow_mut(|state| {
        let result = match state.conversion.take() {
            Some((conversion, components)) => {
                let android = (!android.is_empty()).then_some(android);
                output(conversion.finish(android, &now), components)
                    .map(|bytes| state.output = bytes)
            }
            None => Err("Vivify conversion not started".to_string()),
        };
        status(state, result)
    })
}

/// After `finish`, whose output it replaces: an error or a trap here leaves the pack as it is.
#[no_mangle]
pub extern "C" fn point_shadows() {
    STATE.with_borrow_mut(|state| {
        let shadows = std::mem::take(&mut state.point_shadows);
        state.output = shadows.convert().into_bytes();
    })
}

#[no_mangle]
pub extern "C" fn output_ptr() -> *const u8 {
    STATE.with_borrow(|state| state.output.as_ptr())
}

#[no_mangle]
pub extern "C" fn output_len() -> usize {
    STATE.with_borrow(|state| state.output.len())
}

fn geometry_program(
    vertex: &str,
    fragment: &str,
    compute: &str,
    stage: GeometryProgram,
) -> Result<Value, String> {
    if stage.tess.is_some() {
        let (vertex, tessellation) = tessellation::vertex(vertex, compute, stage)?;
        let mut program = glsl::program(&vertex, fragment)?;
        program["tessellation"] = tessellation;
        return Ok(program);
    }
    let pulled = geometry::pulled(if stage.inline { vertex } else { compute });
    let mut program = glsl::program(&geometry::vertex(vertex, compute, stage)?, fragment)?;
    program["pulled"] = json!(pulled);
    Ok(program)
}

/// u32 JSON length, the JSON, zeros to a multiple of 16, the unchanged pack, the blobs of the components.
fn output(pack_bytes: Vec<u8>, components: Components) -> Result<Vec<u8>, String> {
    let mut pack = Pack::from_vec(pack_bytes.clone())?;
    pack.load_all()?;
    let programs: Vec<_> = pack
        .tables
        .programs
        .iter()
        .map(|program| {
            let (vertex, fragment) = pack.wgsl(program);
            let translated = match program.reflection.geometry {
                Some(geometry) => {
                    geometry_program(vertex, fragment, pack.compute_wgsl(program), geometry)
                }
                None => glsl::program(vertex, fragment),
            };
            translated.unwrap_or_else(|error| json!({ "error": error }))
        })
        .collect();
    let head_len = u32::from_le_bytes(pack_bytes[12..16].try_into().unwrap()) as usize;
    let data_len = pack_bytes.len() - (16 + head_len).next_multiple_of(16);
    let (components, blobs) = components.finish(&pack.tables, data_len);
    let header = json!({ "programs": programs, "components": components }).to_string();
    let pack_at = (4 + header.len()).next_multiple_of(16);
    let mut out = Vec::with_capacity(pack_at + pack_bytes.len() + blobs.len());
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    out.resize(pack_at, 0);
    out.extend_from_slice(&pack_bytes);
    out.extend_from_slice(&blobs);
    Ok(out)
}
