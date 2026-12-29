// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/vivify/{instances,pipelines,load}/, changed for WebGL2/three.js
import {
  Box3,
  BufferGeometry,
  DataTexture,
  GLSL3,
  Mesh,
  Matrix4,
  PerspectiveCamera,
  RawShaderMaterial,
  Scene,
  Vector3,
  WebGLRenderTarget,
  type IUniform,
  type Texture,
  type WebGLRenderer,
} from 'three';

import type { FogUniforms } from '../bloomfog/pipeline';
import type {
  VivifyGeometryProgram,
  VivifyMaterial,
  VivifyNode,
  VivifyPack,
  VivifyPass,
  VivifySkinnedRenderer,
} from './pack';
import { VivifyAudioLink } from './vivify-audio-link';
import { blitMesh, createVivifyGeometries, vivifyMesh } from './vivify-geometry';
import { createVivifyFalloff, hasVivifyShadows } from './vivify-lights';
import { VIVIFY_OBJECT_PROPERTIES } from './vivify-objects';
import { hasVivifyProbes } from './vivify-probes';
import { vivifyProjectorGeometry, vivifyProjectorShader } from './vivify-projectors';
import type { VivifyPropertyValues } from './vivify-property-values';
import { pulledVertexShader, VIVIFY_MESH_PLACES } from './vivify-pulled-vertices';
import { CULL_FRONT, LAST_OPAQUE_QUEUE, vivifyRenderState } from './vivify-render-state';
import { VivifyShaderGeometry, type VivifyGeometryUniforms } from './vivify-shader-geometry';
import { VivifySkinning } from './vivify-skin';
import { VivifyTextures } from './vivify-textures';
import { planVivifyBlock, vivifyMissesValue, VivifyValues, type VivifyBlockPlan } from './vivify-uniforms';

/** Uploads and compiles stay below this per frame, so that playback goes on while a map loads. */
const LOAD_STEP_MS = 8;

const FULL_COLOR_MASK = 15;

/** The pass index of a material's ForwardAdd pass, which comes after the others. */
const ADD_PASS = -1;

/** ShadowCastingMode of a renderer that draws into shadow maps only. */
export const SHADOWS_ONLY = 3;

/** The pass index of a material's ShadowCaster pass. */
const CASTER_PASS = -2;

const isDepthTexture = (name: string) => name === '_CameraDepthTexture' || name === '_LastCameraDepthTexture';

const readsDepthTexture = ({ reflection }: VivifyPack['programs'][number]) =>
  reflection.textures.some(({ name }) => isDepthTexture(name));

/** The textures that the game sets for every shader, by our name for them. */
const GAME_TEXTURES: Partial<Record<string, '_BloomPrePassTexture' | '_GameBlueNoiseTex'>> = {
  _BloomPrePassTexture: '_BloomPrePassTexture',
  _GlobalBlueNoiseTex: '_GameBlueNoiseTex',
};

/** The _ShadowMapTexture of a view without shadows. */
const UNSHADOWED = new DataTexture(new Uint8Array(4).fill(255), 1, 1);
UNSHADOWED.needsUpdate = true;

/** The converter's log lines about what is drawn: materials, shaders, textures, text, meshes, animations, videos. */
const CONVERTER_LOG =
  /^(material|texture|render texture|text|sprite|mesh|collider mesh|animation clip|animator controller|controller|clip|avatar|videos?:?|prefab components:) |^\S.* pass \d+(:| \()|: UsePass | keywords \[/;

/** What Graphics.Blit sets for its source. */
export const BLIT_PROPERTIES = ['_MainTex_TexelSize', '_MainTex_ST'] as const;

type VertexInputs = VivifyPack['programs'][number]['reflection']['inputs'];

/** One pass of a material. */
export interface VivifyShader {
  material: RawShaderMaterial;
  geometry?: VivifyGeometryProgram;
  /** By binding point; -1 is the block with the height of the target. */
  blocks: { name: string; plan: number }[];
  cullFront: boolean;
  /** Red, green, blue, alpha; null for all or none. */
  colorMask: [boolean, boolean, boolean, boolean] | null;
  /** By the name of the property: the uniforms, and the textures by asset name that events put there. */
  textures: { name: string; is2D: boolean; uniform: IUniform<Texture>; own: Texture; written: Map<string, Texture> }[];
  clampOutput?: IUniform<boolean>;
  grabBefore?: string[];
  /** It reads _CameraDepthTexture. */
  readsDepth: boolean;
  /** The _ShadowMapTexture of a point light: it follows the light. */
  shadowCube?: IUniform<Texture | null>;
  /** Its unity_SpecCube0 and 1, where a prefab has a reflection probe: they follow the renderer. */
  specCubes: { uniform: IUniform<Texture>; own: Texture }[];
  projectorVolume?: IUniform<Matrix4>;
}

/** The material of a Blit, with the numbers and the textures that events write into it. */
export interface VivifyBlitMaterial {
  asset: string;
  numbers: string[];
  textures: [property: string, asset: string][];
}

/** One pass of what a renderer shows in one material slot. */
export interface VivifyDraw {
  node: number;
  slot: number;
  /** An animator can put other materials into a slot; each is a draw of its own. */
  material: number;
  ownMaterial: boolean;
  rendererEnabled: boolean;
  queue: number;
  shader: VivifyShader;
  geometry: BufferGeometry;
  /** Its vertices follow bones, so an instance needs a geometry of its own. */
  skinned: VivifySkinnedRenderer | null;
  /** Events switch these: the draw shows while each is as it says. */
  keywords: [name: string, on: boolean][];
  /** A ForwardAdd pass: drawn once for each per-pixel light that reaches the renderer. */
  pixelLight: boolean;
  /** Of a ForwardAdd pass: the lights that it is for, by VivifyLight.shadows as drawn. Undefined for all. */
  shadowKinds?: number[];
  /** A ShadowCaster pass: drawn into the camera's depth texture and the shadow maps only. */
  caster: boolean;
  cameraPath?: 'forward' | 'vertex';
  /** ShadowCastingMode; a particle system and a trail have none and cast no shadow. */
  castShadows?: number;
  /** What Unity culls the renderer by, in the space of its node or root bone. Undefined where it is not known. */
  cullBounds?: Box3;
  /** A ParticleSystemRenderer's: the geometry here is only a stand-in with the shader's attributes. */
  particle?: 'particles' | 'trail';
}

/** A vivify node's particle system, as far as its draws need it. */
interface ParticleRenderer {
  tag: { renderer?: { m_Enabled?: boolean } };
  material: number | null;
  trail_material: number | null;
}

/** Unity's Quad. */
const PARTICLE_STAND_IN = JSON.stringify({ Builtin: 10210 });
const TRAIL_KEY = 'trail:';

/** What events write into the materials of the prefabs. */
type VivifyWritten = Pick<VivifyPropertyValues, 'names' | 'textures'>;

type PendingDraw = Omit<VivifyDraw, 'geometry'> & { mesh: string; submesh: number };

/** Undefined for bounds that say nothing: none, zero or not finite (null in JSON). */
function authorBounds(bounds: VivifySkinnedRenderer['bounds']) {
  if (bounds === undefined || !bounds.flat().every(Number.isFinite) || !bounds[1].some((size) => size > 0)) return;
  return new Box3().setFromCenterAndSize(new Vector3(...bounds[0]), new Vector3(...bounds[1]).multiplyScalar(2));
}

const withoutVersion = (source: string) => source.replace(/^#version 300 es\s*/, '');

/**
 * The reference draws into 8 bit colours, which stop at 0 and 1 before they are blended; ours can be half float. A Blit
 * can switch that off, a reflection probe has a higher limit: without one a NaN would spread over the mips.
 */
const clampOutput = (source: string, uniform?: '_VivifyClampOutput' | '_VivifyOutputLimit') =>
  /out vec4 _fs2p_location0;/.test(source)
    ? `${source.replace('void main()', 'void vivify_main()')}
${uniform === undefined ? '' : `uniform ${uniform === '_VivifyClampOutput' ? 'bool' : 'float'} ${uniform};`}
${uniform === '_VivifyOutputLimit' ? 'uniform float _VivifyOutputMinimum;' : ''}
void main() {
  vivify_main();
  ${uniform === '_VivifyClampOutput' ? 'if (_VivifyClampOutput) ' : ''}_fs2p_location0 = clamp(_fs2p_location0, ${uniform === '_VivifyOutputLimit' ? '_VivifyOutputMinimum' : '0.0'}, ${uniform === '_VivifyOutputLimit' ? uniform : '1.0'});
}`
    : source;

/** Leaves to the ForwardAdd passes without shadows the lights that no pass with a shadow map is for. */
function splitPixelLights(draws: readonly VivifyDraw[]) {
  const key = ({ node, slot, material, particle }: VivifyDraw) =>
    `${String(node)}/${String(slot)}/${String(material)}/${String(particle)}`;
  const shadowed = new Map<string, number[]>();
  for (const draw of draws)
    if (draw.shadowKinds !== undefined)
      shadowed.set(key(draw), [...(shadowed.get(key(draw)) ?? []), ...draw.shadowKinds]);
  for (const draw of draws) {
    const taken = shadowed.get(key(draw));
    if (draw.pixelLight && taken !== undefined) draw.shadowKinds ??= [0, 1, 2].filter((kind) => !taken.includes(kind));
  }
}

/** The materials that animators can put into the slots of a prefab, by "node/slot". */
function swappedMaterials(pack: VivifyPack, nodes: readonly VivifyNode[]) {
  const swaps = new Map<string, Set<number>>();
  for (const { animator } of nodes) {
    if (animator === null) continue;
    const paths = new Map(animator.paths);
    for (const layer of pack.controllers[animator.controller ?? -1]?.layers ?? []) {
      for (const state of layer.states) {
        const clip = pack.clips[state.clip ?? -1];
        for (const { path, target, comp } of clip?.curves ?? []) {
          const node = paths.get(path);
          if (target !== 'MaterialSlot' || node === undefined) continue;
          const key = `${String(node)}/${String(comp)}`;
          const materials = swaps.get(key) ?? new Set();
          for (const material of clip?.pptr ?? []) if (material !== null) materials.add(material);
          swaps.set(key, materials);
        }
      }
    }
  }
  return swaps;
}

function animatedNames(pack: VivifyPack) {
  const names = new Set<string>();
  for (const { target } of pack.clips.flatMap(({ curves }) => curves)) {
    if (typeof target === 'string') continue;
    if ('Material' in target) names.add(target.Material);
    else if ('MaterialColor' in target) names.add(target.MaterialColor);
  }
  return names;
}

/** Runs work in steps of LOAD_STEP_MS. */
export function vivifyLoadSteps() {
  let end = performance.now() + LOAD_STEP_MS;
  return async (waitForFrame = false) => {
    if (!waitForFrame && performance.now() < end) return;
    await new Promise(requestAnimationFrame);
    end = performance.now() + LOAD_STEP_MS;
  };
}

/** The geometries, textures and programs of a pack's prefabs on one renderer. */
export class VivifyGpu {
  readonly values: VivifyValues;
  readonly plans: VivifyBlockPlan[] = [];
  readonly draws = new Map<string, VivifyDraw[]>();
  readonly trailDraws = new Map<string, VivifyDraw[]>();
  /** The passes of the Blit materials that can be drawn, by asset. */
  readonly blits = new Map<string, { pass: number; shader: VivifyShader }[]>();
  blitQuad = new BufferGeometry();
  /** What cannot be drawn, for the console. */
  readonly problems = new Set<string>();
  readonly ready: Promise<boolean>;
  /** Why `ready` is false, unless the context was lost. */
  failure: unknown;
  readonly skinning: VivifySkinning;
  /** Whether a program of the pack reads the camera's depth. */
  readonly readsDepth: boolean;
  /** The _CameraDepthTexture of the view that draws next. */
  depthTexture: Texture | undefined;
  /** The _ShadowMapTexture of the view that draws next, undefined without shadows. */
  shadowTexture: Texture | undefined;
  /** Whether a light can have shadows and a material shows them. */
  readsShadows = false;
  /** Whether a prefab has a reflection probe. */
  readonly hasProbes: boolean;
  /** Whether a point light can have shadows and a material shows them. */
  readonly hasPointShadows: boolean;
  /** The brightest colour that the materials of the prefabs give in the view that draws next. */
  readonly outputLimit = { value: 1 };
  readonly outputMinimum = { value: 0 };

  readonly textures: VivifyTextures;
  readonly audioLink: VivifyAudioLink | null;
  readonly projectors: { material: number; shader: VivifyShader; inputs: VertexInputs }[] = [];
  private readonly projectorGeometries = new Map<string, BufferGeometry>();
  private readonly namedTextures: ReadonlySet<string>;
  private readonly missingValues = new Set<string>();
  private readonly missingTextures = new Set<string>();
  private fog: FogUniforms | undefined;
  private readonly shaderGeometry: VivifyShaderGeometry;
  private readonly animated: Set<string>;
  private readonly vertexLighting: boolean;
  private readonly hasShadows: boolean;
  private falloff: Texture | undefined;
  /** By Blit material: the names of the properties that change. */
  private readonly blitNumbers = new Map<number, Set<string>>();
  private readonly planIndex = new Map<string, number>();
  private readonly shaders = new Map<string, VivifyShader | null>();
  private readonly meshInputs = new Map<string, VertexInputs>();
  private readonly geometries = new Map<string, BufferGeometry[]>();
  private readonly pending = new Map<string, PendingDraw[]>();
  private disposed = false;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly pack: VivifyPack,
    assets: readonly string[],
    private readonly blitMaterials: readonly VivifyBlitMaterial[],
    private readonly written: VivifyWritten,
    assignedObjects: boolean,
    private readonly trailMaterials: readonly string[],
    namedTextures: readonly string[],
    private readonly pixelLights: boolean,
  ) {
    this.hasProbes = assets.some((asset) => hasVivifyProbes(pack.prefabs[asset]));
    this.hasShadows = assets.some((asset) => hasVivifyShadows(pack.prefabs[asset] ?? []));
    this.hasPointShadows = pixelLights && pack.materials.some(({ add_shadows }) => add_shadows !== undefined);
    this.values = new VivifyValues(namedTextures, this.hasProbes, this.hasPointShadows);
    this.audioLink = pack.programs.some(({ reflection }) =>
      reflection.textures.some(({ name }) => name === '_AudioTexture'),
    )
      ? new VivifyAudioLink((problem) => this.problems.add(problem))
      : null;
    this.namedTextures = new Set(namedTextures);
    this.readsDepth = pack.programs.some(readsDepthTexture);
    this.textures = new VivifyTextures(pack, renderer);
    this.shaderGeometry = new VivifyShaderGeometry(pack, renderer, this.problems);
    this.skinning = new VivifySkinning(renderer, pack);
    this.animated = new Set([
      ...animatedNames(pack),
      ...written.names,
      ...(assignedObjects || trailMaterials.length > 0 ? VIVIFY_OBJECT_PROPERTIES : []),
    ]);
    this.vertexLighting = assets.some((asset) =>
      pack.prefabs[asset]?.some(({ lights }) =>
        lights?.some(({ kind, render_mode }) => (kind === 0 || kind === 2) && render_mode !== 1),
      ),
    );
    this.ready = this.load(assets).catch((error: unknown) => {
      console.warn('Vivify is off for this map:', error);
      this.failure = error;
      return false;
    });
  }

  private get stopped() {
    return this.disposed || this.renderer.getContext().isContextLost();
  }

  /** False when it was disposed or lost its context on the way. */
  private async load(assets: readonly string[]) {
    const step = vivifyLoadSteps();
    // first: a prefab with the same material shares its block plans
    this.collectBlits();
    this.collectProjectors(assets);
    this.collectTrails();
    for (const asset of assets) {
      this.collect(asset);
      await step();
      if (this.stopped) return false;
    }
    this.reportMissing();
    for (const texture of this.textures.all) {
      this.renderer.initTexture(texture);
      await step();
      if (this.stopped) return false;
    }
    for (const problem of this.textures.problems) this.problems.add(problem);
    if (!(await this.compile(step))) return false;
    for (const [asset, pending] of this.pending) {
      const draws: VivifyDraw[] = [];
      for (const { mesh, submesh, ...draw } of pending) {
        const stage = draw.shader.geometry;
        const geometry =
          stage === undefined
            ? this.geometry(mesh, submesh)
            : this.geometryStage(draw, mesh, submesh, stage, asset.startsWith(TRAIL_KEY));
        if (geometry !== undefined && this.shaderWorks(draw.shader)) draws.push({ ...draw, geometry });
        await step();
        if (this.stopped) return false;
      }
      splitPixelLights(draws);
      if (asset.startsWith(TRAIL_KEY)) this.trailDraws.set(asset.slice(TRAIL_KEY.length), draws);
      else this.draws.set(asset, draws);
    }
    this.pending.clear();
    for (const [asset, passes] of this.blits)
      this.blits.set(
        asset,
        passes.filter(({ shader }) => this.shaderWorks(shader)),
      );
    return this.warmUp(step);
  }

  private reportMissing() {
    const { materials, log } = this.pack;
    const report = (kind: string, entries: Iterable<string>) => {
      const list = [...entries].map((entry) => (entry.length > 120 ? `${entry.slice(0, 120)}...` : entry));
      if (list.length > 0) this.problems.add(`${kind}: ${list.join(', ')}`);
    };
    const failed = materials.flatMap(({ name, problem }) => (problem === null ? [] : [{ name, problem }]));
    report(
      'materials with a pass that is not converted',
      failed.map(({ name, problem }) => `${name} (${problem})`),
    );
    report(
      'converter',
      log.filter((line) => CONVERTER_LOG.test(line) && !failed.some(({ problem }) => line.endsWith(problem))),
    );
    report('shader values that are 0 here', this.missingValues);
    report('shader textures that are empty here', this.missingTextures);
  }

  /** After values.setFrame: the fog of the view that draws next. Its texture is read at the draw. */
  setFog(fog: FogUniforms) {
    this.fog = fog;
    this.values.setGameValues(fog);
  }

  /** The cubemap of a custom reflection probe. */
  cubemap(texture: number) {
    return this.textures.cubemap(texture) ?? undefined;
  }

  renderTexture(index: number) {
    return this.textures.renderTexture(index);
  }

  private collect(asset: string) {
    const nodes = this.pack.prefabs[asset] ?? [];
    const swaps = swappedMaterials(this.pack, nodes);
    const pending: PendingDraw[] = [];
    nodes.forEach(({ renderers }, node) => {
      for (const renderer of renderers) {
        const { mesh: own, kind, skinned, materials, enabled } = renderer;
        const { cast_shadows: castShadows, receive_shadows: receivesShadows } = renderer;
        const ref = skinned === null ? own : { Bundle: skinned.mesh };
        // text: TextMeshPro's mesh as the converter lays it out, with the font's materials per submesh
        if (
          (kind !== 'mesh' && kind !== 'skinned' && kind !== 'text') ||
          (castShadows === SHADOWS_ONLY && !this.hasShadows && !this.hasPointShadows) ||
          ref === null ||
          'Game' in ref
        )
          continue;
        const mesh = JSON.stringify(ref);
        const projectorInputs = this.projectors.flatMap(({ inputs }) => inputs);
        if (projectorInputs.length > 0)
          this.meshInputs.set(mesh, [...(this.meshInputs.get(mesh) ?? []), ...projectorInputs]);
        const meshBounds = 'Bundle' in ref ? this.pack.meshes[ref.Bundle]?.bounds : undefined;
        const cullBounds = authorBounds(skinned === null ? meshBounds : skinned.bounds);
        materials.forEach((ownMaterial, slot) => {
          const options = new Set(swaps.get(`${String(node)}/${String(slot)}`));
          if (ownMaterial !== null) options.add(ownMaterial);
          for (const material of options) {
            const entry = this.pack.materials[material];
            if (entry === undefined) continue;
            for (const { pass, index, pixelLight, shadowKinds, caster, cameraPath } of this.passes(
              entry,
              receivesShadows,
            )) {
              if (castShadows === SHADOWS_ONLY && !caster) continue;
              for (const { program, keywords } of this.keywordPrograms(entry, pass, receivesShadows)) {
                const shader = this.shader(material, index, { ...pass, program }, entry.queue, skinned !== null);
                if (shader === null) continue;
                const inputs = this.pack.programs[program]?.reflection.inputs ?? [];
                this.meshInputs.set(mesh, [...(this.meshInputs.get(mesh) ?? []), ...inputs]);
                pending.push({
                  node,
                  slot,
                  material,
                  ownMaterial: material === ownMaterial,
                  rendererEnabled: enabled,
                  queue: entry.queue,
                  shader,
                  mesh,
                  submesh: slot,
                  skinned,
                  keywords,
                  pixelLight,
                  shadowKinds,
                  caster,
                  cameraPath,
                  castShadows,
                  cullBounds,
                });
              }
            }
          }
        });
      }
    });
    this.collectParticles(nodes, swaps, pending);
    this.pending.set(asset, pending);
  }

  /** Slot 0 is the particles' material, slot 1 the trails'. */
  private collectParticles(nodes: readonly VivifyNode[], swaps: Map<string, Set<number>>, pending: PendingDraw[]) {
    nodes.forEach(({ particle }, node) => {
      if (particle == null) return;
      const { tag, material: own, trail_material: trail } = particle as ParticleRenderer;
      [own, trail].forEach((ownMaterial, slot) => {
        const options = new Set(swaps.get(`${String(node)}/${String(slot)}`));
        if (ownMaterial !== null) options.add(ownMaterial);
        for (const material of options) {
          const entry = this.pack.materials[material];
          if (entry === undefined) continue;
          for (const { pass, index, pixelLight, caster, cameraPath } of this.passes(entry)) {
            for (const { program, keywords } of this.keywordPrograms(entry, pass)) {
              const shader = this.shader(material, index, { ...pass, program }, entry.queue, true);
              if (shader === null) continue;
              const inputs = this.pack.programs[program]?.reflection.inputs ?? [];
              if (inputs.some(({ kind }) => kind === 'i' || kind === 'u')) {
                this.problems.add(`${shader.material.name}: integer vertex data on particles`);
                continue;
              }
              this.meshInputs.set(PARTICLE_STAND_IN, [...(this.meshInputs.get(PARTICLE_STAND_IN) ?? []), ...inputs]);
              pending.push({
                node,
                slot,
                material,
                ownMaterial: material === ownMaterial,
                rendererEnabled: tag.renderer?.m_Enabled !== false,
                queue: entry.queue,
                shader,
                mesh: PARTICLE_STAND_IN,
                submesh: 0,
                skinned: null,
                keywords,
                pixelLight,
                caster,
                cameraPath,
                particle: slot === 0 ? 'particles' : 'trail',
              });
            }
          }
        }
      });
    });
  }

  private collectTrails() {
    for (const asset of this.trailMaterials) {
      const material = this.pack.materialNames[asset];
      if (material === undefined) continue;
      const entry = this.pack.materials[material];
      if (entry === undefined) continue;
      const draws: PendingDraw[] = [];
      for (const { pass, index, pixelLight, caster, cameraPath } of this.passes(entry)) {
        for (const { program, keywords } of this.keywordPrograms(entry, pass)) {
          const shader = this.shader(material, index, { ...pass, program }, entry.queue, true);
          if (shader === null) continue;
          const inputs = this.pack.programs[program]?.reflection.inputs ?? [];
          if (inputs.some(({ kind }) => kind === 'i' || kind === 'u')) {
            this.problems.add(`${shader.material.name}: integer vertex data on saber trails`);
            continue;
          }
          this.meshInputs.set(PARTICLE_STAND_IN, [...(this.meshInputs.get(PARTICLE_STAND_IN) ?? []), ...inputs]);
          draws.push({
            node: 0,
            slot: 0,
            material,
            ownMaterial: true,
            rendererEnabled: true,
            queue: entry.queue,
            mesh: PARTICLE_STAND_IN,
            submesh: 0,
            skinned: null,
            shader,
            keywords,
            pixelLight,
            caster,
            cameraPath,
          });
        }
      }
      this.pending.set(TRAIL_KEY + asset, draws);
    }
  }

  private passes(
    { passes, vertex_lit: vertex = [], add, add_shadows: shadows, caster }: VivifyMaterial,
    receivesShadows = false,
  ) {
    const list: (Pick<VivifyDraw, 'pixelLight' | 'shadowKinds' | 'caster' | 'cameraPath'> & {
      pass: VivifyPass;
      index: number;
    })[] = passes.map((pass, index) => ({
      pass,
      index,
      pixelLight: false,
      caster: false,
      cameraPath: /^(always)?$/i.test(pass.light_mode) ? undefined : 'forward',
    }));
    for (const [index, pass] of vertex.entries())
      list.push({ pass, index: -100 - index, pixelLight: false, caster: false, cameraPath: 'vertex' });
    if (this.pixelLights && add != null) {
      list.push({ pass: add, index: ADD_PASS, pixelLight: true, caster: false, cameraPath: 'forward' });
      for (const [i, pass] of [shadows?.hard, shadows?.soft].entries())
        if (receivesShadows && pass != null)
          list.push({
            pass,
            index: ADD_PASS,
            pixelLight: true,
            shadowKinds: [i + 1],
            caster: false,
            cameraPath: 'forward',
          });
    }
    const casts =
      (this.readsDepth || this.hasShadows || this.hasPointShadows) && caster != null
        ? this.pack.programs[caster.program]
        : undefined;
    // one that reads the depth itself would read the frame before
    if (caster != null && casts !== undefined && !readsDepthTexture(casts))
      list.push({ pass: caster, index: CASTER_PASS, pixelLight: false, caster: true });
    return list;
  }

  /** The programs of a pass: one per state of the keywords that events switch. */
  private keywordPrograms(
    { keywords, queue }: VivifyMaterial,
    { program, variants }: VivifyPass,
    receivesShadows = true,
  ) {
    // on also while the light has no shadows: then the shadow texture is white
    const shadowed = this.hasShadows && receivesShadows && queue <= LAST_OPAQUE_QUEUE;
    const all = [...new Set(variants.flatMap(({ on }) => on))];
    const switched = all.filter(
      (name) =>
        this.written.names.has(name) ||
        name === 'SOFTPARTICLES_ON' ||
        (name === 'VERTEXLIGHT_ON' && this.vertexLighting),
    );
    const list = variants
      .filter(({ on }) =>
        all.every(
          (name) =>
            switched.includes(name) ||
            on.includes(name) === (name === 'SHADOWS_SCREEN' ? shadowed : keywords.includes(name)),
        ),
      )
      .map((variant) => ({
        program: variant.program,
        keywords: switched.map((name): [string, boolean] => [name, variant.on.includes(name)]),
      }));
    return (switched.length > 0 || shadowed) && list.length > 0 ? list : [{ program, keywords: [] }];
  }

  /** Shaders of their own: _MainTex and what the events write are not those of a prefab. */
  private collectBlits() {
    const inputs: VertexInputs = [];
    for (const { asset, numbers, textures } of this.blitMaterials) {
      const material = this.pack.materialNames[asset] ?? -1;
      const entry = this.pack.materials[material];
      // the mod draws nothing without the material
      if (entry === undefined) continue;
      this.blitNumbers.set(material, new Set([...this.animated, ...BLIT_PROPERTIES, ...numbers]));
      const passes = entry.passes.flatMap((pass, index) => {
        const shader = this.createShader(material, pass, entry.queue, textures, true);
        if (shader === null) return [];
        this.shaders.set(`blit/${String(material)}/${String(index)}`, shader);
        inputs.push(...(this.pack.programs[pass.program]?.reflection.inputs ?? []));
        return [{ pass: index, shader }];
      });
      this.blits.set(asset, passes);
    }
    this.blitQuad = createVivifyGeometries(blitMesh(), inputs)[0] ?? this.blitQuad;
  }

  /** `moving`: the vertices are not those of a mesh, which only matters to a geometry stage. */
  private shader(material: number, passIndex: number, pass: VivifyPass, queue: number, moving = false) {
    const pulled = moving && this.pack.programs[pass.program]?.reflection.geometry != null;
    const key = `${String(material)}/${String(passIndex)}/${String(pass.program)}${pulled ? '/pulled' : ''}`;
    let shader = this.shaders.get(key);
    if (shader === undefined) {
      shader = this.createShader(material, pass, queue, this.written.textures, false, pulled);
      if (shader !== null) {
        shader.grabBefore = this.pack.materials[material]?.grabs
          ?.filter(({ before }) => before === passIndex)
          .map(({ name }) => name);
      }
      this.shaders.set(key, shader);
    }
    return shader;
  }

  private createShader(
    material: number,
    { program, state }: VivifyPass,
    queue: number,
    writes: VivifyBlitMaterial['textures'] = [],
    isBlit = false,
    pulled = false,
  ): VivifyShader | null {
    const glsl = this.pack.glsl[program];
    const entry = this.pack.programs[program];
    if (glsl === undefined || entry === undefined) return null;
    const { reflection, shader } = entry;
    if ('error' in glsl) {
      this.problems.add(`${shader}: ${glsl.error}`);
      return null;
    }
    const geometry = reflection.geometry;
    if (geometry !== null && isBlit) {
      this.problems.add(`${shader}: geometry stage on a Blit`);
      return null;
    }
    const uniforms: Record<string, IUniform> = {};
    const geometryUniforms: VivifyGeometryUniforms = {};
    const clamp = isBlit ? { value: true } : undefined;
    const limited = !isBlit;
    if (clamp !== undefined) uniforms._VivifyClampOutput = clamp;
    if (limited) uniforms._VivifyOutputLimit = this.outputLimit;
    if (limited) uniforms._VivifyOutputMinimum = this.outputMinimum;
    let vertexShader = glsl.vertex;
    const textures: VivifyShader['textures'] = [];
    let readsDepth = false;
    let shadowCube: VivifyShader['shadowCube'];
    for (const { name, texture, sampler } of glsl.textures) {
      const input =
        geometry?.vertex_binding === texture ? 'vertex' : geometry?.index_binding === texture ? 'index' : undefined;
      if (input !== undefined) {
        const uniform = { value: null };
        geometryUniforms[input] = uniform;
        uniforms[name] = uniform;
        if (pulled && input === 'vertex') {
          const source = pulledVertexShader(vertexShader, name);
          if (source === undefined) {
            this.problems.add(`${shader}: geometry stage without a known way to read the vertices`);
            return null;
          }
          vertexShader = source;
          uniforms.vivifyMesh = geometryUniforms.mesh = { value: null };
          uniforms.vivifyPlaces = geometryUniforms.places = { value: VIVIFY_MESH_PLACES };
        }
        continue;
      }
      const slot = reflection.textures.find((candidate) => candidate.texture_binding === texture);
      if (this.hasPointShadows && slot?.shadow === true && slot.dim === 'Cube' && slot.name === '_ShadowMapTexture') {
        shadowCube = { value: null };
        uniforms[name] = shadowCube;
        continue;
      }
      if (slot === undefined || slot.shadow || slot.kind !== 'f' || slot.dim === 'CubeArray') {
        this.problems.add(`${shader}: a kind of texture that is not supported`);
        return null;
      }
      const falloff = slot.name === '_LightTexture0' && slot.dim === 'D2';
      const uniform = {
        value: falloff ? this.lightFalloff() : this.textures.resolve(reflection, slot, sampler, material),
      };
      uniforms[name] = uniform;
      const used = this.pack.materials[material];
      // a property of the material wins over a global texture
      const isGlobal = this.pack.shaders[used?.shader ?? -1]?.props.some((prop) => prop.name === slot.name) !== true;
      const game = isGlobal && slot.dim === 'D2' ? GAME_TEXTURES[slot.name] : undefined;
      if (isGlobal && slot.name === '_AudioTexture' && slot.dim === 'D2' && this.audioLink !== null) {
        uniform.value = this.audioLink.texture;
        continue;
      }
      if (game !== undefined) {
        const read = () => this.fog?.[game]?.value ?? uniform.value;
        uniforms[name] = {
          get value() {
            return read();
          },
        };
        continue;
      }
      if (isGlobal && slot.dim === 'D2' && isDepthTexture(slot.name)) {
        const read = () => this.depthTexture ?? uniform.value;
        uniforms[name] = {
          get value() {
            return read();
          },
        };
        readsDepth = true;
        continue;
      }
      if (this.hasShadows && isGlobal && slot.name === '_ShadowMapTexture' && slot.dim === 'D2') {
        const read = () => this.shadowTexture ?? UNSHADOWED;
        uniforms[name] = {
          get value() {
            return read();
          },
        };
        this.readsShadows = true;
        continue;
      }
      const written = new Map<string, Texture>();
      for (const [property, asset] of writes) {
        if (property !== slot.name || asset === '') continue;
        const index = this.pack.textureNames[asset];
        if (index === undefined) this.problems.add(`texture ${asset}: not in the bundle`);
        else written.set(asset, this.textures.resolve(reflection, slot, sampler, material, index));
      }
      // the scene reports the camera's depth; without a reflection probe the game has black too, and _Udon textures
      // are VRChat's light volumes, which the game does not have
      if (
        isGlobal &&
        !falloff &&
        written.size === 0 &&
        !this.namedTextures.has(slot.name) &&
        !/^(_Udon|_(Last)?CameraDepth|unity_(SpecCube[01]|ProbeVolumeSH)$)/.test(slot.name)
      )
        this.missingTextures.add(slot.name);
      textures.push({ name: slot.name, is2D: slot.dim === 'D2', uniform, own: uniform.value, written });
    }
    const blocks = glsl.blocks.map(({ name, binding }) => ({ name, plan: this.plan(program, binding, material) }));
    const { color_mask: mask } = state;
    const partial = mask !== 0 && mask !== FULL_COLOR_MASK;
    // both passes of a lit surface must give the same depth
    const invariant = this.pixelLights && this.pack.materials[material]?.add != null ? 'invariant gl_Position;\n' : '';
    const raw = new RawShaderMaterial({
      name: shader,
      glslVersion: GLSL3,
      vertexShader: invariant + withoutVersion(vertexShader),
      fragmentShader: clampOutput(
        withoutVersion(glsl.fragment),
        isBlit ? '_VivifyClampOutput' : limited ? '_VivifyOutputLimit' : undefined,
      ),
      uniforms,
      colorWrite: mask !== 0,
      ...vivifyRenderState(state, queue),
    });
    if (geometry !== null) {
      raw.onBeforeRender = (_, __, ___, mesh) => {
        this.shaderGeometry.bind(mesh, geometryUniforms);
        raw.uniformsNeedUpdate = true;
      };
    }
    return {
      material: raw,
      geometry: geometry === null ? undefined : { ...geometry, tessellation: glsl.tessellation, pulled: glsl.pulled },
      blocks,
      cullFront: state.cull === CULL_FRONT,
      colorMask: partial ? [(mask & 8) !== 0, (mask & 4) !== 0, (mask & 2) !== 0, (mask & 1) !== 0] : null,
      textures,
      clampOutput: clamp,
      readsDepth,
      shadowCube,
      specCubes: this.hasProbes && !isBlit ? textures.filter(({ name }) => /^unity_SpecCube[01]$/.test(name)) : [],
    };
  }

  private lightFalloff() {
    if (this.falloff === undefined) {
      this.falloff = createVivifyFalloff();
      this.textures.all.add(this.falloff);
    }
    return this.falloff;
  }

  private collectProjectors(assets: readonly string[]) {
    const materials = new Set(
      assets.flatMap(
        (asset) =>
          this.pack.prefabs[asset]?.flatMap(({ projector }) =>
            projector?.enabled && projector.material !== null ? [projector.material] : [],
          ) ?? [],
      ),
    );
    for (const material of materials) {
      const entry = this.pack.materials[material];
      if (entry === undefined) continue;
      entry.passes.forEach((pass, index) => {
        const shader = this.shader(material, -200 - index, pass, entry.queue);
        if (shader === null) return;
        const inputs = this.pack.programs[pass.program]?.reflection.inputs ?? [];
        vivifyProjectorShader(shader, inputs);
        this.projectors.push({ material, shader, inputs });
      });
    }
  }

  projectorGeometry(source: BufferGeometry, entry: VivifyGpu['projectors'][number]) {
    const key = `${String(source.id)}/${String(entry.shader.material.id)}`;
    let geometry = this.projectorGeometries.get(key);
    if (geometry === undefined) {
      geometry = vivifyProjectorGeometry(source, entry.inputs);
      this.projectorGeometries.set(key, geometry);
    }
    return geometry;
  }

  private plan(program: number, binding: number, material: number) {
    const block = this.pack.programs[program]?.reflection.blocks.find((candidate) => candidate.binding === binding);
    if (block === undefined) return -1;
    const key = `${String(program)}/${String(binding)}/${String(material)}`;
    let index = this.planIndex.get(key);
    if (index === undefined) {
      const written = this.blitNumbers.get(material) ?? this.animated;
      const plan = planVivifyBlock(this.pack, program, block, material, this.values, written);
      for (const name of plan.unresolved) {
        if (!plan.properties.has(name) && vivifyMissesValue(name)) this.missingValues.add(name);
      }
      index = this.plans.push(plan) - 1;
      this.planIndex.set(key, index);
    }
    return index;
  }

  private geometry(mesh: string, submesh: number) {
    let geometries = this.geometries.get(mesh);
    if (geometries === undefined) {
      const data = vivifyMesh(this.pack, JSON.parse(mesh) as { Bundle: number } | { Builtin: number });
      geometries = data === undefined ? [] : createVivifyGeometries(data, this.meshInputs.get(mesh) ?? []);
      this.geometries.set(mesh, geometries);
    }
    // Unity draws the last submesh again with the materials that are too many
    return geometries[Math.min(submesh, geometries.length - 1)];
  }

  private geometryStage(
    draw: Omit<VivifyDraw, 'geometry'>,
    mesh: string,
    submesh: number,
    program: VivifyGeometryProgram,
    trail: boolean,
  ) {
    try {
      if (
        (draw.particle !== undefined || trail) &&
        (program.tessellation !== undefined || program.primitive_vertices !== 3)
      )
        throw new Error('tessellation, or a geometry stage without triangles, on a particle system or trail');
      return this.shaderGeometry.create(mesh, submesh, program);
    } catch (error) {
      this.problems.add(`${draw.shader.material.name}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  private glProgram({ material }: VivifyShader) {
    const { currentProgram } = this.renderer.properties.get(material) as {
      currentProgram?: { program: WebGLProgram; isReady: () => boolean };
    };
    return currentProgram;
  }

  private async compile(step: ReturnType<typeof vivifyLoadSteps>) {
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    const mesh = new Mesh();
    scene.add(mesh);
    const shaders = [...this.shaders.values()].filter((shader) => shader !== null);
    for (const shader of shaders) {
      mesh.material = shader.material;
      this.renderer.compile(scene, camera);
      await step();
      if (this.stopped) return false;
    }
    // the driver compiles in parallel; to ask for a result before it is there would stop the page
    while (shaders.some((shader) => this.glProgram(shader)?.isReady() === false)) {
      await step(true);
      if (this.stopped) return false;
    }
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    for (const shader of shaders) {
      const program = this.glProgram(shader)?.program;
      if (program === undefined || !this.shaderWorks(shader)) {
        const log = program === undefined ? '' : (gl.getProgramInfoLog(program) ?? '');
        this.problems.add(`${shader.material.name}: does not compile here ${log.trim()}`.trim());
        continue;
      }
      shader.blocks.forEach(({ name }, binding) => {
        const index = gl.getUniformBlockIndex(program, name);
        if (index !== gl.INVALID_INDEX) gl.uniformBlockBinding(program, index, binding);
      });
    }
    return true;
  }

  private shaderWorks(shader: VivifyShader) {
    const program = this.glProgram(shader)?.program;
    const gl = this.renderer.getContext();
    return program !== undefined && gl.getProgramParameter(program, gl.LINK_STATUS) === true;
  }

  /**
   * Draws a triangle with each shader and geometry: drivers finish both at their first draw. ShadowCaster passes draw
   * without colour, as in the depth texture and the shadow maps: a driver can make another program for that.
   */
  private async warmUp(step: ReturnType<typeof vivifyLoadSteps>) {
    const { renderer } = this;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const target = new WebGLRenderTarget(1, 1, { stencilBuffer: true });
    const depthTarget = new WebGLRenderTarget(1, 1);
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    const mesh = new Mesh();
    mesh.frustumCulled = false;
    scene.add(mesh);
    const zeros = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, zeros);
    const size = Math.max(16, ...this.plans.map((plan) => plan.size));
    gl.bufferData(gl.UNIFORM_BUFFER, size, gl.STATIC_DRAW);
    const bindings = Math.max(0, ...[...this.shaders.values()].map((shader) => shader?.blocks.length ?? 0));
    const drawn = new Set<string>();
    try {
      const blits = [...this.blits.values()].flat().map(({ shader }) => ({
        shader,
        geometry: this.blitQuad,
        caster: false,
      }));
      for (const { shader, geometry, caster } of [...this.draws.values(), ...this.trailDraws.values(), blits].flat()) {
        const key = `${String(shader.material.id)}/${String(geometry.id)}`;
        if (drawn.has(key)) continue;
        drawn.add(key);
        mesh.material = shader.material;
        mesh.geometry = geometry;
        // a view of the same pack can draw between two steps, with its own buffers
        for (let i = 0; i < bindings; i++) gl.bindBufferBase(gl.UNIFORM_BUFFER, i, zeros);
        const previous = renderer.getRenderTarget();
        const { start, count } = geometry.drawRange;
        geometry.setDrawRange(start, Math.min(3, count));
        renderer.setRenderTarget(caster ? depthTarget : target);
        if (caster) gl.drawBuffers([gl.NONE]);
        renderer.render(scene, camera);
        renderer.setRenderTarget(previous);
        geometry.setDrawRange(start, count);
        await step();
        if (this.stopped) return false;
      }
    } finally {
      gl.deleteBuffer(zeros);
      target.dispose();
      depthTarget.dispose();
    }
    return true;
  }

  dispose() {
    this.audioLink?.dispose();
    for (const geometry of this.projectorGeometries.values()) geometry.dispose();
    this.disposed = true;
    this.textures.dispose();
    this.shaderGeometry.dispose();
    this.skinning.dispose();
    for (const shader of this.shaders.values()) shader?.material.dispose();
    for (const geometry of [...this.geometries.values()].flat()) geometry.dispose();
    this.blitQuad.dispose();
  }
}

interface SharedGpu {
  gpu: VivifyGpu;
  refs: number;
}

const shared = new WeakMap<WebGLRenderer, Map<VivifyPack, Map<string, SharedGpu>>>();

/** The views of a renderer that show the same prefabs share their GPU objects. Call release once. */
export function acquireVivifyGpu(
  renderer: WebGLRenderer,
  pack: VivifyPack,
  assets: readonly string[],
  blits: readonly VivifyBlitMaterial[],
  written: VivifyWritten,
  assignedObjects = false,
  trailMaterials: readonly string[] = [],
  namedTextures: readonly string[] = [],
  pixelLights = false,
) {
  const packs = shared.get(renderer) ?? new Map<VivifyPack, Map<string, SharedGpu>>();
  shared.set(renderer, packs);
  const entries = packs.get(pack) ?? new Map<string, SharedGpu>();
  packs.set(pack, entries);
  const key = JSON.stringify([
    assets,
    blits,
    [...written.names],
    written.textures,
    assignedObjects,
    trailMaterials,
    namedTextures,
    pixelLights,
  ]);
  const entry = entries.get(key) ?? {
    gpu: new VivifyGpu(
      renderer,
      pack,
      assets,
      blits,
      written,
      assignedObjects,
      trailMaterials,
      namedTextures,
      pixelLights,
    ),
    refs: 0,
  };
  entries.set(key, entry);
  entry.refs += 1;
  return {
    gpu: entry.gpu,
    release: () => {
      entry.refs -= 1;
      if (entry.refs > 0) return;
      entry.gpu.dispose();
      if (entries.get(key) === entry) entries.delete(key);
      if (entries.size === 0) packs.delete(pack);
    },
  };
}
