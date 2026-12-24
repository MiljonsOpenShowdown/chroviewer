// SPDX-License-Identifier: GPL-3.0-or-later
//! What bsr-vivify does not draw, as renderers with a mesh: SpriteRenderer and TextMesh. Their materials mostly have
//! shaders of Unity that are in no bundle.

use std::collections::HashMap;

use bsr_vivify::assets::{MaterialData, Prefab};
use bsr_vivify::pack::{Blob, PackTables, PackWriter, Request, VERTEX_STRIDE};
use bsr_vivify::{class, crc32, AssetBundle, ObjRef, Value};
use serde_json::{json, Value as Json};

use crate::components::need;
use crate::sprites::sprite;
use crate::text_mesh::{Font, Quad, Text};
use crate::{container, glsl};

pub const SPRITE_RENDERER: i32 = 212;

/// Sprites/Default and GUI/Text Shader, without the options that a sprite cannot switch on in a map.
const VERTEX: &str = "@group(0) @binding(0) var<uniform> vivify_frame: vec4<f32>;
struct PerDraw { object: mat4x4<f32> }
@group(0) @binding(3) var<uniform> per_draw: PerDraw;
struct PerFrame { view_projection: mat4x4<f32> }
@group(0) @binding(4) var<uniform> per_frame: PerFrame;
struct Own { color: vec4<f32>, renderer_color: vec4<f32>, main_st: vec4<f32> }
@group(0) @binding(5) var<uniform> own: Own;
struct Out {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
    @location(1) uv: vec2<f32>,
}
@vertex
fn main(@location(0) position: vec3<f32>, @location(3) color: vec4<f32>, @location(4) uv: vec2<f32>) -> Out {
    var out: Out;
    out.position = per_frame.view_projection * (per_draw.object * vec4<f32>(position, 1.0));
    out.position.y = -out.position.y * vivify_frame.y;
    out.color = color * own.color * own.renderer_color;
    out.uv = uv * own.main_st.xy + own.main_st.zw;
    return out;
}
";
const FRAGMENT: &str = "@group(0) @binding(6) var main_texture: texture_2d<f32>;
@group(0) @binding(7) var main_sampler: sampler;
@fragment
fn main(@location(0) color: vec4<f32>, @location(1) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let texel = textureSample(main_texture, main_sampler, uv);
";
const SPRITE_COLOR: &str = "    let c = texel * color;
    return vec4<f32>(c.rgb * c.a, c.a);
}
";
const TEXT_COLOR: &str = "    return vec4<f32>(color.rgb, color.a * texel.a);
}
";

#[derive(Clone, Copy, PartialEq)]
enum BuiltIn {
    Sprite,
    Text,
}

enum Material {
    BuiltIn {
        shader: BuiltIn,
        name: String,
        queue: i64,
        color: [f32; 4],
        /// Of the main texture: scale, offset
        place: [[f32; 2]; 2],
    },
    Bundle(ObjRef),
}

#[derive(Clone, Copy)]
enum Texture {
    Bundle(ObjRef),
    /// A place in `atlases`
    Atlas(usize),
}

#[derive(Default)]
struct Mesh {
    /// position, linear colour, uv
    vertices: Vec<([f32; 3], [f32; 4], [f32; 2])>,
    indices: Vec<u32>,
}

struct Renderer {
    enabled: bool,
    cast_shadows: i64,
    receive_shadows: bool,
    materials: Vec<Material>,
}

/// A component that can be drawn; without a mesh it shows nothing in Unity either.
struct Drawn {
    prefab: String,
    node: usize,
    class: i32,
    label: String,
    /// _RendererColor, in gamma space
    color: [f32; 4],
    renderer: Renderer,
    mesh: Option<(Mesh, Texture)>,
}

#[derive(Default)]
pub struct Renderers {
    drawn: Vec<Drawn>,
    /// (width, height, texels)
    atlases: Vec<(usize, usize, Blob)>,
    /// The font textures without texels, which the converter complains about.
    empty: Vec<ObjRef>,
    /// What is not drawn, and why.
    pub log: Vec<String>,
}

/// As vertices have it: Unity converts the colours of these components itself.
pub fn linear([r, g, b, a]: [f32; 4]) -> [f32; 4] {
    let channel = |c: f32| match c {
        c if c <= 0.04045 => c / 12.92,
        c => ((c + 0.055) / 1.055).powf(2.4),
    };
    [channel(r), channel(g), channel(b), a]
}

/// The target and component of a curve on a SpriteRenderer.
pub fn sprite_curve(attribute: u32) -> Option<(Json, usize)> {
    if attribute == crc32(b"m_Enabled") {
        return Some((json!("RendererEnabled"), 0));
    }
    let channels = ["m_Color.r", "m_Color.g", "m_Color.b", "m_Color.a"];
    let channel = channels
        .iter()
        .position(|name| crc32(name.as_bytes()) == attribute)?;
    Some((json!({ "MaterialColor": "_RendererColor" }), channel))
}

/// The path id in one of the two files of Unity, which are in no bundle.
fn built_in(bundle: &AssetBundle, file: usize, reference: &Value) -> Option<i64> {
    let (index, path_id) = reference.pptr();
    let external = usize::try_from(index).ok()?.checked_sub(1)?;
    let path = &bundle.files[file].1.externals.get(external)?.path;
    let path = path.to_ascii_lowercase();
    (path.contains("unity_builtin_extra") || path.contains("unity default resources"))
        .then_some(path_id)
}

fn material(bundle: &AssetBundle, file: usize, reference: &Value) -> Result<Material, String> {
    let default = |shader, name: &str| Material::BuiltIn {
        shader,
        name: name.into(),
        queue: 3000,
        color: [1.0; 4],
        place: [[1.0; 2], [0.0; 2]],
    };
    let Some(r) = bundle.resolve(file, reference) else {
        return match built_in(bundle, file, reference) {
            Some(10754) => Ok(default(BuiltIn::Sprite, "Sprites-Default")),
            Some(10100) => Ok(default(BuiltIn::Text, "Font Material")),
            _ => Err("its material is not in the bundle".into()),
        };
    };
    let data = MaterialData::load(bundle, r).map_err(|e| e.to_string())?;
    if data.shader.is_some() {
        return Ok(Material::Bundle(r));
    }
    let value = bundle.read(r).map_err(|e| e.to_string())?;
    let shader = match built_in(bundle, r.0, need(&value, "m_Shader")?) {
        Some(10753) => BuiltIn::Sprite,
        Some(10101) => BuiltIn::Text,
        Some(id) => return Err(format!("built-in shader {id} of its material is not known")),
        None => return Err("its material has no shader".into()),
    };
    let texture = data.textures.iter().find(|(name, _)| name == "_MainTex");
    Ok(Material::BuiltIn {
        shader,
        queue: match data.render_queue {
            queue if queue >= 0 => queue,
            _ => 3000,
        },
        color: data.color("_Color").unwrap_or([1.0; 4]),
        // the sprite shader does not read it
        place: match texture {
            Some((_, own)) if shader == BuiltIn::Text => [own.scale, own.offset],
            _ => [[1.0; 2], [0.0; 2]],
        },
        name: data.name,
    })
}

impl Renderer {
    fn read(bundle: &AssetBundle, r: ObjRef, value: &Value) -> Result<Renderer, String> {
        let materials = need(value, "m_Materials")?.as_array().iter();
        Ok(Renderer {
            enabled: need(value, "m_Enabled")?.as_i64() != 0,
            cast_shadows: value.int("m_CastShadows"),
            receive_shadows: value.int("m_ReceiveShadows") != 0,
            materials: materials
                .map(|p| material(bundle, r.0, p))
                .collect::<Result<_, _>>()?,
        })
    }
}

/// A TextMesh with the MeshRenderer that shows it.
struct PendingText {
    drawn: Drawn,
    text: Text,
}

impl Renderers {
    /// Never fails: what cannot be drawn is in `log`.
    pub fn read(
        &mut self,
        bundle: &AssetBundle,
        prefabs: &[(&String, Prefab)],
        writer: &mut PackWriter,
    ) {
        let mut fonts: HashMap<Option<ObjRef>, (Result<Font, String>, Vec<PendingText>)> =
            HashMap::new();
        for (prefab, own) in prefabs {
            for (index, node) in own.nodes.iter().enumerate() {
                for &(class, r) in &node.components {
                    let kind = match class {
                        SPRITE_RENDERER => "sprite",
                        class::TEXT_MESH => "text",
                        _ => continue,
                    };
                    let label = format!("{kind} {:?} in {prefab}", node.name);
                    let drawn = |renderer, color, mesh| Drawn {
                        prefab: prefab.to_string(),
                        node: index,
                        class,
                        label: label.clone(),
                        color,
                        renderer,
                        mesh,
                    };
                    let mut read = || -> Result<(), String> {
                        let value = bundle.read(r).map_err(|e| e.to_string())?;
                        if class == SPRITE_RENDERER {
                            let renderer = Renderer::read(bundle, r, &value)?;
                            let color = need(&value, "m_Color")?.color();
                            let mesh = sprite(bundle, r, &value)?.map(|sprite| {
                                let vertices = sprite.positions.iter().zip(&sprite.uvs);
                                let mesh = Mesh {
                                    vertices: vertices
                                        .map(|(&[x, y], &uv)| ([x, y, 0.0], linear(color), uv))
                                        .collect(),
                                    indices: sprite.indices,
                                };
                                (mesh, Texture::Bundle(sprite.texture))
                            });
                            self.drawn.push(drawn(renderer, color, mesh));
                            return Ok(());
                        }
                        let mut others = node.components.iter();
                        let own = others.find(|(class, _)| *class == class::MESH_RENDERER);
                        let &(_, own) = own.ok_or("it has no MeshRenderer")?;
                        let shown = bundle.read(own).map_err(|e| e.to_string())?;
                        let renderer = Renderer::read(bundle, own, &shown)?;
                        let font = value.get("m_Font").and_then(|p| bundle.resolve(r.0, p));
                        let (font, texts) = fonts.entry(font).or_insert_with(|| {
                            let read = font.map_or_else(
                                || Ok(Font::built_in()),
                                |font| Font::read(bundle, font),
                            );
                            (read, Vec::new())
                        });
                        let text = Text::read(&value, font.as_ref().map_err(|e| e.clone())?)?;
                        let drawn = drawn(renderer, [1.0; 4], None);
                        texts.push(PendingText { drawn, text });
                        Ok(())
                    };
                    if let Err(e) = read() {
                        self.log.push(format!("{label}: {e}"));
                    }
                }
            }
        }
        // the order of a map is not the same in every run
        let mut fonts: Vec<_> = fonts.into_iter().collect();
        fonts.sort_by_key(|(r, _)| *r);
        for (_, (font, texts)) in fonts {
            if let Ok(font) = font {
                self.texts(font, texts, writer);
            }
        }
    }

    fn texts(&mut self, mut font: Font, pending: Vec<PendingText>, writer: &mut PackWriter) {
        let (drawn, texts): (Vec<Drawn>, Vec<Text>) =
            pending.into_iter().map(|p| (p.drawn, p.text)).unzip();
        let texture = match font.rasterize(&texts) {
            Ok(Some(atlas)) => {
                self.empty.extend(font.texture);
                self.atlases
                    .push((atlas.width, atlas.height, writer.blob(&atlas.texels)));
                Ok(Texture::Atlas(self.atlases.len() - 1))
            }
            Ok(None) => font
                .texture
                .map(Texture::Bundle)
                .ok_or_else(|| "its font texture is not in the bundle".into()),
            Err(e) => Err(e),
        };
        for (mut drawn, text) in drawn.into_iter().zip(texts) {
            let texture = match &texture {
                Ok(texture) => *texture,
                Err(e) => {
                    self.log.push(format!("{}: {e}", drawn.label));
                    continue;
                }
            };
            let (quads, missing) = text.quads(&font);
            if !missing.is_empty() {
                self.log
                    .push(format!("{}: no glyph for {missing:?}", drawn.label));
            }
            if !quads.is_empty() {
                drawn.mesh = Some((quad_mesh(&quads), texture));
            }
            self.drawn.push(drawn);
        }
    }

    /// The materials and textures of the bundle that are needed, by the names they get.
    fn wanted(&self) -> (Vec<(String, ObjRef)>, Vec<(String, ObjRef)>) {
        let mut materials = Vec::new();
        let mut textures = Vec::new();
        for drawn in self.drawn.iter().filter(|drawn| drawn.mesh.is_some()) {
            for material in &drawn.renderer.materials {
                if let Material::Bundle(r) = material {
                    materials.push(*r);
                }
            }
            if let Some((_, Texture::Bundle(r))) = drawn.mesh {
                textures.push(r);
            }
        }
        let named = |mut refs: Vec<ObjRef>, kind: char| {
            refs.sort();
            refs.dedup();
            let names = refs.into_iter().enumerate();
            names.map(|(i, r)| (format!("#{kind}{i}"), r)).collect()
        };
        (named(materials, 'm'), named(textures, 't'))
    }

    /// The bundle and the request with those names; None when nothing is needed or the bundle cannot have them.
    pub fn name_assets(&self, windows: &[u8], request: &Request) -> Option<(Vec<u8>, Request)> {
        let (materials, textures) = self.wanted();
        let objects = [&materials[..], &textures[..]].concat();
        if objects.is_empty() {
            return None;
        }
        let bundle = container::with_names(windows, &objects).ok()?;
        let mut request = request.clone();
        request.materials.extend(materials.into_iter().map(|m| m.0));
        request.textures.extend(textures.into_iter().map(|t| t.0));
        Some((bundle, request))
    }

    /// The JSON for the viewer, None without such components; what is not drawn goes to `log`. The indices go on where
    /// the pack's tables end. `blob` gives a blob of the writer its place.
    pub fn finish(
        &mut self,
        tables: &PackTables,
        writer: &mut PackWriter,
        blob: &dyn Fn(Blob) -> Json,
    ) -> Option<Json> {
        if self.drawn.is_empty() {
            return None;
        }
        let (materials, textures) = self.wanted();
        let find = |names: &[(String, ObjRef)], r: &ObjRef| {
            let own = names.iter().find(|(_, own)| own == r);
            own.map(|(name, _)| name.clone()).unwrap_or_default()
        };
        let mut meshes = Vec::new();
        let mut own_materials: Vec<Json> = Vec::new();
        let mut renderers = Vec::new();
        for drawn in &self.drawn {
            let Some((mesh, texture)) = &drawn.mesh else {
                renderers.push(json!([drawn.prefab, drawn.node, drawn.class, null]));
                continue;
            };
            let texture = match texture {
                Texture::Atlas(index) => Some(tables.textures.len() + index),
                Texture::Bundle(r) => tables.texture_names.get(&find(&textures, r)).copied(),
            };
            let Some(texture) = texture else {
                self.log
                    .push(format!("{}: its texture is not converted", drawn.label));
                continue;
            };
            let mut slots = Vec::new();
            for material in &drawn.renderer.materials {
                let value = match material {
                    Material::Bundle(r) => {
                        let index = tables.material_names.get(&find(&materials, r));
                        index.and_then(|&index| copied(tables, index, texture))
                    }
                    own => built_in_material(tables, own, texture, drawn.color),
                };
                let Some(value) = value else { continue };
                let known = own_materials.iter().position(|own| *own == value);
                let index = known.unwrap_or_else(|| {
                    own_materials.push(value);
                    own_materials.len() - 1
                });
                slots.push(tables.materials.len() + index);
            }
            if slots.len() < drawn.renderer.materials.len() || slots.is_empty() {
                self.log
                    .push(format!("{}: its material is not converted", drawn.label));
                continue;
            }
            // the built-in shaders get the colour of a sprite from the material, where animations can write it
            let own = &drawn.renderer.materials;
            let tinted = own.iter().any(|m| matches!(m, Material::Bundle(_)));
            let white = drawn.class == SPRITE_RENDERER && !tinted;
            let vertices = writer.blob(&vertex_bytes(mesh, white));
            let indices: Vec<u8> = mesh.indices.iter().flat_map(|i| i.to_le_bytes()).collect();
            let indices = writer.blob(&indices);
            meshes.push(json!({
                "name": drawn.label,
                "vertex_count": mesh.vertices.len(),
                "vertices": blob(vertices),
                "indices": blob(indices),
                "submeshes": [[0, mesh.indices.len(), 0]],
                "points": [false],
            }));
            renderers.push(json!([drawn.prefab, drawn.node, drawn.class, {
                "mesh": { "Bundle": tables.meshes.len() + meshes.len() - 1 },
                "materials": slots,
                "kind": "mesh",
                "enabled": drawn.renderer.enabled,
                "skinned": null,
                "cast_shadows": drawn.renderer.cast_shadows,
                "receive_shadows": drawn.renderer.receive_shadows,
            }]));
        }
        let atlases: Vec<Json> = self
            .atlases
            .iter()
            .map(|&(width, height, texels)| {
                let level = json!({ "face": 0, "level": 0, "width": width, "height": height,
                    "bytes_per_row": width * 4, "rows": height, "data": blob(texels) });
                json!({ "name": "font texture", "width": width, "height": height, "faces": 1, "layers": 0,
                    "mips": 1, "format": "Rgba8", "srgb": false, "filter": 1, "wrap_u": 1, "wrap_v": 1,
                    "aniso": 1, "levels": [level], "render_target": null })
            })
            .collect();
        let empty: Vec<String> = self
            .empty
            .iter()
            .map(|r| format!("texture {r:?}: "))
            .collect();
        Some(json!({
            "programs": [program(BuiltIn::Sprite), program(BuiltIn::Text)],
            "shaders": [shader(BuiltIn::Sprite), shader(BuiltIn::Text)],
            "textures": atlases,
            "materials": own_materials,
            "meshes": meshes,
            "renderers": renderers,
            "empty": empty,
        }))
    }
}

fn quad_mesh(quads: &[Quad]) -> Mesh {
    let mut mesh = Mesh::default();
    for quad in quads {
        let first = mesh.vertices.len() as u32;
        for (&position, &uv) in quad.positions.iter().zip(&quad.uvs) {
            mesh.vertices.push((position, quad.color, uv));
        }
        // clockwise from the front
        mesh.indices.extend([0, 1, 2, 2, 3, 0].map(|i| first + i));
    }
    mesh
}

fn vertex_bytes(mesh: &Mesh, white: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(mesh.vertices.len() * VERTEX_STRIDE as usize);
    for (position, color, uv) in &mesh.vertices {
        let mut vertex = [0f32; VERTEX_STRIDE as usize / 4];
        vertex[..3].copy_from_slice(position);
        // normal and tangent
        vertex[3..10].copy_from_slice(&[0.0, 0.0, -1.0, 1.0, 0.0, 0.0, -1.0]);
        vertex[10..14].copy_from_slice(if white { &[1.0; 4] } else { color });
        vertex[14..16].copy_from_slice(uv);
        // w of each UV set
        vertex[17..].iter_mut().step_by(4).for_each(|w| *w = 1.0);
        out.extend(vertex.iter().flat_map(|v| v.to_le_bytes()));
    }
    out
}

/// A copy of a material of the pack: Unity gives each renderer its own main texture.
fn copied(tables: &PackTables, index: usize, texture: usize) -> Option<Json> {
    let mut material = tables.materials.get(index)?.clone();
    match material.textures.iter_mut().find(|t| t.name == "_MainTex") {
        Some(own) => own.texture = Some(texture),
        None => material.textures.push(bsr_vivify::pack::TextureBinding {
            name: "_MainTex".into(),
            texture: Some(texture),
            scale: [1.0; 2],
            offset: [0.0; 2],
        }),
    }
    let mut value = serde_json::to_value(material).ok()?;
    // reported for the material itself
    value["problem"] = Json::Null;
    value["source"] = json!(index);
    Some(value)
}

fn built_in_material(
    tables: &PackTables,
    material: &Material,
    texture: usize,
    renderer_color: [f32; 4],
) -> Option<Json> {
    let Material::BuiltIn {
        shader,
        name,
        queue,
        color,
        place: [scale, offset],
    } = material
    else {
        return None;
    };
    let index = *shader as usize;
    // BlendMode: 1 One, 5 SrcAlpha, 10 OneMinusSrcAlpha. CompareFunction: 4 LessEqual, 8 Always
    let (from, ztest) = match shader {
        BuiltIn::Sprite => (1, 4),
        BuiltIn::Text => (5, 8),
    };
    Some(json!({
        "name": name,
        "shader": tables.shaders.len() + index,
        "queue": queue,
        "passes": [{
            "program": tables.programs.len() + index,
            "state": {
                "blend": [from, 10, from, 10, 0, 0],
                "color_mask": 15,
                "zwrite": false,
                "ztest": ztest,
                "cull": 0,
                "offset": [0, 0],
                "stencil": null,
            },
            "light_mode": "",
            "keywords": [],
            "variants": [],
        }],
        "textures": [{ "name": "_MainTex", "texture": texture, "scale": scale, "offset": offset }],
        "floats": [],
        "colors": [["_Color", color], ["_RendererColor", renderer_color]],
        "keywords": [],
        "switches": [],
        "problem": null,
    }))
}

fn shader_name(shader: BuiltIn) -> &'static str {
    match shader {
        BuiltIn::Sprite => "Sprites/Default",
        BuiltIn::Text => "GUI/Text Shader",
    }
}

fn shader(shader: BuiltIn) -> Json {
    // ShaderPropertyType: 0 Color, 4 Texture
    let property = |name: &str, kind: i64| {
        json!({ "name": name, "kind": kind, "default": [1, 1, 1, 1], "default_texture": "white",
            "tex_dim": if kind == 4 { 2 } else { 0 }, "flags": 0 })
    };
    json!({
        "name": shader_name(shader),
        "props": [property("_MainTex", 4), property("_Color", 0), property("_RendererColor", 0)],
    })
}

fn program(shader: BuiltIn) -> Json {
    let color = match shader {
        BuiltIn::Sprite => SPRITE_COLOR,
        BuiltIn::Text => TEXT_COLOR,
    };
    let glsl = glsl::program(VERTEX, &format!("{FRAGMENT}{color}"))
        .unwrap_or_else(|error| json!({ "error": error }));
    let member = |name: &str, offset: u32, components: u32| json!({ "name": name, "offset": offset, "kind": "f", "components": components, "count": 1, "stride": 0 });
    let block = |name: &str, binding: u32, size: u32, members: Vec<Json>| json!({ "name": name, "binding": binding, "size": size, "members": members, "vertex": true, "fragment": false });
    let input = |name: &str, location: u32, components: u32| json!({ "name": name, "location": location, "components": components, "kind": "f" });
    json!({
        "shader": shader_name(shader),
        "glsl": glsl,
        "reflection": {
            "blocks": [
                block("UnityPerDraw", 3, 64, vec![member("unity_ObjectToWorld", 0, 16)]),
                block("UnityPerFrame", 4, 64, vec![member("unity_MatrixVP", 0, 16)]),
                block("$Globals", 5, 48, vec![
                    member("_Color", 0, 4),
                    member("_RendererColor", 16, 4),
                    member("_MainTex_ST", 32, 4),
                ]),
            ],
            "textures": [{ "name": "_MainTex", "dim": "D2", "shadow": false, "texture_binding": 6,
                "sampler_binding": 7, "kind": "f" }],
            "inputs": [input("in_POSITION0", 0, 3), input("in_COLOR0", 3, 4), input("in_TEXCOORD0", 4, 2)],
            "samplers": [],
            "d3d": true,
            "geometry": null,
        },
    })
}
