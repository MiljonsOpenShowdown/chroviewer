import { Result } from 'better-result';

import { stageBuffers, unpackGameStage, type BlockCompressionSupport, type GameStageData } from './stage-data';

export interface StageWorkerRequest {
  id: string;
  title: string;
  url: string;
  support: BlockCompressionSupport;
}

export type StageWorkerResponse = { ok: true; stage: GameStageData } | { ok: false; error: string };

async function loadStage({ id, title, url, support }: StageWorkerRequest) {
  let response = await fetch(url);
  // A 404 from before the files were there is cached for as long as the files are
  if (!response.ok) response = await fetch(url, { cache: 'reload' });
  if (!response.ok || response.body === null) {
    throw new Error(`game stage ${id} failed to load (${String(response.status)})`);
  }
  let buffer = await response.arrayBuffer();
  const magic = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 2));
  // Some servers already unpack a .gz file on its way
  if (magic[0] === 0x1f && magic[1] === 0x8b) {
    buffer = await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  return unpackGameStage(buffer, id, title, support);
}

self.addEventListener('message', (event: MessageEvent<StageWorkerRequest>) => {
  void Result.tryPromise(() => loadStage(event.data)).then((result) => {
    if (result.isOk()) {
      const response: StageWorkerResponse = { ok: true, stage: result.value };
      self.postMessage(response, { transfer: stageBuffers(result.value) });
      return;
    }
    const response: StageWorkerResponse = {
      ok: false,
      error: result.error instanceof Error ? result.error.message : String(result.error),
    };
    self.postMessage(response);
  });
});
