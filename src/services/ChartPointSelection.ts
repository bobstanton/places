import { TRACK_PLAYBACK_POSITION_EVENT, type TrackPointEventDetail } from 'places-shared/map';
import { getSharedSelection, publishSharedSelection, subscribeSharedSelection } from './SharedSelectionStore';
import { resolveCurrentSourcePath } from './SourcePathRenames';
import { DEG_TO_RAD, longitudeDelta, type Coordinate, type TrackData, type TrackPoint } from 'places-shared/geo';
import type { NormalizedChartBlockSettings } from 'places/core';
import type { UnitsSystem } from 'places-shared/units';
import type { ChartService } from 'places/core/charts';

interface ChartPointOptions {
  sourcePath: string;
  trackPath: string;
  channel?: string;
  initialPosition?: Coordinate;
  restoreParameter?: boolean;
  onSelect?(point: TrackPoint): void;
}

export function createSelectableTrackChart(service: ChartService, host: HTMLElement, trackData: TrackData,
  settings: NormalizedChartBlockSettings, units: UnitsSystem, options: ChartPointOptions) {
  const { sourcePath, trackPath, initialPosition } = options;
  const channel = options.channel?.trim() || 'primary';
  let selectedIndex: number | undefined;
  const { points } = trackData;
  const chart = service.createChart(host, trackData, settings, units, {
    onPoint(index) {
      const point = points[index];

      if (!point) return;
      const path = resolveCurrentSourcePath(trackPath);

      publishSharedSelection(sourcePath, {
        kind: 'track-point', id: path, path,
        coordinate: { latitude: point.latitude, longitude: point.longitude },
        data: { origin: 'chart', index },
      }, channel);
      options.onSelect?.(point);
    },
    onLeave() {
      if (selectedIndex !== undefined) activatePoint(selectedIndex);
    },
  });

  const nearestPointIndex = (latitude: number, longitude: number): number => {
    const longitudeScale = Math.cos(latitude * DEG_TO_RAD);
    let nearestDistance = Number.POSITIVE_INFINITY;
    let index = 0;

    for (let candidate = 0; candidate < points.length; candidate++) {
      const point = points[candidate];
      const wrapped = longitudeDelta(longitude, point.longitude);
      const distance = (point.latitude - latitude) ** 2 + (wrapped * longitudeScale) ** 2;

      if (distance < nearestDistance) {
        nearestDistance = distance;
        index = candidate;
      }
    }

    return index;
  };
  const activatePoint = (trackIndex: number): void => {
    if (!points[trackIndex]) return;
    selectedIndex = trackIndex;
    const meta = chart.getDatasetMeta(0);
    const elementCount = meta.data.length;
    const pointCount = points.length;

    if (elementCount === 0) return;
    const index = pointCount > 1
      ? Math.round((trackIndex / (pointCount - 1)) * (elementCount - 1))
      : 0;
    const element = meta.data[index];

    if (!element) return;

    chart.setActiveElements([{ datasetIndex: 0, index }]);
    const { x, y } = element.getProps(['x', 'y'], true) ?? {};

    if (typeof x === 'number' && typeof y === 'number') chart.tooltip?.setActiveElements([{ datasetIndex: 0, index }], { x, y });
    chart.update('none');
  };

  const apply = (selection: ReturnType<typeof getSharedSelection>) => {
    if (selection?.kind !== 'track-point' || !selection.coordinate || !selection.path
      || resolveCurrentSourcePath(selection.path) !== resolveCurrentSourcePath(trackPath)) {
      if (selectedIndex !== undefined) {
        selectedIndex = undefined;
        chart.setActiveElements([]);
        chart.tooltip?.setActiveElements([], { x: 0, y: 0 });
        chart.update('none');
      }

      return;
    }
    const { latitude, longitude } = selection.coordinate;
    const index = selection.data?.index;

    activatePoint(typeof index === 'number' && points[index]?.latitude === latitude && points[index]?.longitude === longitude
      ? index : nearestPointIndex(latitude, longitude));
  };
  const playback = ({ detail }: CustomEvent<TrackPointEventDetail | null>) => {
    if (!detail || detail.trackPath !== resolveCurrentSourcePath(trackPath)
      || detail.sourcePath !== resolveCurrentSourcePath(sourcePath) || detail.channel !== channel) return;
    if (detail.stopped) {
      apply(getSharedSelection(sourcePath, channel));

      return;
    }
    if (detail.latitude !== undefined && detail.longitude !== undefined) activatePoint(nearestPointIndex(detail.latitude, detail.longitude));
  };
  const current = getSharedSelection(sourcePath, channel);

  if (current) apply(current);
  else if (initialPosition && !options.restoreParameter) activatePoint(nearestPointIndex(initialPosition.latitude, initialPosition.longitude));
  const unsubscribe = subscribeSharedSelection(sourcePath, apply, channel);

  if (!current && initialPosition && options.restoreParameter) {
    publishSharedSelection(sourcePath, {
      kind: 'track-point', id: trackPath, path: trackPath, coordinate: initialPosition, data: { origin: 'restore' },
    }, channel);
  }

  host.ownerDocument.addEventListener(TRACK_PLAYBACK_POSITION_EVENT, playback);

  return {
    chart,
    dispose: () => {
      unsubscribe();
      host.ownerDocument.removeEventListener(TRACK_PLAYBACK_POSITION_EVENT, playback);
    },
  };
}
