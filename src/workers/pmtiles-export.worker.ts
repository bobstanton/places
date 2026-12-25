import { encodeMapArchive, type MapArchive } from './MapArchive';
import { getErrorMessage, PlacesBoundingBox } from 'places-shared/worker-safe';
import { archiveAreas, archiveTracks } from '../services/ArchiveTracks';
import type { AreaBounds, PmtilesRequest, PmtilesResponse } from './PmtilesMessages';

let prepared: Pick<MapArchive, 'areas' | 'tracks' | 'points' | 'images'> | undefined;
const send = (message: PmtilesResponse) => self.postMessage(message, { transfer: message.kind === 'done' ? [message.buffer] : [] });

self.onmessage = ({ data }: MessageEvent<PmtilesRequest>) => {
  try {
    switch (data.kind) {
      case 'prepare': {
        const [[west, south], [east, north]] = data.bounds ?? [[-180, -90], [180, 90]];
        const bounds = data.bounds && new PlacesBoundingBox(south, west, north, east);
        const points = bounds ? data.points.filter(point => bounds.contains(point.latitude, point.longitude)) : data.points;
        const tracks = archiveTracks(data.data, bounds, data.includePaths, data.extra);
        const areas = archiveAreas(data.data, bounds, data.extra);
        const areaBounds = areas.flatMap(area => area.geometry.coordinates.map(([ring]): AreaBounds => {
          let w = 180, e = -180, n = -90, s = 90;

          for (const [x, y] of ring) {
            w = Math.min(w, x);
            e = Math.max(e, x);
            s = Math.min(s, y);
            n = Math.max(n, y);
          }
          return [w, s, e, n];
        }));

        prepared = { points, tracks, areas, images: data.images };
        const count = new Set(tracks.map(track => track.properties._placesTrackId ?? track.id)).size;

        return send({ kind: 'ready', points: points.length, tracks: count, areas: areas.length, areaBounds });
      }
      case 'export': {
        if (!prepared) throw new Error('No features prepared.');
        const buffer = encodeMapArchive({ ...prepared, ...data }, zoom => send({ kind: 'progress', zoom }));

        return send({ kind: 'done', buffer });
      }
    }
  } catch (error) {
    send({ kind: 'error', error: getErrorMessage(error) });
  }
};

export default Worker;
