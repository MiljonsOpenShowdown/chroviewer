// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/particles/{expander,expander_shader}.rs, changed for WebGL2/three.js
//! ParticleSystemRenderer's geometry. A particle becomes one record, from which the page's transform
//! feedback makes its vertices; the vertices of trails are made here. Front faces are clockwise.

use bsr_particles::scene::{System, EXTRA_VEC4S};
use bsr_particles::trail::{TRAIL_POINTS, TRAIL_STRIDE};
use bsr_particles::RenderInfo;
use glam::{Mat3, Quat, Vec2, Vec3, Vec4, Vec4Swizzles};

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
    /// How many meshes the particles pick from.
    pub meshes: usize,
    /// m_Flip: the share of particles that is mirrored, per axis
    pub flip: [f32; 3],
    pub sort: bool,
    /// Particles: the records, those of the first mesh first. Per record: the rows of the 3 x 4 matrix
    /// of its vertices, colour, origin and size of the texture sheet tile; with custom streams also
    /// those of the next tile and the texture coordinates that all of its vertices share.
    /// Trails: position, colour and uv per vertex.
    pub floats: Vec<f32>,
    /// The records per mesh.
    pub counts: Vec<u32>,
    /// Per particle in drawing order: its mesh times 2, plus 1 when its faces are turned inside out.
    pub order: Vec<u32>,
    pub center: [f32; 3],
}

/// Where a component of the texture coordinates comes from.
#[derive(Clone, Copy)]
enum Source {
    Particle(f32),
    /// u and v in the tile, then in the next tile
    Uv(u8),
    VertexId,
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

/// Unity's LookRotation: right, up and forward as columns.
fn look(forward: Vec3, up: Vec3) -> Mat3 {
    let f = forward.try_normalize().unwrap_or(Vec3::Z);
    let r = up.cross(f).try_normalize().unwrap_or(Vec3::X);
    Mat3::from_cols(r, f.cross(r), f)
}

struct Particle<'a> {
    render: &'a RenderInfo,
    /// center and colour; size, roll and frame; velocity or axes (only with four vectors)
    a: Vec4,
    b: Vec4,
    c: Vec4,
    d: Vec4,
    /// velocity and age; four stable randoms; size; 3D rotation
    data: [Vec4; 4],
}

/// The custom vertex streams after Position / Normal / Tangent / Color, packed into TEXCOORD0.. in
/// order. UV3 / UV4, rotation speeds, Custom1 / 2, Noise* and MeshIndex stay 0.
fn streams(ids: &[u8], data: &[Vec4; 4], center: Vec3) -> Vec<Source> {
    let mut tex = Vec::new();
    let [e, f, g, h] = *data;
    for &id in ids.iter().filter(|&&id| id > 3).take(8) {
        let (v, n) = match id {
            4 => {
                tex.extend([Source::Uv(0), Source::Uv(1)]);
                continue;
            }
            5 => {
                tex.extend([Source::Uv(2), Source::Uv(3)]);
                continue;
            }
            11 => {
                tex.push(Source::VertexId);
                continue;
            }
            8 => (Vec4::splat(h.w.fract()), 1),
            9 => (Vec4::splat(h.w), 1),
            10 => (center.extend(0.0), 3),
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
        tex.extend(v.to_array()[..n].iter().map(|&x| Source::Particle(x)));
    }
    tex.truncate(32);
    // what no stream fills is (0, 0, 0, 1)
    while tex.len() % 4 != 0 {
        tex.push(Source::Particle(if tex.len() % 4 == 3 { 1.0 } else { 0.0 }));
    }
    tex
}

/// Per component of the custom streams' texture coordinates: 0 in the record, 1 to 4 u and v in the
/// tile and in the next tile, 5 the vertex's index.
pub fn layout(render: &RenderInfo) -> Vec<u8> {
    let sources = render.custom_streams.as_ref().map(|ids| streams(ids, &[Vec4::ZERO; 4], Vec3::ZERO));
    let code = |source| match source {
        Source::Particle(_) => 0,
        Source::Uv(i) => 1 + i,
        Source::VertexId => 5,
    };
    sources.into_iter().flatten().map(code).collect()
}

impl Particle<'_> {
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

    /// ParticleSystemRenderer.alignment: the basis of a billboard or mesh. Local meshes and World
    /// meshes are turned by the record already.
    fn alignment(&self, camera: &Camera, local: Mat3) -> Mat3 {
        match (self.render.align, self.render.mode) {
            (0, _) => Mat3::from_cols(camera.right, camera.up, camera.fwd),
            (1, 0) => {
                let (right, up) = (self.c.xyz(), self.d.xyz());
                Mat3::from_cols(right, up, right.cross(up))
            }
            (2, 0) => local,
            (3, _) => look(self.a.xyz() - camera.eye, camera.up),
            (4, _) => look(self.data[0].xyz(), Vec3::Y),
            _ => Mat3::IDENTITY,
        }
    }

    /// Billboard, stretched, horizontal and vertical: the quad's corners.
    fn quad(&self, camera: &Camera, local: Mat3) -> [Vec3; 4] {
        let r = self.render;
        let (up, eye) = (camera.up, camera.eye);
        let center = self.a.xyz();
        let (sx, sy) = (self.b.x, self.b.y);
        let (sin, cos) = self.b.z.sin_cos();
        let (px, py) = (-r.pivot[0], -r.pivot[1]);
        // the view's width at the particle's depth
        let width = 2.0 * (center - eye).dot(camera.fwd).max(1e-3) / camera.focal_x;
        let corners = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
        if r.mode == 0 {
            let mut h = sy.max(r.min_size * width);
            if r.max_size > 0.0 {
                h = h.min(r.max_size * width);
            }
            let w = if sy != 0.0 { sx * h / sy } else { h };
            let basis = self.alignment(camera, local);
            // the roll first, then x and y of a 3D rotation; a World billboard's axes have them
            let turn = if r.align == 1 {
                Quat::IDENTITY
            } else {
                Quat::from_rotation_y(self.data[3].y) * Quat::from_rotation_x(self.data[3].x)
            };
            return corners.map(|(u, v): (f32, f32)| {
                let x = (u - 0.5 + px) * w;
                let y = (v - 0.5 + py) * h;
                let p = Vec3::new(x * cos + y * sin, -x * sin + y * cos, -r.pivot[2] * h);
                center + basis * (turn * p)
            });
        }
        let mut axis = Vec3::X;
        let mut other = Vec3::Y;
        let (w, mut h, mut offset) = (sx, sy, 0.0);
        if r.mode == 2 {
            other = Vec3::Z;
        } else if r.mode == 3 {
            let t = eye - center;
            let l = (t.x * t.x + t.z * t.z).sqrt().max(1e-6);
            axis = Vec3::new(-t.z / l, 0.0, t.x / l);
        } else {
            let velocity = self.c.xyz();
            let speed = velocity.length();
            let direction = if speed > 1e-6 { velocity / speed } else { up };
            axis = (eye - center).normalize_or_zero().cross(direction).normalize_or_zero();
            other = direction;
            h = sy * r.length_scale + speed * r.velocity_scale;
            offset = -0.5 * h + 0.5 * sy;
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
        self.floats.clear();
        self.counts.clear();
        self.order.clear();
        self.center = [0.0; 3];
    }

    pub fn particles(
        &mut self,
        records: &[[f32; 4]],
        first: u32,
        count: u32,
        system: &System,
        local: Mat3,
        camera: &Camera,
    ) {
        let render = &system.render;
        let stride = system.stride as usize;
        let data_at = stride - EXTRA_VEC4S as usize;
        let record = |k: u32| records.get(first as usize + k as usize * stride..).map(|r| &r[..stride]);
        let mut order: Vec<&[[f32; 4]]> = (0..count).filter_map(record).collect();
        if self.sort {
            let distance = |r: &[[f32; 4]]| Vec4::from_array(r[0]).xyz().distance_squared(camera.eye);
            order.sort_by(|x, y| distance(y).total_cmp(&distance(x)));
        }
        let mut by_mesh = vec![Vec::new(); self.meshes.max(1)];
        self.counts.resize(by_mesh.len(), 0);
        let mut sum = Vec3::ZERO;
        for r in &order {
            let at = |i: usize| r.get(i).map_or(Vec4::ZERO, |v| Vec4::from_array(*v));
            let particle = Particle {
                render,
                a: at(0),
                b: at(1),
                c: at(2),
                d: at(3),
                data: [0, 1, 2, 3].map(|i| at(data_at + i)),
            };
            let center = particle.a.xyz();
            sum += center;
            let random = particle.data[1];
            let flipped = [0, 1, 2].map(|i| random[i] < self.flip[i]);
            let sign = Vec3::from_array(flipped.map(|f| if f { -1.0 } else { 1.0 }));
            let mut tiles = particle.tiles();
            let mut pick = 0;
            let mut inside_out = false;
            let (matrix, origin) = if render.mode == 4 {
                // the fourth random picks one of the renderer's meshes
                pick = ((random.w * self.meshes as f32) as usize).min(self.meshes - 1);
                // an odd number of mirrored axes turns the faces inside out
                inside_out = sign.element_product() < 0.0;
                let m = particle.alignment(camera, local)
                    * Mat3::from_cols(particle.b.xyz(), particle.c.xyz(), particle.d.xyz());
                (m * Mat3::from_diagonal(sign), center - m * Vec3::from_array(render.pivot))
            } else {
                for (origin, size) in &mut tiles {
                    for axis in 0..2 {
                        if flipped[axis] {
                            origin[axis] += size[axis];
                            size[axis] = -size[axis];
                        }
                    }
                }
                // the page's quad has u and v as x and y, and z as its normal
                let [corner, right, _, up] = particle.quad(camera, local);
                (Mat3::from_cols(right - corner, up - corner, -camera.fwd), corner)
            };
            self.counts[pick] += 1;
            self.order.push(pick as u32 * 2 + u32::from(inside_out));
            let out = &mut by_mesh[pick];
            for row in 0..3 {
                out.extend(matrix.row(row).extend(origin[row]).to_array());
            }
            out.push(particle.a.w);
            let [(o, s), (o2, s2)] = tiles;
            out.extend([o.x, o.y, s.x, s.y]);
            if let Some(ids) = &render.custom_streams {
                out.extend([o2.x, o2.y, s2.x, s2.y]);
                out.extend(streams(ids, &particle.data, center).iter().map(|source| match source {
                    Source::Particle(value) => *value,
                    _ => 0.0,
                }));
            }
        }
        self.floats.extend(by_mesh.iter().flatten());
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
            self.order.push(0);
            for j in 0..TRAIL_POINTS {
                let (p, cu) = (point(j), Vec4::from_array(r[2 * j + 1]));
                let newer = point(j.saturating_sub(1)).xyz();
                let older = point((j + 1).min(TRAIL_POINTS - 1)).xyz();
                let across = (camera.eye - p.xyz()).cross(newer - older).normalize_or_zero();
                for side in [0.0, 1.0] {
                    let q = p.xyz() + across * (p.w * (side - 0.5));
                    self.floats.extend([q.x, q.y, q.z, cu.x, cu.y, side]);
                }
            }
        }
        if count > 0 {
            self.center = Vec4::from_array(records[first as usize]).xyz().to_array();
        }
    }
}
