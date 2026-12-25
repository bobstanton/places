import { archiveRows } from './ArchiveFields';
import type { Feature, LineString, Position } from 'geojson';
import type { MapPlace } from 'places-shared/overlay';
import type { ResolvedMapConfig } from 'places-shared/settings';
import { TRACK_COLOR_BY_MODES, PolylineCodec, SegmentCreator, resolveOverlayTrackDataWork, TRACK_STYLE_DEFAULTS, type GradeColoredSegment } from 'places-shared/track';

const colorFields = TRACK_COLOR_BY_MODES.filter(mode => mode !== 'none').map(mode => `stroke-${mode}` as const);

export function* archiveLines(place: MapPlace, config: ResolvedMapConfig, nextId: () => number): Generator<void, Feature[]> {
  const { overlay } = place;

  if (!overlay) return [];
  const features: Feature[] = [];
  const samples = yield* resolveOverlayTrackDataWork({ ...overlay, track: overlay.track ?? null });
  const mode = place.trackColorBy ?? config.trackColorBy ?? 'none';
  let offset = 0;
  const total = overlay.geojson.features.reduce((count, { geometry }) => {
    if (geometry.type === 'LineString') return count + geometry.coordinates.length;
    if (geometry.type === 'MultiLineString') return geometry.coordinates.reduce((n, line) => n + line.length, count);
    return count;
  }, 0);

  for (const { geometry, properties } of overlay.geojson.features) {
    if (geometry.type !== 'LineString' && geometry.type !== 'MultiLineString') continue;
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;
    const props: Record<string, unknown> = properties ?? {};
    const base = typeof props.stroke === 'string' ? props.stroke : place.trackColor ?? TRACK_STYLE_DEFAULTS.color;
    const row = place.queryRow ? { ...place.queryRow, ...props } : props;
    const common = {
      _placesTrackId: nextId(), _placesTrackPath: place.filePath, name: typeof props.name === 'string' && props.name || place.originalName || place.name,
      attribution: props.attribution, 'stroke-width': props['stroke-width'] ?? place.trackWeight,
      'stroke-opacity': props['stroke-opacity'] ?? place.trackOpacity, 'stroke-none': base,
    };

    for (const line of lines) {
      const end = offset + line.length;
      const elevation = samples?.elevation?.length === total ? samples.elevation.slice(offset, end) : undefined;
      const times = samples?.time?.length === total ? samples.time.slice(offset, end) : undefined;

      offset = end;
      const colors: Record<string, string>[] = [];
      if (elevation || times) {
        const coords = yield* PolylineCodec.quantizeWork(line.map(([longitude, latitude]) => ({ longitude, latitude })));
        const indices = new Map(coords.map((point, i) => [point, i]));
        const add = function* (field: string, segments: GradeColoredSegment[]): Generator<void> {
          for (const segment of segments) {
            const start = indices.get(segment.coordinates[0]);

            if (start === undefined) continue;
            for (let i = start; i < start + segment.coordinates.length - 1; i++) {
              (colors[i] ??= {})[field] = segment.color;
              if (i % 256 === 0) yield;
            }
          }
        };

        if (elevation) {
          yield* add('stroke-elevation', yield* SegmentCreator.createElevationColoredSegmentsWork(coords, elevation, config.trackGradeWindow));
          yield* add('stroke-grade', yield* SegmentCreator.createGradeColoredSegmentsWork(coords, elevation, config.trackGradeWindow));
        }
        if (times) {
          for (const key of ['speed', 'pace'] as const) {
            yield* add('stroke-' + key, yield* SegmentCreator.createSpeedColoredSegmentsWork(coords, times, config.trackSpeedWindow, key));
          }
        }
      }
      const append = (coordinates: Position[], fields: Record<string, string>) => {
        const segment: Feature<LineString> = {
          type: 'Feature', properties: { ...common, ...fields, stroke: fields['stroke-' + mode] ?? base },
          geometry: { type: 'LineString', coordinates },
        };

        archiveRows.set(segment, row);
        features.push(segment);
      };
      let start = 0;

      for (let i = 1; colors.length && i < line.length - 1; i++) {
        if (i % 256 === 0) yield;
        if (colorFields.every(key => colors[i]?.[key] === colors[start]?.[key])) continue;
        append(line.slice(start, i + 1), colors[start] ?? {});
        start = i;
      }
      append(start ? line.slice(start) : line, colors[start] ?? {});
    }
  }
  return features;
}
