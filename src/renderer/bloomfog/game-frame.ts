import { DataTexture, RedFormat, RepeatWrapping, type Texture, UnsignedByteType, Vector4 } from 'three';

const BLUE_NOISE_SIZE = 128;

/** Per view values of the game look, declared in GAME_COMMON_CHUNK. */
export interface GameFrameUniforms {
  _GameScreen: { value: Vector4 };
  _GameNoise: { value: Vector4 };
  _GameBlueNoiseTex: { value: Texture };
  /** Song seconds */
  _GameTime: { value: number };
  /** The lane of a 90 or 360 degree map in the space of three.js, radians. */
  _GameLaneYaw: { value: number };
}

let blueNoise: Promise<Uint8Array<ArrayBuffer> | null> | null = null;

function loadBlueNoise() {
  blueNoise ??= fetch(`${import.meta.env.BASE_URL}environments/textures/game-blue-noise.bin`)
    .then(async (response) => {
      const data = new Uint8Array(await response.arrayBuffer());
      return response.ok && data.length === BLUE_NOISE_SIZE ** 2 ? data : null;
    })
    .catch(() => null);
  return blueNoise;
}

function noiseTexture(data: Uint8Array<ArrayBuffer>, size: number) {
  const texture = new DataTexture(data, size, size, RedFormat, UnsignedByteType);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export class GameFrame {
  readonly uniforms: GameFrameUniforms = {
    _GameScreen: { value: new Vector4(1, 1, 1, 1) },
    _GameNoise: { value: new Vector4(0, 0, 0, 0) },
    // Mid grey until the noise has loaded: no dither
    _GameBlueNoiseTex: { value: noiseTexture(new Uint8Array([128]), 1) },
    _GameTime: { value: 0 },
    _GameLaneYaw: { value: 0 },
  };

  private frame = 0;
  private disposed = false;

  constructor() {
    void loadBlueNoise().then((data) => {
      if (data === null || this.disposed) return;
      this.uniforms._GameBlueNoiseTex.value.dispose();
      this.uniforms._GameBlueNoiseTex.value = noiseTexture(data, BLUE_NOISE_SIZE);
    });
  }

  nextFrame(songSeconds: number) {
    this.uniforms._GameTime.value = songSeconds;
    this.frame = (this.frame + 1) % 4096;
    this.uniforms._GameNoise.value.z = (this.frame * 0.61803398875) % 1;
  }

  beginView(width: number, height: number) {
    this.uniforms._GameScreen.value.set(width, height, 1 / width, 1 / height);
    const noise = this.uniforms._GameNoise.value;
    noise.x = width / BLUE_NOISE_SIZE;
    noise.y = height / BLUE_NOISE_SIZE;
    noise.w = 0;
  }

  /** Between these two the bloom pre-pass is drawn; beginView has to follow before the view itself. */
  beginPrepass(size: number) {
    this.uniforms._GameScreen.value.set(size, size, 1 / size, 1 / size);
    this.uniforms._GameNoise.value.w = 1;
  }

  endPrepass() {
    this.uniforms._GameNoise.value.w = 0;
  }

  dispose() {
    this.disposed = true;
    this.uniforms._GameBlueNoiseTex.value.dispose();
  }
}
