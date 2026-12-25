import type { GpxEditData } from 'places-shared/geo';
import { Waypoint } from "places-shared/place";
import type { RawTrackPoint } from "./TrackPointProcessor";

export interface TrackDocumentMetadata {
  name?: string;
  description?: string;
  author?: string;
}

export interface TrackDocumentTrack {
  name?: string;
  description?: string;
  segments: RawTrackPoint[][];
}

export interface TrackDocumentRoute {
  name?: string;
  description?: string;
  points: RawTrackPoint[];
}

export interface TrackDocumentModel {
  gpx?: GpxEditData;
  metadata: TrackDocumentMetadata;
  tracks: TrackDocumentTrack[];
  routes: TrackDocumentRoute[];
  waypoints: Waypoint[];
}

export function selectPrimaryPaths(model: TrackDocumentModel): TrackDocumentTrack[] {
  const tracks = model.tracks.filter(track => track.segments.some(segment => segment.length));

  return tracks.length ? tracks : model.routes.filter(route => route.points.length)
    .map(({ name, description, points }) => ({ name, description, segments: [points] }));
}

export function trackDocumentPrimaryPoints(model: TrackDocumentModel): RawTrackPoint[] {
  return selectPrimaryPaths(model).flatMap(path => path.segments.flat());
}
