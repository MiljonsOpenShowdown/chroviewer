import {
  type BufferGeometry,
  Group,
  MathUtils,
  type Mesh,
  type MeshBasicMaterial,
  PlaneGeometry,
  RingGeometry,
  Shape,
  ShapeGeometry,
} from 'three';
import type { Text } from 'troika-three-text';

import type { HitScoreVisualizerConfig } from '../../../core/replay/hit-score-visualizer';
import { buildReplayTimeline, type ReplayTimeline } from '../../../core/replay/replay-display';
import { firstComboBreakTime, replayScoreAt, type ReplayScoreState } from '../../../core/replay/scoring';
import type { Replay } from '../../../core/replay/types';
import { comboBreakAnimationAt } from './combo-break-animation';
import { FlyingScoreHud } from './flying-score-hud';
import { defaultHudLayout, type HudLayout } from './hud-layouts';
import {
  disposeHudText,
  formatAccuracy,
  formatScore,
  hudMesh,
  hudText,
  italicizeHudText,
  rankFor,
  replayDuration,
  songClock,
} from './primitives';

const liveHudTextRefreshSeconds = 0.1;

// Sizes and places are the values of the game's BasicGameHUD (1.40.8), in metres from the panel anchors
const multiplierRing = [0.4297, 0.4922, 64] as const;
// Outlines of the FailIcon and EnergyIcon sprites, in sprite pixels from the top left
const emptyEnergyOutline = [
  [8, 17.5],
  [17.5, 8],
  [32.5, 22.5],
  [47.5, 8],
  [57, 17.5],
  [42.5, 32.5],
  [57, 47.25],
  [47.25, 57],
  [32.5, 42.5],
  [17.5, 57],
  [8, 47.25],
  [22.5, 32.5],
] as const;
const fullEnergyOutline = [
  [53, 1],
  [40.75, 40.75],
  [67, 40.5],
  [20.75, 96],
  [29, 55.5],
  [3, 55.25],
] as const;

// Both icons are 0.16 m high
function iconGeometry(outline: readonly (readonly [number, number])[], width: number, height: number) {
  const scale = 0.16 / height;
  const shape = new Shape();
  outline.forEach(([x, y], index) => {
    const point = [(x - width / 2) * scale, (height / 2 - y) * scale] as const;
    if (index === 0) shape.moveTo(...point);
    else shape.lineTo(...point);
  });
  return new ShapeGeometry(shape);
}

// The game slants its HUD images: x moves by 0.18 of the height above the pivot
function skewedRow(pivotY: number) {
  const row = new Group();
  row.matrix.set(1, 0.18, 0, 0, 0, 1, 0, pivotY, 0, 0, 1, 0, 0, 0, 0, 1);
  row.matrixAutoUpdate = false;
  return row;
}

function baselineText(
  text: string,
  fontSize: number,
  position: [number, number, number],
  anchorX: 'center' | 'left' | 'right' = 'center',
) {
  return hudText(text, fontSize, position, 'bottom-baseline', anchorX);
}

export class ReplayGameplayHud {
  readonly root = new Group();

  private readonly scoreHud = new Group();
  private readonly energyAnchor = new Group();
  private readonly comboAnchor = new Group();
  private readonly scoreAnchor = new Group();
  private readonly multiplierAnchor = new Group();
  private readonly progressAnchor = new Group();
  private readonly comboPanel = new Group();
  private readonly combo = baselineText('0', 0.4, [0, -0.2566, 0]);
  private readonly comboLabel = baselineText('COMBO', 0.3, [0, 0.0576, 0]);
  private readonly score = baselineText('0', 0.3, [0, 0.155, 0.01]);
  private readonly rank = baselineText('SS', 0.66, [0, -0.618, 0.02]);
  private readonly accuracy = baselineText('100.00%', 0.24, [0, -0.144, 0.02]);
  private readonly multiplierNumber = baselineText('1', 0.6, [0.037, -0.203, 0.03]);
  private readonly multiplierX = baselineText('x', 0.3, [-0.19, 0.0166, 0.03], 'left');
  private readonly songMinutes = baselineText('0', 0.24, [-0.346, -0.148, 0.02], 'right');
  private readonly songSeconds = baselineText('00', 0.24, [-0.27, -0.148, 0.02], 'left');
  private readonly durationMinutes = baselineText('0', 0.24, [0.18, -0.148, 0.02], 'right');
  private readonly durationSeconds = baselineText('00', 0.24, [0.25, -0.148, 0.02], 'left');
  // The game moves the duration to the right for songs of 10 minutes and more
  private readonly durationGroup = new Group();
  private readonly energyFill: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly songProgressFill: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly songProgressHandle: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly multiplierProgress: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly comboTopLine: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly comboBottomLine: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly textMeshes: Text[];
  private readonly panelMeshes: Mesh<BufferGeometry, MeshBasicMaterial>[];
  private readonly flyingScores = new FlyingScoreHud();
  private timeline: ReplayTimeline | null = null;
  private comboBreakTime: number | null = null;
  private songDurationSeconds: number | null = null;
  private scoreStackLayout = '';
  private lastTextRefreshTime = Number.NEGATIVE_INFINITY;
  // Shows only the flying hit scores (hit-score visualizer), not the score panels
  private hitScoresOnly = false;

  constructor() {
    this.root.visible = false;
    this.root.renderOrder = 1000;
    this.comboPanel.position.set(0, 0, 0.01);
    this.comboPanel.add(this.combo, this.comboLabel);
    this.comboLabel.scale.x = 0.7;
    const times = [this.songMinutes, this.songSeconds, this.durationMinutes, this.durationSeconds];
    for (const text of [this.multiplierNumber, this.multiplierX, ...times]) italicizeHudText(text);
    this.rank.fillOpacity = 0.5;
    this.accuracy.fillOpacity = 0.5;
    this.durationMinutes.fillOpacity = 0.5;
    this.durationSeconds.fillOpacity = 0.5;
    this.textMeshes = [
      this.combo,
      this.comboLabel,
      this.score,
      this.rank,
      this.accuracy,
      this.multiplierNumber,
      this.multiplierX,
      ...times,
    ];
    this.root.add(this.scoreHud, this.flyingScores.root);

    this.comboTopLine = hudMesh(new PlaneGeometry(1, 0.06));
    this.comboTopLine.position.set(0, 0.35, 0);
    this.comboBottomLine = hudMesh(new PlaneGeometry(1, 0.06));
    this.comboBottomLine.position.set(0, -0.35, 0);

    const energyBackground = hudMesh(new PlaneGeometry(1.94, 0.09), 0.75, 0x000000);
    energyBackground.renderOrder = 999;
    const energyGeometry = new PlaneGeometry(1.908, 0.06).translate(0.954, 0, 0);
    this.energyFill = hudMesh(energyGeometry);
    this.energyFill.position.set(-0.954, 0, 0.02);
    const emptyEnergyIcon = hudMesh(iconGeometry(emptyEnergyOutline, 64, 64), 0.25);
    emptyEnergyIcon.position.set(-1.1, 0, 0.02);
    const fullEnergyIcon = hudMesh(iconGeometry(fullEnergyOutline, 70, 97), 0.25);
    fullEnergyIcon.position.set(1.082, 0, 0.02);
    const energyRow = skewedRow(0);
    energyRow.add(energyBackground, this.energyFill, emptyEnergyIcon, fullEnergyIcon);

    const multiplierBackground = hudMesh(new RingGeometry(...multiplierRing), 0.25);
    multiplierBackground.renderOrder = 999;
    this.multiplierProgress = hudMesh(new RingGeometry(...multiplierRing, 1, Math.PI / 2, -Math.PI * 2));
    this.multiplierProgress.position.set(0, 0, 0.03);

    const songProgressBackground = hudMesh(new PlaneGeometry(1, 0.06), 0.25);
    const songProgressGeometry = new PlaneGeometry(1, 0.06).translate(0.5, 0, 0);
    this.songProgressFill = hudMesh(songProgressGeometry);
    // The fill of the game slants around its top edge, the background around its middle
    this.songProgressFill.position.set(-0.5054, 0, 0.02);
    this.songProgressHandle = hudMesh(new PlaneGeometry(0.05, 0.08));
    this.songProgressHandle.position.set(-0.5, 0, 0.025);
    const progressRow = skewedRow(0.14);
    progressRow.add(songProgressBackground, this.songProgressFill, this.songProgressHandle);

    // The separator and the two colons are images in the game, not text
    const timeRowY = -0.16;
    const timeRow = skewedRow(timeRowY);
    const durationRow = skewedRow(timeRowY);
    const songTimeSeparator = hudMesh(new PlaneGeometry(0.03, 0.16), 0.5);
    songTimeSeparator.position.set(-0.015, -0.0752 - timeRowY, 0);
    timeRow.add(songTimeSeparator);
    const colonDot = (x: number, y: number, opacity: number, row: Group) => {
      const dot = hudMesh(new PlaneGeometry(0.0262, 0.0295), opacity);
      dot.position.set(x, y - timeRowY, 0.02);
      row.add(dot);
      return dot;
    };
    const colonDots = [-0.0486, -0.1075].flatMap((y) => [
      colonDot(-0.3188, y, 1, timeRow),
      colonDot(0.196, y, 0.5, durationRow),
    ]);
    this.durationGroup.add(durationRow, this.durationMinutes, this.durationSeconds);

    this.comboAnchor.add(this.comboPanel, this.comboTopLine, this.comboBottomLine);
    this.scoreAnchor.add(this.score, this.rank, this.accuracy);
    this.multiplierAnchor.add(multiplierBackground, this.multiplierProgress, this.multiplierNumber, this.multiplierX);
    this.progressAnchor.add(progressRow, timeRow, this.songMinutes, this.songSeconds, this.durationGroup);
    this.energyAnchor.add(energyRow);
    this.scoreHud.add(
      this.energyAnchor,
      this.comboAnchor,
      this.scoreAnchor,
      this.multiplierAnchor,
      this.progressAnchor,
    );
    this.setLayout(defaultHudLayout);
    this.panelMeshes = [
      this.comboTopLine,
      this.comboBottomLine,
      energyBackground,
      this.energyFill,
      emptyEnergyIcon,
      fullEnergyIcon,
      multiplierBackground,
      this.multiplierProgress,
      songProgressBackground,
      this.songProgressFill,
      this.songProgressHandle,
      songTimeSeparator,
      ...colonDots,
    ];
  }

  setLayout(layout: HudLayout) {
    const pitch = MathUtils.degToRad(-(layout.pitch ?? 0));
    const anchors = [
      [this.energyAnchor, layout.energy],
      [this.comboAnchor, layout.combo],
      [this.scoreAnchor, layout.score],
      [this.multiplierAnchor, layout.multiplier],
      [this.progressAnchor, layout.progress],
    ] as const;
    for (const [anchor, [x, y, z]] of anchors) {
      anchor.position.set(x, y, -z);
      anchor.rotation.x = pitch;
    }
  }

  setReplay(replay: Replay | null, hitScoreVisualizer?: HitScoreVisualizerConfig | null) {
    this.timeline =
      replay === null
        ? null
        : hitScoreVisualizer === undefined
          ? buildReplayTimeline(replay)
          : buildReplayTimeline(replay, hitScoreVisualizer);
    this.comboBreakTime = replay === null ? null : firstComboBreakTime(replay);
    this.lastTextRefreshTime = Number.NEGATIVE_INFINITY;
    this.root.visible = replay !== null;
    this.scoreHud.visible = !this.hitScoresOnly && replay !== null && replay.scores.length > 0;
    this.flyingScores.clear();
    this.updateComboBreak(0);
    if (this.timeline !== null) {
      this.refreshDuration();
      this.updateState(replayScoreAt(this.timeline, 0));
    }
  }

  setSongDuration(duration: number | null) {
    this.songDurationSeconds = duration;
    this.refreshDuration();
  }

  setEnabled(enabled: boolean) {
    this.root.visible = enabled && this.timeline !== null;
  }

  /** The flying scores stay: they have the rotation of their note. */
  setLaneYaw(yaw: number) {
    this.scoreHud.rotation.y = yaw;
  }

  setHitScoresOnly(hitScoresOnly: boolean) {
    this.hitScoresOnly = hitScoresOnly;
    this.scoreHud.visible = !hitScoresOnly && this.timeline !== null && this.timeline.replay.scores.length > 0;
  }

  setHitScoreVisualizer(hitScoreVisualizer: HitScoreVisualizerConfig | null) {
    if (this.timeline === null) return;
    this.timeline = { ...this.timeline, hitScoreVisualizer };
    this.flyingScores.clear();
  }

  refreshTimeline() {
    const timeline = this.timeline;
    if (timeline === null) return;
    this.timeline = buildReplayTimeline(timeline.replay, timeline.hitScoreVisualizer);
    this.comboBreakTime = firstComboBreakTime(timeline.replay);
    this.scoreHud.visible = !this.hitScoresOnly && timeline.replay.scores.length > 0;
    this.refreshDuration();
  }

  update(time: number) {
    const timeline = this.timeline;
    if (timeline === null) return;
    const refreshText = time < this.lastTextRefreshTime || time - this.lastTextRefreshTime >= liveHudTextRefreshSeconds;
    this.updateState(replayScoreAt(timeline, time), refreshText);
    if (refreshText) this.lastTextRefreshTime = time;
    this.alignScoreStack();
    const duration = replayDuration(timeline.replay, this.songDurationSeconds);
    const [minutes, seconds] = songClock(time, duration);
    this.setText(this.songMinutes, minutes);
    this.setText(this.songSeconds, seconds);
    // The game moves the bar once per second, together with the seconds
    const songProgress = duration === 0 ? 0 : Math.min(Math.max(Math.floor(time) / duration, 0), 1);
    this.songProgressFill.scale.x = songProgress;
    this.songProgressHandle.position.x = songProgress - 0.5;
    this.flyingScores.update(timeline, time);
    this.updateComboBreak(time);
  }

  dispose() {
    this.flyingScores.clear();
    for (const text of this.textMeshes) disposeHudText(text);
    for (const mesh of this.panelMeshes) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }

  private updateState(state: ReplayScoreState, refreshText = true) {
    if (refreshText) {
      this.setText(this.combo, String(state.combo));
      this.updateScoreStack(formatScore(state.score), formatAccuracy(state.accuracy), rankFor(state.accuracy));
      this.setText(this.multiplierNumber, String(state.multiplier));
    }
    this.energyFill.scale.x = state.energy;
    const progress = Math.min(Math.max(state.multiplierProgress, 0), 1);
    this.multiplierProgress.geometry.setDrawRange(0, Math.floor(progress * 64) * 6);
  }

  private refreshDuration() {
    const replay = this.timeline?.replay;
    if (replay === undefined) return;
    const duration = replayDuration(replay, this.songDurationSeconds);
    const [minutes, seconds] = songClock(duration, duration);
    this.setText(this.durationMinutes, minutes);
    this.setText(this.durationSeconds, seconds);
    this.durationGroup.position.x = duration >= 600 ? 0.064 : 0;
  }

  private updateComboBreak(time: number) {
    const elapsed = this.comboBreakTime === null ? null : time - this.comboBreakTime;
    const state = comboBreakAnimationAt(elapsed);
    this.comboTopLine.visible = state.linesVisible;
    this.comboBottomLine.visible = state.linesVisible;
    this.comboTopLine.material.opacity = state.lineAlpha;
    this.comboBottomLine.material.opacity = state.lineAlpha;
    this.comboTopLine.position.x = state.topLineX;
    this.comboBottomLine.position.x = state.bottomLineX;
    this.comboTopLine.scale.x = state.lineScaleX;
    this.comboBottomLine.scale.x = state.lineScaleX;
    this.comboPanel.scale.set(state.comboScaleX, state.comboScaleY, 1);
    this.comboPanel.rotation.z = MathUtils.degToRad(state.comboRotationDegrees);
    this.comboPanel.position.z = 0.01 - state.comboDepth;
  }

  private updateScoreStack(score: string, accuracy: string, rank: string) {
    const layout = `${score}\0${accuracy}\0${rank}`;
    if (layout === this.scoreStackLayout) return;
    this.scoreStackLayout = layout;
    this.score.text = score;
    this.accuracy.text = accuracy;
    this.rank.text = rank;
  }

  private alignScoreStack() {
    const texts = [this.score, this.accuracy, this.rank];
    for (const text of texts) {
      const bounds = text.textRenderInfo?.visibleBounds;
      if (bounds !== undefined) text.position.x = -(bounds[0] + bounds[2]) / 2;
    }
  }

  private setText(mesh: Text, text: string) {
    if (mesh.text === text) return;
    mesh.text = text;
  }
}
