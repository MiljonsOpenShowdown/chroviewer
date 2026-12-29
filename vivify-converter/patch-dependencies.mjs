// SPDX-License-Identifier: GPL-3.0-or-later
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function patchDependencies(vendor, crate) {
  const patch = (file, before, after) => {
    const path = join(vendor, file);
    const source = readFileSync(path, 'utf8');
    if (source.split(before).length !== 2) throw new Error(`${file}: patch anchor is not unique`);
    writeFileSync(path, source.replace(before, after));
  };
  copyFileSync(join(crate, 'particles/src/animated.rs'), join(vendor, 'bsr-particles/src/sim/animated.rs'));
  patch('bsr-particles/src/sim/mod.rs', 'mod build;', 'mod build;\nmod animated;');
  patch(
    'bsr-particles/src/sim/mod.rs',
    'pub force_profile: Option<ForceProfile>,',
    `pub force_profile: Option<ForceProfile>,
    gravity_profile: Option<ForceProfile>,
    lifetime_profile: Option<animated::ScalarProfile>,
    angle_profile: Option<animated::ScalarProfile>,`,
  );
  patch(
    'bsr-particles/src/sim/build.rs',
    'force_profile: None,',
    'force_profile: None, gravity_profile: None, lifetime_profile: None, angle_profile: None,',
  );
  patch(
    'bsr-particles/src/sim/emission.rs',
    'self.initial.start_lifetime.as_ref(),',
    'self.animated_lifetime(birth).as_ref().or(self.initial.start_lifetime.as_ref()),',
  );
  patch(
    'bsr-particles/src/sim/particle_init.rs',
    '        shape::sample(\n            self.shape.as_ref(),',
    '        let animated_shape = self.animated_shape(birth);\n        shape::sample(\n            animated_shape.as_ref().or(self.shape.as_ref()),',
  );
  patch(
    'bsr-particles/src/sim/motion.rs',
    '        if let Some(g) = &self.gravity_modifier {',
    `        self.animated_gravity(particle.birth, age, loop_time, hash_random(seed, particle.index, channel::GRAV), frame, pos, vel);
        if let Some(g) = &self.gravity_modifier {`,
  );
  patch(
    'bsr-particles/src/scene/controls.rs',
    'impl ParticleScene {',
    `impl ParticleScene {
    pub fn set_animated_profile(&mut self, node: u32, kind: u32, values: &[f64]) {
        for i in self.systems_by_node.get(&node).cloned().unwrap_or_default() {
            self.systems[i].sim.set_animated_profile(kind, values);
            self.systems[i].capacity = self.capacity_of(i).clamp(1, super::MAX_CAPACITY);
        }
    }
`,
  );
  writeFileSync(join(vendor, 'bsr-particles/.cargo-checksum.json'), '{"files":{}}');
  patch(
    'bsr-vivify/src/convert/builder.rs',
    '    let mut out = Vec::new();\n    // LightType',
    '    let mut out = vec!["SOFTPARTICLES_ON".to_string()];\n    // LightType',
  );
  patch(
    'bsr-vivify/src/convert/textures.rs',
    '        // R32G32B32A32_SFloat:',
    '        12 => (TextureFormat::Rgba16f, false, None),\n        // R32G32B32A32_SFloat:',
  );
  for (const [format, note] of [
    [52, 'GraphicsFormat {cf} drawn as R16G16B16A16_SFloat'],
    [28, 'GraphicsFormat {cf} (R16G16B16A16_SNorm) drawn as R16G16B16A16_SFloat, clamped to [-1, 1]'],
  ])
    patch(
      'bsr-vivify/src/convert/textures.rs',
      `${format} => (TextureFormat::Rgba16f, false, Some(format!("${note}")))`,
      `${format} => (TextureFormat::Rgba16f, false, None)`,
    );
  copyFileSync(join(crate, 'src/blend_tree.rs'), join(vendor, 'bsr-vivify/src/convert/animation/blend_tree.rs'));
  patch(
    'bsr-vivify/src/pack/animation.rs',
    '    pub clip: Option<usize>,',
    '    pub clip: Option<usize>,\n    #[serde(default)] pub blend_tree: Option<serde_json::Value>,',
  );
  patch('bsr-vivify/src/convert/animation/mod.rs', 'mod avatar;', 'mod avatar;\ninclude!("blend_tree.rs");');
  const animationPath = join(vendor, 'bsr-vivify/src/convert/animation/mod.rs');
  let animation = readFileSync(animationPath, 'utf8');
  const start = animation.indexOf('                if leaves.len() > 1 {');
  const end = animation.indexOf('                let clip = leaves', start);
  if (start < 0 || end < 0) throw new Error('blend tree source changed');
  animation =
    animation.slice(0, start) +
    `                let blend_tree = st.array("m_BlendTreeConstantArray").first().and_then(|bt| blend_tree(self, data(bt).array("m_NodeArray"), &clip_refs, 0, 0));\n` +
    animation.slice(end);
  animation = animation.replace(
    '                    clip,\n                    speed:',
    '                    clip, blend_tree,\n                    speed:',
  );
  writeFileSync(animationPath, animation);
  patch(
    'bsr-vivify/src/pack/node.rs',
    'pub struct Node {',
    'pub struct Node {\n    #[serde(default)] pub projector: Option<serde_json::Value>,',
  );
  patch(
    'bsr-vivify/src/convert/prefab.rs',
    '            nodes.push(Node {',
    `            let projector = n.components.iter().find(|(class, _)| *class == 119).and_then(|&(_, r)| {
                let value = self.win.read(r).ok()?;
                let material = value.get("m_Material").and_then(|p| self.win.resolve(r.0, p)).and_then(|r| self.material(r));
                let number = |name: &str, fallback: f32| value.get(name).map_or(fallback, |v| v.as_f64() as f32);
                Some(serde_json::json!({"enabled": value.int("m_Enabled") != 0, "material": material,
                    "near": number("m_NearClip", 0.1), "far": number("m_FarClip", 100.0),
                    "fov": number("m_FieldOfView", 30.0), "aspect": number("m_AspectRatio", 1.0),
                    "orthographic": value.int("m_Orthographic") != 0, "size": number("m_OrthographicSize", 5.0),
                    "ignore_layers": value.int("m_IgnoreLayers") as u32}))
            });
            nodes.push(Node { projector,`,
  );
}
