import {
  AddEquation,
  ConstantAlphaFactor,
  CustomBlending,
  Mesh,
  MeshBasicMaterial,
  type BufferGeometry,
  OneFactor,
  OneMinusSrcAlphaFactor,
  SrcAlphaFactor,
  ZeroFactor,
  type ColorRepresentation,
} from 'three';
import { Text } from 'troika-three-text';

import { getBrowserLocale } from '../../../i18n/config';
import { getFormatter } from '../../../i18n/formats';
import { hideBehindScoreOccluders } from '../../materials/score-occluder-stencil';
import { MAIN_ONLY_LAYER } from '../../mirror/planar-mirror';

const tekoFontUrl = `${import.meta.env.BASE_URL}fonts/teko-medium.ttf`;
const hudTextMaterials = new WeakMap<Text, MeshBasicMaterial>();
export const flyingScoreBloomAlpha = 0.55;

function fixedHudMaterial(opacity = 1, color: ColorRepresentation = 0xffffff) {
  const material = new MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthTest: true,
    depthWrite: false,
  });
  material.blending = CustomBlending;
  material.blendEquation = AddEquation;
  material.blendSrc = SrcAlphaFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  material.blendEquationAlpha = AddEquation;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;
  return material;
}

export function flyingScoreMaterial(color: ColorRepresentation = 0xffffff, bloomAlpha = flyingScoreBloomAlpha) {
  const material = fixedHudMaterial(1, color);
  material.depthTest = false;
  hideBehindScoreOccluders(material);
  if (bloomAlpha === 0) return material;
  material.blendSrcAlpha = ConstantAlphaFactor;
  material.blendDstAlpha = OneMinusSrcAlphaFactor;
  material.blendAlpha = bloomAlpha;
  return material;
}

// The game groups the digits with spaces in every language
export function formatScore(score: number) {
  return String(Math.round(score)).replace(/\B(?=(\d{3})+$)/g, ' ');
}

export function formatAccuracy(accuracy: number) {
  const oneDecimal = { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
  return getFormatter(getBrowserLocale()).number(accuracy, oneDecimal);
}

export function rankFor(accuracy: number) {
  if (accuracy >= 0.9) return 'SS';
  if (accuracy >= 0.8) return 'S';
  if (accuracy >= 0.65) return 'A';
  if (accuracy >= 0.5) return 'B';
  if (accuracy >= 0.35) return 'C';
  if (accuracy >= 0.2) return 'D';
  return 'E';
}

let syncingHudTexts = 0;

export function hudTextSyncing() {
  return syncingHudTexts > 0;
}

export function hudText(
  text: string,
  fontSize: number,
  position: [number, number, number],
  anchorY: 'middle' | 'top' | 'bottom-baseline' = 'middle',
  anchorX: 'center' | 'left' | 'right' = 'center',
  glow = false,
  bloomAlpha = flyingScoreBloomAlpha,
  sync = true,
) {
  const mesh = new Text();
  const material = glow ? flyingScoreMaterial(0xffffff, bloomAlpha) : fixedHudMaterial();
  mesh.material = material;
  hudTextMaterials.set(mesh, material);
  mesh.text = text;
  mesh.font = tekoFontUrl;
  mesh.fontSize = fontSize;
  mesh.color = 0xffffff;
  mesh.fillOpacity = 1;
  mesh.anchorX = anchorX;
  mesh.anchorY = anchorY;
  mesh.textAlign = 'center';
  mesh.depthOffset = 0;
  mesh.position.set(...position);
  mesh.renderOrder = 1000;
  mesh.frustumCulled = false;
  mesh.layers.set(MAIN_ONLY_LAYER);
  mesh.addEventListener('syncstart', () => {
    syncingHudTexts++;
  });
  const finishSync = () => {
    syncingHudTexts--;
  };
  mesh.addEventListener('synccomplete', finishSync);
  mesh.addEventListener('syncerror', finishSync);
  if (sync) mesh.sync();
  return mesh;
}

export function disposeHudText(text: Text) {
  text.dispose();
  hudTextMaterials.get(text)?.dispose();
}

// TextMeshPro italic of the game font: sheared around half of the cap height, for a text anchored on its baseline
export function italicizeHudText(mesh: Text) {
  const { x, y, z } = mesh.position;
  const shear = 0.22;
  mesh.matrix.set(1, shear, 0, x - shear * 0.32 * mesh.fontSize, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
  mesh.matrixAutoUpdate = false;
}

export function hudMesh<G extends BufferGeometry>(geometry: G, opacity = 1, color = 0xffffff) {
  const mesh = new Mesh(geometry, fixedHudMaterial(opacity, color));
  mesh.renderOrder = 1000;
  mesh.layers.set(MAIN_ONLY_LAYER);
  return mesh;
}

/** Minutes and seconds as the game's song progress shows them: minutes are padded only for songs of 10 minutes and more. */
export function songClock(time: number, duration: number): [minutes: string, seconds: string] {
  const total = Math.floor(Math.max(0, Math.min(time, duration)));
  const minutes = String(Math.floor(total / 60)).padStart(duration >= 600 ? 2 : 1, '0');
  return [minutes, String(total % 60).padStart(2, '0')];
}

interface ReplayDurationSource {
  poses: { time: number }[];
  notes: { time: number }[];
  scores: { time: number }[];
  walls: { exitTime: number }[];
}

export function replayDuration(replay: ReplayDurationSource, songDuration: number | null = null) {
  if (songDuration !== null) return songDuration;
  return Math.max(
    replay.poses.at(-1)?.time ?? 0,
    replay.notes.at(-1)?.time ?? 0,
    replay.scores.at(-1)?.time ?? 0,
    replay.walls.at(-1)?.exitTime ?? 0,
  );
}
