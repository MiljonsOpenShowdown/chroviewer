// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-particles/src/{scene/system,events}.rs and crates/bsr-engine/src/env/particles.rs, changed for WebGL2/three.js
import type { PackExtras, PackLighting, Vec3 } from './pack-format';

/** Unity's MinMaxCurve: mode 0 constant, 1 curve, 3 two constants. Keys: time, value, in slope, out slope. */
export interface ParticleCurve {
  m: number;
  s: number;
  n?: number;
  c?: { k: [number, number, number, number, ...number[]][] };
}

type Rgba = [number, number, number, number];

export interface ParticleGradient {
  /** time, r, g, b */
  c: Rgba[];
  /** time, alpha */
  a: [number, number][];
}

export interface ParticleShape {
  /** 0 sphere, 2 hemisphere, 5 box, 10 circle, 18 rectangle: the shapes of the systems that emit. */
  type: number;
  radius: { value: number };
  radiusThickness: number;
  arc: { value: number };
  m_Position: Vec3;
  m_Rotation: Vec3;
  m_Scale: Vec3;
  randomDirectionAmount: number;
  alignToDirection: boolean;
}

export interface ParticleSheet {
  tilesX: number;
  tilesY: number;
  /** 1: one row of the sheet. */
  animationType: number;
  startFrame: ParticleCurve;
  frameOverTime: ParticleCurve;
  /** 2: frames per second. */
  timeMode: number;
  fps: number;
  cycles: number;
  /** 1: a random row. */
  rowMode: number;
  rowIndex: number;
}

/** A ParticleSystem and its renderer as the packs store them, with the modules that systems which emit use. */
export interface PackParticleSystem {
  lengthInSec: number;
  looping: boolean;
  prewarm: boolean;
  playOnAwake: boolean;
  /** 0 local, 1 world. */
  moveWithTransform: number;
  /** 0 hierarchy, 1 local, 2 shape. */
  scalingMode: number;
  followMainCamera?: boolean;
  /** Names the system for the SubModule of its parent. */
  link?: number;
  randomSeed: number;
  seedScript?: { enabled: boolean; seed: number; useRandom: boolean };
  modules: {
    InitialModule: {
      maxNumParticles: number;
      startLifetime: ParticleCurve;
      startSpeed: ParticleCurve;
      startSize: ParticleCurve;
      startRotation: ParticleCurve;
      startRotationX: ParticleCurve;
      startRotationY: ParticleCurve;
      rotation3D: boolean;
      gravityModifier: ParticleCurve;
      /** Mode 0 one color, 2 between two colors. */
      startColor: { m: number; a: Rgba; b?: Rgba };
    };
    EmissionModule?: {
      enabled?: boolean;
      rateOverTime: ParticleCurve;
      m_Bursts?: { countCurve: ParticleCurve; time: number }[];
    };
    ShapeModule?: ParticleShape;
    VelocityModule?: { x: ParticleCurve; y: ParticleCurve; z: ParticleCurve };
    ForceModule?: { x: ParticleCurve; y: ParticleCurve; z: ParticleCurve };
    RotationModule?: { curve: ParticleCurve };
    SizeModule?: { curve: ParticleCurve; y: ParticleCurve; z: ParticleCurve; separateAxes: boolean };
    ColorModule?: { gradient: { g: ParticleGradient } };
    UVModule?: ParticleSheet;
    NoiseModule?: { frequency: number; strength: ParticleCurve; positionAmount: ParticleCurve; damping: boolean };
    SubModule?: { subEmitters: { link?: number }[] };
  };
  renderer: {
    m_Enabled: boolean;
    /** 0 billboard, 2 horizontal, 4 mesh. */
    m_RenderMode: number;
    /** 0 view, 1 world, 2 local, 3 facing. */
    m_RenderAlignment: number;
    m_MinParticleSize: number;
    m_MaxParticleSize: number;
    m_LengthScale: number;
    m_VelocityScale: number;
    m_Pivot: Vec3;
    m_SortingOrder: number;
    m_ApplyActiveColorSpace: boolean;
    materials: (string | null)[];
    meshes?: (string | null)[];
  };
}

/** In Unity space, the V of the uv from the top. */
export interface PackParticleMesh {
  verts: number[];
  uv: number[];
  tris: number[];
}

export interface GameParticleSystemData {
  system: PackParticleSystem;
  /** Null: it only is the parent of a drawn system. */
  material: string | null;
  mesh?: PackParticleMesh;
  /** The setting that hides it: world smoke or world particles. */
  smoke: boolean;
  /** Plays while the last event of this type has the value 1. */
  gateEventType?: number;
  /** The start color follows the events of this type: scheme colors (PackColorScheme) for the values 1 and 5. */
  colorEvent?: { eventType: number; slots: [string, string] };
}

/** The particle system of a node, or undefined when it never shows a particle. */
export function gameParticleSystem(
  name: string,
  extras: PackExtras,
  lighting: PackLighting,
  /** The key of a material that is drawn, by its name in the pack. */
  materialKey: (name: string | null | undefined) => string | null,
): GameParticleSystemData | undefined {
  const { psys: system, psysGate, psysEvent, gfxActivator } = extras;
  if (system === undefined) return undefined;
  const { EmissionModule: emission, SubModule: children } = system.modules;
  const gateEventType = psysGate?.[0]?.eventType;
  const plays = emission !== undefined && (system.playOnAwake || gateEventType !== undefined);
  if (!plays && system.link === undefined) return undefined;
  const { m_Enabled, m_RenderMode, materials, meshes } = system.renderer;
  const material = m_Enabled ? materialKey(materials[0]) : null;
  if (material === null && children === undefined) return undefined;
  const event = psysEvent?.[0];
  const slot = (source: string) => lighting.environmentColorAssets?.[source] ?? 'color0';
  return {
    system,
    material,
    mesh: m_RenderMode === 4 ? lighting.particleMeshes?.[meshes?.[0] ?? ''] : undefined,
    smoke: name.includes('Smoke') || (gfxActivator?.type === 'smoke' && !gfxActivator.activateOnFalse),
    gateEventType,
    colorEvent:
      event === undefined
        ? undefined
        : { eventType: event.eventType, slots: [slot(event.lightColor0.source), slot(event.lightColor1.source)] },
  };
}
