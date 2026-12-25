import type { Coordinate, TrackData, TrackPoint } from 'places-shared/geo';
import type { TrackInspection, IPlacesPluginSettings } from 'places-shared/settings';
import { formatKmInSystem, formatKphInSystem, formatMetersInSystem, formatMinPerKmInSystem, km, kph, meters, minPerKm } from 'places-shared/units';
import { formatDisplayCoordinate } from 'places-shared/utils';
import { nearestTrackProjection, type TrackProjection } from './TrackProjection';

export function inspectTrackData(data: TrackData, coordinate: Coordinate, settings: IPlacesPluginSettings): TrackInspection | null {
  const projection = nearestTrackProjection(data.segments?.length ? data.segments : [data.points], coordinate);

  return projection ? { fields: formatFields(data, projection, settings) } : null;
}

function interpolate(a: number | undefined, b: number | undefined, t: number): number | undefined {
  if (a === undefined || b === undefined) return t === 0 ? a : t === 1 ? b : undefined;

  return a + (b - a) * t;
}

function formatFields(data: TrackData, hit: TrackProjection<TrackPoint>, settings: IPlacesPluginSettings): TrackInspection['fields'] {
  const next = hit.next;
  const distance = interpolate(hit.point.distanceKm, next?.distanceKm, hit.t);
  const elevation = interpolate(hit.point.elevationMeters, next?.elevationMeters, hit.t);
  const timeMs = interpolate(hit.point.time?.getTime(), next?.time?.getTime(), hit.t);
  const speed = interpolate(hit.point.speedKph, next?.speedKph, hit.t);
  const fields: Array<{ label: string; value: string }> = [];

  if (timeMs !== undefined) {
    const time = new Date(timeMs);

    fields.push({ label: "Time", value: time.toLocaleString() });
    const start = data.points.find(point => point.time)?.time;

    if (start) fields.push({ label: "Elapsed", value: formatDuration(Math.max(0, timeMs - start.getTime())) });
    const timedWaypoints = data.waypoints.filter(waypoint => waypoint.time).sort((a, b) => a.time!.getTime() - b.time!.getTime());
    const previous = [...timedWaypoints].reverse().find(waypoint => waypoint.time!.getTime() <= timeMs);
    const nextWaypoint = timedWaypoints.find(waypoint => waypoint.time!.getTime() > timeMs);

    if (previous) fields.push({ label: "Previous stop", value: previous.name });
    if (nextWaypoint) fields.push({ label: "Next stop", value: nextWaypoint.name });
  }

  if (distance !== undefined) fields.push({ label: "Distance from start", value: formatKmInSystem(km(distance), settings.units) });

  if (speed !== undefined && speed >= 0) {
    fields.push({ label: "Speed", value: formatKphInSystem(kph(speed), settings.units) });
    if (speed > 0) fields.push({ label: "Pace", value: formatMinPerKmInSystem(minPerKm(60 / speed), settings.units) });
  }

  if (elevation !== undefined) fields.push({ label: "Elevation", value: formatMetersInSystem(meters(elevation), settings.units) });
  fields.push({ label: "Coordinates", value: formatDisplayCoordinate(hit.coordinate) });

  return fields;
}

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.round(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return hours > 0 ? `${hours}h ${minutes}m` : minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}
