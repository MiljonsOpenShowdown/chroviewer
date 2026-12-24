export interface VivifyCulling {
  tracks: string[];
  whitelist: boolean;
}

type CameraClearFlags = 'Skybox' | 'SolidColor' | 'Depth' | 'Nothing';
type CameraDepthMode = 'None' | 'Depth' | 'DepthNormals' | 'MotionVectors';

export interface VivifyCameraProperties {
  clearFlags?: CameraClearFlags | null;
  backgroundColor?: [number, number, number, number] | null;
  depthTextureMode?: CameraDepthMode[] | null;
  culling?: VivifyCulling | null;
  bloomPrePass?: boolean | null;
  mainEffect?: boolean | null;
}

export interface VivifyCameraEvent {
  id: string;
  time: number;
  destroyed?: number;
  texture?: string;
  depthTexture?: string;
  properties: VivifyCameraProperties;
}

export interface VivifyCameraWrite {
  time: number;
  properties: VivifyCameraProperties;
}

const flags = new Set(['Skybox', 'SolidColor', 'Depth', 'Nothing']);
const depthModes = new Set(['None', 'Depth', 'DepthNormals', 'MotionVectors']);

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function parseVivifyCameraProperties(value: unknown): VivifyCameraProperties {
  const { clearFlags, backgroundColor, depthTextureMode, culling, bloomPrePass, mainEffect } = record(value);
  const out: VivifyCameraProperties = {};
  if (clearFlags === null || flags.has(clearFlags as string)) out.clearFlags = clearFlags as CameraClearFlags | null;
  if (backgroundColor === null) out.backgroundColor = null;
  else if (
    Array.isArray(backgroundColor) &&
    backgroundColor.length >= 3 &&
    backgroundColor.every((item) => typeof item === 'number' && Number.isFinite(item))
  ) {
    const [r, g, b, a = 1] = backgroundColor as [number, number, number, number?];
    out.backgroundColor = [r, g, b, a];
  }
  if (depthTextureMode === null) out.depthTextureMode = null;
  else if (Array.isArray(depthTextureMode) && depthTextureMode.every((item) => depthModes.has(item as string))) {
    out.depthTextureMode = depthTextureMode as CameraDepthMode[];
  }
  if (culling === null) out.culling = null;
  else if (culling !== undefined) {
    const { track, whitelist } = record(culling);
    const tracks =
      typeof track === 'string'
        ? [track]
        : Array.isArray(track)
          ? track.filter((name): name is string => typeof name === 'string')
          : undefined;
    if (tracks !== undefined) out.culling = { tracks, whitelist: whitelist === true };
  }
  if (bloomPrePass === null || typeof bloomPrePass === 'boolean') out.bloomPrePass = bloomPrePass;
  if (mainEffect === null || typeof mainEffect === 'boolean') out.mainEffect = mainEffect;
  return out;
}

export function sampleVivifyCamera(
  writes: readonly VivifyCameraWrite[] | undefined,
  time: number,
  initial?: VivifyCameraProperties,
) {
  const result = { ...initial };
  for (const write of writes ?? []) {
    if (write.time > time) break;
    Object.assign(result, write.properties);
  }
  return result;
}

export function vivifyCullingAccepts(culling: VivifyCulling | undefined | null, tracks: readonly string[] | undefined) {
  return !culling || (tracks?.some((track) => culling.tracks.includes(track)) ?? false) === culling.whitelist;
}
