// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/particles/{expander,expander_shader}.rs, changed for WebGL2/three.js
//! ParticleSystemRenderer's geometry, on the CPU (WebGL2 has no compute shaders). The vertices have
//! the pack's layout: position, normal, tangent, colour, TEXCOORD0-7. Front faces are clockwise.

use bsr_particles::scene::{System, EXTRA_VEC4S};
use bsr_particles::trail::{TRAIL_POINTS, TRAIL_STRIDE};
use bsr_particles::RenderInfo;
use glam::{Mat3, Vec2, Vec3, Vec4, Vec4Swizzles};

pub struct Mesh {
    /// position, normal, uv
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
}

pub struct Camera {
    right: Vec3,
    up: Vec3,
    fwd: Vec3,
    eye: Vec3,
    focal_x: f32,
}

impl Camera {
    pub fn new(v: &[f32]) -> Camera {
        let at = |i: usize| Vec3::new(v[i], v[i + 1], v[i + 2]);
        Camera {
            right: at(0),
            up: at(3),
            fwd: at(6),
            eye: at(9),
            focal_x: v[12],
        }
    }
}

#[derive(Default)]
pub struct Slot {
    pub instance: usize,
    pub system: usize,
    pub trail: bool,
    pub mesh: Option<usize>,
    pub sort: bool,
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
    pub center: [f32; 3],
}

type Texcoords = [f32; 32];

fn texcoords(uv: Vec2) -> Texcoords {
    let mut tex = [0.0; 32];
    for set in 0..8 {
        tex[4 * set + 3] = 1.0;
    }
    tex[0] = uv.x;
    tex[1] = uv.y;
    tex
}

fn color(bits: f32) -> Vec4 {
    Vec4::from_array(bits.to_bits().to_le_bytes().map(|b| b as f32 / 255.0))
}

/// The texture sheet tile of `frame` (0: top left, row major; uv from the bottom): origin and size.
fn tile(tiles: Vec2, frame: f32) -> (Vec2, Vec2) {
    if frame < 0.0 {
        return (Vec2::ZERO, Vec2::ONE);
    }
    let row = (frame / tiles.x).floor();
    let col = frame - row * tiles.x;
    let origin = Vec2::new(col / tiles.x, 1.0 - (row + 1.0) / tiles.y);
    (origin, Vec2::ONE / tiles)
}

struct Particle<'a> {
    render: &'a RenderInfo,
    /// center and colour; size, roll and frame; velocity or axes
    a: Vec4,
    b: Vec4,
    c: Vec4,
    d: Vec4,
    /// what custom vertex streams read
    data: Option<[Vec4; 4]>,
}

/// The custom vertex streams after Position / Normal / Tangent / Color, packed into TEXCOORD0.. in
/// order. UV3 / UV4, rotation speeds, Custom1 / 2, Noise* and MeshIndex stay 0.
fn streams(ids: &[u8], data: &[Vec4; 4], center: Vec3, uv: Vec2, uv2: Vec2, vertex: f32) -> Texcoords {
    let mut tex = texcoords(Vec2::ZERO);
    let [e, f, g, h] = *data;
    let mut at = 0;
    for &id in ids.iter().filter(|&&id| id > 3).take(8) {
        let (v, n) = match id {
            4 => (uv.extend(0.0).extend(0.0), 2),
            5 => (uv2.extend(0.0).extend(0.0), 2),
            8 => (Vec4::splat(h.w.fract()), 1),
            9 => (Vec4::splat(h.w), 1),
            10 => (center.extend(0.0), 3),
            11 => (Vec4::splat(vertex), 1),
            12 => (g, 1),
            13 => (g, 2),
            14 => (g, 3),
            15 => (Vec4::splat(h.z), 1),
            16 => (h, 3),
            19 => (e, 3),
            20 => (Vec4::splat(e.xyz().length()), 1),
            21 => (Vec4::splat(e.w), 1),
            22 => (Vec4::splat(g.w), 1),
            23 | 27 => (f, 1),
            24 | 28 => (f, 2),
            25 | 29 => (f, 3),
            26 | 30 => (f, 4),
            6 | 7 | 32 | 36 | 40 | 43 => (Vec4::ZERO, 2),
            18 | 33 | 37 | 41 | 44 => (Vec4::ZERO, 3),
            34 | 38 => (Vec4::ZERO, 4),
            _ => (Vec4::ZERO, 1),
        };
        for c in 0..n {
            if at < 32 {
                tex[at] = v[c];
            }
            at += 1;
        }
    }
    tex
}

impl Particle<'_> {
    fn tex(&self, center: Vec3, uv: Vec2, uv2: Vec2, vertex: usize) -> Texcoords {
        match (&self.data, &self.render.custom_streams) {
            (Some(data), Some(ids)) => streams(ids, data, center, uv, uv2, vertex as f32),
            _ => texcoords(uv),
        }
    }

    fn tiles(&self) -> [(Vec2, Vec2); 2] {
        let tiles = self.render.tiles.map(|t| t.max(1) as f32);
        let tiles = Vec2::new(tiles[0], tiles[1]);
        let frame = self.b.w;
        let next = if frame >= 0.0 {
            (frame + 1.0) % (tiles.x * tiles.y)
        } else {
            -1.0
        };
        [tile(tiles, frame), tile(tiles, next)]
    }

    /// Billboard, stretched, horizontal and vertical: the quad's corners.
    fn quad(&self, camera: &Camera) -> [Vec3; 4] {
        let r = self.render;
        let (right, up, eye) = (camera.right, camera.up, camera.eye);
        let center = self.a.xyz();
        let (sx, sy) = (self.b.x, self.b.y);
        let (sin, cos) = self.b.z.sin_cos();
        let (px, py) = (-r.pivot[0], -r.pivot[1]);
        // the view's width at the particle's depth
        let width = 2.0 * (center - eye).dot(camera.fwd).max(1e-3) / camera.focal_x;
        let corners = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
        if r.mode == 0 && r.align == 0 {
            let mut size = sy.max(r.min_size * width);
            if r.max_size > 0.0 {
                size = size.min(r.max_size * width);
            }
            let ratio = if sy != 0.0 && sx != 0.0 { sx / sy } else { 1.0 };
            return corners.map(|(u, v): (f32, f32)| {
                let x = (u - 0.5 + px) * ratio;
                let y = v - 0.5 + py;
                center + right * ((x * cos + y * sin) * size) + up * ((-x * sin + y * cos) * size)
            });
        }
        let mut axis = Vec3::X;
        let mut other = Vec3::Y;
        let (mut w, mut h, mut offset) = (sx, sy, 0.0);
        if r.mode == 2 {
            other = Vec3::Z;
        } else if r.mode == 3 {
            let t = eye - center;
            let l = (t.x * t.x + t.z * t.z).sqrt().max(1e-6);
            axis = Vec3::new(-t.z / l, 0.0, t.x / l);
        } else if r.mode == 1 {
            let velocity = self.c.xyz();
            let speed = velocity.length();
            let direction = if speed > 1e-6 { velocity / speed } else { up };
            axis = (eye - center).normalize_or_zero().cross(direction).normalize_or_zero();
            other = direction;
            h = sy * r.length_scale + speed * r.velocity_scale;
            offset = -0.5 * h + 0.5 * sy;
        } else if r.align == 1 {
            axis = self.c.xyz();
            other = self.d.xyz();
        } else {
            let f = (eye - center).normalize_or_zero();
            axis = f.cross(up).normalize_or_zero();
            other = axis.cross(f);
        }
        if r.mode == 0 && r.max_size > 0.0 && h > r.max_size * width {
            w = w * (r.max_size * width) / h;
            h = r.max_size * width;
        }
        corners.map(|(u, v): (f32, f32)| {
            let mut x = (u - 0.5 + px) * w;
            let mut y = (v - 0.5 + py) * h + offset;
            if r.mode != 1 {
                (x, y) = (x * cos + y * sin, -x * sin + y * cos);
            }
            center + axis * x + other * y
        })
    }
}

impl Slot {
    pub fn clear(&mut self) {
        self.vertices.clear();
        self.indices.clear();
        self.center = [0.0; 3];
    }

    fn vertex(&mut self, camera: &Camera, p: Vec3, n: Vec3, color: Vec4, tex: &Texcoords) {
        self.vertices.extend_from_slice(&p.to_array());
        self.vertices.extend_from_slice(&n.to_array());
        self.vertices.extend_from_slice(&camera.right.extend(1.0).to_array());
        self.vertices.extend_from_slice(&color.to_array());
        self.vertices.extend_from_slice(tex);
    }

    fn vertex_count(&self) -> u32 {
        (self.vertices.len() / 46) as u32
    }

    pub fn particles(
        &mut self,
        records: &[[f32; 4]],
        first: u32,
        count: u32,
        system: &System,
        mesh: Option<&Mesh>,
        camera: &Camera,
    ) {
        let render = &system.render;
        if render.mode == 5 || (render.mode == 4 && mesh.is_none()) {
            return;
        }
        let stride = system.stride as usize;
        let data_at = system.stream_data.then(|| stride - EXTRA_VEC4S as usize);
        let record = |k: u32| records.get(first as usize + k as usize * stride..).map(|r| &r[..stride]);
        let mut order: Vec<&[[f32; 4]]> = (0..count).filter_map(record).collect();
        if self.sort {
            let distance = |r: &[[f32; 4]]| Vec4::from_array(r[0]).xyz().distance_squared(camera.eye);
            order.sort_by(|x, y| distance(y).total_cmp(&distance(x)));
        }
        let mut sum = Vec3::ZERO;
        for r in &order {
            let at = |i: usize| r.get(i).map_or(Vec4::ZERO, |v| Vec4::from_array(*v));
            let particle = Particle {
                render,
                a: at(0),
                b: at(1),
                c: at(2),
                d: at(3),
                data: data_at.map(|x| [at(x), at(x + 1), at(x + 2), at(x + 3)]),
            };
            let center = particle.a.xyz();
            sum += center;
            let color = color(particle.a.w);
            let [(o, s), (o2, s2)] = particle.tiles();
            let base = self.vertex_count();
            if let (4, Some(mesh)) = (render.mode, mesh) {
                let m = Mat3::from_cols(particle.b.xyz(), particle.c.xyz(), particle.d.xyz());
                // View and Facing alignment: in the camera's axes
                let view = Mat3::from_cols(camera.right, camera.up, camera.fwd);
                let turn = if render.align == 0 || render.align == 3 {
                    view
                } else {
                    Mat3::IDENTITY
                };
                for (i, v) in mesh.vertices.as_chunks::<8>().0.iter().enumerate() {
                    let p = m * Vec3::new(v[0], v[1], v[2]);
                    let n = (m * Vec3::new(v[3], v[4], v[5])).normalize_or_zero();
                    let uv = Vec2::new(v[6], v[7]);
                    let tex = particle.tex(center, o + uv * s, o2 + uv * s2, i);
                    self.vertex(camera, center + turn * p, turn * n, color, &tex);
                }
                self.indices.extend(mesh.indices.iter().map(|i| base + i));
            } else {
                let corners = particle.quad(camera);
                let uvs = [Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y];
                for (i, (p, uv)) in corners.into_iter().zip(uvs).enumerate() {
                    let tex = particle.tex(center, o + uv * s, o2 + uv * s2, i);
                    self.vertex(camera, p, -camera.fwd, color, &tex);
                }
                self.indices.extend([0, 2, 1, 0, 3, 2].map(|i| base + i));
            }
        }
        if !order.is_empty() {
            self.center = (sum / order.len() as f32).to_array();
        }
    }

    /// Each trail is a strip: a point's two vertices lie half its width to either side of the path.
    pub fn trails(&mut self, records: &[[f32; 4]], first: u32, count: u32, camera: &Camera) {
        let stride = TRAIL_STRIDE as usize;
        for k in 0..count as usize {
            let Some(r) = records.get(first as usize + k * stride..first as usize + (k + 1) * stride)
            else {
                break;
            };
            let point = |j: usize| Vec4::from_array(r[2 * j]);
            let base = self.vertex_count();
            for j in 0..TRAIL_POINTS {
                let (p, cu) = (point(j), Vec4::from_array(r[2 * j + 1]));
                let newer = point(j.saturating_sub(1)).xyz();
                let older = point((j + 1).min(TRAIL_POINTS - 1)).xyz();
                let across = (camera.eye - p.xyz()).cross(newer - older).normalize_or_zero();
                for side in [0.0, 1.0] {
                    let q = p.xyz() + across * (p.w * (side - 0.5));
                    let tex = texcoords(Vec2::new(cu.y, side));
                    self.vertex(camera, q, -camera.fwd, color(cu.x), &tex);
                }
            }
            for j in 0..TRAIL_POINTS as u32 - 1 {
                self.indices.extend([0, 1, 3, 0, 3, 2].map(|i| base + 2 * j + i));
            }
        }
        if count > 0 {
            self.center = Vec4::from_array(records[first as usize]).xyz().to_array();
        }
    }
}
