/// <reference lib="webworker" />
import particlesUrl from './vivify-particles.wasm?url';

interface AudioExports {
  memory: WebAssembly.Memory;
  alloc: (bytes: number) => number;
  free: (pointer: number, bytes: number) => void;
  audio_pcm: (left: number, right: number, count: number, rate: number) => void;
  audio_sample: (time: number) => number;
}

const wasm = fetch(particlesUrl).then(async (response) => {
  if (!response.ok) throw new Error(`AudioLink module: ${String(response.status)}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), { env: { history: () => 0 } });
  return instance.exports as unknown as AudioExports;
});

let queue = Promise.resolve();
self.onmessage = ({
  data,
}: MessageEvent<{ samples?: Float32Array; right?: Float32Array; rate?: number; time?: number; serial: number }>) => {
  queue = queue
    .then(async () => {
      const api = await wasm;
      if (data.samples !== undefined && data.rate !== undefined) {
        const { samples } = data;
        const right = data.right ?? samples;
        const leftAt = api.alloc(samples.byteLength);
        const rightAt = api.alloc(samples.byteLength);
        new Float32Array(api.memory.buffer, leftAt, samples.length).set(samples);
        new Float32Array(api.memory.buffer, rightAt, samples.length).set(right.subarray(0, samples.length));
        api.audio_pcm(leftAt, rightAt, samples.length, data.rate);
        api.free(leftAt, samples.byteLength);
        api.free(rightAt, samples.byteLength);
      }
      if (data.time !== undefined) {
        const pointer = api.audio_sample(data.time);
        const texels =
          pointer === 0
            ? new Float32Array(128 * 64 * 4)
            : new Float32Array(api.memory.buffer, pointer, 128 * 64 * 4).slice();
        self.postMessage({ serial: data.serial, time: data.time, texels }, [texels.buffer]);
      }
    })
    .catch((error: unknown) => self.postMessage({ error: String(error), serial: data.serial }));
};
