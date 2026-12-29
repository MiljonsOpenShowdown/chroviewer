// SPDX-License-Identifier: GPL-3.0-or-later
// Compiled into bsr-particles::sim by build.mjs. Curves are installed before any simulation.
use super::{ForceProfile, Sim, SystemFrame};
use crate::curve::{curve_at, curve_max_abs, MinMaxCurve};

pub(super) struct ScalarProfile(Vec<f64>);

impl ScalarProfile {
    fn at(&self, time: f64) -> f64 {
        let x = (time * 60.0).max(0.0).min((self.0.len() - 1) as f64);
        let i = x as usize;
        let a = self.0[i];
        a + (self.0.get(i + 1).copied().unwrap_or(a) - a) * (x - i as f64)
    }
}

impl Sim {
    pub fn set_animated_profile(&mut self, kind: u32, values: &[f64]) {
        if values.is_empty() || values.iter().any(|v| !v.is_finite()) { return; }
        match kind {
            4 => {
                let base = self.gravity_modifier.as_ref().map_or(0.0, |g| g.scalar);
                self.gravity_profile = ForceProfile::new(1.0 / 60.0, values.iter().map(|g| [g - base, 0.0, 0.0]).collect());
            }
            5 => {
                let peak = values.iter().copied().fold(0.0, f64::max);
                let mut curve = self.initial.start_lifetime.clone().unwrap_or_else(|| MinMaxCurve::constant(peak));
                curve.scalar = peak;
                self.life_max = curve_max_abs(Some(&curve));
                self.lifetime_profile = Some(ScalarProfile(values.to_vec()));
                self.cap_binds = self.emits && (self.rate_const * self.life_max + self.burst_per_loop as f64 > self.max_particles as f64 || self.life_max > self.duration * 50.0);
                self.schedule = None;
                self.schedule_until = -1.0;
            }
            6 => self.angle_profile = Some(ScalarProfile(values.to_vec())),
            _ => return,
        }
        self.clear_cache();
    }

    pub(super) fn animated_lifetime(&self, birth: f64) -> Option<MinMaxCurve> {
        let value = self.lifetime_profile.as_ref()?.at(birth - self.prewarm_span + self.force_origin);
        let mut curve = self.initial.start_lifetime.clone().unwrap_or_else(|| MinMaxCurve::constant(value));
        curve.scalar = value;
        Some(curve)
    }

    pub(super) fn animated_shape(&self, birth: f64) -> Option<crate::shape::Shape> {
        let angle = self.angle_profile.as_ref()?.at(birth - self.prewarm_span + self.force_origin);
        let mut shape = self.shape.clone()?;
        shape.angle = angle;
        Some(shape)
    }

    pub(super) fn animated_gravity(&self, birth: f64, age: f64, loop_time: f64, random: f64, frame: &SystemFrame, pos: &mut [f64; 3], vel: &mut [f64; 3]) {
        let Some(profile) = &self.gravity_profile else { return };
        let (d, v) = profile.effect(birth - self.prewarm_span + self.force_origin, age);
        let curve = self.gravity_modifier.clone().unwrap_or_else(|| MinMaxCurve::constant(0.0));
        let mut unit = curve.clone();
        unit.scalar += 1.0;
        let factor = curve_at(Some(&unit), loop_time, random) - curve_at(Some(&curve), loop_time, random);
        for axis in 0..3 {
            pos[axis] += frame.gravity_local[axis] * d[0] * factor;
            vel[axis] += frame.gravity_local[axis] * v[0] * factor;
        }
    }
}
