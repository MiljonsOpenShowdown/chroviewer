// SPDX-License-Identifier: GPL-3.0-or-later
//! One pack program (two WGSL modules) to GLSL ES 3.00.

use naga::back::glsl;
use naga::valid::{Capabilities, ModuleInfo, ValidationFlags, Validator};
use naga::{Expression, Handle, Module, ScalarKind, ShaderStage, TypeInner};
use serde_json::{json, Value};

/// The engine's own uniform of every program that flips: x = target height, y = flip sign.
const FRAME: &str = "vivify_frame";

struct Stage {
    source: String,
    blocks: Vec<Value>,
    textures: Vec<(String, Value)>,
}

pub fn program(vertex: &str, fragment: &str) -> Result<Value, String> {
    translate(vertex, fragment, VERTEX_DEPTH)
}

pub fn tessellation_count(vertex: &str) -> Result<Value, String> {
    translate(
        vertex,
        "@fragment fn main(@location(0) @interpolate(flat) count: u32) -> @location(0) vec4<u32> { return vec4<u32>(count, 0u, 0u, 1u); }",
        "    gl_PointSize = 1.0;\n",
    )
}

fn translate(vertex: &str, fragment: &str, vertex_tail: &str) -> Result<Value, String> {
    let vertex = stage(vertex, ShaderStage::Vertex, vertex_tail).map_err(|e| format!("vertex: {e}"))?;
    let fragment = stage(fragment, ShaderStage::Fragment, "").map_err(|e| format!("fragment: {e}"))?;
    let mut blocks = vertex.blocks;
    blocks.extend(fragment.blocks);
    let mut textures = vertex.textures;
    textures.extend(fragment.textures);
    let textures: Vec<Value> = textures.into_iter().map(|(_, value)| value).collect();
    Ok(json!({
        "vertex": vertex.source,
        "fragment": fragment.source,
        "blocks": blocks,
        "textures": textures,
    }))
}

fn binding(module: &Module, global: Handle<naga::GlobalVariable>) -> Result<u32, String> {
    match module.global_variables[global].binding {
        Some(b) if b.group == 0 => Ok(b.binding),
        other => Err(format!("unexpected resource binding {other:?}")),
    }
}

/// GLSL ES 3.00 cannot ask for the number of mip levels: take the full chain of the texture's
/// size. The known shaders read only width and height of the same D3D `resinfo` result.
fn replace_num_levels(wgsl: &str) -> String {
    let mut out = String::with_capacity(wgsl.len());
    let mut rest = wgsl;
    while let Some((before, after)) = rest.split_once("textureNumLevels(") {
        let Some((texture, tail)) = after.split_once(')') else {
            break;
        };
        let size = format!("textureDimensions({texture})");
        // + 0.5: log2 of a power of two can round down on a GPU
        out += &format!("{before}u32(log2(f32(max({size}.x, {size}.y)) + 0.5) + 1.0)");
        rest = tail;
    }
    out + rest
}

fn stage(wgsl: &str, stage: ShaderStage, vertex_tail: &str) -> Result<Stage, String> {
    let wgsl = replace_num_levels(wgsl);
    let module = naga::front::wgsl::parse_str(&wgsl)
        .map_err(|e| format!("parse: {e}"))?;
    let (wgsl, aliases) = crate::samplers::separate(&wgsl, &module);
    let module = naga::front::wgsl::parse_str(&wgsl)
        .map_err(|e| format!("parse: {e}"))?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map_err(|e| format!("validate: {e:?}"))?;
    let entry_point = module
        .entry_points
        .iter()
        .find(|e| e.stage == stage)
        .ok_or("no entry point")?
        .name
        .clone();
    // no ADJUST_COORDINATE_SPACE: the clip space is mapped by `wrap_main` (see README)
    let options = glsl::Options {
        version: glsl::Version::Embedded {
            version: 300,
            is_webgl: true,
        },
        writer_flags: glsl::WriterFlags::empty(),
        ..Default::default()
    };
    let pipeline = glsl::PipelineOptions {
        shader_stage: stage,
        entry_point,
        multiview: None,
    };
    let mut source = String::new();
    let reflection = glsl::Writer::new(
        &mut source,
        &module,
        &info,
        &options,
        &pipeline,
        naga::proc::BoundsCheckPolicies::default(),
    )
    .and_then(|mut writer| writer.write())
    .map_err(|e| e.to_string())?;

    let stage_name = if stage == ShaderStage::Vertex {
        "vertex"
    } else {
        "fragment"
    };
    let mut blocks = Vec::new();
    let mut frame = None;
    for (&global, name) in &reflection.uniforms {
        let binding = binding(&module, global)?;
        if module.global_variables[global].name.as_deref() == Some(FRAME) {
            // naga's name for the block's one member
            frame = Some(format!("_group_0_binding_{binding}_fs"));
        }
        blocks.push((
            binding,
            json!({ "name": name, "binding": binding, "stage": stage_name }),
        ));
    }
    blocks.sort_by_key(|(binding, _)| *binding);

    let mut textures = Vec::new();
    for (name, mapping) in &reflection.texture_mapping {
        let sampler = mapping.sampler.map(|s| binding(&module, s)).transpose()?;
        let original = binding(&module, mapping.texture)?;
        let texture = aliases.get(&original).copied().unwrap_or(original);
        textures.push((
            name.clone(),
            json!({
                "name": name,
                "texture": texture,
                "sampler": sampler,
            }),
        ));
    }
    textures.sort_by(|a, b| a.0.cmp(&b.0));

    if selects_integers(&module, &info) {
        source = replace_mix(&source);
    }
    let source = match stage {
        ShaderStage::Vertex => wrap_main(&source, "", vertex_tail),
        _ => fragment_space(source, frame.as_deref()),
    };
    Ok(Stage {
        source,
        blocks: blocks.into_iter().map(|(_, value)| value).collect(),
        textures,
    })
}

/// The WGSL writes reversed Z in [0, w] (near = w); GL wants [-w, w] with near = -w.
const VERTEX_DEPTH: &str = "    gl_Position.z = gl_Position.w - 2.0 * gl_Position.z;\n";

/// Runs `before` and `after` around naga's `main`, which can return from several places.
fn wrap_main(source: &str, before: &str, after: &str) -> String {
    let body = source.replacen("void main() {", "void vivify_main() {", 1);
    format!("{body}\nvoid main() {{\n{before}    vivify_main();\n{after}}}\n")
}

/// The WGSL reads the position with a top-left origin and reversed Z, and writes reversed Z.
/// Every converter path that reads the position value also reads `vivify_frame`: without it the
/// position is only part of the input struct, and `gl_FragCoord` can stay as it is.
fn fragment_space(mut source: String, frame: Option<&str>) -> String {
    if let Some(frame) = frame {
        source = source.replace(
            "gl_FragCoord",
            &format!("vec4(gl_FragCoord.x, {frame}.x - gl_FragCoord.y, 1.0 - gl_FragCoord.z, gl_FragCoord.w)"),
        );
    }
    if source.contains("gl_FragDepth") {
        source = wrap_main(&source, "", "    gl_FragDepth = 1.0 - gl_FragDepth;\n");
    }
    source
}

/// GLSL ES 3.00 has `mix(a, b, bvec)` for floats only; naga writes it for every vector select.
fn selects_integers(module: &Module, info: &ModuleInfo) -> bool {
    let functions = module
        .functions
        .iter()
        .map(|(handle, function)| (function, &info[handle]));
    let entry_points = module
        .entry_points
        .iter()
        .enumerate()
        .map(|(i, e)| (&e.function, info.get_entry_point(i)));
    functions.chain(entry_points).any(|(function, info)| {
        function.expressions.iter().any(|(_, expression)| {
            let Expression::Select { accept, .. } = *expression else {
                return false;
            };
            matches!(
                info[accept].ty.inner_with(&module.types),
                TypeInner::Vector { scalar, .. } if scalar.kind != ScalarKind::Float
            )
        })
    })
}

/// A builtin cannot be overloaded in GLSL ES 3.00, so every `mix` goes to these helpers.
fn replace_mix(source: &str) -> String {
    let mut helpers = String::new();
    for (prefix, scalar) in [
        ("vec", "float"),
        ("ivec", "int"),
        ("uvec", "uint"),
        ("bvec", "bool"),
    ] {
        for n in 2..=4 {
            let t = format!("{prefix}{n}");
            let picks: Vec<String> = "xyzw"[..n]
                .chars()
                .map(|c| format!("c.{c} ? b.{c} : a.{c}"))
                .collect();
            helpers += &format!(
                "{t} vivify_mix({t} a, {t} b, bvec{n} c) {{ return {t}({}); }}\n",
                picks.join(", ")
            );
            if scalar == "float" {
                helpers +=
                    &format!("{t} vivify_mix({t} a, {t} b, {t} c) {{ return mix(a, b, c); }}\n");
                helpers +=
                    &format!("{t} vivify_mix({t} a, {t} b, float c) {{ return mix(a, b, c); }}\n");
            }
        }
    }
    helpers += "float vivify_mix(float a, float b, float c) { return mix(a, b, c); }\n";
    helpers += "float vivify_mix(float a, float b, bool c) { return c ? b : a; }\n";

    let mut out = String::with_capacity(source.len() + helpers.len());
    let mut rest = source;
    while let Some(at) = rest.find("mix(") {
        out += &rest[..at];
        let in_name = out.ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
        out += if in_name { "mix(" } else { "vivify_mix(" };
        rest = &rest[at + 4..];
    }
    out += rest;
    // after the last precision statement, before anything that can call them
    let end = out
        .rfind("\nprecision ")
        .and_then(|at| out[at + 1..].find('\n').map(|n| at + 1 + n + 1))
        .unwrap_or(0);
    out.insert_str(end, &helpers);
    out
}
