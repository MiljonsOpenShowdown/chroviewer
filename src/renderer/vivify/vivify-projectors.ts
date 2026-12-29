import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';

import type { VivifyProgram, VivifyProjector } from './pack';
import type { VivifyShader } from './vivify-gpu';

const bias = new Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const mirror = new Matrix4().makeScale(1, 1, -1);

/** Projector cookie coordinates and the linear depth used by its falloff texture. */
export function vivifyProjectorMatrices(settings: VivifyProjector, world: Matrix4, receiver: Matrix4) {
  const near = Math.max(settings.near, 1e-4);
  const far = Math.max(settings.far, near + 1e-3);
  const aspect = Math.max(settings.aspect, 1e-4);
  const top = settings.orthographic ? settings.size : near * Math.tan((settings.fov * Math.PI) / 360);
  const projection = settings.orthographic
    ? new Matrix4().makeOrthographic(-top * aspect, top * aspect, top, -top, near, far)
    : new Matrix4().makePerspective(-top * aspect, top * aspect, top, -top, near, far);
  const view = mirror.clone().multiply(world.clone().invert()).multiply(receiver);
  const volume = projection.multiply(view);
  const cookie = bias.clone().multiply(volume);
  // unity_ProjectorClip.xy is linear distance along the projector, independent of perspective.
  const falloff = new Matrix4()
    .set(0, 0, -1 / (far - near), -near / (far - near), 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 1)
    .multiply(view);
  return { volume, cookie, falloff };
}

/** Use the bundle's original projector shader, with an explicit clip to its projection volume. */
export function vivifyProjectorShader(shader: VivifyShader, inputs: VivifyProgram['reflection']['inputs']) {
  const position = inputs.find(({ location }) => location === 0);
  if (position === undefined) return;
  const { material } = shader;
  const volume = { value: new Matrix4() };
  material.uniforms._VivifyProjectorVolume = volume;
  material.vertexShader = `precision highp float;\nuniform mat4 _VivifyProjectorVolume;\nout vec4 vivifyProjectorPosition;\n${material.vertexShader.replace('void main()', 'void vivify_projector_vertex()')}\nvoid main() { vivify_projector_vertex(); vivifyProjectorPosition = _VivifyProjectorVolume * vec4(_p2vs_location0.xyz, 1.0); }`;
  material.fragmentShader = `precision highp float;\nin vec4 vivifyProjectorPosition;\n${material.fragmentShader.replace('void main()', 'void vivify_projector_fragment()')}\nvoid main() { vec4 p = vivifyProjectorPosition; if (p.w <= 0.0 || any(greaterThan(abs(p.xyz), vec3(p.w)))) discard; vivify_projector_fragment(); }`;
  shader.projectorVolume = volume;
  material.needsUpdate = true;
}

/** Alias an existing mesh's attributes to the input names used by the projector program. */
export function vivifyProjectorGeometry(source: BufferGeometry, inputs: VivifyProgram['reflection']['inputs']) {
  const geometry = new BufferGeometry();
  geometry.setIndex(source.getIndex());
  geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
  const count = source.getAttribute('position')?.count ?? Object.values(source.attributes)[0]?.count ?? 0;
  for (const { location, components } of inputs) {
    const name = `_p2vs_location${String(location)}`;
    const standard =
      location === 0
        ? 'position'
        : location === 1
          ? 'normal'
          : location === 2
            ? 'tangent'
            : location === 3
              ? 'color'
              : location === 4
                ? 'uv'
                : `uv${String(location - 4)}`;
    const attribute = source.getAttribute(name) ?? source.getAttribute(standard);
    if (attribute !== undefined) geometry.setAttribute(name, attribute);
    else {
      const data = new Float32Array(count * components);
      if (location === 3) data.fill(1);
      geometry.setAttribute(name, new BufferAttribute(data, components));
    }
  }
  geometry.boundingBox = source.boundingBox?.clone() ?? null;
  geometry.boundingSphere = source.boundingSphere?.clone() ?? null;
  return geometry;
}
