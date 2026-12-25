import { isWorkerConstructor } from 'places/core';
import ExportWorker from '../workers/pmtiles-export.worker';
import type { PmtilesRequest, PmtilesResponse } from '../workers/PmtilesMessages';

export function openPmtilesWorker(signal: AbortSignal) {
  const Constructor: unknown = ExportWorker;

  signal.throwIfAborted();
  if (!isWorkerConstructor(Constructor)) return;
  const worker = new Constructor();

  signal.addEventListener('abort', () => worker.terminate(), { once: true });

  return async (request: PmtilesRequest, progress?: (zoom: number) => void) => {
    signal.throwIfAborted();
    const task = new AbortController();

    try {
      return await new Promise<Extract<PmtilesResponse, { kind: 'ready' | 'done' }>>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Export canceled', 'AbortError')), { signal: task.signal });
        worker.onmessage = ({ data }: MessageEvent<PmtilesResponse>) => {
          switch (data.kind) {
            case 'progress': return progress?.(data.zoom);
            case 'error': return reject(new Error(data.error));
            case 'ready':
            case 'done': return resolve(data);
          }
        };
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage(request);
      });
    } finally {
      task.abort();
    }
  };
}
