// SPDX-License-Identifier: GPL-3.0-or-later
//! What the pack of bsr-vivify lacks of the prefabs of a bundle, by the pack's indices.

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

use bsr_vivify::assets::{MaterialData, Prefab};
use bsr_vivify::pack::{Blob, PackTables, PackWriter, Request};
use bsr_vivify::{class, keep_drawable, keep_serialized, AssetBundle, ObjRef, Value};
use serde_json::{json, Map, Value as Json};

use crate::point_shadows::PointShadows;
use crate::renderers::{sprite_curve, Renderers, SPRITE_RENDERER};

const LOD_GROUP: i32 = 205;
const CANVAS_RENDERER: i32 = 222;

/// BindingCustomType of a blend shape weight; the attribute is the CRC-32 of the shape's name.
const BLEND_SHAPE: i64 = 20;
/// Of a material property: the converter reads those of every renderer.
const MATERIAL_PROPERTY: i64 = 22;

/// The game's sorting layer above Default. Unity takes an id that the game lacks as Default.
const OVERLAY_LAYER: i64 = 397_723_049;

/// Floats per vertex of a blend shape frame: the vertex index (u32), then what it adds to position, normal, tangent.
const SHAPE_STRIDE: usize = 10;

/// Per layer and state of a controller: its clip.
type StateClips = Vec<Vec<Option<ObjRef>>>;

struct Clip {
    root_motion: Json,
    /// (path, target, component, keys)
    curves: Vec<(u32, Json, usize, Blob)>,
}

struct Shapes {
    channels: Json,
    vertices: Blob,
}

struct Controller {
    clips: StateClips,
    masks: Vec<Json>,
}

/// Read next to the converter, which keeps its own copy of the bundle to itself.
#[derive(Default)]
pub struct Components {
    /// (prefab, node, properties)
    nodes: Vec<(String, usize, Map<String, Json>)>,
    /// The controller of an Animator, by (prefab, node).
    animators: Vec<(String, usize, ObjRef)>,
    controllers: HashMap<ObjRef, Controller>,
    clips: HashMap<ObjRef, Clip>,
    /// By path id, as the pack has them.
    avatars: BTreeMap<i64, Json>,
    shape_index: HashMap<ObjRef, Option<usize>>,
    shapes: Vec<Shapes>,
    /// TextMeshPro texts that draw with their font's material: (prefab, node, material, atlas)
    fonts: Vec<(String, usize, Json, (i64, i64, Blob))>,
    pub renderers: Renderers,
    writer: PackWriter,
    /// The objects that were not read, and why. The conversion goes on without them.
    failed: Vec<String>,
}

pub fn need<'a>(value: &'a Value, path: &str) -> Result<&'a Value, String> {
    value.path(path).ok_or_else(|| format!("no {path}"))
}

fn finite(value: f64) -> Result<f64, String> {
    value
        .is_finite()
        .then_some(value)
        .ok_or_else(|| "a number is not finite".into())
}

/// Unity's runtime arrays wrap some elements in `data`.
fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn floats(value: Option<&Value>) -> Vec<f32> {
    match value {
        Some(Value::Floats(floats)) => floats.clone(),
        Some(Value::Array(values)) => values.iter().map(|v| v.as_f64() as f32).collect(),
        _ => Vec::new(),
    }
}

/// The texels of a TextMeshPro font atlas (Alpha8) as RGBA8, rows from the bottom as Unity has them.
fn atlas_texels(windows: &[u8], texture: &Value) -> Result<(i64, i64, Vec<u8>), String> {
    let (width, height) = (texture.int("m_Width"), texture.int("m_Height"));
    let format = texture.int("m_TextureFormat");
    if format != 1 {
        return Err(format!("font atlas of texture format {format}"));
    }
    let size = usize::try_from(width.saturating_mul(height)).map_err(|e| e.to_string())?;
    let alpha = texture.bytes("image data");
    let streamed;
    let alpha = if alpha.is_empty() {
        // a static atlas lies in the .resS, which is not read otherwise
        let stream = need(texture, "m_StreamData")?;
        let at = usize::try_from(stream.int("offset")).map_err(|e| e.to_string())?;
        streamed =
            AssetBundle::parse_nodes(windows, &keep_drawable).map_err(|e| e.to_string())?;
        streamed
            .bundle
            .resource(stream.string("path"))
            .and_then(|data| data.get(at..)?.get(..size))
    } else {
        alpha.get(..size)
    };
    let alpha = alpha.ok_or("font atlas without its texels")?;
    let texels = alpha.iter().flat_map(|&a| [255, 255, 255, a]).collect();
    Ok((width, height, texels))
}

/// `node_of`: the prefab's node with a renderer.
fn lod_group(group: &Value, node_of: &dyn Fn(&Value) -> Option<usize>) -> Result<Json, String> {
    let levels = need(group, "m_LODs")?
        .as_array()
        .iter()
        .map(|level| {
            let nodes: Vec<usize> = level
                .array("renderers")
                .iter()
                .filter_map(|r| r.get("renderer").and_then(node_of))
                .collect();
            let height = finite(need(level, "screenRelativeHeight")?.as_f64())?;
            Ok(json!({ "height": height, "nodes": nodes }))
        })
        .collect::<Result<Vec<Json>, String>>()?;
    let center = need(group, "m_LocalReferencePoint")?.vec3();
    for value in center {
        finite(value.into())?;
    }
    Ok(json!({
        "enabled": need(group, "m_Enabled")?.as_i64() != 0,
        "center": center,
        "size": finite(need(group, "m_Size")?.as_f64())?,
        "fades": group.int("m_FadeMode") != 0,
        "levels": levels,
    }))
}

fn sorting(renderer: &Value) -> Result<Option<[i64; 2]>, String> {
    let layer = (need(renderer, "m_SortingLayerID")?.as_i64() == OVERLAY_LAYER) as i64;
    let order = need(renderer, "m_SortingOrder")?.as_i64();
    Ok((layer != 0 || order != 0).then_some([layer, order]))
}

fn range(first: i64, count: i64, len: usize) -> Result<Range<usize>, String> {
    let first = usize::try_from(first).ok();
    let end = first.and_then(|first| first.checked_add(usize::try_from(count).ok()?));
    match (first, end) {
        (Some(first), Some(end)) if end <= len => Ok(first..end),
        _ => Err("a range is past the end of its array".into()),
    }
}

/// (Channels, vertices) of a mesh's m_Shapes; None without channels.
fn blend_shapes(shapes: &Value) -> Result<Option<(Json, Vec<u8>)>, String> {
    let channels = need(shapes, "channels")?.as_array();
    if channels.is_empty() {
        return Ok(None);
    }
    let weights = floats(shapes.get("fullWeights"));
    let frames = shapes.array("shapes");
    let list = shapes.array("vertices");
    let channels = channels
        .iter()
        .map(|channel| {
            let (first, count) = (channel.int("frameIndex"), channel.int("frameCount"));
            let own = range(first, count, frames.len().min(weights.len()))?;
            let own = frames[own.clone()]
                .iter()
                .zip(&weights[own])
                .map(|(frame, &weight)| {
                    let (first, count) = (frame.int("firstVertex"), frame.int("vertexCount"));
                    range(first, count, list.len())?;
                    Ok(json!({ "weight": weight, "first": first, "count": count }))
                })
                .collect::<Result<Vec<Json>, String>>()?;
            Ok(json!({ "hash": channel.int("nameHash") as u32, "frames": own }))
        })
        .collect::<Result<Vec<Json>, String>>()?;
    let mut vertices = Vec::with_capacity(list.len() * SHAPE_STRIDE * 4);
    for vertex in list {
        vertices.extend_from_slice(&(vertex.int("index") as u32).to_le_bytes());
        for key in ["vertex", "normal", "tangent"] {
            for value in vertex.get(key).map_or([0.0; 3], |v| v.vec3()) {
                vertices.extend_from_slice(&value.to_le_bytes());
            }
        }
    }
    Ok(Some((json!(channels), vertices)))
}

/// The keys of some curves of a clip, as bsr-vivify writes them: time and the cubic a, b, c, d.
fn curve_keys(clip: &Value, wanted: &[usize]) -> Result<Vec<Vec<f32>>, String> {
    let mut out = vec![Vec::new(); wanted.len()];
    let slot = |curve: usize| wanted.iter().position(|&w| w == curve);
    let count = |part: &Value, key: &str| {
        usize::try_from(part.int(key)).map_err(|_| format!("{key} is out of range"))
    };
    let streamed = need(clip, "m_StreamedClip")?;
    let words = streamed.words("data");
    let mut rest = &words[..];
    while let [time, keys, after @ ..] = rest {
        let len = (*keys as usize).saturating_mul(5);
        let keys = after.get(..len).ok_or("a streamed clip is truncated")?;
        for key in keys.chunks_exact(5) {
            if let Some(slot) = slot(key[0] as usize) {
                out[slot].push(f32::from_bits(*time));
                out[slot].extend(key[1..].iter().map(|&word| f32::from_bits(word)));
            }
        }
        rest = &after[len..];
    }
    let first = count(streamed, "curveCount")?;
    let dense = need(clip, "m_DenseClip")?;
    let curves = count(dense, "m_CurveCount")?;
    let rate = dense.float("m_SampleRate").max(1e-3);
    let samples = floats(dense.get("m_SampleArray"));
    let frames = count(dense, "m_FrameCount")?;
    let size = curves.checked_mul(frames);
    if size.is_none_or(|size| size > samples.len()) {
        return Err("a dense clip is truncated".into());
    }
    for (keys, &curve) in out.iter_mut().zip(wanted) {
        let Some(own) = curve.checked_sub(first).filter(|&own| own < curves) else {
            continue;
        };
        let mut values = samples.iter().skip(own).step_by(curves).peekable();
        for frame in 0..frames {
            let Some(&value) = values.next() else { break };
            let next = **values.peek().unwrap_or(&&value);
            let time = dense.float("m_BeginTime") + frame as f32 / rate;
            keys.extend([time, 0.0, 0.0, (next - value) * rate, value]);
        }
    }
    let first = first.saturating_add(curves);
    let constants = floats(Some(need(clip, "m_ConstantClip.data")?));
    for (keys, &curve) in out.iter_mut().zip(wanted) {
        if let Some(&value) = curve.checked_sub(first).and_then(|i| constants.get(i)) {
            keys.extend([f32::NEG_INFINITY, 0.0, 0.0, 0.0, value]);
        }
    }
    Ok(out)
}

fn root_motion(muscle_clip: &Value) -> Result<Json, String> {
    let on = |key: &str| Ok::<_, String>(need(muscle_clip, key)?.as_i64() != 0);
    Ok(json!({
        "bake_orientation": on("m_LoopBlendOrientation")?,
        "bake_position_y": on("m_LoopBlendPositionY")?,
        "bake_position_xz": on("m_LoopBlendPositionXZ")?,
        "keep_original_orientation": on("m_KeepOriginalOrientation")?,
        "keep_original_position_y": on("m_KeepOriginalPositionY")?,
        "keep_original_position_xz": on("m_KeepOriginalPositionXZ")?,
        "height_from_feet": on("m_HeightFromFeet")?,
    }))
}

impl Components {
    /// Never fails: what does not read is in `failed`.
    pub fn read(windows: &[u8], request: &Request) -> (Components, PointShadows) {
        let mut out = Components::default();
        let bundle = match AssetBundle::parse_nodes(windows, &keep_serialized) {
            Ok(bundle) => bundle,
            Err(e) => {
                out.failed.push(format!("Windows bundle: {e}"));
                return (out, PointShadows::default());
            }
        };
        let mut prefabs = Vec::new();
        for name in &request.prefabs {
            let Some(root) = bundle.find(name) else {
                continue;
            };
            // the converter reports a prefab that does not read
            if let Ok(prefab) = Prefab::load(&bundle, root) {
                out.prefab(&bundle, name, &prefab);
                out.texts(windows, &bundle, name, &prefab);
                prefabs.push((name, prefab));
            }
        }
        out.renderers.read(&bundle, &prefabs, &mut out.writer);
        // without per-pixel lights nothing has a shadow of a point light
        let point_shadows = if request.pixel_lights {
            PointShadows::read(&bundle, &prefabs)
        } else {
            PointShadows::default()
        };
        (out, point_shadows)
    }

    /// What `read` gives; an error is noted for the object.
    fn note<T>(&mut self, kind: &str, r: ObjRef, read: Result<T, String>) -> Option<T> {
        read.map_err(|e| {
            let line = format!("{kind} {r:?}: {e}");
            if !self.failed.contains(&line) {
                self.failed.push(line);
            }
        })
        .ok()
    }

    /// TextMeshPro.LoadFontAsset: a shared material whose _MainTex is not the font's atlas gives way to
    /// the font asset's material. The text's UVs are those of that atlas; the converter keeps the
    /// shared one.
    fn texts(&mut self, windows: &[u8], bundle: &AssetBundle, name: &str, prefab: &Prefab) {
        for (index, node) in prefab.nodes.iter().enumerate() {
            for &(class, r) in &node.components {
                if class != class::MONO_BEHAVIOUR {
                    continue;
                }
                // what is not a TextMeshPro with a font is left to the converter
                let Ok(text) = bundle.read(r) else {
                    continue;
                };
                if text.get("m_fontAsset").is_none() {
                    continue;
                }
                let read = self.font_material(windows, bundle, r, &text);
                if let Some(Some((material, atlas))) = self.note("text", r, read) {
                    self.fonts.push((name.into(), index, material, atlas));
                }
            }
        }
    }

    fn font_material(
        &mut self,
        windows: &[u8],
        bundle: &AssetBundle,
        r: ObjRef,
        text: &Value,
    ) -> Result<Option<(Json, (i64, i64, Blob))>, String> {
        let read = |r: ObjRef| bundle.read(r).map_err(|e| e.to_string());
        let resolve =
            |file: usize, value: Option<&Value>| value.and_then(|p| bundle.resolve(file, p));
        let Some(font_at) = resolve(r.0, text.get("m_fontAsset")) else {
            return Ok(None);
        };
        let font = read(font_at)?;
        let atlas = resolve(font_at.0, font.array("m_AtlasTextures").first())
            .or_else(|| resolve(font_at.0, font.get("atlas")));
        let (Some(atlas), Some(own)) = (atlas, resolve(font_at.0, font.get("material"))) else {
            return Ok(None);
        };
        let load = |r: ObjRef| MaterialData::load(bundle, r).map_err(|e| e.to_string());
        let main_texture = |material: &MaterialData| {
            let found = material.textures.iter().find(|(n, _)| n == "_MainTex");
            found.and_then(|(_, binding)| binding.texture)
        };
        let shared = resolve(r.0, text.get("m_sharedMaterial"))
            .map(load)
            .transpose()?;
        if shared.as_ref().and_then(main_texture) == Some(atlas) {
            return Ok(None);
        }
        let own = load(own)?;
        // the converter has the shared material's programs
        if shared.is_some_and(|s| s.shader != own.shader || s.keywords != own.keywords) {
            return Err("the font's material has another shader than the text's".into());
        }
        let (width, height, texels) = atlas_texels(windows, &read(atlas)?)?;
        let material = json!({ "floats": own.floats, "colors": own.colors });
        Ok(Some((material, (width, height, self.writer.blob(&texels)))))
    }

    fn prefab(&mut self, bundle: &AssetBundle, name: &str, prefab: &Prefab) {
        let node_of: HashMap<ObjRef, usize> = prefab
            .nodes
            .iter()
            .enumerate()
            .flat_map(|(i, node)| node.components.iter().map(move |&(_, r)| (r, i)))
            .collect();
        for (index, node) in prefab.nodes.iter().enumerate() {
            let has = |id: i32| node.components.iter().any(|&(class, _)| class == id);
            let mut found = Map::new();
            for &(class, r) in &node.components {
                match class {
                    class::MESH_RENDERER
                    | class::SKINNED_MESH_RENDERER
                    | class::PARTICLE_SYSTEM_RENDERER
                    | class::ANIMATOR
                    | SPRITE_RENDERER
                    | LOD_GROUP => {}
                    class::MONO_BEHAVIOUR if has(CANVAS_RENDERER) => {}
                    _ => continue,
                }
                let read = bundle.read(r).map_err(|e| e.to_string());
                let Some(value) = self.note(&format!("component of class {class}"), r, read) else {
                    continue;
                };
                let reference = |key: &str| value.get(key).and_then(|p| bundle.resolve(r.0, p));
                match class {
                    LOD_GROUP => {
                        let node = |p: &Value| node_of.get(&bundle.resolve(r.0, p)?).copied();
                        if let Some(lod) = self.note("LODGroup", r, lod_group(&value, &node)) {
                            found.insert("lod".into(), lod);
                        }
                    }
                    class::ANIMATOR => {
                        let applied = need(&value, "m_ApplyRootMotion").map(|v| v.as_i64() != 0);
                        if let Some(applied) = self.note("Animator", r, applied) {
                            found.insert("apply_root_motion".into(), json!(applied));
                        }
                        if let Some(controller) = reference("m_Controller") {
                            let read = self.controller(bundle, controller);
                            self.note("animator controller", controller, read);
                            self.animators.push((name.into(), index, controller));
                        }
                        if let Some(avatar) = reference("m_Avatar") {
                            let read = self.avatar(bundle, avatar);
                            self.note("avatar", avatar, read);
                        }
                    }
                    class::MONO_BEHAVIOUR => {
                        // the fields of UnityEngine.UI.Graphic
                        if value.get("m_RaycastTarget").is_none() || value.get("m_Color").is_none()
                        {
                            continue;
                        }
                        let script = reference("m_Script").and_then(|s| bundle.read(s).ok());
                        let class = script.as_ref().map_or("", |s| s.string("m_ClassName"));
                        // the converter's text
                        if class != "TextMeshPro" {
                            found.insert("graphic".into(), json!(class));
                        }
                    }
                    _ => {
                        if let Some(sorting) = self.note("renderer", r, sorting(&value)).flatten() {
                            found.insert("sorting".into(), json!(sorting));
                        }
                        let mesh =
                            reference("m_Mesh").filter(|_| class == class::SKINNED_MESH_RENDERER);
                        if let Some(shapes) = mesh.and_then(|mesh| self.blend_shapes(bundle, mesh))
                        {
                            let weights =
                                need(&value, "m_BlendShapeWeights").map(|w| floats(Some(w)));
                            let weights = self.note("renderer", r, weights).unwrap_or_default();
                            found.insert(
                                "shapes".into(),
                                json!({ "mesh": shapes, "weights": weights }),
                            );
                        }
                    }
                }
            }
            if !found.is_empty() {
                self.nodes.push((name.into(), index, found));
            }
        }
    }

    fn blend_shapes(&mut self, bundle: &AssetBundle, mesh: ObjRef) -> Option<usize> {
        if let Some(index) = self.shape_index.get(&mesh) {
            return *index;
        }
        let read = bundle
            .read(mesh)
            .map_err(|e| e.to_string())
            .and_then(|value| blend_shapes(need(&value, "m_Shapes")?));
        let shapes = self.note("mesh", mesh, read).flatten();
        let index = shapes.map(|(channels, vertices)| {
            let vertices = self.writer.blob(&vertices);
            self.shapes.push(Shapes { channels, vertices });
            self.shapes.len() - 1
        });
        self.shape_index.insert(mesh, index);
        index
    }

    fn avatar(&mut self, bundle: &AssetBundle, avatar: ObjRef) -> Result<(), String> {
        if self.avatars.contains_key(&avatar.1) {
            return Ok(());
        }
        let value = bundle.read(avatar).map_err(|e| e.to_string())?;
        let human = data(need(&value, "m_Avatar.m_Human")?);
        let twist = |key: &str| Ok::<_, String>(need(human, key)?.as_f64() as f32);
        let twist = json!({
            "arm": twist("m_ArmTwist")?,
            "forearm": twist("m_ForeArmTwist")?,
            "upper_leg": twist("m_UpperLegTwist")?,
            "leg": twist("m_LegTwist")?,
        });
        self.avatars.insert(avatar.1, twist);
        Ok(())
    }

    /// Goes through the layers and states as the converter does, so that both have the same indices.
    fn controller(&mut self, bundle: &AssetBundle, controller: ObjRef) -> Result<(), String> {
        if self.controllers.contains_key(&controller) {
            return Ok(());
        }
        let value = bundle.read(controller).map_err(|e| e.to_string())?;
        let constant = need(&value, "m_Controller")?;
        let clips: Vec<Option<ObjRef>> = value
            .array("m_AnimationClips")
            .iter()
            .map(|p| bundle.resolve(controller.0, p))
            .collect();
        let machines = constant.array("m_StateMachineArray");
        let mut read = Controller {
            clips: Vec::new(),
            masks: Vec::new(),
        };
        for layer in need(constant, "m_LayerArray")?.as_array().iter().map(data) {
            let machine = machines
                .get(layer.int("m_StateMachineIndex") as usize)
                .map(data);
            let Some(machine) = machine else { continue };
            let states = machine.array("m_StateConstantArray").iter().map(|state| {
                let id = data(state)
                    .array("m_BlendTreeConstantArray")
                    .iter()
                    .flat_map(|tree| data(tree).array("m_NodeArray"))
                    .map(|node| data(node).int("m_ClipID"))
                    .find(|id| (0..u32::MAX as i64).contains(id))?;
                clips.get(id as usize).copied().flatten()
            });
            read.clips.push(states.collect());
            let word = |i: usize| need(layer, &format!("m_BodyMask.word{i}")).map(|w| w.as_i64());
            let paths: Vec<(u32, f32)> = layer
                .get("m_SkeletonMask")
                .map_or(&[][..], |mask| data(mask).array("m_Data"))
                .iter()
                .map(|entry| (entry.int("m_PathHash") as u32, entry.float("m_Weight")))
                .collect();
            read.masks
                .push(json!({ "body": [word(0)?, word(1)?, word(2)?], "paths": paths }));
        }
        for clip in read.clips.iter().flatten().flatten() {
            let read = self.clip(bundle, *clip);
            self.note("animation clip", *clip, read);
        }
        self.controllers.insert(controller, read);
        Ok(())
    }

    fn clip(&mut self, bundle: &AssetBundle, clip: ObjRef) -> Result<(), String> {
        if self.clips.contains_key(&clip) {
            return Ok(());
        }
        let value = bundle.read(clip).map_err(|e| e.to_string())?;
        let muscle_clip = need(&value, "m_MuscleClip")?;
        let root_motion = root_motion(muscle_clip)?;
        let mut wanted = Vec::new();
        let mut names = Vec::new();
        let mut curve = 0;
        let bindings = value.path("m_ClipBindingConstant.genericBindings");
        for binding in bindings.map_or(&[][..], |b| b.as_array()) {
            let (class, attribute) = (binding.int("typeID"), binding.int("attribute"));
            let custom = binding.int("customType");
            let target = match class as i32 {
                class::SKINNED_MESH_RENDERER if custom == BLEND_SHAPE => {
                    Some((json!({ "BlendShape": attribute as u32 }), 0))
                }
                SPRITE_RENDERER | class::TEXT_MESH if custom != MATERIAL_PROPERTY => {
                    let sprite = class == SPRITE_RENDERER as i64 && binding.int("isPPtrCurve") == 0;
                    let known = sprite.then(|| sprite_curve(attribute as u32)).flatten();
                    if known.is_none() {
                        let kind = if class == SPRITE_RENDERER as i64 {
                            "SpriteRenderer"
                        } else {
                            "TextMesh"
                        };
                        let line = format!(
                            "clip {}: a property of a {kind} is not animated",
                            value.string("m_Name")
                        );
                        if !self.renderers.log.contains(&line) {
                            self.renderers.log.push(line);
                        }
                    }
                    known
                }
                _ => None,
            };
            if let Some((target, component)) = target {
                wanted.push(curve);
                names.push((binding.int("path") as u32, target, component));
            }
            curve += match (class as i32, attribute) {
                (class::TRANSFORM, 1 | 3 | 4) => 3,
                (class::TRANSFORM, 2) => 4,
                _ => 1,
            };
        }
        let keys = match muscle_clip.path("m_Clip.data") {
            Some(curves) if !wanted.is_empty() => {
                let keys = curve_keys(curves, &wanted);
                // the root motion does not need them
                self.note("animation clip", clip, keys).unwrap_or_default()
            }
            _ => Vec::new(),
        };
        let curves = names
            .into_iter()
            .zip(&keys)
            .filter(|(_, keys)| !keys.is_empty())
            .map(|((path, target, component), keys)| {
                (path, target, component, self.writer.floats(keys))
            })
            .collect();
        self.clips.insert(
            clip,
            Clip {
                root_motion,
                curves,
            },
        );
        Ok(())
    }

    /// The JSON for the viewer, and the bytes to put after the pack, whose data section is `data_len` long: the blobs are
    /// in the same space as the pack's.
    pub fn finish(mut self, tables: &PackTables, data_len: usize) -> (Json, Vec<u8>) {
        let start = data_len.next_multiple_of(4);
        let blob = |b: Blob| json!({ "offset": b.offset + start as u64, "len": b.len });
        let mut clips = BTreeMap::new();
        let mut masks = BTreeMap::new();
        for (prefab, node, controller) in &self.animators {
            let index = tables
                .prefabs
                .get(prefab)
                .and_then(|nodes| nodes.get(*node)?.animator.as_ref()?.controller);
            let (Some(index), Some(own)) = (index, self.controllers.get(controller)) else {
                continue;
            };
            let Some(controller) = tables.controllers.get(index) else {
                continue;
            };
            masks.insert(index, json!(own.masks));
            for (layer, refs) in controller.layers.iter().zip(&own.clips) {
                for (state, r) in layer.states.iter().zip(refs) {
                    let clip = r.and_then(|r| self.clips.get(&r));
                    let (Some(index), Some(clip)) = (state.clip, clip) else {
                        continue;
                    };
                    clips.entry(index).or_insert_with(|| {
                        let curves: Vec<Json> = clip
                            .curves
                            .iter()
                            .map(|(path, target, component, keys)| {
                                json!({ "path": path, "target": target, "comp": component, "keys": blob(*keys) })
                            })
                            .collect();
                        json!({ "root_motion": clip.root_motion, "curves": curves })
                    });
                }
            }
        }
        let twists: Vec<_> = tables
            .avatars
            .iter()
            .map(|a| self.avatars.get(&a.source))
            .collect();
        let shapes: Vec<Json> = self
            .shapes
            .iter()
            .map(|s| json!({ "channels": s.channels, "vertices": blob(s.vertices) }))
            .collect();
        let fonts: Vec<Json> = self
            .fonts
            .iter()
            .map(|(prefab, node, material, (width, height, data))| {
                let atlas = json!({ "width": width, "height": height, "data": blob(*data) });
                json!([prefab, node, material, atlas])
            })
            .collect();
        let drawn = self.renderers.finish(tables, &mut self.writer, &blob);
        let log: Vec<String> = self
            .failed
            .first()
            .map(|first| {
                let count = self.failed.len();
                format!("prefab components: {count} not read, first {first}")
            })
            .into_iter()
            .chain(self.renderers.log)
            .collect();
        let mut json = json!({
            "log": log,
            "nodes": self.nodes,
            "clips": clips.into_iter().collect::<Vec<_>>(),
            "masks": masks.into_iter().collect::<Vec<_>>(),
            "twists": twists,
            "shapes": shapes,
            "fonts": fonts,
        });
        if let Some(drawn) = drawn {
            json["drawn"] = drawn;
        }
        let mut bytes = vec![0; start - data_len];
        bytes.extend_from_slice(&self.writer.data);
        (json, bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn object(fields: &[(&str, Value)]) -> Value {
        Value::Obj(
            fields
                .iter()
                .map(|(name, value)| (name.to_string(), value.clone()))
                .collect(),
        )
    }

    fn reference(id: i64) -> Value {
        object(&[("m_FileID", Value::Int(0)), ("m_PathID", Value::Int(id))])
    }

    #[test]
    fn lod_groups_keep_the_nodes_of_their_renderers() {
        let level = |height: f64, ids: &[i64]| {
            let renderers = ids
                .iter()
                .map(|&id| object(&[("renderer", reference(id))]))
                .collect();
            object(&[
                ("screenRelativeHeight", Value::Float(height)),
                ("renderers", Value::Array(renderers)),
            ])
        };
        let group = object(&[
            (
                "m_LocalReferencePoint",
                object(&[
                    ("x", Value::Float(1.0)),
                    ("y", Value::Float(2.0)),
                    ("z", Value::Float(3.0)),
                ]),
            ),
            ("m_Size", Value::Float(4.0)),
            ("m_FadeMode", Value::Int(0)),
            (
                "m_LODs",
                Value::Array(vec![level(0.5, &[70, 71]), level(0.25, &[72, 99])]),
            ),
            ("m_Enabled", Value::UInt(1)),
        ]);
        // 99 is not in the prefab
        let node_of = |p: &Value| Some(p.pptr().1 as usize - 70).filter(|&node| node < 3);
        assert_eq!(
            lod_group(&group, &node_of),
            Ok(
                json!({ "enabled": true, "center": [1.0, 2.0, 3.0], "size": 4.0, "fades": false, "levels": [
                    { "height": 0.5, "nodes": [0, 1] },
                    { "height": 0.25, "nodes": [2] },
                ] })
            )
        );
    }

    #[test]
    fn broken_data_gives_a_line_in_the_log_and_no_panic() {
        let int = |value: i64| Value::Int(value);
        let array = |value: Value| Value::Array(vec![value]);
        assert!(lod_group(&object(&[]), &|_| None).is_err());
        // u32::MAX keys, then none; 2^31 - 1 frames, then one sample
        let streamed = object(&[("data", Value::Words(vec![0, u32::MAX, 0]))]);
        let dense = object(&[
            ("m_FrameCount", int(i32::MAX.into())),
            ("m_CurveCount", int(i32::MAX.into())),
            ("m_SampleArray", Value::Floats(vec![1.0])),
        ]);
        let empty = || object(&[]);
        for (streamed, dense) in [(streamed, empty()), (empty(), dense)] {
            let constant = object(&[("data", Value::Floats(vec![1.0]))]);
            let clip = object(&[
                ("m_StreamedClip", streamed),
                ("m_DenseClip", dense),
                ("m_ConstantClip", constant),
            ]);
            assert!(curve_keys(&clip, &[0]).unwrap_err().contains("truncated"));
        }
        assert!(curve_keys(&empty(), &[0]).is_err());
        let frame = object(&[("firstVertex", int(0)), ("vertexCount", int(7))]);
        for frames in [1, i32::MAX.into(), -1] {
            let channel = object(&[("frameIndex", int(0)), ("frameCount", int(frames))]);
            let shapes = object(&[
                ("channels", array(channel)),
                ("shapes", array(frame.clone())),
                ("fullWeights", Value::Floats(vec![100.0])),
                ("vertices", array(object(&[]))),
            ]);
            assert!(blend_shapes(&shapes).is_err());
        }

        let request =
            serde_json::from_value(json!({ "prefabs": ["a"], "materials": [], "textures": [] }))
                .unwrap();
        let (read, _) = Components::read(b"UnityFS\0", &request);
        let (json, bytes) = read.finish(&PackTables::default(), 6);
        let line = json["log"][0].as_str().unwrap();
        assert!(line.starts_with("prefab components: 1 not read, first Windows bundle: "));
        assert_eq!(bytes, [0, 0]);
    }

    #[test]
    fn curves_come_from_the_three_parts_of_a_clip() {
        let key = |curve: u32, value: f32| [curve, 0, 0, 1f32.to_bits(), value.to_bits()];
        let mut words = vec![0f32.to_bits(), 2];
        words.extend(key(0, 5.0));
        words.extend(key(1, 6.0));
        words.extend([2f32.to_bits(), 1]);
        words.extend(key(1, 7.0));
        // curves 0 and 1 are streamed, 2 and 3 dense, 4 and 5 constant
        let clip = object(&[
            (
                "m_StreamedClip",
                object(&[("data", Value::Words(words)), ("curveCount", Value::Int(2))]),
            ),
            (
                "m_DenseClip",
                object(&[
                    ("m_FrameCount", Value::Int(2)),
                    ("m_CurveCount", Value::Int(2)),
                    ("m_SampleRate", Value::Float(10.0)),
                    ("m_BeginTime", Value::Float(1.0)),
                    ("m_SampleArray", Value::Floats(vec![1.0, 2.0, 3.0, 5.0])),
                ]),
            ),
            (
                "m_ConstantClip",
                object(&[("data", Value::Floats(vec![8.0, 9.0]))]),
            ),
        ]);
        assert_eq!(
            curve_keys(&clip, &[1, 3, 5]).unwrap(),
            [
                vec![0.0, 0.0, 0.0, 1.0, 6.0, 2.0, 0.0, 0.0, 1.0, 7.0],
                vec![1.0, 0.0, 0.0, 30.0, 2.0, 1.1, 0.0, 0.0, 0.0, 5.0],
                vec![f32::NEG_INFINITY, 0.0, 0.0, 0.0, 9.0],
            ]
        );
    }
}
