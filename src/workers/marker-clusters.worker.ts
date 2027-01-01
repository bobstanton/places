import type * as GeoJSON from 'geojson';
import { Supercluster } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';

const extent = 8192;
let index: Supercluster;
let heatmap = false;
type Request = { coordinates: Float64Array; waypoints: GeoJSON.Feature<GeoJSON.Point>[]; radius: number; maxZoom: number; heatmap: boolean }
  | { id: number; z: number; x: number; y: number };

self.onmessage = ({ data }: MessageEvent<Request>) => {
  if ('coordinates' in data) {
    heatmap = data.heatmap;
    const count = data.coordinates.length / 2;
    const waypoints = data.waypoints;
    index = new Supercluster({ extent, radius: data.radius * extent / 512, maxZoom: data.maxZoom });
    index.load(Array.from({ length: count + waypoints.length }, (_, id) => ({
      type: 'Feature', id, properties: {},
      geometry: id < count ? { type: 'Point', coordinates: [data.coordinates[2 * id], data.coordinates[2 * id + 1]] }
        : waypoints[id - count].geometry,
    })));
    return;
  }

  const { id, z, x, y } = data;
  const features = index.getTile(z, x, y)?.features ?? [];
  if (!heatmap) {
    for (const feature of features) {
      if (feature.tags?.cluster) feature.tags.expansionZoom = index.getClusterExpansionZoom(Number(feature.id));
      else feature.tags = { point_count: 1, point_count_abbreviated: 1 };
    }
  }
  const extra = fromGeojsonVt({ groups: { features } }, { extent, version: 2 });

  self.postMessage({ id, extra }, { transfer: [extra.buffer] });
};

export default Worker;
