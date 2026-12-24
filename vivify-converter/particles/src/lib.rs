// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/particles/{mod,update}.rs, changed for WebGL2/three.js
//! The ParticleSystems of Vivify prefab instances over a plain C ABI: `bsr-particles` simulates them,
//! `expand` builds their geometry. Positions are Unity world space.

mod expand;
mod velocity;

use std::cell::RefCell;
use std::rc::Rc;

use bsr_particles::collide::{ColliderInstance, CollisionWorld, Geom};
use bsr_particles::field::{Affine, FieldParams};
use bsr_particles::scene::EXTRA_VEC4S;
use bsr_particles::{FieldInstance, NodePose, NodeView, ParticleScene};
use glam::{Mat3, Mat4, Vec3};
use serde_json::{json, Value};

/// Floats per node that the page writes: world matrix, local scale, active, last switch-on.
const NODE_FLOATS: usize = 21;

#[link(wasm_import_module = "env")]
extern "C" {
    /// Writes the node's pose (world matrix, local scale, active) of a past song time; 0: none.
    fn history(instance: u32, node: u32, time: f64, out: *mut f32) -> u32;
}

struct Emitter {
    node: usize,
    play_on_awake: bool,
    speed: f64,
}

struct Instance {
    scene: ParticleScene,
    start: f64,
    active: bool,
    poses: Vec<f32>,
    emitters: Vec<Emitter>,
    fields: Vec<(usize, u32, Rc<FieldParams>)>,
    colliders: Vec<(usize, u32, Rc<Geom>)>,
    velocities: Vec<Velocity>,
    records: Vec<[f32; 4]>,
    ranges: Vec<(u32, u32)>,
}

/// The animated velocity of a node's system.
struct Velocity {
    node: usize,
    in_world: bool,
    /// ParticleSystem.scalingMode: 0 Hierarchy, 1 Local, 2 Shape
    scaling: u64,
    profile: velocity::Profile,
}

#[derive(Default)]
struct State {
    instances: Vec<Instance>,
    meshes: Vec<expand::Mesh>,
    slots: Vec<expand::Slot>,
    world: Option<Rc<CollisionWorld>>,
    output: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    STATE.with_borrow_mut(f)
}

/// 8 byte aligned, for the float arrays the page writes.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u64; len.div_ceil(8)].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` are one earlier `alloc`.
#[no_mangle]
pub unsafe extern "C" fn free(ptr: *mut u8, len: usize) {
    let slice = std::ptr::slice_from_raw_parts_mut(ptr.cast::<u64>(), len.div_ceil(8));
    drop(Box::from_raw(slice));
}

fn matrix(pose: &[f32]) -> Mat4 {
    Mat4::from_cols_slice(&pose[..16])
}

fn node_pose(pose: &[f32]) -> NodePose {
    NodePose {
        world: matrix(pose),
        local_scale: Vec3::new(pose[16], pose[17], pose[18]),
        visible: pose[19] != 0.0,
    }
}

fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(!0u32, |mut c, &b| {
        c ^= b as u32;
        for _ in 0..8 {
            c = (c >> 1) ^ (0xedb8_8320 & (c & 1).wrapping_neg());
        }
        c
    })
}

fn numbers(v: &Value) -> Vec<f64> {
    let list = v.as_array().map_or(&[][..], Vec::as_slice);
    list.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect()
}

fn vector(v: &Value) -> [f64; 3] {
    let n = numbers(v);
    [0, 1, 2].map(|i| n.get(i).copied().unwrap_or(0.0))
}

fn geometry(c: &Value) -> Option<Geom> {
    match c["kind"].as_str()? {
        "tris" => {
            let positions = numbers(&c["positions"]);
            let points = positions.as_chunks::<3>().0;
            let indices = numbers(&c["indices"]);
            let triangles = indices.as_chunks::<3>().0.iter().filter_map(|t| {
                let at = |k: usize| points.get(t[k] as usize).copied();
                Some([at(0)?, at(1)?, at(2)?])
            });
            Some(Geom::Tris(triangles.collect()))
        }
        "box" => Some(Geom::boxed(vector(&c["center"]), vector(&c["size"]))),
        "sphere" => Some(Geom::Sphere {
            center: vector(&c["center"]),
            radius: c["radius"].as_f64()?,
        }),
        "heights" => {
            let spacing = numbers(&c["spacing"]);
            Some(Geom::Heights {
                resolution: c["resolution"].as_u64()? as usize,
                spacing: [*spacing.first()?, *spacing.get(1)?],
                heights: numbers(&c["heights"]),
            })
        }
        _ => None,
    }
}

/// One prefab instance: `{ seed, start, nodes: [{ name, parent, particle, field, colliders }] }`.
fn instance(input: &Value) -> Instance {
    let nodes = input["nodes"].as_array().map_or(&[][..], Vec::as_slice);
    let extras: Vec<Value> = nodes
        .iter()
        .map(|n| match &n["particle"] {
            Value::Null => Value::Null,
            tag => json!({ "psys": tag }),
        })
        .collect();
    let views: Vec<NodeView> = nodes
        .iter()
        .zip(&extras)
        .map(|(n, extras)| NodeView {
            name: n["name"].as_str().unwrap_or(""),
            parent: n["parent"].as_u64().map(|p| p as u32),
            extras,
        })
        .collect();
    // a stable stand-in for the per-run seeds of systems with autoRandomSeed
    let seed = crc32(input["seed"].as_str().unwrap_or("").as_bytes());
    let mut scene = ParticleScene::new(&views, false, seed);
    // as the engine sets up a map's systems
    scene.set_death_subemitters(true);
    scene.set_orbital(true);
    scene.set_subemitter_prewarm();
    scene.set_noise_stepped(true);

    let layer = |n: &Value| n["layer"].as_u64().unwrap_or(0) as u32;
    let mut emitters = Vec::new();
    let mut fields = Vec::new();
    let mut colliders = Vec::new();
    for (i, n) in nodes.iter().enumerate() {
        let tag = &n["particle"];
        if !tag.is_null() {
            emitters.push(Emitter {
                node: i,
                play_on_awake: tag["playOnAwake"].as_bool() != Some(false),
                speed: tag["simulationSpeed"].as_f64().unwrap_or(1.0),
            });
        }
        if !n["field"].is_null() {
            fields.push((i, layer(n), Rc::new(FieldParams::parse(&n["field"]))));
        }
        for c in n["colliders"].as_array().into_iter().flatten() {
            if let Some(g) = geometry(c) {
                colliders.push((i, layer(n), Rc::new(g)));
            }
        }
    }
    Instance {
        scene,
        start: input["start"].as_f64().unwrap_or(0.0),
        active: false,
        poses: vec![0.0; nodes.len() * NODE_FLOATS],
        emitters,
        fields,
        colliders,
        velocities: Vec::new(),
        records: Vec::new(),
        ranges: Vec::new(),
    }
}

/// The instance's index. The output lists its systems: `{ node, trail, rate }`.
///
/// # Safety
/// The pair is UTF-8 JSON in this module's memory.
#[no_mangle]
pub unsafe extern "C" fn create(ptr: *const u8, len: usize) -> u32 {
    let input: Value =
        serde_json::from_slice(std::slice::from_raw_parts(ptr, len)).unwrap_or_default();
    with(|state| {
        let instance = instance(&input);
        let systems: Vec<Value> = instance
            .scene
            .systems
            .iter()
            .map(|s| json!({ "node": s.node, "trail": s.trail.is_some(), "rate": s.sim.rate_const }))
            .collect();
        state.output = json!(systems).to_string().into_bytes();
        state.instances.push(instance);
        state.instances.len() as u32 - 1
    })
}

/// A particle mesh, 8 floats per vertex: position, normal, uv. Returns its index.
///
/// # Safety
/// Both pairs are arrays in this module's memory.
#[no_mangle]
pub unsafe extern "C" fn mesh(
    vertices: *const f32,
    floats: usize,
    indices: *const u32,
    count: usize,
) -> u32 {
    let vertices = std::slice::from_raw_parts(vertices, floats).to_vec();
    let indices = std::slice::from_raw_parts(indices, count).to_vec();
    with(|state| {
        state.meshes.push(expand::Mesh { vertices, indices });
        state.meshes.len() as u32 - 1
    })
}

/// Draws the particles (`trail` 0) or the trails of a node's system. Returns the slot.
/// `sort`: far to near (m_SortMode 1). `flip_*`: m_Flip.
#[no_mangle]
pub extern "C" fn draw(
    instance: u32,
    node: u32,
    trail: u32,
    sort: u32,
    flip_x: f32,
    flip_y: f32,
    flip_z: f32,
) -> u32 {
    with(|state| {
        let scene = &mut state.instances[instance as usize].scene;
        let system = scene.systems_of(node)[0];
        scene.set_drawn(system, true);
        if trail != 0 {
            scene.set_trails(system, true);
        } else {
            // the velocity, randoms and 3D rotation of a particle come with these
            scene.set_stream_data(system, true);
        }
        state.slots.push(expand::Slot {
            instance: instance as usize,
            system,
            trail: trail != 0,
            flip: [flip_x, flip_y, flip_z],
            sort: sort != 0,
            ..Default::default()
        });
        state.slots.len() as u32 - 1
    })
}

/// One of the meshes that the particles of a mesh slot pick from.
#[no_mangle]
pub extern "C" fn add_mesh(slot: u32, mesh: u32) {
    with(|state| state.slots[slot as usize].meshes.push(mesh as usize))
}

/// What an Animator does to a node's system, sampled from the prefab's spawn: `kind` 0 the emission
/// rate (30 per second), 1 the simulation speed, 2 the force's x, y, z, 3 the velocity (`Profile`),
/// with `flags` for inWorldSpace (bit 2) and the scalingMode (all 60 per second).
///
/// # Safety
/// The pair is an f64 array in this module's memory.
#[no_mangle]
pub unsafe extern "C" fn curve(
    instance: u32,
    node: u32,
    kind: u32,
    values: *const f64,
    len: usize,
    flags: u32,
) {
    let values = std::slice::from_raw_parts(values, len);
    with(|state| {
        if kind == 3 {
            if let Some(profile) = velocity::Profile::new(values) {
                state.instances[instance as usize].velocities.push(Velocity {
                    node: node as usize,
                    in_world: flags & 4 != 0,
                    scaling: u64::from(flags & 3),
                    profile,
                });
            }
            return;
        }
        let scene = &mut state.instances[instance as usize].scene;
        match kind {
            0 => {
                let Some(&system) = scene.systems_of(node).first() else {
                    return;
                };
                let base = scene.systems[system].sim.rate_const;
                let peak = values.iter().copied().fold(0.0, f64::max);
                if base <= 0.0 || peak > base * (1.0 + 1e-6) {
                    if peak > 0.0 {
                        scene.set_rate_profile_local(node, 1.0 / 30.0, values);
                    }
                    return;
                }
                // the curve only switches the own rate on and off
                let mut on = true;
                let mut events = Vec::new();
                for (s, v) in values.iter().enumerate() {
                    let now = *v >= 0.5 * base;
                    if now != on {
                        events.push((s as f64 / 30.0, now));
                        on = now;
                    }
                }
                if !events.is_empty() {
                    scene.set_emission_gate_local(node, &events);
                }
            }
            1 => scene.set_speed_profile(node, 1.0 / 60.0, values),
            _ => scene.set_force_profile(node, 1.0 / 60.0, values.as_chunks::<3>().0),
        }
    })
}

/// The poses of an instance's nodes for the next `simulate`.
#[no_mangle]
pub extern "C" fn poses(instance: u32) -> *mut f32 {
    with(|state| state.instances[instance as usize].poses.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn set_active(instance: u32, active: u32) {
    with(|state| state.instances[instance as usize].active = active != 0)
}

/// Systems follow the song clock, one under a node that is switched on later its own clock from then.
fn start_clocks(instance: &mut Instance, time: f64) {
    let local = time - instance.start;
    for emitter in &instance.emitters {
        let pose = &instance.poses[emitter.node * NODE_FLOATS..][..NODE_FLOATS];
        let node = emitter.node as u32;
        let on = emitter.play_on_awake && pose[19] != 0.0 && local >= 0.0;
        let since = if on { pose[20] as f64 } else { 0.0 };
        let clock = match instance.scene.speed_clock(node, local, since) {
            Some(c) => c,
            None if since > 0.0 => (local - since) * emitter.speed,
            None => local,
        };
        instance.scene.set_control_time(node, on.then_some(clock));
        instance.scene.set_force_origin(node, since);
    }
}

/// Moves the records of systems with an animated velocity.
fn apply_velocities(instance: &mut Instance, time: f64) {
    for velocity in &instance.velocities {
        let pose = &instance.poses[velocity.node * NODE_FLOATS..][..NODE_FLOATS];
        let (world_scale, rotation, _) = matrix(pose).to_scale_rotation_translation();
        let scale = match velocity.scaling {
            0 => world_scale,
            1 => Vec3::new(pose[16], pose[17], pose[18]),
            _ => Vec3::ONE,
        };
        let place = |v: Vec3| {
            if velocity.in_world {
                v
            } else {
                rotation * (v * scale)
            }
        };
        for &system in instance.scene.systems_of(velocity.node as u32).iter() {
            let Some(&(first, count)) = instance.ranges.get(system) else {
                continue;
            };
            let info = &instance.scene.systems[system];
            if !info.stream_data {
                continue;
            }
            let (stride, stretched) = (info.stride as usize, info.render.mode == 1);
            let data = stride - EXTRA_VEC4S as usize;
            for k in 0..count as usize {
                let at = first as usize + k * stride;
                let record = &mut instance.records[at..at + stride];
                let [age, random, size] = [record[data], record[data + 1], record[data + 2]];
                let age = if size[3] > 0.0 { age[3] / size[3] } else { 0.0 };
                let (moved, faster) = velocity.profile.change(time - instance.start, age.into());
                // a particle between two constants keeps its place between them
                let pick = |v: [f64; 6]| {
                    Vec3::from_array([0, 1, 2].map(|i| {
                        (v[i] + (v[i + 3] - v[i]) * f64::from(random[i])) as f32
                    }))
                };
                let (moved, faster) = (place(pick(moved)), place(pick(faster)));
                let add = |v: &mut [f32; 4], d: Vec3| {
                    v[0] += d.x;
                    v[1] += d.y;
                    v[2] += d.z;
                };
                add(&mut record[0], moved);
                add(&mut record[data], faster);
                if stretched {
                    add(&mut record[2], faster);
                }
            }
        }
    }
}

fn collision_world(state: &mut State) {
    let mut colliders = Vec::new();
    for (ii, instance) in state.instances.iter().enumerate().filter(|i| i.1.active) {
        for (c, (node, layer, geom)) in instance.colliders.iter().enumerate() {
            let pose = &instance.poses[node * NODE_FLOATS..][..NODE_FLOATS];
            if pose[19] != 0.0 {
                colliders.push(ColliderInstance {
                    geom: geom.clone(),
                    world: Affine::from_cols(&matrix(pose).to_cols_array_2d()),
                    layer: *layer,
                    id: ((ii as u64) << 32) | c as u64,
                });
            }
        }
    }
    if !state.world.as_ref().is_some_and(|w| w.same(&colliders)) {
        state.world = (!colliders.is_empty()).then(|| Rc::new(CollisionWorld::new(&colliders)));
    }
}

/// Simulates the active instances at `time`. The output is the crate's warnings.
#[no_mangle]
pub extern "C" fn simulate(time: f64) {
    with(|state| {
        collision_world(state);
        // every ExternalForcesModule chooses among all fields
        let mut fields = Vec::new();
        for (ii, instance) in state.instances.iter().enumerate().filter(|i| i.1.active) {
            for (node, layer, params) in &instance.fields {
                let pose = &instance.poses[node * NODE_FLOATS..][..NODE_FLOATS];
                if pose[19] != 0.0 {
                    let field = FieldInstance {
                        params: params.clone(),
                        world: matrix(pose),
                        layer: *layer,
                        own_node: Some(*node as u32),
                        id: ((ii as u64) << 32) | *node as u64,
                    };
                    fields.push((ii, field));
                }
            }
        }
        let mut warnings = Vec::new();
        for (ii, instance) in state.instances.iter_mut().enumerate() {
            instance.records.clear();
            instance.ranges.clear();
            if !instance.active {
                continue;
            }
            let own: Vec<FieldInstance> = fields
                .iter()
                .map(|(fi, f)| FieldInstance {
                    own_node: f.own_node.filter(|_| *fi == ii),
                    ..f.clone()
                })
                .collect();
            instance.scene.set_force_fields(&own);
            instance.scene.set_collision_world(state.world.clone());
            start_clocks(instance, time);
            let poses = &instance.poses;
            let pose = |n: u32| node_pose(&poses[n as usize * NODE_FLOATS..][..NODE_FLOATS]);
            let past = |n: u32, t: f64| {
                let mut out = [0.0f32; NODE_FLOATS];
                // SAFETY: the page writes 20 floats and calls nothing of this module
                let known = unsafe { history(ii as u32, n, t, out.as_mut_ptr()) };
                (known != 0).then(|| node_pose(&out))
            };
            instance.scene.frame_history(
                time,
                &pose,
                Some(&past),
                &mut instance.records,
                &mut instance.ranges,
            );
            apply_velocities(instance, time);
            warnings.append(&mut instance.scene.warnings);
        }
        state.output = json!(warnings).to_string().into_bytes();
    })
}

/// Builds the geometry of every slot for one camera: `right`, `up`, `forward`, `eye` (3 floats
/// each) and the projection's x scale, in Unity world space.
///
/// # Safety
/// `camera` is 13 floats in this module's memory.
#[no_mangle]
pub unsafe extern "C" fn expand(camera: *const f32) {
    let camera = expand::Camera::new(std::slice::from_raw_parts(camera, 13));
    with(|state| {
        for slot in &mut state.slots {
            let instance = &state.instances[slot.instance];
            let scene = &instance.scene;
            let system = &scene.systems[slot.system];
            slot.clear();
            if slot.trail {
                if let Some(&(first, count)) = scene.trail_ranges.get(slot.system) {
                    if instance.active {
                        slot.trails(&scene.trail_out, first, count, &camera);
                    }
                }
            } else if let Some(&(first, count)) = instance.ranges.get(slot.system) {
                let pose = &instance.poses[system.node as usize * NODE_FLOATS..][..NODE_FLOATS];
                let local = Mat3::from_quat(matrix(pose).to_scale_rotation_translation().1);
                slot.particles(
                    &instance.records,
                    first,
                    count,
                    system,
                    &state.meshes,
                    local,
                    &camera,
                );
            }
        }
    })
}

/// Of a slot after `expand`: 0 vertex floats (46 per vertex), 1 indices, 2 center (3 floats).
#[no_mangle]
pub extern "C" fn slot_ptr(slot: u32, what: u32) -> *const u8 {
    with(|state| {
        let slot = &state.slots[slot as usize];
        match what {
            0 => slot.vertices.as_ptr().cast(),
            1 => slot.indices.as_ptr().cast(),
            _ => slot.center.as_ptr().cast(),
        }
    })
}

#[no_mangle]
pub extern "C" fn slot_len(slot: u32, what: u32) -> usize {
    with(|state| {
        let slot = &state.slots[slot as usize];
        match what {
            0 => slot.vertices.len(),
            _ => slot.indices.len(),
        }
    })
}

/// The live particles of a slot, for checks: `slot_live` records of `slot_stride` vec4, the first
/// (center, colour).
#[no_mangle]
pub extern "C" fn records(slot: u32) -> *const u8 {
    with(|state| {
        let slot = &state.slots[slot as usize];
        let instance = &state.instances[slot.instance];
        let first = instance.ranges.get(slot.system).map_or(0, |r| r.0);
        instance.records[first as usize..].as_ptr().cast()
    })
}

#[no_mangle]
pub extern "C" fn record_count(slot: u32) -> u32 {
    with(|state| {
        let slot = &state.slots[slot as usize];
        let ranges = &state.instances[slot.instance].ranges;
        ranges.get(slot.system).map_or(0, |r| r.1)
    })
}

#[no_mangle]
pub extern "C" fn record_stride(slot: u32) -> u32 {
    with(|state| {
        let slot = &state.slots[slot as usize];
        state.instances[slot.instance].scene.systems[slot.system].stride
    })
}

#[no_mangle]
pub extern "C" fn output_ptr() -> *const u8 {
    with(|state| state.output.as_ptr())
}

#[no_mangle]
pub extern "C" fn output_len() -> usize {
    with(|state| state.output.len())
}
