import type { RendererLook } from '../look';

export const POST_BLOOM_TEXTURE_WIDTH = 928;
export const POST_BLOOM_SCENE_SAMPLES = 4;
export const POST_BLOOM_ALPHA_WEIGHTS = 3.98;
export const POST_BLOOM_RADIUS = 5;
export const POST_BLOOM_PYRAMID_INTENSITY = 0.998;
const POST_BLOOM_DOWN_INTENSITY_OFFSET = 1;
export const POST_BLOOM_PYRAMID_WEIGHTS_PARAM = 0.0102;
export const POST_BLOOM_INTENSITY = 0.299;
export const POST_BLOOM_BASE_COLOR_BOOST = 0.997;
export const POST_BLOOM_BASE_COLOR_BOOST_THRESHOLD = 0;

export function postBloomSize(viewWidth: number, viewHeight: number, textureWidth = POST_BLOOM_TEXTURE_WIDTH) {
  const width = Math.max(1, Math.min(textureWidth, Math.floor(viewWidth)));
  return {
    width,
    height: Math.max(1, Math.floor((width * Math.max(viewHeight, 1)) / Math.max(viewWidth, 1))),
  };
}

/** Always textureWidth on the long side, also for a smaller view, so the glow keeps its size on screen. */
function gamePostBloomSize(viewWidth: number, viewHeight: number, textureWidth: number) {
  const across = (side: number, long: number) => Math.max(1, Math.floor((textureWidth * side) / Math.max(long, 1)));
  return viewHeight > viewWidth
    ? { width: across(viewWidth, viewHeight), height: textureWidth }
    : { width: textureWidth, height: across(viewHeight, viewWidth) };
}

export function postBloomLayout(
  viewWidth: number,
  viewHeight: number,
  textureWidth = POST_BLOOM_TEXTURE_WIDTH,
  look: RendererLook = 'classic',
) {
  let { width, height } = (look === 'game' ? gamePostBloomSize : postBloomSize)(viewWidth, viewHeight, textureWidth);
  const passFloat = Math.log2(Math.max(width, height)) + Math.min(POST_BLOOM_RADIUS, 10) - 10;
  const unclampedPasses = Math.floor(passFloat);
  const passCount = Math.min(Math.max(unclampedPasses, 1), 16);
  const levels: { width: number; height: number }[] = [];
  for (let index = 0; index < passCount; index++) {
    levels.push({ width, height });
    width = Math.max(Math.floor(width / 2), 1);
    height = Math.max(Math.floor(height / 2), 1);
  }
  return {
    levels,
    sampleScale: 0.5 + passFloat - unclampedPasses,
  };
}

export function postBloomUpsampleWeights(index: number, passCount: number) {
  const currentLevel = Math.min(
    1,
    ((POST_BLOOM_PYRAMID_INTENSITY * (index + 1)) / (passCount - 1)) ** POST_BLOOM_PYRAMID_WEIGHTS_PARAM,
  );
  return {
    currentLevel,
    upsampled: Math.min(1, 1 + POST_BLOOM_DOWN_INTENSITY_OFFSET - currentLevel),
  };
}
