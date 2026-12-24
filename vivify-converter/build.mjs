// SPDX-License-Identifier: GPL-3.0-or-later
// Builds src/renderer/vivify/vivify-{converter,particles}.wasm. Needs rustup and node
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const crate = dirname(fileURLToPath(import.meta.url));
// each crate's WASM file in src/renderer/vivify/
const outputs = ['vivify_converter', 'vivify_particles'];

// ask rustup for the tools of rust-toolchain.toml: another rustc can be first in PATH
const which = (tool) => execFileSync('rustup', ['which', tool], { cwd: crate, encoding: 'utf8' }).trim();

// panic messages keep source paths: take the local folders out of them
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo');
const rustflags = [`--remap-path-prefix=${cargoHome}=cargo`, `--remap-path-prefix=${crate}=vivify-converter`];

execFileSync(which('cargo'), ['build', '--workspace', '--release', '--locked', '--target', 'wasm32-unknown-unknown'], {
  cwd: crate,
  stdio: 'inherit',
  env: {
    ...process.env,
    RUSTC: which('rustc'),
    CARGO_ENCODED_RUSTFLAGS: rustflags.join('\x1f'),
    CARGO_TARGET_DIR: join(crate, 'target'),
  },
});

const folder = join(crate, '../src/renderer/vivify');
mkdirSync(folder, { recursive: true });
for (const name of outputs) {
  copyFileSync(
    join(crate, `target/wasm32-unknown-unknown/release/${name}.wasm`),
    join(folder, `${name.replace('_', '-')}.wasm`),
  );
}
