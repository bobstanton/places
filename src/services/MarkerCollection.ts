import type * as GeoJSON from 'geojson';
import { getGeoJsonFeatures } from 'places-shared/overlay';
import type { MapRenderPlan } from 'places-shared/render';
import { getFileNameWithoutExtension } from 'places-shared/utils';
import { hasPlaceMarker, WAYPOINT_ICON_PROPERTY } from 'places-shared/map';
import type { MapPlace } from 'places-shared/overlay';
import { getPlaceId } from 'places-shared/track';
import type { PlaceLabelCaches } from './LabelResultCache';
import type { ResolvedMapSettings } from './MapSettingsResolver';
import { MERCATOR_LIMIT, QueryVectorTiles } from './QueryVectorTiles';

export function tilePreparedMarkers(rows: MapPlace[], config: ResolvedMapSettings['config'], caches: PlaceLabelCaches,
  prepare?: (place: MapPlace) => void) {
  const places: MapPlace[] = [];
  const prepared: MapPlace[] = [];
  const tiles = new QueryVectorTiles();

  for (const place of rows) {
    if (!hasPlaceMarker(place)) {
      places.push(place);
      continue;
    }
    if (!(Math.abs(place.latitude) <= MERCATOR_LIMIT && Math.abs(place.longitude) <= 180)) {
      throw new Error(`Tiled marker rendering requires coordinates within Web Mercator bounds. Check "${place.filePath || place.name}".`);
    }
    prepared.push(place);
    tiles.addPrepared(place);
    if (place.overlay) places.push({ ...place, markerEnabled: false });
  }
  const overlays = tiles.overlays(config, { prepared, key: '', caches, rules: {} }, prepare);

  return { places, overlays };
}

export function combineMapPlaces(places: MapPlace[], markers: MapPlace[]): MapPlace[] {
  if (!places.length) return markers;
  const tracks = new Set(markers.filter(place => place.overlay).map(getPlaceId));

  return [...places.filter(place => place.markerEnabled !== false || !place.overlay || !tracks.has(getPlaceId(place))), ...markers];
}

export function searchWaypoints(places: readonly MapPlace[], overlays: MapRenderPlan['overlays']): MapPlace[] {
  const results: MapPlace[] = [];
  const add = (features: readonly GeoJSON.Feature[], parent: string, filePath?: string, owner?: string) => {
    features.forEach(({ geometry, properties }, index) => {
      if (geometry?.type !== 'Point' || !properties || properties.route_label_point || properties._placesTrackEndpoint) return;
      if (!owner && !properties._placesGpxWaypoint) return;
      const text = (key: string): string => typeof properties[key] === 'string' ? properties[key].trim() : '';
      const originalName = text('name');
      const name = text('_placesLabel') || originalName;
      const [longitude, latitude] = geometry.coordinates;

      if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      results.push({
        id: `track-waypoint:${owner ?? filePath}:${index}`,
        name, originalName, subtitle: parent, latitude, longitude, filePath,
        icon: text(WAYPOINT_ICON_PROPERTY),
        metadata: {
          isWaypoint: true, waypointOwner: owner, waypointDescription: text('description'),
          waypointComment: text('comment'), waypointElevation: properties.elevation ?? geometry.coordinates[2],
          waypointLink: text('link'),
        },
      });
    });
  };

  for (const place of places) {
    if (place.overlay) add(place.overlay.geojson.features, place.name, place.filePath, getPlaceId(place));
  }
  for (const overlay of overlays) {
    if (overlay.type !== 'geojson') continue;
    const { geojson, source } = overlay;

    add(geojson.type === 'FeatureCollection' ? geojson.features : getGeoJsonFeatures(geojson),
      getFileNameWithoutExtension(source, source, /\.(gpx|fit|geojson|json)$/i), source);
  }
  return results;
}
