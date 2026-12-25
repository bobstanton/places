import { logger as rootLogger } from 'places-shared/utils';
import type * as GeoJSON from 'geojson';
import { parseNormalizedTrack, trackNoteFields } from './TrackContent';
import { compactGeoJson } from "./GeoJsonCompactor";
import * as TrackPointProcessor from './gpx/TrackPointProcessor';
import { type OverlaySourceFormat, convertOverlaySourceToGeoJson, convertTrackDocumentToGeoJson } from './gpx/OverlaySourceConverter';
import type { TrackDocumentModel } from './gpx/TrackDocumentModel';
import { parseCsvCoordinates } from './gpx/CsvCoordinateParser';
import { type IPlacesPluginSettings } from 'places-shared/settings';
import { buildTrackNoteFrontmatter, assignFrontmatter } from 'places-shared/services';
import { matchMarkerIconRule } from 'places-shared/map';
import { StringCompressor } from 'places-shared/utils';
import { OverlayImportResult, ImportableOverlayFormat } from "./OverlayImportResult";

export function encodeOverlayCache(geojson: GeoJSON.FeatureCollection, format: OverlaySourceFormat): string {
  return StringCompressor.compressAndEncode(JSON.stringify(format === 'gpx' ? geojson : compactGeoJson(geojson)));
}

export interface OverlayNoteNameContext {
  state?: string;
  activity?: string;
}

export interface OverlayImportNoteContext {
  name?: string;
  path?: string;
}
import * as GpxParser from './gpx/GpxParser';
import * as FitParser from './gpx/FitParser';
import type { TrackData } from 'places-shared/geo';
import { isTrackFeature, normalizeTrackGeoJson } from './gpx/OverlaySourceConverter';
import { TRACK_FILE_EXTENSION_PATTERN } from './overlay/OverlayFormatDispatcher';
import { dateShorthands } from 'placeholder-resolver/core';
import { resolveNoteName } from './PlaceNoteNaming';

const logger = rootLogger.scope('Places Import');

export const MULTI_TRACK_MODES = ["combined", "separate"] as const;
export type MultiTrackMode = typeof MULTI_TRACK_MODES[number];

function importResult(track: TrackData, originalContent: string, sourceFormat: ImportableOverlayFormat, parsedDocument?: TrackDocumentModel): OverlayImportResult {
  const { startCoordinate, featureCount, ...fields } = trackNoteFields(track);

  return {
    ...fields, originalContent, sourceFormat, parsedDocument,
    startLatitude: startCoordinate.latitude, startLongitude: startCoordinate.longitude,
    sourceTrackCount: featureCount, waypoints: track.waypoints,
  };
}

export class OverlayImportService {
  constructor(private getSettings?: () => IPlacesPluginSettings) {}

  private requireSettings(): IPlacesPluginSettings {
    const settings = this.getSettings?.();

    if (!settings) {
      throw new Error('OverlayImportService settings are required for note frontmatter formatting.');
    }

    return settings;
  }

  parseGpxForImport(gpxContent: string): OverlayImportResult[] {
    try {
      const model = GpxParser.parseModel(gpxContent);
      const track = GpxParser.fromModel(model);

      if (!track.points.length) return [];
      const result = importResult(track, gpxContent, 'gpx', model);

      if ((result.sourceTrackCount ?? 0) > 1) {
        result.name = GpxParser.cleanTrackName(model.metadata.name);
        result.description = model.metadata.description;
      }

      return [result];
    } catch (error) {
      logger.error("Error parsing GPX for import:", error);

      return [];
    }
  }

  parseFitForImport(fitBase64: string): OverlayImportResult[] {
    try {
      const model = FitParser.parseModel(fitBase64);
      const track = FitParser.trackFromModel(model);

      if (track.points.length === 0) {
        return [];
      }

      return [importResult(track, fitBase64, 'fit', model)];
    } catch (error) {
      logger.error("Error parsing FIT for import:", error);

      return [];
    }
  }

  parseGpxTracksAsSeparate(gpxContent: string): OverlayImportResult[] {
    try {
      return GpxParser.splitSources(gpxContent).map(({ content, model }) =>
        importResult(GpxParser.fromModel(model), content, 'gpx', model));
    } catch (error) {
      logger.error("Error parsing GPX tracks as separate imports:", error);

      return [];
    }
  }

  parseGeoJsonForImport(geoJsonContent: string): OverlayImportResult[] {
    return this.importGeoJson(geoJsonContent, 'separate');
  }

  combineGeoJsonFeatures(geoJsonContent: string): OverlayImportResult[] {
    return this.importGeoJson(geoJsonContent, 'combined');
  }

  private importGeoJson(content: string, mode: MultiTrackMode): OverlayImportResult[] {
    try {
      const collection = normalizeTrackGeoJson(JSON.parse(content));

      const trackFeatures = collection.features.filter(isTrackFeature);

      if (!trackFeatures.length) return [];
      const groups: GeoJSON.FeatureCollection[] = mode === 'combined'
        ? [collection]
        : trackFeatures.map(feature => ({ type: 'FeatureCollection', features: [feature] }));

      return groups.flatMap(group => {
        try {
          return [importResult(parseNormalizedTrack(group), mode === 'combined' ? content : JSON.stringify(group), 'geojson')];
        } catch (error) {
          logger.error("Error parsing GeoJSON track:", error);

          return [];
        }
      });
    } catch (error) {
      logger.error("Error parsing GeoJSON for import:", error);

      return [];
    }
  }

  parseCsvForImport(csvContent: string, name?: string): OverlayImportResult[] {
    try {
      const { rawPoints, skippedRows, totalDataRows } = parseCsvCoordinates(csvContent);

      if (skippedRows > 0) {
        logger.warn(`Skipped ${skippedRows} row(s) with invalid coordinates`);
      }

      if (rawPoints.length === 0) {
        throw new Error(`No valid coordinates found in CSV. ${skippedRows} of ${totalDataRows} rows had invalid coordinates.`);
      }

      const track: TrackData = {
        ...TrackPointProcessor.processTrackData(rawPoints), waypoints: [], metadata: { name, source: 'manual' },
      };

      return [importResult(track, csvContent, 'csv')];
    } catch (error) {
      logger.error("Error parsing CSV for import:", error);

      return [];
    }
  }

  buildImportFrontmatter(result: OverlayImportResult, note?: OverlayImportNoteContext): Record<string, unknown> {
    const settings = this.requireSettings();
    const units = settings.units;
    const frontmatter: Record<string, unknown> = buildTrackNoteFrontmatter({
      ...result,
      startCoordinate: { latitude: result.startLatitude, longitude: result.startLongitude },
      featureCount: result.sourceTrackCount,
    }, units);
    const icon = matchMarkerIconRule([], note?.name ?? result.name, note?.path);

    if (icon) frontmatter.icon = icon;

    assignFrontmatter(frontmatter, OverlayImportService.buildOverlayFields(result.originalContent, result.sourceFormat, settings.precomputeOverlayCache, result.parsedDocument));

    return frontmatter;
  }

  static buildOverlayFields(originalContent: string, sourceFormat: ImportableOverlayFormat | 'polyline', precomputeCache: boolean, parsedDocument?: TrackDocumentModel): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    result["Overlay Source"] = StringCompressor.compressAndEncode(originalContent);

    if (precomputeCache && sourceFormat !== 'geojson') {
      try {
        const reusable = parsedDocument && (sourceFormat === 'gpx' || sourceFormat === 'fit') ? parsedDocument : undefined;
        const overlay = reusable ? convertTrackDocumentToGeoJson(reusable, { primaryPathsOnly: true })
          : convertOverlaySourceToGeoJson(originalContent, sourceFormat, { primaryPathsOnly: true });
        result["Overlay Cache"] = encodeOverlayCache(overlay.geojson, sourceFormat);
      } catch (error) {
        logger.error("Error building overlay cache:", error);
      }
    }

    return result;
  }

  formatOverlayNoteName(result: Pick<OverlayImportResult, 'name' | 'startTime'> & { sourceFormat?: string }, filename: string, context?: OverlayNoteNameContext): string {
    const filenameWithoutExtension = filename.replace(TRACK_FILE_EXTENSION_PATTERN, '');

    return resolveNoteName(this.requireSettings().gpxNoteNameFormat, {
      ...dateShorthands(result.startTime),
      name: result.name || filenameWithoutExtension,
      filename: filenameWithoutExtension,
      state: context?.state ?? '',
      activity: context?.activity ?? '',
      startTime: result.startTime,
      format: result.sourceFormat,
    });
  }
}
