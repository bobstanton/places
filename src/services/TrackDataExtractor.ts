import { overlayRevision } from './OverlayRevision';
import { scanMarkdownFences, fenceBody } from 'places/core';
import { readOverlayFields } from 'places-shared/services';
import { logger } from "places-shared/utils";
import { App, TFile } from "obsidian";
import { Coordinate, parseCoordinate } from "places-shared/geo";
import { TrackDataService } from "./TrackDataService";
import { speedWindowCacheToken } from 'places/core';
import { BlockSyntaxError, parseCodeBlock } from 'places/core';
import { parsePlaceSources } from "places-shared/settings";
import { readNormalizedProperty } from "places-shared/utils";

import type { MatchingTrack } from 'places/core/strategies';

interface CachedTrack extends MatchingTrack {
  path: string;
  mtime: number;
  size: number;
  revision: number;
}

export class TrackDataExtractor {
  // Shared across instances (similar-tracks and heatmap each create one).
  // Empty results are cached too.
  private static trackCache = new Map<string, CachedTrack>();

  constructor(private app: App, private trackDataService: TrackDataService) {}

  async extractTrackFromFile(file: TFile): Promise<Coordinate[]> {
    return (await this.loadTrack(file)).coordinates;
  }

  async extractTrackSegmentsFromFile(file: TFile): Promise<Coordinate[][]> {
    const { coordinates, segments } = await this.loadTrack(file);

    return segments?.length ? segments : [coordinates];
  }

  async loadTrack(file: TFile): Promise<CachedTrack> {
    const cacheKey = `${file.path}|${speedWindowCacheToken()}`;
    const cached = TrackDataExtractor.trackCache.get(cacheKey);
    const revision = overlayRevision(file);

    if (cached && cached.revision === revision && cached.mtime === file.stat.mtime && cached.size === file.stat.size) {
      return cached;
    }

    const data = await this.extractTrackFromFileUncached(file);
    const track = { revision, path: file.path, mtime: file.stat.mtime, size: file.stat.size, ...data };

    TrackDataExtractor.trackCache.set(cacheKey, track);

    return track;
  }

  private async extractTrackFromFileUncached(file: TFile): Promise<MatchingTrack> {
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;

    const { cache, source, location } = readOverlayFields(frontmatter);

    if (cache.value || source.value || location.value) {
      const trackData = this.trackDataService.extractTrackFromNote(file);

      if (trackData.points.length > 0) return { coordinates: trackData.points, segments: trackData.segments, distance: trackData.metrics?.distance };
    }

    return { coordinates: extractManualCoordinatesFromPlacesBlocks(await this.app.vault.cachedRead(file)) };
  }

  async getAllTracksFromVault(excludePath: string): Promise<Map<string, Coordinate[]>> {
    const tracks = await this.getMatchingTracks(excludePath);

    return new Map(Array.from(tracks, ([path, track]) => [path, track.coordinates]));
  }

  async getMatchingTracks(excludePath: string): Promise<Map<string, MatchingTrack>> {
    const tracks = new Map<string, MatchingTrack>();

    const allFiles = this.app.vault.getMarkdownFiles().filter(file =>
      file.path !== excludePath
    );

    const currentPaths = new Set(allFiles.map(file => file.path));

    currentPaths.add(excludePath);

    for (const [key, cached] of TrackDataExtractor.trackCache) {
      if (!currentPaths.has(cached.path)) {
        TrackDataExtractor.trackCache.delete(key);
      }
    }

    const batchSize = 10;

    for (let i = 0; i < allFiles.length; i += batchSize) {
      const batch = allFiles.slice(i, i + batchSize);
      const batchResults = await Promise.allSettled(
        batch.map(async file => {
          const trackData = await this.loadTrack(file);

          return { path: file.path, data: trackData };
        })
      );

      batchResults.forEach((result, index) => {
        if (result.status === 'fulfilled' && result.value.data.coordinates.length > 0) {
          tracks.set(result.value.path, result.value.data);
        } else if (result.status === 'rejected') {
          logger.error(`Error extracting track data from ${batch[index].path}:`, result.reason);
        }
      });
    }

    return tracks;
  }
}

export function extractManualCoordinatesFromPlacesBlocks(content: string): Coordinate[] {
  const points: Coordinate[] = [];
  const lines = content.split(/\r?\n/);

  for (const fence of scanMarkdownFences(lines)) {
    if (fence.language !== 'places') continue;
    let settings: Record<string, unknown>;

    try {
      settings = parseCodeBlock(fenceBody(lines, fence)).settings;
    } catch (error) {
      if (error instanceof BlockSyntaxError) continue;

      throw error;
    }

    for (const entry of parsePlaceSources(settings.places) ?? []) {
      if (typeof entry === 'string') continue;
      const location = readNormalizedProperty(entry, 'location');

      if (!location) continue;
      const coordinate = parseCoordinate(location);

      if (coordinate) points.push(coordinate);
    }
  }

  return points;
}
