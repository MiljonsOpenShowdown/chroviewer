// SPDX-License-Identifier: GPL-3.0-or-later
//! GLSL combines an image and a sampler. Give each sampled pair its own image binding before
//! naga's GLSL writer, then point the reflection back at the original pack texture.
use std::collections::HashMap;

use naga::{Module, TypeInner};

pub fn separate(source: &str, module: &Module) -> (String, HashMap<u32, u32>) {
    let tokens = tokens(source);
    let globals: HashMap<_, _> = module.global_variables.iter().filter_map(|(_, var)| {
        Some((var.name.as_deref()?, var))
    }).collect();
    let mut next = module.global_variables.iter().filter_map(|(_, var)| var.binding.map(|b| b.binding)).max().unwrap_or(0) + 1;
    let mut aliases = HashMap::new();
    let mut pairs = HashMap::<(&str, &str), String>::new();
    let mut edits = Vec::new();
    let mut declarations = String::new();
    for window in tokens.windows(6) {
        let word = |n: usize| &source[window[n].clone()];
        if !(word(0).starts_with("textureSample") || word(0).starts_with("textureGather"))
            || word(1) != "(" || word(3) != "," || word(5) != "," {
            continue;
        }
        let (image, sampler) = (word(2), word(4));
        let Some(var) = globals.get(image) else { continue };
        if !matches!(module.types[var.ty].inner, TypeInner::Image { .. }) { continue; }
        let Some(binding) = var.binding else { continue };
        // Every sampled pair gets a binding, leaving the original available for textureLoad /
        // textureDimensions as well. This also handles a sampled image with sampler-less reads.
        let name = pairs.entry((image, sampler)).or_insert_with(|| {
            let name = format!("vivify_sampled_{next}");
            if let Some(at) = tokens.windows(3).position(|w| &source[w[0].clone()] == "var"
                && &source[w[1].clone()] == image && &source[w[2].clone()] == ":") {
                let begin = tokens[at + 3].start;
                let end = tokens[at + 3..].iter().find(|t| &source[(*t).clone()] == ";").unwrap().start;
                declarations += &format!("\n@group({}) @binding({next}) var {name}: {};\n", binding.group, &source[begin..end]);
            }
            aliases.insert(next, binding.binding);
            next += 1;
            name
        });
        edits.push((window[2].clone(), name.clone()));
    }
    let mut out = source.to_string();
    for (range, name) in edits.into_iter().rev() { out.replace_range(range, &name); }
    out += &declarations;
    (out, aliases)
}

fn tokens(source: &str) -> Vec<std::ops::Range<usize>> {
    let bytes = source.as_bytes();
    let (mut out, mut at) = (Vec::new(), 0);
    while at < bytes.len() {
        if bytes[at].is_ascii_whitespace() { at += 1; continue; }
        if bytes[at..].starts_with(b"//") {
            while at < bytes.len() && bytes[at] != b'\n' { at += 1; }
            continue;
        }
        if bytes[at..].starts_with(b"/*") {
            at += 2;
            let mut depth = 1;
            while at < bytes.len() && depth > 0 {
                if bytes[at..].starts_with(b"/*") { depth += 1; at += 2; }
                else if bytes[at..].starts_with(b"*/") { depth -= 1; at += 2; }
                else { at += 1; }
            }
            continue;
        }
        let start = at;
        at += 1;
        if bytes[start].is_ascii_alphabetic() || bytes[start] == b'_' {
            while at < bytes.len() && (bytes[at].is_ascii_alphanumeric() || bytes[at] == b'_') { at += 1; }
        }
        out.push(start..at);
    }
    out
}
