import { viewportBounds, wrapLongitude } from 'places-shared/geo';
import type { MapControlHandle, MapViewState } from "places-shared/services";

const VIEWPORT_PLACEHOLDER = /\{map\.((?:buffer\.)?(?:south|west|north|east)|ready|zoom|center\.latitude|center\.longitude|bearing|pitch|width|height)\}/g;

type Area = ReturnType<typeof viewportBounds>;
export type MapViewportQueryContext = Pick<MapViewState, 'bounds'> & Partial<Omit<MapViewState, 'bounds'>> & { buffer?: Area };

function longitudeSpan(area: Area): number {
  return area.east - area.west + (area.east < area.west ? 360 : 0);
}

function containsView(buffer: Area, view: Area): boolean {
  if (view.south < buffer.south || view.north > buffer.north) return false;
  const span = longitudeSpan(buffer);
  const offset = view.west - buffer.west;

  return span === 360 || (offset < 0 ? offset + 360 : offset) + longitudeSpan(view) <= span;
}

export class MapViewportBuffer {
  private previous?: { area: Area; width: number; height: number };

  read(handle: MapControlHandle | null | undefined): MapViewportQueryContext | undefined {
    const view = readMapViewport(handle);
    const area = validArea(view);

    if (!view || !area) return view;
    const width = longitudeSpan(area);
    const height = area.north - area.south;
    const previous = this.previous;

    if (previous && width * 2 > previous.width && height * 2 > previous.height && containsView(previous.area, area)) {
      return { ...view, buffer: previous.area };
    }
    const buffer = viewportBounds(area.west - width / 4, area.south - height / 4,
      area.west + width * 1.25, area.north + height / 4);

    this.previous = { area: buffer, width, height };

    return { ...view, buffer };
  }
}

export function readMapViewport(handle: MapControlHandle | null | undefined): MapViewportQueryContext | undefined {
  if (handle?.getViewState) return handle.getViewState();
  if (handle?.getBounds) return { bounds: handle.getBounds() };

  return undefined;
}

export function queryUsesMapViewport(sql: string | undefined): boolean {
  return (sql ?? '').match(VIEWPORT_PLACEHOLDER) !== null;
}

function validArea(view?: MapViewportQueryContext): Area | undefined {
  const bounds = view?.bounds;
  const valid = bounds && [bounds.minLat, bounds.minLng, bounds.maxLat, bounds.maxLng].every(Number.isFinite);
  return valid ? viewportBounds(bounds.minLng, bounds.minLat, bounds.maxLng, bounds.maxLat) : undefined;
}

function mapViewportValues(view?: MapViewportQueryContext) {
  const area = validArea(view);
  const numeric = (value: number | undefined, normalize?: (value: number) => number): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? (normalize ? normalize(value) : value) : null;
  return {
    ...(area ?? { west: -180, south: -90, east: 180, north: 90 }),
    ready: area ? 1 : 0,
    'buffer.south': view?.buffer?.south ?? null,
    'buffer.west': view?.buffer?.west ?? null,
    'buffer.north': view?.buffer?.north ?? null,
    'buffer.east': view?.buffer?.east ?? null,
    zoom: numeric(view?.zoom),
    'center.latitude': numeric(view?.center?.latitude),
    'center.longitude': numeric(view?.center?.longitude, wrapLongitude),
    bearing: numeric(view?.bearing, degrees => degrees >= 0 && degrees < 360 ? degrees : ((degrees % 360) + 360) % 360),
    pitch: numeric(view?.pitch),
    width: numeric(view?.width),
    height: numeric(view?.height),
  };
}

export function resolveMapViewportQuery(sql: string, view?: MapViewportQueryContext): string {
  const values: Record<string, number | null> = mapViewportValues(view);

  return sql.replace(VIEWPORT_PLACEHOLDER, (_, key: string) => String(values[key] ?? 'NULL'));
}

export function mapViewportBindings(view?: MapViewportQueryContext): Record<string, unknown> {
  const { 'center.latitude': latitude, 'center.longitude': longitude,
    'buffer.south': south, 'buffer.west': west, 'buffer.north': north, 'buffer.east': east, ...values } = mapViewportValues(view);

  return { ...values, center: { latitude, longitude }, buffer: { south, west, north, east } };
}

export function subscribeMapViewportQuery(source: string, handle: MapControlHandle, listener: (view: MapViewportQueryContext | undefined) => void, buffer = new MapViewportBuffer()): () => void {
  const tokens = [...new Set(source.match(VIEWPORT_PLACEHOLDER) ?? [])].join(',');
  let previous = resolveMapViewportQuery(tokens, buffer.read(handle));

  return handle.onBoundsChanged?.(() => {
    const view = buffer.read(handle);
    const next = resolveMapViewportQuery(tokens, view);

    if (previous === next) return;
    previous = next;
    listener(view);
  }) ?? (() => {});
}

export interface ViewportParameterNames {
  north: string;
  south: string;
  east: string;
  west: string;
  zoom: string;
}

export function viewportParameterNames(baseName: string): ViewportParameterNames {
  const suffixed = (suffix: string): string => `${baseName}${suffix}`;

  return { north: suffixed('North'), south: suffixed('South'), east: suffixed('East'), west: suffixed('West'), zoom: suffixed('Zoom') };
}

export function viewportParameterValues(names: ViewportParameterNames, view: MapViewportQueryContext | undefined): Record<string, number> | undefined {
  const values = mapViewportValues(view);

  if (!values.ready) return undefined;

  return {
    [names.north]: values.north,
    [names.south]: values.south,
    [names.east]: values.east,
    [names.west]: values.west,
    [names.zoom]: values.zoom ?? 0,
  };
}
