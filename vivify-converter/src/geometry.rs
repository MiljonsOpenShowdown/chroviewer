// SPDX-License-Identifier: GPL-3.0-or-later
//! Reuse the pack's translated geometry program in a WebGL2 vertex invocation.

use bsr_vivify::pack::GeometryProgram;

pub(crate) const FIRST_INDEX: &str = "    let first = gout[0];\n    let base = bitcast<i32>(gout[2]);";
pub(crate) const ADJUSTED_INDICES: &str = "    let first = 0u;\n    let base = 0i;";

pub fn vertex(vertex: &str, compute: &str, stage: GeometryProgram) -> Result<String, String> {
    let draw_storage = storage(stage.draw_binding, "read", "gout", "u32");
    let source = if stage.inline {
        let draw = replace(vertex, &draw_storage, "")?;
        let draw = replace(&draw, FIRST_INDEX, ADJUSTED_INDICES)?;
        wrap_register_rows(&draw, "gs_ring")?
    } else {
        let (prelude, dispatch) = compute
            .split_once("@compute ")
            .ok_or("geometry compute entry missing")?;
        let (_, body) = dispatch
            .split_once(FIRST_INDEX)
            .ok_or("geometry compute inputs missing")?;
        let body = replace(
            &format!("{ADJUSTED_INDICES}{body}"),
            &format!("gs_rec = 4u + t * {}u;", stage.record_words),
            "gs_rec = 0u;",
        )?;
        let prelude = replace(
            prelude,
            &storage(stage.out_binding, "read_write", "gout", "u32"),
            &format!("var<private> gout: array<u32, {}>;", stage.record_words),
        )?;
        let draw = replace(vertex, &draw_storage, "")?;
        let draw = replace(
            &draw,
            &format!("let rec = 4u + tri * {}u;", stage.record_words),
            "vivify_dispatch(tri);\n    let rec = 0u;",
        )?;
        format!("{prelude}\nfn vivify_dispatch(t: u32) {{\n{body}\n{draw}")
    };
    let source = wrap_register_rows(&source, "gs_vin")?;
    let source = pull_texture(&source, stage.vertex_binding, "gvb", "f32")?;
    pull_texture(&source, stage.index_binding, "gib", "u32")
}

pub(crate) fn storage(binding: u32, mode: &str, name: &str, kind: &str) -> String {
    format!("@group(0) @binding({binding}) var<storage, {mode}> {name}: array<{kind}>;")
}

pub(crate) fn replace(source: &str, before: &str, after: &str) -> Result<String, String> {
    if !source.contains(before) {
        return Err(format!("missing geometry shader declaration: {before}"));
    }
    Ok(source.replacen(before, after, 1))
}

pub(crate) fn pull_texture(source: &str, binding: u32, name: &str, kind: &str) -> Result<String, String> {
    let texel = if kind == "f32" {
        "bitcast<f32>(word)"
    } else {
        "word"
    };
    let texture = format!(
        "@group(0) @binding({binding}) var {name}_tex: texture_2d<u32>;
fn {name}_read(i: u32) -> {kind} {{
    let w = textureDimensions({name}_tex).x;
    let word = textureLoad({name}_tex, vec2<i32>(i32(i % w), i32(i / w)), 0).x;
    return {texel};
}}"
    );
    let source = replace(source, &storage(binding, "read", name, kind), &texture)?;
    rewrite_indices(&source, name, |index| format!("{name}_read({index})"))
}

// GLSL ES 3.00's arrays cannot contain another array directly. A struct row can.
pub(crate) fn wrap_register_rows(source: &str, name: &str) -> Result<String, String> {
    let start = format!("var<private> {name}: array<array<vec4<u32>, ");
    let (_, tail) = source
        .split_once(&start)
        .ok_or_else(|| format!("geometry registers {name} missing"))?;
    let (inner, tail) = tail
        .split_once(">, ")
        .ok_or("geometry register width missing")?;
    let (outer, _) = tail
        .split_once(">;")
        .ok_or("geometry register count missing")?;
    let source = replace(source, &format!("{start}{inner}>, {outer}>;"), &format!(
        "struct {name}_row {{ words: array<vec4<u32>, {inner}> }}\nvar<private> {name}: array<{name}_row, {outer}>;"
    ))?;
    rewrite_indices(&source, name, |index| format!("{name}[{index}].words"))
}

/// The words of a mesh vertex that the stage reads.
pub fn pulled(source: &str) -> Vec<u32> {
    let mut words: Vec<u32> = source
        .split("gvb[o + ")
        .skip(1)
        .filter_map(|tail| tail.split_once("u]")?.0.parse().ok())
        .collect();
    words.sort_unstable();
    words.dedup();
    words
}

pub(crate) fn rewrite_indices(
    source: &str,
    name: &str,
    rewrite: impl Fn(&str) -> String,
) -> Result<String, String> {
    let marker = format!("{name}[");
    let mut out = String::with_capacity(source.len());
    let mut rest = source;
    while let Some((before, after)) = rest.split_once(&marker) {
        let mut depth = 1;
        let end = after
            .bytes()
            .position(|byte| {
                if byte == b'[' {
                    depth += 1;
                }
                if byte == b']' {
                    depth -= 1;
                }
                depth == 0
            })
            .ok_or_else(|| format!("unclosed geometry subscript for {name}"))?;
        out.push_str(before);
        out.push_str(&rewrite(&after[..end]));
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_read_integer_textures_with_adjusted_indices() {
        let source = r#"
@group(0) @binding(90) var<storage, read> gvb: array<f32>;
@group(0) @binding(91) var<storage, read> gib: array<u32>;
@group(0) @binding(93) var<storage, read> gout: array<u32>;
var<private> gs_vin: array<array<vec4<u32>, 1>, 1>;
var<private> gs_ring: array<array<vec4<u32>, 1>, 3>;
@vertex
fn main(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
    let first = gout[0];
    let base = bitcast<i32>(gout[2]);
    gs_vin[0][0] = vec4<u32>(bitcast<u32>(gvb[gib[first + vid] + u32(base)]));
    gs_ring[0][0] = gs_vin[0][0];
    return bitcast<vec4<f32>>(gs_ring[0][0]);
}"#;
        let reflection = GeometryProgram {
            vertices_per_triangle: 3,
            vertex_binding: 90,
            index_binding: 91,
            out_binding: 92,
            draw_binding: 93,
            primitive_vertices: 1,
            record_words: 16,
            tess: None,
            inline: true,
        };
        let wgsl = vertex(source, "", reflection).unwrap();
        let glsl = crate::glsl::program(
            &wgsl,
            "@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }",
        )
        .unwrap();
        let vertex = glsl["vertex"].as_str().unwrap();
        assert!(vertex.contains("gl_VertexID"));
        assert!(vertex.contains("usampler2D"));
        assert!(vertex.contains("texelFetch"));
    }
}
