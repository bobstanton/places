import { markOverlayChanged } from '../services/OverlayRevision';
import { App, Notice, TFile, normalizePath, type Menu, type TAbstractFile } from "obsidian";
import { collectGeoJsonGeometryParts, isGeoJsonFeature, isGeoJsonFeatureCollection } from "places-shared/geo";
import { PolylineCodec } from "places-shared/track";
import { StringCompressor, getErrorMessage, logger as rootLogger, scalarToString } from "places-shared/utils";
import { downloadOrCopy, ensureVaultFolder, getAvailableVaultPath, resolveNewNoteFolder } from "places-shared/obsidian/utils";
import { parseCsvCoordinates } from 'places/core';
import { GpxParser, FitParser, serializeTrackDocumentToGpx, trackDocumentPrimaryPoints, type TrackDocumentModel } from 'places/core';
import { OverlayImportResult } from 'places/core';
import { OverlayImportService } from 'places/core';
import { convertOverlaySourceToGeoJson, convertOverlaySourceToGpx, detectOverlayFormat } from 'places/core';
import { TrackDataService } from "../services/TrackDataService";
import { createImportNote } from "../services/PlaceNoteTemplate";
import type { IPlacesPluginSettings } from "places-shared/settings";
import { readOverlayFields, replaceOverlayFields, updateTrackStatistics } from "places-shared/services";
import { TRACK_FILE_EXTENSION_PATTERN } from 'places/core';

export interface TrackImportOptions {
  filename: string;
  target?: TFile;
  folder?: string;
  subfolder?: string;
  waypointsNote?: boolean;
  existing?: "number" | "skip";
  properties?: Record<string, unknown>;
}

export interface TrackImportOutcome {
  created: TFile[];
  updated: TFile[];
  skipped: string[];
}

const logger = {
  tracks: rootLogger.scope("Tracks"),
  export: rootLogger.scope("Export"),
  import: rootLogger.scope("Import"),
};

export class TrackImportController {
  constructor(private readonly app: App, private readonly trackDataService: TrackDataService, private readonly overlayImportService: OverlayImportService, private readonly getSettings: () => IPlacesPluginSettings) {}

  async recalculateStats(file: TFile): Promise<void> {
    try {
      const originalSource = scalarToString(readOverlayFields(this.app.metadataCache.getFileCache(file)?.frontmatter).source.value);

      if (!originalSource) {
        new Notice("This note doesn't have overlay data. Only notes with overlay source can be recalculated.");

        return;
      }

      const trackData = this.trackDataService.extractTrackFromNote(file, { skipCache: true });

      new Notice("Recalculating track statistics...");
      await this.updateFrontmatter(file, this.trackDataService.buildTrackStatistics(trackData));
      new Notice("Track statistics recalculated.");
    } catch (error) {
      logger.tracks.error("Error recalculating track stats", error);
      new Notice(`Error recalculating track stats: ${getErrorMessage(error)}`);
    }
  }

  addExportItems(menu: Menu, file: TAbstractFile): void {
    if (!(file instanceof TFile) || file.extension !== 'md') return;
    if (!readOverlayFields(this.app.metadataCache.getFileCache(file)?.frontmatter).source.value) return;
    menu.addItem(item => item.setSection('places').setTitle('Save track as GPX').setIcon('download').onClick(() => this.exportGpx(file)));
    menu.addItem(item => item.setSection('places').setTitle('Save track as GeoJSON').setIcon('download').onClick(() => this.exportGeoJson(file)));
  }

  private async exportGpx(file: TFile): Promise<void> {
    try {
      const source = scalarToString(readOverlayFields(this.app.metadataCache.getFileCache(file)?.frontmatter).source.value);

      if (!source) {
        new Notice("This note doesn't have GPX data to export.");

        return;
      }

      const decoded = StringCompressor.decodeAndDecompress(source);
      const format = detectOverlayFormat(decoded);
      const content = format === "gpx" ? decoded : convertOverlaySourceToGpx(decoded, format, file.basename);

      if (!content) {
        new Notice("This note doesn't have GPX data to export.");

        return;
      }

      await downloadOrCopy({
        app: this.app,
        content,
        filename: `${file.basename}.gpx`,
        mimeType: "application/gpx+xml",
      });
    } catch (error) {
      logger.export.error("Error exporting GPX file", error);
      new Notice(`Error exporting GPX file: ${getErrorMessage(error)}`);
    }
  }

  private async exportGeoJson(file: TFile): Promise<void> {
    try {
      const source = scalarToString(readOverlayFields(this.app.metadataCache.getFileCache(file)?.frontmatter).source.value);

      if (!source) {
        new Notice("This note doesn't have overlay source data to export as GeoJSON.");

        return;
      }

      const decoded = StringCompressor.decodeAndDecompress(source);
      const format = detectOverlayFormat(decoded);
      const content = format === "geojson"
        ? decoded
        : JSON.stringify(convertOverlaySourceToGeoJson(decoded, format).geojson, null, 2);

      await downloadOrCopy({
        app: this.app,
        content,
        filename: `${file.basename}.geojson`,
        mimeType: "application/geo+json",
      });
    } catch (error) {
      logger.export.error("Error exporting GeoJSON file", error);
      new Notice(`Error exporting GeoJSON file: ${getErrorMessage(error)}`);
    }
  }

  async stripOverlayData(file: TFile, keepElevation: boolean): Promise<void> {
    try {
      const source = scalarToString(readOverlayFields(this.app.metadataCache.getFileCache(file)?.frontmatter).source.value);

      if (!source) {
        new Notice("This note doesn't have overlay data.");

        return;
      }

      const decoded = StringCompressor.decodeAndDecompress(source);
      const format = detectOverlayFormat(decoded);

      if (format === "polyline") {
        new Notice("Overlay data is already stripped.");

        return;
      }

      const coordinates: Array<{ lat: number; lon: number; ele?: number }> = [];

      if (format === "gpx" || format === "fit") {
        const model = format === "fit" ? FitParser.parseModel(decoded) : GpxParser.parseModel(decoded);

        for (const point of trackDocumentPrimaryPoints(model)) {
          coordinates.push({ lat: point.latitude, lon: point.longitude, ele: keepElevation ? point.elevationMeters : undefined });
        }
      } else if (format === "geojson") {
        const geojson: unknown = JSON.parse(decoded);
        const features = isGeoJsonFeatureCollection(geojson) ? geojson.features : isGeoJsonFeature(geojson) ? [geojson] : [];

        if (features.length === 0) throw new Error("Overlay source does not contain GeoJSON features.");

        for (const feature of features) {
          for (const coordinate of collectGeoJsonGeometryParts(feature.geometry).lines.flat()) {
            coordinates.push({ lat: coordinate[1], lon: coordinate[0], ele: keepElevation ? coordinate[2] : undefined });
          }
        }
      } else if (format === "csv") {
        for (const point of parseCsvCoordinates(decoded).rawPoints) {
          coordinates.push({ lat: point.latitude, lon: point.longitude, ele: keepElevation ? point.elevationMeters : undefined });
        }
      }

      if (coordinates.length === 0) {
        new Notice("No coordinates found in overlay data.");

        return;
      }

      let replacement: string;

      if (keepElevation) {
        if (!coordinates.some((point) => point.ele !== undefined)) {
          new Notice("No elevation data found in overlay. Use 'strip overlay to polyline' instead.");

          return;
        }

        const geometryCoordinates = coordinates.map((point) => point.ele === undefined
          ? [point.lon, point.lat]
          : [point.lon, point.lat, point.ele]);

        replacement = StringCompressor.compressAndEncode(JSON.stringify({
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: geometryCoordinates },
        }));
      } else {
        replacement = StringCompressor.compressAndEncode(PolylineCodec.encode(
          coordinates.map((point) => ({ latitude: point.lat, longitude: point.lon })),
        ));
      }

      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        replaceOverlayFields(frontmatter, { "Overlay Source": replacement });
      });
      markOverlayChanged(file);
      const reduction = ((source.length - replacement.length) / source.length * 100).toFixed(1);
      const action = keepElevation ? "timestamps stripped (elevation preserved)" : "stripped to polyline";

      new Notice(`Overlay data ${action}.\nSize reduced by ${reduction}% (${source.length} -> ${replacement.length} chars)`);
    } catch (error) {
      logger.export.error("Error stripping overlay data", error);
      new Notice(`Failed to strip overlay data: ${getErrorMessage(error)}`);
    }
  }

  async importTracks(results: readonly OverlayImportResult[], options: TrackImportOptions): Promise<TrackImportOutcome> {
    const outcome: TrackImportOutcome = { created: [], updated: [], skipped: [] };
    const folder = () => [options.folder ?? options.target?.parent?.path ?? resolveNewNoteFolder(this.app), options.subfolder].filter(Boolean).join("/");
    const document = results[0]?.parsedDocument;

    if (options.waypointsNote && document && document.waypoints.length > 0) {
      const waypoints: TrackDocumentModel = { ...document, tracks: [], routes: [] };
      const fields = OverlayImportService.buildOverlayFields(serializeTrackDocumentToGpx(waypoints), "gpx", this.getSettings().precomputeOverlayCache, waypoints);

      await this.createNote(`${options.filename.replace(TRACK_FILE_EXTENSION_PATTERN, "")} - Waypoints`, folder(), options, outcome, () => fields);

      for (const result of results) result.waypoints = [];
    }

    for (const [index, result] of results.entries()) {
      if (index === 0 && options.target) {
        await this.updateTrackNote(options.target, result);
        outcome.updated.push(options.target);
      } else {
        await this.createNote(this.overlayImportService.formatOverlayNoteName(result, options.filename), folder(), options, outcome, note => this.overlayImportService.buildImportFrontmatter(result, note), result);
      }
    }

    return outcome;
  }

  private async createNote(name: string, folder: string, options: TrackImportOptions, outcome: TrackImportOutcome, build: (note: { name: string; path: string }) => Record<string, unknown>, result?: OverlayImportResult): Promise<void> {
    const path = normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`);

    if (options.existing === "skip" && this.app.vault.getFileByPath(path)) {
      outcome.skipped.push(path);

      return;
    }

    await ensureVaultFolder(this.app, path);
    const available = getAvailableVaultPath(this.app, path);
    const note = { name: available.slice(available.lastIndexOf("/") + 1, -3), path: available };

    outcome.created.push(await createImportNote(this.app, this.getSettings().newPlaceTemplate, note, { ...build(note), ...options.properties }, result));
  }

  private async updateTrackNote(file: TFile, result: OverlayImportResult): Promise<void> {
    const values = this.overlayImportService.buildImportFrontmatter(result, { name: file.basename, path: file.path });

    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      const icon = scalarToString(frontmatter.icon).trim() !== "" ? frontmatter.icon : undefined;

      replaceOverlayFields(frontmatter, values);
      updateTrackStatistics(frontmatter, values);
      if (icon !== undefined) frontmatter.icon = icon;
    });
    markOverlayChanged(file);
  }

  private async updateFrontmatter(file: TFile, values: Record<string, unknown>): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      updateTrackStatistics(frontmatter, values);
    });
  }
}
