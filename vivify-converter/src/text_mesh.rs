// SPDX-License-Identifier: GPL-3.0-or-later
//! The mesh of a TextMesh, and the glyphs of the fonts that Unity rasterizes while a map runs.

use std::collections::{BTreeSet, HashMap};

use ab_glyph_rasterizer::{point, Point, Rasterizer};
use bsr_vivify::{AssetBundle, ObjRef, Value};
use ttf_parser::{Face, GlyphId, OutlineBuilder};

use crate::components::need;
use crate::renderers::linear;

/// For Unity's built-in font and for glyphs that a font lacks: the game takes those from the fonts of the system.
const FALLBACK: &[u8] = include_bytes!("../../public/fonts/geist-regular.ttf");

/// Font.m_ConvertCase of a font whose glyphs are not in its texture.
const DYNAMIC: i64 = -2;

/// The largest font texture of Unity.
const MOST_TEXELS: usize = 4096;

/// FreeType's slant for a font without an italic face, and the share of the size that its bold adds.
const SLANT: f32 = 0.2125;
const BOLD: f32 = 1.0 / 24.0;

/// A character, its size in pixels and whether it is bold; a font with its own glyphs has size 0.
type GlyphKey = (char, u32, bool);

/// In pixels from the pen, y up: from the baseline, or from the top of the line in a font with its own glyphs.
#[derive(Clone, Default)]
struct Glyph {
    /// left, top, right, bottom
    place: [f32; 4],
    /// Clockwise from the top left
    uvs: [[f32; 2]; 4],
    advance: f32,
}

pub struct Font {
    pub texture: Option<ObjRef>,
    dynamic: bool,
    data: Vec<u8>,
    size: f32,
    ascent: f32,
    line: f32,
    pixel: f32,
    rounds: bool,
    glyphs: HashMap<GlyphKey, Glyph>,
}

pub struct Atlas {
    pub width: usize,
    pub height: usize,
    pub texels: Vec<u8>,
}

#[derive(Clone, Copy)]
struct Style {
    size: u32,
    bold: bool,
    italic: bool,
    color: [f32; 4],
}

pub struct Text {
    characters: Vec<(char, Style)>,
    /// Of the text itself, in pixels
    size: f32,
    tab: f32,
    spacing: f32,
    anchor: i64,
    alignment: i64,
    scale: f32,
    offset_z: f32,
}

pub struct Quad {
    pub positions: [[f32; 3]; 4],
    pub uvs: [[f32; 2]; 4],
    pub color: [f32; 4],
}

fn rect(value: &Value, key: &str) -> Result<[f32; 4], String> {
    let rect = need(value, key)?;
    Ok(["x", "y", "width", "height"].map(|key| rect.float(key)))
}

impl Font {
    /// Unity's built-in Arial: its default size and the measures of its lines.
    pub fn built_in() -> Font {
        Font {
            texture: None,
            dynamic: true,
            data: Vec::new(),
            size: 13.0,
            ascent: 0.905 * 13.0,
            line: 1.15 * 13.0,
            pixel: 0.1,
            rounds: true,
            glyphs: HashMap::new(),
        }
    }

    pub fn read(bundle: &AssetBundle, r: ObjRef) -> Result<Font, String> {
        let value = bundle.read(r).map_err(|e| e.to_string())?;
        let rects = value.array("m_CharacterRects");
        let dynamic = value.int("m_ConvertCase") == DYNAMIC || rects.is_empty();
        let number = |key: &str| Ok::<_, String>(need(&value, key)?.as_f64() as f32);
        let mut font = Font {
            texture: value.get("m_Texture").and_then(|p| bundle.resolve(r.0, p)),
            dynamic,
            data: value.bytes("m_FontData").to_vec(),
            size: number("m_FontSize")?,
            ascent: number("m_Ascent")?,
            line: number("m_LineSpacing")?,
            pixel: number("m_PixelScale")?,
            rounds: value.int("m_ShouldRoundAdvanceValue") != 0,
            glyphs: HashMap::new(),
        };
        if font.size <= 0.0 {
            return Err("its font has no size".into());
        }
        if dynamic {
            return Ok(font);
        }
        for own in rects {
            let Some(character) = char::from_u32(own.int("index") as u32) else {
                continue;
            };
            let [x, y, width, height] = rect(own, "vert")?;
            let [u, v, across, up] = rect(own, "uv")?;
            let mut uvs = [[u, v + up], [u + across, v + up], [u + across, v], [u, v]];
            if own.int("flipped") != 0 {
                uvs.swap(0, 2);
            }
            let glyph = Glyph {
                place: [x, y, x + width, y + height],
                uvs,
                advance: own.float("advance"),
            };
            font.glyphs.insert((character, 0, false), glyph);
        }
        Ok(font)
    }

    fn key(&self, character: char, style: Style) -> GlyphKey {
        if self.dynamic {
            (character, style.size, style.bold)
        } else {
            (character, 0, false)
        }
    }

    /// Rasterizes the characters of the texts; None for a font with its own glyphs.
    pub fn rasterize(&mut self, texts: &[Text]) -> Result<Option<Atlas>, String> {
        if !self.dynamic {
            return Ok(None);
        }
        let keys: BTreeSet<GlyphKey> = texts
            .iter()
            .flat_map(|text| &text.characters)
            .flat_map(|&(c, style)| [self.key(c, style), self.key(' ', style)])
            .filter(|(c, ..)| !c.is_control())
            .collect();
        let own = Face::parse(&self.data, 0).ok();
        let fallback = Face::parse(FALLBACK, 0).map_err(|e| e.to_string())?;
        let mut bitmaps = Vec::new();
        for key in keys {
            let mut fonts = own.iter().chain([&fallback]);
            let found = fonts.find_map(|font| Some((font, font.glyph_index(key.0)?)));
            let Some((mut glyph, bitmap)) = found.and_then(|(font, id)| bitmap(font, id, key))
            else {
                continue;
            };
            if self.rounds {
                glyph.advance = glyph.advance.round();
            }
            self.glyphs.insert(key, glyph);
            bitmaps.extend(bitmap.map(|bitmap| (key, bitmap)));
        }
        bitmaps.sort_by_key(|(_, bitmap)| std::cmp::Reverse(bitmap.height));
        let area: usize = bitmaps.iter().map(|(_, b)| b.width * b.height).sum();
        let widest = bitmaps.iter().map(|(_, b)| b.width).max().unwrap_or(1);
        let mut width = 64;
        while width < widest || width * width < area {
            width *= 2;
        }
        // rows of glyphs, the highest first
        let (mut x, mut y, mut row) = (0, 0, 0);
        let mut places = Vec::new();
        for (_, bitmap) in &bitmaps {
            if x + bitmap.width > width {
                (x, y, row) = (0, y + row, 0);
            }
            places.push((x, y));
            row = row.max(bitmap.height);
            x += bitmap.width;
        }
        let height = (y + row).max(1);
        if width.max(height) > MOST_TEXELS {
            return Err("its glyphs do not fit into a font texture".into());
        }
        let mut texels = vec![255; width * height * 4];
        texels.iter_mut().skip(3).step_by(4).for_each(|a| *a = 0);
        for ((key, bitmap), (x, y)) in bitmaps.iter().zip(places) {
            for (row, line) in bitmap.alpha.chunks_exact(bitmap.width).enumerate() {
                for (column, &alpha) in line.iter().enumerate() {
                    texels[((y + row) * width + x + column) * 4 + 3] = alpha;
                }
            }
            let across = [x, x + bitmap.width].map(|x| x as f32 / width as f32);
            // the rows are from the top
            let down = [y, y + bitmap.height].map(|y| y as f32 / height as f32);
            if let Some(glyph) = self.glyphs.get_mut(key) {
                glyph.uvs = [
                    [across[0], down[0]],
                    [across[1], down[0]],
                    [across[1], down[1]],
                    [across[0], down[1]],
                ];
            }
        }
        Ok(Some(Atlas {
            width,
            height,
            texels,
        }))
    }
}

struct Bitmap {
    width: usize,
    height: usize,
    alpha: Vec<u8>,
}

/// The lines and curves of a glyph, in the units of its font.
#[derive(Default)]
struct Outline {
    segments: Vec<Vec<Point>>,
    start: Point,
    pen: Point,
}

impl Outline {
    fn segment(&mut self, points: &[(f32, f32)]) {
        let points = points.iter().map(|&(x, y)| point(x, y));
        let segment: Vec<Point> = std::iter::once(self.pen).chain(points).collect();
        self.pen = segment[segment.len() - 1];
        self.segments.push(segment);
    }
}

impl OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.start = point(x, y);
        self.pen = self.start;
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.segment(&[(x, y)]);
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.segment(&[(x1, y1), (x, y)]);
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.segment(&[(x1, y1), (x2, y2), (x, y)]);
    }

    fn close(&mut self) {
        self.segment(&[(self.start.x, self.start.y)]);
    }
}

/// None for one that is too large. A space has no bitmap.
fn bitmap(font: &Face, id: GlyphId, (_, size, bold): GlyphKey) -> Option<(Glyph, Option<Bitmap>)> {
    let scale = size as f32 / font.units_per_em() as f32;
    let strength = if bold { size as f32 * BOLD } else { 0.0 };
    let mut out = Glyph {
        advance: font.glyph_hor_advance(id).unwrap_or(0) as f32 * scale + strength,
        ..Default::default()
    };
    let mut outline = Outline::default();
    font.outline_glyph(id, &mut outline);
    if outline.segments.is_empty() {
        return Some((out, None));
    }
    let bounds = |pick: fn(f32, f32) -> f32, start: f32| {
        let points = outline.segments.iter().flatten();
        points.fold([start; 2], |[x, y], p| [pick(x, p.x), pick(y, p.y)])
    };
    let (low, high) = (bounds(f32::min, f32::MAX), bounds(f32::max, f32::MIN));
    // an empty texel around it for the filter; what bold adds is all to the right of the pen's side
    let radius = strength / 2.0;
    let left = (low[0] * scale).floor() - 1.0;
    let right = (high[0] * scale + strength).ceil() + 1.0;
    let bottom = (low[1] * scale - radius).floor() - 1.0;
    let top = (high[1] * scale + radius).ceil() + 1.0;
    let (width, height) = ((right - left) as usize, (top - bottom) as usize);
    if width.max(height) > MOST_TEXELS {
        return None;
    }
    out.place = [left, top, right, bottom];
    let mut alpha = vec![0; width * height];
    // bold: the outline in all directions
    for step in 0..if bold { 9 } else { 1 } {
        let angle = step as f32 * std::f32::consts::FRAC_PI_4;
        let radius = if step == 0 { 0.0 } else { radius };
        let x = strength / 2.0 + radius * angle.cos() - left;
        let y = top + radius * angle.sin();
        let place = |p: &Point| point(p.x * scale + x, y - p.y * scale);
        let mut rasterizer = Rasterizer::new(width, height);
        for segment in &outline.segments {
            match &segment[..] {
                [a, b] => rasterizer.draw_line(place(a), place(b)),
                [a, b, c] => rasterizer.draw_quad(place(a), place(b), place(c)),
                [a, b, c, d] => rasterizer.draw_cubic(place(a), place(b), place(c), place(d)),
                _ => {}
            }
        }
        rasterizer.for_each_pixel(|at, coverage| {
            let coverage = (coverage.clamp(0.0, 1.0) * 255.0).round() as u8;
            alpha[at] = coverage.max(alpha[at]);
        });
    }
    let bitmap = Bitmap {
        width,
        height,
        alpha,
    };
    Some((out, Some(bitmap)))
}

/// Unity's rich text: a tag that is unknown or not closed the right way round stays text.
fn characters(text: &str, rich: bool, base: Style) -> Vec<(char, Style)> {
    let mut out = Vec::new();
    let mut open: Vec<(&str, Style)> = Vec::new();
    let mut style = base;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let tag = rest.strip_prefix('<').filter(|_| rich);
        if let Some((tag, after)) = tag.and_then(|tag| tag.split_once('>')) {
            let (name, value) = tag.split_once('=').unwrap_or((tag, ""));
            let value = value.trim_matches('"');
            let next = match name {
                "b" => Some(Style {
                    bold: true,
                    ..style
                }),
                "i" => Some(Style {
                    italic: true,
                    ..style
                }),
                "size" => value.parse().ok().map(|size| Style { size, ..style }),
                "color" => color(value).map(|color| Style { color, ..style }),
                _ => None,
            };
            if let Some(next) = next {
                open.push((name, style));
                style = next;
                rest = after;
                continue;
            }
            let closed = name.strip_prefix('/');
            if let Some((_, before)) = open.pop_if(|(name, _)| Some(*name) == closed) {
                style = before;
                rest = after;
                continue;
            }
        }
        out.push((c, style));
        rest = &rest[c.len_utf8()..];
    }
    out
}

fn color(value: &str) -> Option<[f32; 4]> {
    let hex = match value.to_ascii_lowercase().as_str() {
        "aqua" | "cyan" => "00ffffff",
        "black" => "000000ff",
        "blue" => "0000ffff",
        "brown" => "a52a2aff",
        "darkblue" => "0000a0ff",
        "fuchsia" | "magenta" => "ff00ffff",
        "green" => "008000ff",
        "grey" => "808080ff",
        "lightblue" => "add8e6ff",
        "lime" => "00ff00ff",
        "maroon" => "800000ff",
        "navy" => "000080ff",
        "olive" => "808000ff",
        "orange" => "ffa500ff",
        "purple" => "800080ff",
        "red" => "ff0000ff",
        "silver" => "c0c0c0ff",
        "teal" => "008080ff",
        "white" => "ffffffff",
        "yellow" => "ffff00ff",
        _ => value.strip_prefix('#')?,
    };
    let digits =
        |at: usize| Some(u8::from_str_radix(hex.get(at..at + 2)?, 16).ok()? as f32 / 255.0);
    match hex.len() {
        6 => Some([digits(0)?, digits(2)?, digits(4)?, 1.0]),
        8 => Some([digits(0)?, digits(2)?, digits(4)?, digits(6)?]),
        _ => None,
    }
}

impl Text {
    pub fn read(value: &Value, font: &Font) -> Result<Text, String> {
        let number = |key: &str| Ok::<_, String>(need(value, key)?.as_f64() as f32);
        let size = match need(value, "m_FontSize")?.as_i64() {
            size if size > 0 && font.dynamic => size as f32,
            _ => font.size.round(),
        };
        // FontStyle: 1 bold, 2 italic, 3 both
        let style = value.int("m_FontStyle");
        let base = Style {
            size: size as u32,
            bold: style & 1 != 0,
            italic: style & 2 != 0,
            // a Color32
            color: match need(value, "m_Color")? {
                color if color.get("rgba").is_some() => {
                    let bytes = (color.int("rgba") as u32).to_le_bytes();
                    bytes.map(|c| f32::from(c) / 255.0)
                }
                color => color.color(),
            },
        };
        Ok(Text {
            characters: characters(value.string("m_Text"), value.int("m_RichText") != 0, base),
            size,
            tab: number("m_TabSize")?,
            spacing: number("m_LineSpacing")?,
            anchor: value.int("m_Anchor"),
            alignment: value.int("m_Alignment"),
            scale: number("m_CharacterSize")? * font.pixel,
            offset_z: number("m_OffsetZ")?,
        })
    }

    /// The quads, and the characters that no font has.
    pub fn quads(&self, font: &Font) -> (Vec<Quad>, String) {
        let (ascent, line) = if font.dynamic {
            let scale = self.size / font.size;
            (font.ascent * scale, font.line * scale)
        } else {
            (0.0, font.line)
        };
        let line = line * self.spacing;
        let mut missing = String::new();
        // per line its width and glyphs, with the pen
        let mut lines = vec![(0.0, Vec::new())];
        for &(c, style) in &self.characters {
            let Some((pen, glyphs)) = lines.last_mut() else {
                break;
            };
            let glyph = font.glyphs.get(&font.key(c, style));
            match (c, glyph) {
                ('\n', _) => lines.push((0.0, Vec::new())),
                ('\t', _) => {
                    let space = font.glyphs.get(&font.key(' ', style));
                    let tab = self.tab * space.map_or(0.0, |space| space.advance);
                    if tab > 0.0 {
                        *pen = ((*pen / tab).floor() + 1.0) * tab;
                    }
                }
                (_, Some(glyph)) => {
                    glyphs.push((*pen, glyph, style));
                    *pen += glyph.advance;
                }
                _ if c.is_control() || missing.contains(c) => {}
                _ => missing.push(c),
            }
        }
        // 0, 1, 2: the left or top, the middle, the right or bottom
        let part = |i: i64| i as f32 / 2.0;
        let width = lines.iter().map(|(width, _)| *width).fold(0.0, f32::max);
        let top = line * lines.len() as f32 * part(self.anchor / 3);
        let mut out = Vec::new();
        for (i, (own, glyphs)) in lines.iter().enumerate() {
            let x = (width - own) * part(self.alignment) - width * part(self.anchor % 3);
            let y = top - line * i as f32 - ascent;
            for (pen, glyph, style) in glyphs {
                let [left, up, right, down] = glyph.place;
                if left == right {
                    continue;
                }
                let corners = [[left, up], [right, up], [right, down], [left, down]];
                let slant = if style.italic && font.dynamic {
                    SLANT
                } else {
                    0.0
                };
                let positions = corners.map(|[px, py]| {
                    let px = x + pen + px + slant * py;
                    [px * self.scale, (y + py) * self.scale, self.offset_z]
                });
                out.push(Quad {
                    positions,
                    uvs: glyph.uvs,
                    color: linear(style.color),
                });
            }
        }
        (out, missing)
    }
}
