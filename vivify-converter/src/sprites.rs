// SPDX-License-Identifier: GPL-3.0-or-later
//! The mesh of a SpriteRenderer.

use bsr_vivify::{AssetBundle, ObjRef, Value};

use crate::components::need;

/// Unity stops at 65535 vertices.
const MOST_TILES: usize = 16_383;

/// SpriteDrawMode
const SLICED: i64 = 1;
const TILED: i64 = 2;

pub struct Sprite {
    pub texture: ObjRef,
    pub positions: Vec<[f32; 2]>,
    pub uvs: Vec<[f32; 2]>,
    pub indices: Vec<u32>,
}

/// A part of an axis of a sliced sprite: where it is drawn, and what it shows of the sprite.
type Span = ([f32; 2], [f32; 2]);

/// None without a sprite.
pub fn sprite(bundle: &AssetBundle, r: ObjRef, renderer: &Value) -> Result<Option<Sprite>, String> {
    let read = |r: ObjRef| bundle.read(r).map_err(|e| e.to_string());
    let reference = need(renderer, "m_Sprite")?;
    if reference.pptr().1 == 0 {
        return Ok(None);
    }
    if renderer.int("m_MaskInteraction") != 0 {
        return Err("sprite masks are not supported".into());
    }
    let at = bundle
        .resolve(r.0, reference)
        .ok_or("its sprite is not in the bundle")?;
    let sprite = read(at)?;
    let own = need(&sprite, "m_RD")?;
    let atlas = sprite
        .get("m_SpriteAtlas")
        .and_then(|p| bundle.resolve(at.0, p));
    // a sprite of an atlas keeps its shape, and the atlas has where it lies
    let packed = atlas.map(read).transpose()?;
    let (file, place) = match (atlas, &packed) {
        (Some(atlas), Some(value)) => {
            let key = format!("{:?}", need(&sprite, "m_RenderDataKey")?);
            let Some(Value::Map(places)) = value.get("m_RenderDataMap") else {
                return Err("its atlas has no places".into());
            };
            let place = places.iter().find(|(own, _)| format!("{own:?}") == key);
            (atlas.0, &place.ok_or("it is not in its atlas")?.1)
        }
        _ => (at.0, own),
    };
    let texture = place
        .get("texture")
        .and_then(|p| bundle.resolve(file, p))
        .ok_or("its texture is not in the bundle")?;
    // SpritePackingRotation
    if (place.int("settingsRaw") >> 2) & 15 != 0 {
        return Err("it is rotated in its atlas".into());
    }
    let size = read(texture)?;
    let size = [size.float("m_Width"), size.float("m_Height")];
    let [scale_x, x, scale_y, y] = need(place, "uvTransform")?.vec4();
    let uv = |[px, py]: [f32; 2]| [(px * scale_x + x) / size[0], (py * scale_y + y) / size[1]];
    let mode = renderer.int("m_DrawMode");
    let mut out = Sprite {
        texture,
        positions: Vec::new(),
        uvs: Vec::new(),
        indices: Vec::new(),
    };
    if mode == SLICED || mode == TILED {
        if mode == TILED && renderer.int("m_SpriteTileMode") != 0 {
            return Err("adaptive tiling is not supported".into());
        }
        let units = need(&sprite, "m_PixelsToUnits")?.as_f64() as f32;
        let rect = need(&sprite, "m_Rect")?;
        let pivot = need(&sprite, "m_Pivot")?.vec3();
        let border = need(&sprite, "m_Border")?.vec4().map(|b| b / units);
        let drawn = need(renderer, "m_Size")?.vec3();
        let axis = |i: usize, length: &str| {
            let borders = [border[i], border[i + 2]];
            let length = rect.float(length) / units;
            spans(length, pivot[i], borders, drawn[i], mode == TILED)
        };
        let (columns, rows) = (axis(0, "width")?, axis(1, "height")?);
        if columns.len() * rows.len() > MOST_TILES {
            return Err("it has too many tiles".into());
        }
        for (to_y, from_y) in &rows {
            for (to_x, from_x) in &columns {
                let first = out.positions.len() as u32;
                for (i, j) in [(0, 1), (1, 1), (1, 0), (0, 0)] {
                    out.positions.push([to_x[i], to_y[j]]);
                    out.uvs.push(uv([from_x[i], from_y[j]]));
                }
                out.indices.extend([0, 1, 2, 2, 3, 0].map(|i| first + i));
            }
        }
    } else {
        let vertices = need(own, "m_VertexData")?;
        out.positions = channel(vertices, 0)?.ok_or("it has no vertices")?;
        out.uvs = match channel(vertices, 4)? {
            Some(uvs) if packed.is_none() => uvs,
            _ => out.positions.iter().map(|&p| uv(p)).collect(),
        };
        out.indices = own
            .bytes("m_IndexBuffer")
            .chunks_exact(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]).into())
            .collect();
        if out
            .indices
            .iter()
            .any(|&i| i as usize >= out.positions.len())
        {
            return Err("an index is past the end of its vertices".into());
        }
    }
    let flip = ["m_FlipX", "m_FlipY"].map(|key| if renderer.int(key) != 0 { -1.0 } else { 1.0 });
    for position in &mut out.positions {
        *position = [position[0] * flip[0], position[1] * flip[1]];
    }
    Ok(Some(out))
}

/// The first two floats of a vertex channel; None where the mesh does not have it.
fn channel(vertices: &Value, index: usize) -> Result<Option<Vec<[f32; 2]>>, String> {
    let count = usize::try_from(vertices.int("m_VertexCount")).map_err(|e| e.to_string())?;
    let channels = vertices.array("m_Channels");
    let dimension = |channel: &Value| (channel.int("dimension") & 15) as usize;
    let Some(own) = channels.get(index).filter(|c| dimension(c) > 1) else {
        return Ok(None);
    };
    let mut start = 0;
    let mut stride = 0;
    // the streams are back to back, each on a multiple of 16
    for stream in 0..=own.int("stream") {
        start = (start + count.saturating_mul(stride)).next_multiple_of(16);
        let used = channels
            .iter()
            .filter(|c| c.int("stream") == stream && dimension(c) > 0);
        if used.clone().any(|c| c.int("format") != 0) {
            return Err("its vertices are not floats".into());
        }
        stride = used.map(|c| dimension(c) * 4).sum();
    }
    let data = vertices.bytes("m_DataSize");
    let read = |at: usize| {
        let bytes = data.get(at..at + 4)?;
        Some(f32::from_le_bytes(bytes.try_into().ok()?))
    };
    let first = start + own.int("offset") as usize;
    (0..count)
        .map(|i| Some([read(first + i * stride)?, read(first + i * stride + 4)?]))
        .collect::<Option<_>>()
        .map(Some)
        .ok_or_else(|| "its vertices are truncated".into())
}

/// Borders keep their size, the middle is stretched or repeated. All lengths are in units, from the pivot.
fn spans(
    length: f32,
    pivot: f32,
    [low, high]: [f32; 2],
    size: f32,
    tiled: bool,
) -> Result<Vec<Span>, String> {
    let from = -pivot * length;
    let to = -pivot * size;
    // borders that do not fit get smaller
    let fit = (size / (low + high)).min(1.0);
    let (from_low, from_high) = (from + low, from + length - high);
    let (to_low, to_high) = (to + low * fit, to + size - high * fit);
    let mut out = vec![([to, to_low], [from, from_low])];
    let step = from_high - from_low;
    if !tiled {
        out.push(([to_low, to_high], [from_low, from_high]));
    } else if step > 0.0 {
        let count = ((to_high - to_low) / step - 1e-4).ceil();
        if count > MOST_TILES as f32 {
            return Err("it has too many tiles".into());
        }
        for i in 0..count as usize {
            let start = to_low + i as f32 * step;
            let end = (start + step).min(to_high);
            out.push(([start, end], [from_low, from_low + end - start]));
        }
    }
    out.push(([to_high, to + size], [from_high, from + length]));
    out.retain(|([start, end], _)| end > start);
    Ok(out)
}
