// One conversion per worker: WebAssembly memory never shrinks, so the worker ends after its result.
import converterUrl from './vivify-converter.wasm?url';

export type VivifyWorkerRequest =
  | { type: 'begin'; windows: ArrayBuffer; request: string }
  | { type: 'android'; android: ArrayBuffer | null };

export type VivifyWorkerResponse =
  | { type: 'android' }
  | { type: 'done'; output: ArrayBuffer; pointShadows: string }
  | { type: 'error'; error: string; download: boolean };

interface Converter {
  memory: WebAssembly.Memory;
  alloc: (length: number) => number;
  begin: (windows: number, windowsLength: number, request: number, requestLength: number) => number;
  android_wanted: () => number;
  finish: (android: number, androidLength: number) => number;
  point_shadows: () => void;
  output_ptr: () => number;
  output_len: () => number;
}

let converter: Converter | undefined;

async function loadConverter() {
  const response = await fetch(converterUrl);
  if (!response.ok) throw new Error(`the Vivify converter failed to load (${String(response.status)})`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  return instance.exports as unknown as Converter;
}

function write(wasm: Converter, data: Uint8Array) {
  const pointer = wasm.alloc(data.length) >>> 0;
  if (pointer === 0 && data.length > 0) throw new Error('the Vivify converter is out of memory');
  // alloc can grow the memory, which detaches older views
  new Uint8Array(wasm.memory.buffer).set(data, pointer);
  return pointer;
}

function output(wasm: Converter) {
  const pointer = wasm.output_ptr() >>> 0;
  return wasm.memory.buffer.slice(pointer, pointer + (wasm.output_len() >>> 0));
}

function check(wasm: Converter, status: number) {
  if (status !== 0) throw new Error(new TextDecoder().decode(output(wasm)));
}

/** After the pack was read: the map draws without them when this fails. */
function pointShadows(wasm: Converter) {
  try {
    wasm.point_shadows();
    return new TextDecoder().decode(output(wasm));
  } catch (error) {
    console.warn('Vivify: no shadows of point lights:', error);
    return '';
  }
}

function finish(wasm: Converter, android: ArrayBuffer | null) {
  const data = android === null ? null : new Uint8Array(android);
  check(wasm, data === null ? wasm.finish(0, 0) : wasm.finish(write(wasm, data), data.length));
  const result = output(wasm);
  const response: VivifyWorkerResponse = { type: 'done', output: result, pointShadows: pointShadows(wasm) };
  self.postMessage(response, { transfer: [result] });
}

async function handle(message: VivifyWorkerRequest) {
  if (message.type === 'android') {
    if (converter === undefined) throw new Error('the Vivify converter is not loaded');
    finish(converter, message.android);
    return;
  }
  converter = await loadConverter();
  const windows = new Uint8Array(message.windows);
  const request = new TextEncoder().encode(message.request);
  const windowsAt = write(converter, windows);
  const requestAt = write(converter, request);
  check(converter, converter.begin(windowsAt, windows.length, requestAt, request.length));
  if (converter.android_wanted() > 0) {
    const response: VivifyWorkerResponse = { type: 'android' };
    self.postMessage(response);
  } else finish(converter, null);
}

self.addEventListener('message', (event: MessageEvent<VivifyWorkerRequest>) => {
  // a trap (a panic in the converter) is thrown as a WebAssembly.RuntimeError
  handle(event.data).catch((error: unknown) => {
    const response: VivifyWorkerResponse = {
      type: 'error',
      error: error instanceof Error ? error.message : String(error),
      // the converter module never arrived
      download: converter === undefined,
    };
    self.postMessage(response);
  });
});
