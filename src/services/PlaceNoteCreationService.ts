import { getErrorMessage } from 'places-shared/utils';
import { App, Notice, TFile, normalizePath } from 'obsidian';
import { resolveMarkerIcon, type GeocodedPlaceNoteRequest, type LocationPlaceNoteRequest, type PlaceNoteHost, type PlaceNoteRequest, type PoiPlaceNoteRequest, type RouteOverlayPlaceNoteRequest, type TrackPlaceNoteRequest } from "places-shared/map";
import { trackNoteFields, parseTrackContent, OverlayImportService, buildPlaceNoteContent, formatPlaceNoteRequestName, preparePlaceTags, resolvePlaceNoteIcon } from "places/core";
import { coordinateFromPosition } from "places-shared/geo";
import { IPlacesPluginSettings } from "places-shared/settings";
import { buildTrackNoteFrontmatter } from "places-shared/services";
import { applyNoteProperties, renderNoteTemplate, renderPlaceNoteTemplate, trackTemplateData } from './PlaceNoteTemplate';
import { StringCompressor, Utilities, formatDisplayCoordinate, logger as rootLogger } from "places-shared/utils";
import { ensureVaultFolder, getAvailableVaultPath, resolveNewNoteFolder } from "places-shared/obsidian/utils";

const logger = rootLogger.scope('PlaceNote');

interface NoteDestination {
  name: string;
  path: string;
}

export class PlaceNoteCreationService implements PlaceNoteHost {
  private readonly overlays: OverlayImportService;

  constructor(private readonly app: App, private readonly getSettings: () => IPlacesPluginSettings) {
    this.overlays = new OverlayImportService(getSettings);
  }

  async createNote(request: PlaceNoteRequest): Promise<void> {
    try {
      const note = this.resolveDestination(request);
      const file = request.kind === 'route-overlay'
        ? await this.writeRouteOverlayNote(request, note)
        : request.kind === 'track' ? await this.writeTrackNote(request, note)
        : await this.writePlaceNote(request, note);

      await this.app.workspace.getLeaf('tab').openFile(file);
      new Notice(`Created note: ${file.basename}`);
    } catch (error) {
      logger.error('Failed to create place note', { request, error });
      new Notice(`Failed to create note: ${getErrorMessage(error)}`);
    }
  }

  resolveIcon(request: PlaceNoteRequest): string {
    const tags = request.kind === 'place' ? preparePlaceTags([...(request.tags ?? [])], this.getSettings().newPlaceTagFilterPatterns) : [];

    return resolvePlaceNoteIcon(request, tags, this.resolveDestination(request)) ?? resolveMarkerIcon();
  }

  // A rendered route or isochrone stored as its own note: the overlay payload
  private async writeRouteOverlayNote(request: RouteOverlayPlaceNoteRequest, note: NoteDestination): Promise<TFile> {
    const location = request.location ? coordinateFromPosition(request.location) : undefined;
    const frontmatter: Record<string, unknown> = {
      ...(location ? { Location: formatDisplayCoordinate(location) } : {}),
      'Overlay Source': StringCompressor.compressAndEncode(JSON.stringify(request.geojson)),
    };

    return this.writeOverlayNote(request, note, frontmatter, { overlayKind: request.overlayKind, ...location });
  }

  private async writeTrackNote(request: TrackPlaceNoteRequest, note: NoteDestination): Promise<TFile> {
    const settings = this.getSettings();
    const metrics = request.metrics ?? trackNoteFields(parseTrackContent(request.source));
    const frontmatter: Record<string, unknown> = {
      ...buildTrackNoteFrontmatter(metrics, settings.units),
      ...OverlayImportService.buildOverlayFields(request.source.content, request.source.format, settings.precomputeOverlayCache),
    };
    const start = metrics.startCoordinate;

    return this.writeOverlayNote(request, note, frontmatter, { latitude: start?.latitude, longitude: start?.longitude, ...trackTemplateData(metrics, request.waypointCount) });
  }

  private async writeOverlayNote(request: RouteOverlayPlaceNoteRequest | TrackPlaceNoteRequest, note: NoteDestination, frontmatter: Record<string, unknown>, variables: Record<string, unknown>): Promise<TFile> {
    const icon = resolvePlaceNoteIcon(request, [], note);

    if (icon) frontmatter.icon = icon;
    const template = await renderNoteTemplate(this.app, this.getSettings().newPlaceTemplate, request.sourcePath, {
      name: request.name,
      title: note.name,
      path: note.path,
      date: new Date().toISOString(),
      tags: [],
      properties: frontmatter,
      sourcePath: request.sourcePath,
      kind: request.kind,
      ...variables,
    });

    return this.writeNote(note, template, frontmatter);
  }

  private async writePlaceNote(request: PoiPlaceNoteRequest | LocationPlaceNoteRequest | GeocodedPlaceNoteRequest, note: NoteDestination): Promise<TFile> {
    const settings = this.getSettings();
    const content = buildPlaceNoteContent(request, {
      units: settings.units,
      newPlaceTagFilterPatterns: settings.newPlaceTagFilterPatterns,
    }, note);
    const template = await renderPlaceNoteTemplate(this.app, settings.newPlaceTemplate, request, note, content.frontmatter);

    return this.writeNote(note, template, content.frontmatter);
  }

  private async writeNote(note: NoteDestination, template: { body: string; properties: Record<string, unknown> }, frontmatter: Record<string, unknown>): Promise<TFile> {
    await ensureVaultFolder(this.app, note.path);

    const file = await this.app.vault.create(note.path, template.body);

    await this.app.fileManager.processFrontMatter(file, (matter: Record<string, unknown>) => {
      applyNoteProperties(matter, template.properties, frontmatter);
    });

    return file;
  }

  private resolveDestination(request: PlaceNoteRequest): NoteDestination {
    const name = this.noteName(request);
    const folder = resolveNewNoteFolder(this.app, request.sourcePath);
    const path = getAvailableVaultPath(this.app, normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`));

    return { name: path.slice(path.lastIndexOf('/') + 1, -3), path };
  }

  private noteName(request: PlaceNoteRequest): string {
    switch (request.kind) {
      case 'track':
        return this.overlays.formatOverlayNoteName({ name: request.name, startTime: request.metrics?.startTime, sourceFormat: request.source.format }, request.name) || 'Track';
      case 'route-overlay':
        return Utilities.sanitizeFilename(request.name) || 'Overlay';
      case 'location':
      case 'poi':
      case 'place':
        return formatPlaceNoteRequestName(request, this.getSettings().noteNameFormat);
    }
  }
}
