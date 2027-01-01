import type { UnitsSystem } from 'places-shared/units';
import type { DirectionsOverlayRequest, IsochroneOverlayRequest, RouteLabels, RouteWaypoint } from 'places-shared/services';
import type { DirectionsDefinition, IsochroneDefinition } from 'places-shared/settings';
import { normalizeZoomRange } from 'places-shared/map';

export interface RouteRequestDefaults {
  readonly units: UnitsSystem;
  readonly routeLabels: RouteLabels;
  readonly legLabelTemplate?: string;
  readonly defaultLabelTemplate: string;
  readonly waypointLabelTemplate: string;
}

export function routeWaypointCountError(definition: DirectionsDefinition, count: number): string | undefined {
  if (definition.roundTrip) return count === 1 ? undefined : 'A round trip must resolve to exactly one waypoint, its start.';

  return count >= 2 ? undefined : 'Each route must resolve to at least two waypoints.';
}

export function buildDirectionsRequest(definition: DirectionsDefinition, routes: RouteWaypoint[][], defaults: RouteRequestDefaults): DirectionsOverlayRequest {
  const style = {
    ...(definition.style?.color ? { color: definition.style.color } : {}),
    ...(definition.style?.strokeWidth !== undefined ? { strokeWidth: definition.style.strokeWidth } : {}),
    ...(definition.style?.strokeOpacity !== undefined ? { strokeOpacity: definition.style.strokeOpacity } : {}),
  };

  return {
    mode: definition.mode,
    units: defaults.units,
    name: definition.name,
    provider: definition.provider,
    cache: definition.cache,
    routes,
    optimize: definition.optimize,
    ...(definition.matrix ? { matrix: true } : {}),
    ...(definition.roundTrip ? { roundTrip: { ...definition.roundTrip } } : {}),
    ...(definition.colorBy ? { colorBy: definition.colorBy, gradeWindow: definition.gradeWindow } : {}),
    traffic: definition.traffic || undefined,
    routeLabels: definition.routeLabels ?? defaults.routeLabels,
    labelTemplate: definition.labelTemplate ?? defaults.defaultLabelTemplate,
    legLabelTemplate: definition.legLabelTemplate ?? defaults.legLabelTemplate,
    waypointLabelTemplate: definition.waypointLabelTemplate ?? defaults.waypointLabelTemplate,
    style: Object.keys(style).length ? style : undefined,
  };
}

export function buildIsochroneRequests(definition: IsochroneDefinition, centers: RouteWaypoint[], units: UnitsSystem): IsochroneOverlayRequest[] {
  const colors = definition.style?.colors ?? [];
  const style = {
    ...(colors.length ? { colors: [...colors] } : {}),
    ...(definition.style?.strokeWidth !== undefined ? { strokeWidth: definition.style.strokeWidth } : {}),
    ...(definition.style?.strokeOpacity !== undefined ? { strokeOpacity: definition.style.strokeOpacity } : {}),
    ...(definition.style?.fillOpacity !== undefined ? { fillOpacity: definition.style.fillOpacity } : {}),
  };
  const zoom = normalizeZoomRange({ minZoom: definition.minZoom, maxZoom: definition.maxZoom });
  const requests: IsochroneOverlayRequest[] = [];

  for (const rangeType of ['time', 'distance'] as const) {
    const selected = definition.ranges
      .map((range, index) => ({ range, index }))
      .filter(({ range }) => range.type === rangeType);

    if (selected.length === 0) continue;
    const selectedStyle = { ...style, ...(colors.length ? { colors: selected.map(({ index }) => colors[index % colors.length]) } : {}) };

    requests.push({
      mode: definition.mode,
      units,
      name: definition.name,
      provider: definition.provider,
      cache: definition.cache,
      rangeType,
      ranges: selected.map(({ range }) => range.value),
      centers,
      polygons: definition.polygons,
      ...(definition.tolerance !== undefined ? { tolerance: definition.tolerance } : {}),
      traffic: definition.traffic || undefined,
      zoom,
      style: Object.keys(selectedStyle).length ? selectedStyle : undefined,
    });
  }

  return requests;
}
