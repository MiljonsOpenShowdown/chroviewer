// SPDX-License-Identifier: GPL-3.0-or-later
//! An Animator that drives the VelocityOverLifetime module: every live particle's velocity changes
//! with it, so a particle is moved by the integral of the change over its own life.

/// Seconds between two samples.
const STEP: f64 = 1.0 / 60.0;
/// Per sample: the change of the module's min x, y, z and max x, y, z, and the simulation speed.
pub const SAMPLE: usize = 7;

pub struct Profile {
    samples: Vec<[f64; SAMPLE]>,
    /// At the start of each sample: the simulation clock, and the changes summed over it.
    sums: Vec<(f64, [f64; 6])>,
}

impl Profile {
    pub fn new(values: &[f64]) -> Option<Profile> {
        let samples = values.as_chunks::<SAMPLE>().0.to_vec();
        let mut at = (0.0, [0.0; 6]);
        let sums = samples
            .iter()
            .map(|s| {
                let start = at;
                at.0 += s[6] * STEP;
                at.1 = std::array::from_fn(|i| at.1[i] + s[i] * s[6] * STEP);
                start
            })
            .collect();
        (!samples.is_empty()).then_some(Profile { samples, sums })
    }

    /// The simulation clock and the sums at an elapsed time; the end samples go on past the ends.
    fn at(&self, time: f64) -> (f64, [f64; 6]) {
        let k = ((time / STEP).floor().max(0.0) as usize).min(self.samples.len() - 1);
        let (sample, (clock, sum)) = (&self.samples[k], self.sums[k]);
        let step = (time - k as f64 * STEP) * sample[6];
        (clock + step, std::array::from_fn(|i| sum[i] + sample[i] * step))
    }

    /// The elapsed time at which the simulation clock shows `clock`.
    fn time_of(&self, clock: f64) -> f64 {
        let k = self.sums.partition_point(|s| s.0 <= clock).max(1) - 1;
        let speed = self.samples[k][6];
        let past = if speed > 1e-9 {
            (clock - self.sums[k].0) / speed
        } else {
            0.0
        };
        k as f64 * STEP + past
    }

    /// For a particle of `age` simulation seconds at `time`: how far it is moved and how much faster
    /// it is now, each as min x, y, z and max x, y, z.
    pub fn change(&self, time: f64, age: f64) -> ([f64; 6], [f64; 6]) {
        let (clock, sum) = self.at(time);
        let (_, born) = self.at(self.time_of(clock - age));
        let k = ((time / STEP).floor().max(0.0) as usize).min(self.samples.len() - 1);
        let now = std::array::from_fn(|i| self.samples[k][i]);
        (std::array::from_fn(|i| sum[i] - born[i]), now)
    }
}
