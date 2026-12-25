import { snapTrackPoint } from 'places/core';
import type { GeoJSON } from 'geojson';
import { onMapTrackSelection, type TrackPointHost, type TrackPointMarker } from 'places-shared/map';
import type { Coordinate } from 'places-shared/geo';
import type { MapPlace } from 'places-shared/place';
import type { SharedSelection } from 'places-shared/obsidian/services';
import type { MapRenderPlan } from 'places-shared/render';
import { getSharedSelection, publishSharedSelection, subscribeSharedSelection } from './SharedSelectionStore';
import { resolveCurrentSourcePath } from './SourcePathRenames';

export class MapTrackPoints implements TrackPointHost {
  private source?: string;
  private channel?: string;
  private places: readonly MapPlace[] = [];
  private readonly archivePaths = new Set<string>();
  private fileOverlay?: GeoJSON;
  private marker?: TrackPointMarker;
  private playbackPath?: string;
  private seek?: (path: string, point: Coordinate) => void;
  private lastSeek?: SharedSelection;
  private unsubscribe?: () => void;
  private readonly stopInput: () => void;

  constructor(container: HTMLElement, private readonly canReveal: () => boolean) {
    this.stopInput = onMapTrackSelection(container, ({ place, coordinate }) => {
      if (!this.source || !coordinate) return;
      const geometry = place.overlay?.geojson ?? (place.filePath === this.source ? this.fileOverlay : undefined);
      const point = geometry && snapTrackPoint(geometry, coordinate);

      if (!point) return;
      if (place.filePath && !this.places.some(item => item.filePath === place.filePath)) this.archivePaths.add(place.filePath);
      publishSharedSelection(this.source, {
        kind: 'track-point', path: place.filePath, id: place.filePath ?? place.name,
        label: place.name, coordinate: point,
      }, this.channel);
    });
  }

  syncPlan(plan: Pick<MapRenderPlan, 'runtime' | 'config' | 'places'>): void {
    const source = plan.runtime.source.path;
    const channel = plan.config.selectionChannel?.trim() || 'primary';

    this.places = plan.places;
    const file = plan.runtime.overlays.find(overlay => overlay.type === 'geojson' && overlay.source === source);

    this.fileOverlay = file?.type === 'geojson' ? file.geojson : undefined;
    if (source !== this.source || channel !== this.channel) {
      this.archivePaths.clear();
      this.unsubscribe?.();
      this.lastSeek = undefined;
      this.source = source;
      this.channel = channel;
      this.unsubscribe = source ? subscribeSharedSelection(source, selection => this.sync(selection, true), channel) : undefined;
    }
    this.replay();
  }

  bindMarker(marker: TrackPointMarker): () => void {
    this.marker = marker;
    this.replay();

    return () => { if (this.marker === marker) this.marker = undefined; };
  }

  bindPlayback(seek: (path: string, point: Coordinate) => void): () => void {
    this.seek = seek;
    this.lastSeek = undefined;
    this.replay();

    return () => {
      if (this.seek !== seek) return;
      this.seek = undefined;
      this.setPlaybackPath(undefined);
    };
  }

  setPlaybackPath(path: string | undefined): void {
    this.playbackPath = path;
    this.replay();
  }

  dispose(): void {
    this.stopInput();
    this.unsubscribe?.();
    this.marker?.clear();
    this.marker = undefined;
    this.seek = undefined;
  }

  private replay(): void {
    this.sync(this.source ? getSharedSelection(this.source, this.channel) : undefined, false);
  }

  private sync(selection: SharedSelection | undefined, live: boolean): void {
    if (selection?.kind !== 'track-point' || !selection.coordinate) {
      this.marker?.clear();
      this.lastSeek = undefined;

      return;
    }
    const path = selection.path && resolveCurrentSourcePath(selection.path);
    const place = this.places.find(p => path ? p.filePath === path : p.name === selection.id);
    const playback = !!path && path === this.playbackPath;

    if (!place && !(path && this.archivePaths.has(path)) && !(this.fileOverlay && this.source && path === resolveCurrentSourcePath(this.source)) && !playback) {
      this.marker?.clear();

      return;
    }
    if (this.seek && path && this.lastSeek !== selection) {
      this.lastSeek = selection;
      this.seek(path, selection.coordinate);
    }
    if (playback) this.marker?.clear();
    else this.marker?.show(selection.coordinate, place);
    if (live && selection.data?.origin === 'chart' && this.canReveal()) this.marker?.reveal(selection.coordinate);
  }
}
