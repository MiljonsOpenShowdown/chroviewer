// SPDX-License-Identifier: GPL-3.0-or-later
// Builds src/renderer/vivify/vivify-{converter,particles}.wasm. Needs rustup and node
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { patchDependencies } from './patch-dependencies.mjs';

const crate = dirname(fileURLToPath(import.meta.url));
// each crate's WASM file in src/renderer/vivify/
const outputs = ['vivify_converter', 'vivify_particles'];

// ask rustup for the tools of rust-toolchain.toml: another rustc can be first in PATH
const which = (tool) => execFileSync('rustup', ['which', tool], { cwd: crate, encoding: 'utf8' }).trim();

// panic messages keep source paths: take the local folders out of them
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo');
const rustflags = [`--remap-path-prefix=${cargoHome}=cargo`, `--remap-path-prefix=${crate}=vivify-converter`];

const env = {
  ...process.env,
  RUSTC: which('rustc'),
  CARGO_ENCODED_RUSTFLAGS: rustflags.join('\x1f'),
  CARGO_TARGET_DIR: join(crate, 'target'),
};
const cargo = (args, stdout) =>
  execFileSync(which('cargo'), args, { cwd: crate, env, stdio: ['ignore', stdout, 'inherit'], encoding: 'utf8' });

// bsr-vivify stops at varying location 15, a limit of WebGPU. WebGL2 links varyings by name, so a copy of the
// dependencies takes all 32 registers of D3D
const vendor = join(crate, 'target/vendor');
const vendorConfig = join(crate, 'target/vendor.toml');
writeFileSync(vendorConfig, cargo(['vendor', '--locked', vendor], 'pipe'));
for (const [name, limits] of [
  ['stage.rs', 3],
  ['geometry.rs', 2],
]) {
  const path = join(vendor, 'bsr-vivify/src/shader/dxbc', name);
  const source = readFileSync(path, 'utf8');
  const limit = /(?<=\b[lov] (?:>=|<) )16\b/g;
  if (source.match(limit)?.length !== limits) throw new Error(`${name}: the varying limits are not as expected`);
  writeFileSync(path, source.replace(limit, '32'));
}
// the pack has no bounds of its meshes: the viewer needs those of the author to know what is out of view
for (const [name, field, added] of [
  ['pack/resources.rs', 'pub points: Vec<bool>,', '#[serde(default)] pub bounds: ([f32; 3], [f32; 3]),'],
  ['convert/meshes.rs', 'points: drawn.iter().map(|s| s.topology == 5).collect(),', 'bounds: m.bounds,'],
]) {
  const path = join(vendor, 'bsr-vivify/src', name);
  const parts = readFileSync(path, 'utf8').split(field);
  if (parts.length !== 2) throw new Error(`${name}: the mesh is not as expected`);
  writeFileSync(path, parts.join(`${field} ${added}`));
}
// cargo refuses a changed copy by its checksums
writeFileSync(join(vendor, 'bsr-vivify/.cargo-checksum.json'), '{"files":{}}');
patchDependencies(vendor, crate);

cargo(
  ['build', '--workspace', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '--config', vendorConfig],
  'inherit',
);

const folder = join(crate, '../src/renderer/vivify');
mkdirSync(folder, { recursive: true });
for (const name of outputs) {
  copyFileSync(
    join(crate, `target/wasm32-unknown-unknown/release/${name}.wasm`),
    join(folder, `${name.replace('_', '-')}.wasm`),
  );
}
