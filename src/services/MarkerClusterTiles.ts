import type * as GeoJSON from 'geojson';
import { HEATMAP_POINT_SOURCE_OPTIONS } from 'places-shared/map';
import { MapConstants } from 'places-shared/utils';
import type { MapPlace } from 'places-shared/place';
import { isWorkerConstructor } from 'places/core';
import ClusterWorker from '../workers/marker-clusters.worker';

interface Tile {
  id: number;
  extra: Uint8Array;
}

export function openMarkerClusterTiles(places: MapPlace[], waypoints: GeoJSON.Feature<GeoJSON.Point>[], heatmap: boolean) {
  const Constructor: unknown = ClusterWorker;
  if (!isWorkerConstructor(Constructor)) throw new Error('Marker cluster worker unavailable.');
  const worker = new Constructor();
  const pending = new Map<number, { resolve(tile: Tile): void; reject(reason: Error): void }>();
  let sequence = 0;
  let failure: Error | undefined;
  const stop = (reason: Error) => {
    failure = reason;
    worker.terminate();
    for (const task of pending.values()) task.reject(reason);
    pending.clear();
  };
  worker.onerror = event => stop(new Error(event.message || 'Could not cluster tiled markers.'));
  worker.onmessage = ({ data }: MessageEvent<Tile>) => pending.get(data.id)?.resolve(data);
  const coordinates = new Float64Array(places.length * 2);
  places.forEach((place, i) => {
    coordinates[2 * i] = place.longitude;
    coordinates[2 * i + 1] = place.latitude;
  });
  worker.postMessage({ coordinates, waypoints, heatmap,
    radius: heatmap ? HEATMAP_POINT_SOURCE_OPTIONS.clusterRadius : 50,
    maxZoom: heatmap ? HEATMAP_POINT_SOURCE_OPTIONS.clusterMaxZoom : MapConstants.CLUSTER_MAX_ZOOM,
  }, [coordinates.buffer]);

  return {
    destroy: () => stop(new DOMException('Cluster source closed', 'AbortError')),
    async load(z: number, x: number, y: number, signal: AbortSignal): Promise<ArrayBuffer> {
      signal.throwIfAborted();
      if (failure) throw failure;
      const id = ++sequence;
      const abort = () => pending.get(id)?.reject(new DOMException('Tile canceled', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      try {
        const { extra } = await new Promise<Tile>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          worker.postMessage({ id, z, x, y });
        });
        signal.throwIfAborted();
        return extra.buffer instanceof ArrayBuffer && extra.byteOffset === 0 && extra.byteLength === extra.buffer.byteLength
          ? extra.buffer : extra.slice().buffer;
      } finally {
        signal.removeEventListener('abort', abort);
        pending.delete(id);
      }
    },
  };
}
