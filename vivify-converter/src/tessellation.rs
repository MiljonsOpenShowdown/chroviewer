// SPDX-License-Identifier: GPL-3.0-or-later
//! Hull, tessellator, domain and geometry program in a WebGL2 vertex invocation. An instance is a
//! patch, whose vertices are those of the triangles that it can have at most.

use bsr_vivify::pack::GeometryProgram;
use serde_json::{json, Value};

use crate::geometry::{
    pull_texture, replace, rewrite_indices, storage, wrap_register_rows, FIRST_INDEX,
};

/// The pack's tessellator fills arrays of partitions; one vertex needs few of their values.
const PARTITION: &str = "fn ts_fill(k: u32, f: f32, n: u32, mode: u32) {
    ts_f[k] = f;
    ts_n[k] = n;
    ts_mode = mode;
}
fn ts_at(at: u32) -> f32 {
    let j = at % 65u;
    let f = ts_f[at / 65u];
    let n = ts_n[at / 65u];
    let mirrored = j > n / 2u;
    let k = select(j, n - j, mirrored);
    var x = 0.0f;
    if (k > 0u) {
        if (k * 2u == n) {
            x = 0.5f;
        } else if (ts_mode < 3u) {
            x = ts_q(f32(k) / f32(n));
        } else {
            let l = 1.0f / f;
            let s = (1.0f - f32(n - 2u) * l) / 2.0f;
            let m = (n - 2u - n % 2u) / 2u;
            var q = 0u;
            if (m > 0u) {
                q = 2u * (m - (1u << u32(log2(f32(m) + 0.5f)))) + 1u;
            }
            x = ts_q(select(f32(k) * l, f32(k - 1u) * l + s, k > q));
        }
    }
    return select(x, 1.0f - x, mirrored);
}
";

/// Finds one triangle in the order of the pack's `ts_run`.
const TRIANGLE: &str = "var<private> vivify_corner: u32;
var<private> vivify_a: vec3<f32>;
var<private> vivify_b: vec3<f32>;
var<private> vivify_c: vec3<f32>;
fn vivify_outer(r: u32, side: u32, i: u32, j: u32) -> bool {
    if (i == ts_segs(r, side)) {
        return false;
    }
    if (j == ts_segs(r + 1u, side)) {
        return true;
    }
    let a = ts_frac(r, side, i + 1u);
    let b = ts_frac(r + 1u, side, j + 1u);
    return a.x * b.y <= b.x * a.y;
}
fn vivify_triangle(slot: u32) -> bool {
    if (ts_single()) {
        vivify_a = vec3<f32>(0.0f, 0.0f, 1.0f);
        vivify_b = vec3<f32>(1.0f, 0.0f, 0.0f);
        vivify_c = vec3<f32>(0.0f, 1.0f, 0.0f);
        return slot == 0u;
    }
    let rings = ts_n[3] / 2u;
    var left = slot;
    for (var r = 0u; r < rings; r = r + 1u) {
        for (var side = 0u; side < 3u; side = side + 1u) {
            let count = ts_segs(r, side) + ts_segs(r + 1u, side);
            if (left >= count) {
                left = left - count;
                continue;
            }
            var i = 0u;
            var j = 0u;
            for (; left > 0u; left = left - 1u) {
                if (vivify_outer(r, side, i, j)) {
                    i = i + 1u;
                } else {
                    j = j + 1u;
                }
            }
            vivify_a = ts_point(r + 1u, side, j);
            vivify_b = ts_point(r, side, i);
            if (vivify_outer(r, side, i, j)) {
                vivify_c = ts_point(r, side, i + 1u);
            } else {
                vivify_c = ts_point(r + 1u, side, j + 1u);
            }
            return true;
        }
    }
    vivify_a = ts_point(rings, 2u, 0u);
    vivify_b = ts_point(rings, 0u, 0u);
    vivify_c = ts_point(rings, 1u, 0u);
    return ts_n[3] % 2u == 1u && left == 0u;
}
fn vivify_dispatch(patch_id: u32, slot: u32, corner: u32) -> bool {
    patch_load(patch_id);
    if (!patch_factors() || !vivify_triangle(slot)) {
        return false;
    }
    vivify_corner = corner;
    ts_slot = 0u;
    ts_end = 1u;
    ts_base = 0u;
    ts_triangle(vivify_a, vivify_b, vivify_c);
    return ts_slot == 1u;
}
";

/// The vertex module, and what the viewer needs to know for the draw. The first word of the index
/// texture is the most segments that an edge can have there.
pub fn vertex(
    vertex: &str,
    compute: &str,
    stage: GeometryProgram,
) -> Result<(String, Value), String> {
    let corners = stage.vertices_per_triangle;
    let emitted = corners / 3 + 2;
    let words = (stage.record_words - 1 - emitted) / emitted;
    let header = 1 + emitted;
    // without a restart the strip's vertices are shared by an index buffer
    let strip = !cuts(compute);

    let (prelude, _) = between(compute, "", "fn ts_run() {")?;
    let prelude = cut(prelude, "fn patch_save(", "var<private> ts_slot")?;
    let prelude = cut(&prelude, "fn ts_fill(", "fn ts_setup(")?;
    let prelude = replace(
        &prelude,
        "var<private> ts_p: array<f32, 260>;",
        "var<private> ts_f: array<f32, 4>;\nvar<private> ts_mode: u32;",
    )?;
    let prelude = rewrite_indices(&prelude, "ts_p", |index| format!("ts_at({index})"))?;
    let prelude = replace(
        &prelude,
        FIRST_INDEX,
        "    let first = 1u;\n    let base = 0i;",
    )?;
    let (factors, _) = between(&prelude, "    return ts_setup(", ");\n}")?;
    let mut last = factors.rsplitn(3, ", ");
    let (Some(limit), Some(mode), Some(values)) = (last.next(), last.next(), last.next()) else {
        return Err("tessellation factors missing".into());
    };
    let tessellation = json!({
        "mode": mode.trim_end_matches('u').parse::<u32>().map_err(|e| e.to_string())?,
        "segments": limit.trim_end_matches('f').parse::<f32>().unwrap_or(64.0),
        "vertices": if strip { emitted } else { corners },
        "strip": strip,
    });
    let limited = format!("{values}, {mode}, min({limit}, f32(gib[0u]))");
    let mut prelude = replace(&prelude, factors, &limited)?;
    let record = if strip {
        header + words
    } else {
        stage.record_words
    };
    prelude = replace(
        &prelude,
        &storage(stage.out_binding, "read_write", "gout", "u32"),
        &format!("var<private> gout: array<u32, {record}>;"),
    )?;
    if strip {
        prelude = keep_corner(&prelude, header, words)?;
    }

    let draw = replace(
        vertex,
        &storage(stage.draw_binding, "read", "gout", "u32"),
        "",
    )?;
    let draw = replace(
        &draw,
        "@builtin(vertex_index) vid: u32",
        "@builtin(vertex_index) vid: u32, @builtin(instance_index) patch_id: u32",
    )?;
    let mut draw = replace(
        &draw,
        "if (tri >= gout[4]) {",
        "if (!vivify_dispatch(patch_id, tri, local)) {",
    )?;
    let (record, _) = between(&draw, "    let p = gout[1];\n    let rec = ", ";\n")?;
    let record = format!("    let p = gout[1];\n    let rec = {record};\n");
    draw = replace(&draw, &record, "    let rec = 0u;\n")?;
    if strip {
        draw = replace(
            &draw,
            &format!("vid / {corners}u"),
            &format!("vid / {emitted}u"),
        )?;
        draw = replace(
            &draw,
            &format!("vid % {corners}u"),
            &format!("vid % {emitted}u"),
        )?;
        draw = cut(&draw, "    let en = min(", "    if (sel == 0xffffffffu)")?;
        draw = replace(
            &draw,
            "    let rec = 0u;\n",
            "    let rec = 0u;\n    let sel = 0u;\n",
        )?;
    }

    let mut source = format!("{prelude}{PARTITION}{TRIANGLE}{draw}");
    for name in ["hs_icp", "hs_ocp", "gs_vin"] {
        if source.contains(&format!("var<private> {name}:")) {
            source = wrap_register_rows(&source, name)?;
        }
    }
    let source = pull_texture(&source, stage.vertex_binding, "gvb", "f32")?;
    let source = pull_texture(&source, stage.index_binding, "gib", "u32")?;
    Ok((source, tessellation))
}

/// Whether the geometry program restarts its strip before the last vertex.
fn cuts(compute: &str) -> bool {
    let Some((_, program)) = compute.split_once("fn gs_vmain() {") else {
        return false;
    };
    let program = program.split_once("\n}").map_or(program, |(body, _)| body);
    let end = program.rfind("gs_emit();").unwrap_or(0);
    // one in a block can be followed by the vertices of the block's next round
    program.contains("     gs_cut();") || program[..end].contains("gs_cut();")
}

/// Records only the vertex `vivify_corner`. A strip that ends before it repeats its last vertex,
/// which makes the triangles behind the end degenerate.
fn keep_corner(source: &str, header: u32, words: u32) -> Result<String, String> {
    let start = "if (!ts_counting) {\n        let o = gs_rec + ";
    if source.contains("fn gs_emit() {") {
        let source = replace(
            source,
            &format!("{start}{header}u + gs_en * {words}u;"),
            &format!("if (gs_en <= vivify_corner) {{\n        let o = {header}u;"),
        )?;
        return replace(&source, "        gout[gs_rec + 1u + gs_en] = gs_sc;\n", "");
    }
    let mut source = source.to_string();
    for i in 0..3 {
        source = replace(
            &source,
            &format!("    ds_vmain();\n    {start}{header}u + {i}u * {words}u;"),
            &format!("    if (vivify_corner == {i}u) {{\n        ds_vmain();\n        let o = {header}u;"),
        )?;
        source = replace(
            &source,
            &format!("        gout[gs_rec + 1u + {i}u] = {i}u;\n"),
            "",
        )?;
    }
    Ok(source)
}

/// The text between two others, and what follows.
fn between<'a>(source: &'a str, from: &str, to: &str) -> Result<(&'a str, &'a str), String> {
    source
        .split_once(from)
        .and_then(|(_, tail)| tail.split_once(to))
        .ok_or_else(|| format!("missing tessellation text: {from}..{to}"))
}

/// Removes the text from `from` up to `to`.
fn cut(source: &str, from: &str, to: &str) -> Result<String, String> {
    let (removed, _) = between(source, from, to)?;
    replace(source, &format!("{from}{removed}"), "")
}
