// Ported from BeatLeader-Replayer (GPL-3.0-or-later), crates/bsr-engine/src/env/fire.rs and
// crates/bsr-game/src/lights/fire.rs, changed for WebGL2/three.js
import type { IUniform, Object3D, ShaderMaterial } from 'three';

import { evaluateAnimationCurve } from '../environment/animation-curve';
import type { EnvironmentSceneBuild } from '../environment/environment-scene-builder';
import type { EnvironmentData, FireEffectData } from '../environment/types';

export interface EnvironmentFire {
  data: FireEffectData;
  /** Shown only while the fire burns. */
  nodes: Object3D[];
  flipbooks: ShaderMaterial[];
  blooms: ShaderMaterial[];
  fixtures: ShaderMaterial[];
}

interface FireState {
  start: number;
  flipbook: number;
  bloom: number;
  active: boolean;
  /** When the fire last set the color of its light, in song seconds. */
  changedAt: number;
}

/** The times in seconds between which a fire burns. */
export type FireSegment = [start: number, end: number];

export function collectFireEffects(data: EnvironmentData, scene: EnvironmentSceneBuild): EnvironmentFire[] {
  return data.objects.flatMap((object) =>
    (object.components?.FireEffect ?? []).map((fire) => {
      const materials = (references: { obj: number }[]) =>
        references.flatMap(({ obj }) => scene.objectShaderMaterials[obj] ?? []);
      return {
        data: fire,
        nodes: [...fire.Flipbooks, ...fire.Blooms].flatMap(({ obj }) => scene.nodes[obj] ?? []),
        flipbooks: materials(fire.Flipbooks),
        blooms: materials(fire.Blooms),
        fixtures: materials(fire.Fixtures),
      };
    }),
  );
}

/**
 * Brightness above 0 starts a continuous fire that runs to the next event, 0 stops it. A burst runs for its fade out
 * and ignores the events in that time.
 */
export function fireSegments(
  data: FireEffectData,
  events: readonly { time: number; brightness: number }[],
  toSeconds: (songBpmTime: number) => number,
): FireSegment[] {
  const segments: FireSegment[] = [];
  let lastEnd = Number.NEGATIVE_INFINITY;
  let burning = false;
  events.forEach(({ time, brightness }, index) => {
    const start = toSeconds(time);
    if (data.Burst) {
      if (brightness <= 0 || start < lastEnd) return;
      lastEnd = start + data.FadeOutDuration;
      segments.push([start, lastEnd]);
      return;
    }
    if (brightness > 0 && !burning) {
      const next = events[index + 1];
      segments.push([start, next === undefined ? Number.POSITIVE_INFINITY : toSeconds(next.time)]);
    }
    burning = brightness > 0;
  });
  return segments;
}

function inverseLerp(from: number, to: number, value: number) {
  if (to <= from) return value >= to ? 1 : 0;
  return Math.min(Math.max((value - from) / (to - from), 0), 1);
}

export function sampleFire(data: FireEffectData, segments: readonly FireSegment[], seconds: number): FireState {
  const segment = segments.findLast(([start]) => start <= seconds);
  if (segment === undefined) {
    // FireEffect.SetInitialValues
    const bloom = data.Burst ? evaluateAnimationCurve(data.BloomCurve, 1) : 0;
    return { start: 0, flipbook: 0, bloom, active: false, changedAt: Number.NEGATIVE_INFINITY };
  }
  const [start, end] = segment;
  if (seconds > end) return { start, flipbook: 0, bloom: 0, active: false, changedAt: end };
  if (data.Burst) {
    const progress = (seconds - start) / Math.max(data.FadeOutDuration, 1e-6);
    return {
      start,
      flipbook: evaluateAnimationCurve(data.FlipbookCurve, progress),
      bloom: evaluateAnimationCurve(data.BloomCurve, progress),
      active: true,
      changedAt: seconds,
    };
  }
  const fadeIn = inverseLerp(start, Math.min(start + data.FadeInDuration, end), seconds);
  const fadeOut = Number.isFinite(end) ? 1 - inverseLerp(Math.max(end - data.FadeOutDuration, start), end, seconds) : 1;
  const outQuad = 1 - (1 - fadeIn) * (1 - fadeIn);
  const inOutQuad = fadeOut < 0.5 ? 2 * fadeOut * fadeOut : 1 - 2 * (1 - fadeOut) * (1 - fadeOut);
  const envelope = outQuad * inOutQuad;
  const progress = (seconds - start) / Math.max(data.SustainDuration, 1e-6);
  return {
    start,
    flipbook: envelope * evaluateAnimationCurve(data.FlipbookCurve, progress),
    bloom: envelope * evaluateAnimationCurve(data.BloomCurve, progress),
    active: true,
    changedAt: seconds,
  };
}

function write(uniform: IUniform<number> | undefined, value: number) {
  if (uniform !== undefined) uniform.value = value;
}

export function applyFire({ data, nodes, flipbooks, blooms, fixtures }: EnvironmentFire, state: FireState) {
  for (const node of nodes) node.visible = state.active;
  for (const { uniforms } of flipbooks) {
    write(uniforms._StartTime, state.start);
    write(uniforms._ColorAlpha, state.flipbook);
  }
  for (const { uniforms } of blooms) write(uniforms._ColorAlpha, state.bloom * data.BloomIntensityMultiplier);
  // A light and more than one fire can share the emission of a fixture: the burning fire has it
  if (data.UseEmissionColor && !state.active) return;
  const [red, green, blue, alpha] = data.PointLightColor;
  for (const { uniforms } of fixtures) {
    const property = data.UseEmissionColor ? '_EmissionTexColor' : '_PrivatePointLightColor';
    uniforms[property]?.value.setRGB(red * state.bloom, green * state.bloom, blue * state.bloom);
    write(uniforms[`${property}Alpha`], alpha * state.bloom);
  }
}
