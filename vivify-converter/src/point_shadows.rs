// SPDX-License-Identifier: GPL-3.0-or-later
//! The programs for the shadows of point lights, which bsr-vivify does not convert: the ForwardAdd variants with a
//! cube shadow map, and what draws it. The rules are those of its `convert/materials.rs` and `convert/programs.rs`.

use std::collections::HashMap;

use bsr_vivify::assets::{MaterialData, Prefab};
use bsr_vivify::shader::dxbc::{convert_dxbc, params_2019, params_2021, Params};
use bsr_vivify::shader::{self, gpu, PassDesc, PlatformBlob, ShaderDesc, Variant};
use bsr_vivify::{class, AssetBundle, ObjRef, Value};
use serde_json::{json, Value as Json};

use crate::glsl;

/// Unity draws the queues after it without shadows.
const LAST_OPAQUE_QUEUE: i64 = 2500;

struct Stage {
    code: Vec<u8>,
    params: Params,
}

struct Program {
    shader: String,
    vertex: Stage,
    fragment: Stage,
}

/// What `begin` keeps, so that the bundle is not read again.
#[derive(Default)]
pub struct PointShadows {
    programs: Vec<Program>,
    /// By shader, vertex and fragment entry.
    index: HashMap<(ObjRef, usize, usize), usize>,
    materials: Vec<Json>,
    /// (prefab, node, renderer, slot, index in `materials`)
    places: Vec<(String, usize, usize, usize, usize)>,
}

fn light_mode<'a>(passes: &'a [PassDesc], mode: &str) -> Option<&'a PassDesc> {
    passes.iter().find(|p| {
        p.kind == 0
            && p.tags
                .iter()
                .any(|(k, v)| k.eq_ignore_ascii_case("LightMode") && v.eq_ignore_ascii_case(mode))
    })
}

fn stage(pass: &PassDesc, blob: &PlatformBlob, variant: &Variant) -> Option<Stage> {
    let raw = blob.entry(variant.blob_index)?;
    let code = shader::parse_subprogram(raw).ok()?.code;
    let name = |i| pass.name_of(i);
    let params = match (&variant.params, variant.param_blob) {
        (Some(params), _) => params_2019(params, &name),
        (None, Some(entry)) => params_2021(blob.entry(entry)?, variant.common.as_deref(), &name),
        (None, None) => return None,
    };
    Some(Stage {
        code: shader::dxbc_container(&code)?.to_vec(),
        params: params.ok()?,
    })
}

/// A render state can name a float of the material.
fn state_value(state: &Value, field: &str, floats: &[(String, f32)]) -> f64 {
    let Some(value) = state.get(field) else {
        return 0.0;
    };
    let name = value.string("name");
    let float = floats.iter().find(|(own, _)| own == name);
    float.map_or_else(
        || value.get("val").map_or(0.0, |v| v.as_f64()),
        |(_, float)| *float as f64,
    )
}

fn caster_state(state: &Value, floats: &[(String, f32)]) -> Json {
    let value = |field| state_value(state, field, floats);
    json!({
        "blend": null,
        "color_mask": 15,
        "zwrite": value("zWrite") != 0.0,
        "ztest": value("zTest") as i64,
        "cull": value("culling") as i64,
        "offset": [value("offsetFactor"), value("offsetUnits")],
        "stencil": null,
    })
}

impl PointShadows {
    /// Empty without a point light that can have shadows. What does not read is left out.
    pub fn read(bundle: &AssetBundle, prefabs: &[(&String, Prefab)]) -> PointShadows {
        let mut out = PointShadows::default();
        // LightShadows of the lights: 1 hard, 2 soft
        let kinds: Vec<i64> = prefabs
            .iter()
            .flat_map(|(_, prefab)| &prefab.nodes)
            .flat_map(|node| &node.components)
            .filter(|(class, _)| *class == class::LIGHT)
            .filter_map(|&(_, r)| bundle.read(r).ok())
            .filter(|light| light.int("m_Type") == 2 && light.int("m_RenderMode") != 2)
            .map(|light| light.path("m_Shadows.m_Type").map_or(0, |v| v.as_i64()))
            .filter(|&kind| kind != 0)
            .collect();
        if kinds.is_empty() {
            return out;
        }
        let soft = kinds.contains(&2);
        let mut shaders = HashMap::new();
        let mut materials = HashMap::new();
        for (name, prefab) in prefabs {
            for (n, node) in prefab.nodes.iter().enumerate() {
                for (r, renderer) in node.renderers.iter().enumerate() {
                    for (slot, material) in renderer.materials.iter().enumerate() {
                        let Some(material) = *material else { continue };
                        let index = *materials
                            .entry(material)
                            .or_insert_with(|| out.material(bundle, &mut shaders, material, soft));
                        if let Some(index) = index {
                            out.places.push(((*name).clone(), n, r, slot, index));
                        }
                    }
                }
            }
        }
        out
    }

    fn material(
        &mut self,
        bundle: &AssetBundle,
        shaders: &mut HashMap<ObjRef, Option<(ShaderDesc, PlatformBlob)>>,
        material: ObjRef,
        soft: bool,
    ) -> Option<usize> {
        let data = MaterialData::load(bundle, material).ok()?;
        let r = data.shader?;
        let (desc, blob) = shaders
            .entry(r)
            .or_insert_with(|| {
                let value = bundle.read(r).ok()?;
                let blob = shader::platform_blobs(&value)
                    .ok()?
                    .into_iter()
                    .find(|b| b.platform == shader::PLATFORM_D3D11)?;
                Some((ShaderDesc::from_value(&value), blob))
            })
            .as_ref()?;
        let on = |mode: &str| {
            !data
                .disabled_passes
                .iter()
                .any(|d| d.eq_ignore_ascii_case(mode))
        };
        if data.queue(desc) > LAST_OPAQUE_QUEUE {
            return None;
        }
        let (_, passes) = desc.subshaders.first()?;
        let mut program = |mode: &str, keywords: &[&str]| {
            let pass = light_mode(passes, mode).filter(|_| on(mode))?;
            let mut enabled = data.keywords.clone();
            enabled.extend(keywords.iter().map(|k| k.to_string()));
            self.program(r, desc, blob, pass, &enabled)
        };
        let hard = program("ForwardAdd", &["POINT", "SHADOWS_CUBE"]);
        let soft = soft
            .then(|| program("ForwardAdd", &["POINT", "SHADOWS_CUBE", "SHADOWS_SOFT"]))
            .flatten();
        let caster = program("ShadowCaster", &["SHADOWS_CUBE"]);
        if hard.is_none() && caster.is_none() {
            return None;
        }
        let caster = caster
            .zip(light_mode(passes, "ShadowCaster"))
            .map(|(program, pass)| {
                json!({
                    "program": program,
                    "state": caster_state(&pass.state, &data.floats),
                    "light_mode": "ShadowCaster",
                    "keywords": [],
                    "variants": [],
                })
            });
        self.materials
            .push(json!({ "hard": hard, "soft": soft, "caster": caster }));
        Some(self.materials.len() - 1)
    }

    fn program(
        &mut self,
        r: ObjRef,
        desc: &ShaderDesc,
        blob: &PlatformBlob,
        pass: &PassDesc,
        enabled: &[String],
    ) -> Option<usize> {
        let mono: Vec<Variant> = pass
            .variants
            .iter()
            .filter(|v| !v.keywords.iter().any(|k| shader::is_stereo_keyword(k)))
            .cloned()
            .collect();
        if mono
            .iter()
            .any(|v| !matches!(v.stage, "vertex" | "fragment"))
        {
            return None;
        }
        let types = [gpu::DX11_VERTEX_SM40, gpu::DX11_VERTEX_SM50];
        let vertex = shader::pick_variant(&mono, "vertex", &types, enabled)?;
        let types = [gpu::DX11_PIXEL_SM40, gpu::DX11_PIXEL_SM50];
        let fragment = shader::pick_variant(&mono, "fragment", &types, enabled)?;
        // a build without the variant has no shadows either
        if ![vertex, fragment]
            .iter()
            .any(|v| v.keywords.iter().any(|k| k == "SHADOWS_CUBE"))
        {
            return None;
        }
        let key = (r, vertex.blob_index, fragment.blob_index);
        if let Some(index) = self.index.get(&key) {
            return Some(*index);
        }
        self.programs.push(Program {
            shader: desc.name.clone(),
            vertex: stage(pass, blob, vertex)?,
            fragment: stage(pass, blob, fragment)?,
        });
        self.index.insert(key, self.programs.len() - 1);
        Some(self.programs.len() - 1)
    }

    /// The JSON for the viewer; empty without shadows.
    pub fn convert(self) -> String {
        if self.places.is_empty() {
            return String::new();
        }
        let programs: Vec<Json> = self
            .programs
            .iter()
            .map(
                |Program {
                     shader,
                     vertex,
                     fragment,
                 }| {
                    let converted = convert_dxbc(
                        &vertex.code,
                        &fragment.code,
                        &vertex.params,
                        &fragment.params,
                    )
                    .map_err(|e| e.to_string())
                    .and_then(|c| {
                        Ok((
                            glsl::program(&c.vertex_wgsl, &c.fragment_wgsl)?,
                            c.reflection,
                        ))
                    });
                    let (glsl, reflection) = converted
                        .unwrap_or_else(|error| (json!({ "error": error }), Default::default()));
                    json!({ "shader": shader, "glsl": glsl, "reflection": reflection })
                },
            )
            .collect();
        json!({ "programs": programs, "materials": self.materials, "places": self.places })
            .to_string()
    }
}
