# vivify-converter

Turns the Unity asset bundle of a Vivify map into a pack the viewer can draw, plus WebGL2 (GLSL ES 3.00) shaders. It is the converter of BeatLeader-Replayer (`crates/bsr-vivify`) with one more step, compiled to WASM.

A separate WASM module uses `bsr-particles` to sample particle systems at song time and build geometry for the current camera.

The particle module also exposes AudioLink analysis, run in a separate web worker. Its source is ported from `crates/bsr-game/src/audio/audio_link` of the local BeatLeader-Replayer revision `1dedb59dac71525247a83fc42cdf30a679933c7a`.

## License and source

This folder and the built files `vivify-converter.wasm` and `vivify-particles.wasm` in `src/renderer/vivify/` are GPL-3.0-or-later (see [LICENSE](LICENSE)). Both modules contain code of [BeatLeader-Replayer](https://github.com/BeatLeader/BeatLeader-Replayer) (GPL-3.0-or-later) at commit `ffdc702e693fd78444d2d598a172d0e0350ec6d7`. Their source is this folder plus that commit, with the one change `build.mjs` makes (see Build).

## Build

```sh
node vivify-converter/build.mjs
```

This needs rustup and node. `rust-toolchain.toml` picks the Rust version. The script writes both WASM files into `src/renderer/vivify/`.

`bsr-vivify` refuses varyings past location 15, a limit of WebGPU. The script copies the dependencies to `target/vendor` (`cargo vendor`) and raises this limit in the copy to the 32 registers of D3D. WebGL2 links varyings by name; a program with more than the device has does not link, and the viewer reports it. It also adds `bounds` (center, extent; Unity's `m_LocalAABB`) to the meshes of the pack, which the viewer culls by.

The release build uses `opt-level = 3`. With `"s"` the file is about 25% smaller after gzip, but a large map converts about 60% slower.

`patch-dependencies.mjs` also adds animated particle lifetime, gravity and cone angle profiles, one-dimensional and direct animator blend trees, Projector components and the soft-particle engine keyword. The renderer handles signed normalized and full float render textures using their original GraphicsFormat. `src/samplers.rs` separates WGSL image/sampler pairs for GLSL and maps the resulting bindings back to the original pack textures.

## Converter interface

A plain C ABI without imports. A panic is a trap: use a new instance after one.

- `alloc(len) -> ptr`, `free(ptr, len)`
- `begin(winPtr, winLen, reqPtr, reqLen) -> status`: Windows bundle and the request JSON (`bsr_vivify::pack::Request`)
- `android_wanted() -> count`: programs that need the Android bundle
- `finish(androidPtr, androidLen) -> status`: `0, 0` for no Android bundle
- `point_shadows()`: after `finish`, whose result it replaces: the JSON with the programs for shadows of point lights, empty without such a light. The pack holds without it, so a trap here costs only these shadows
- `output_ptr()`, `output_len()`: the result for status 0, a UTF-8 error text for status 1

The result, little endian: u32 JSON length, the JSON, zeros to a multiple of 16, the unchanged `BSRVIVPK` pack.

SpriteRenderer and TextMesh are not in the pack: `src/renderers.rs` adds them as meshes to `components.drawn` of the JSON, only for maps that have them. A font that Unity rasterizes itself is drawn from its file in the bundle. Unity's built-in font, and characters that a font lacks, use Geist (`public/fonts/geist-regular.ttf`, SIL Open Font License 1.1), which is compiled in.

The JSON is `{ "programs": [...] }` with the index of the pack programs. A program is either `{ "error": "..." }` or:

- `vertex`, `fragment`: the GLSL
- `blocks`: `{ name, binding, stage }` for each uniform block
- `textures`: `{ name, texture, sampler }` for each sampler uniform, with the pack bindings (`sampler` can be null)

## What the drawing part must know

The programs expect the values the BeatLeader-Replayer engine gives them (`crates/bsr-engine/src/vivify`), and write normal GL results.

- `vivify_frame` (binding 0): `(target height in pixels, 1, 0, 0)` for both stages
- Matrices: as in the engine. Programs with `reflection.d3d` take the D3D projection (`d3d_projection`: y flipped, reversed z) and `_ProjectionParams.x = -1`. The others take the GL projection
- `gl_Position` is GL clip space: y up, z in `[-w, w]` with near at `-w`. The depth buffer is the usual GL one (near 0, clear to 1), so Unity's depth compare applies as it is and three.js objects share the buffer. naga's `ADJUST_COORDINATE_SPACE` is off: each vertex shader ends with `z = w - 2z`, which undoes the reversed `[0, w]` range of the WGSL
- Front faces: Unity's front is clockwise on screen (`gl.frontFace(gl.CW)`), the other way round for a mirrored object
- Fragment shaders that read the position get a top-left origin and reversed depth, as in the engine. The height cancels out and y is `gl_FragCoord.y`, so the viewport must start at (0, 0) or screen space effects move
- Vertex attributes are at the pack's locations (`layout(location = n)`)
- `naga_vs_first_instance`, where a program has it, stays 0

## Limits

- Geometry and tessellation stages run in the vertex shader: `src/geometry.rs` (one draw vertex per possible output corner) and `src/tessellation.rs` (one instance per patch, triangle domain only). The viewer limits the segments per edge
- GLSL ES 3.00 cannot ask for the number of mip levels. The converter computes the full chain from the texture size, which is too high for a texture with fewer levels. The known shaders (Poiyomi's reflection probe size check) read only width and height of the same call
