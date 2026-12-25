import type * as GeoJSON from 'geojson';
import { MapPlace, resolveTrackAppearance, dashArrayToPixels } from "places-shared/worker-safe";
import { readNormalizedProperty } from 'places-shared/utils';
import { FrequencyAnalysisResult } from './IFrequencyStrategy';

export function buildHeatmapExportGeoJson(result: FrequencyAnalysisResult, mapPlaces: MapPlace[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: result.segments.map((segment, index): GeoJSON.Feature => {
      const mapPlace = mapPlaces[index];
      const isPoint = segment.coordinates.length === 1;

      const geometry: GeoJSON.Geometry = isPoint
        ? {
            type: 'Point',
            coordinates: [segment.coordinates[0].longitude, segment.coordinates[0].latitude]
          }
        : {
            type: 'LineString',
            coordinates: segment.coordinates.map(coord => [coord.longitude, coord.latitude])
          };

      const line = isPoint ? undefined : resolveTrackAppearance(mapPlace);

      return {
        type: 'Feature',
        geometry,
        properties: {
          frequency: segment.frequency,
          normalizedScore: segment.normalizedScore,
          contributingFiles: segment.contributingFiles || [],
          ...(!line
            ? {
                'marker-color': mapPlace.overlay?.style?.color || '#FF0000',
                'marker-size': 'medium',
                'marker-symbol': '',
                weight: readNormalizedProperty(mapPlace?.metadata, 'heatmapWeight') || segment.frequency
              }
            : {
                stroke: line.color,
                'stroke-width': line.weight,
                'stroke-opacity': line.opacity,
                'stroke-dasharray': dashArrayToPixels(line.dashArray, line.weight)
              })
        }
      };
    })
  };
}
