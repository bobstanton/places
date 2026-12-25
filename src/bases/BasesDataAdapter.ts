import { logger, getErrorMessage, scalarToString, WorkSlice } from "places-shared/utils";
import type { PlacesBoundingBox } from "places-shared/geo";
import { App, BasesEntry, type BasesPropertyId } from "obsidian";
import { MapPlace } from "places-shared/overlay";
import { normalizeFrontmatterTags } from 'places-shared/map';
import { PropertyMappings } from "./PlacesBasesView";
import { createMapPlaceFromProperties } from "../services/MapPlaceFactory";

interface PreparedEntry {
	readonly modified: number;
	readonly frontmatter: unknown;
	readonly location: string;
	readonly title: string;
	readonly icon: string | null;
	readonly place: MapPlace;
}

export class BasesPreparedRows {
	readonly entries = new Map<string, PreparedEntry>();

	constructor(readonly settingsKey: string) {}
}

export async function convertToMapPlaces(entries: BasesEntry[], app: App, propertyMappings: PropertyMappings, options: {
		previewBounds?: PlacesBoundingBox;
		previous?: BasesPreparedRows;
		next?: BasesPreparedRows;
		fresh?: MapPlace[];
		isCanceled: () => boolean;
		onTiming: (timing: { rows: number; places: number; activeMs: number; yieldMs: number; maxRowMs: number; yields: number }) => void;
	}): Promise<MapPlace[]> {
		const places: MapPlace[] = [];
		let activeMs = 0, maxRowMs = 0, rows = 0;
		const slice = new WorkSlice();

		for (const entry of entries) {
			if (options.isCanceled()) break;
			const started = performance.now();

			try {
				const cache = app.metadataCache.getFileCache(entry.file);
				const frontmatter = cache?.frontmatter;

				const locationValue = resolveMappedValue(entry, frontmatter, propertyMappings.locationId, propertyMappings.location);

				if (!locationValue) continue;

				const titleValue = resolveMappedValue(entry, frontmatter, propertyMappings.titleId, propertyMappings.title);
				const name = titleValue || entry.file.basename;

				const path = entry.file.path;
				const iconValue = resolveMappedValue(entry, frontmatter, propertyMappings.iconId, propertyMappings.icon);
				const cached = options.previous?.entries.get(path);

				if (cached && cached.modified === entry.file.stat.mtime && cached.frontmatter === frontmatter
					&& cached.location === locationValue && cached.title === name && cached.icon === iconValue) {
					places.push(cached.place);
					options.next?.entries.set(path, cached);
					options.previewBounds?.update(cached.place.latitude, cached.place.longitude);
					continue;
				}

				const place = createMapPlaceFromProperties({
					properties: { ...frontmatter, Location: locationValue, icon: iconValue },
					name,
					filePath: path,
					tags: normalizeFrontmatterTags(frontmatter?.tags),
					metadata: { ...frontmatter, Location: frontmatter?.Location ?? locationValue, icon: frontmatter?.icon ?? iconValue, sourceFile: path },
				});

				if (!place) continue;

				places.push(place);
				options.fresh?.push(place);
				if (options.next && !place.overlay && !place.settings?.labelTemplate && !place.settings?.iconImage && !place.settings?.iconRotation) {
					options.next.entries.set(path, {
						modified: entry.file.stat.mtime, frontmatter, location: locationValue, title: name, icon: iconValue, place,
					});
				}
				options.previewBounds?.update(place.latitude, place.longitude);
			} catch (error) {
				logger.scope("Bases").debug("Skipped an entry that failed to build into a place", { path: entry.file?.path, error: getErrorMessage(error) });
			} finally {
				const elapsed = performance.now() - started;

				activeMs += elapsed;
				maxRowMs = Math.max(maxRowMs, elapsed);
				rows++;

				if (rows < entries.length && !options.isCanceled()) {
					const pause = slice.pauseIfNeeded();

					if (pause) await pause;
				}
			}
		}

		options.onTiming({ rows, places: places.length, activeMs, yieldMs: slice.yieldMs, maxRowMs, yields: slice.yields });

		return places;
	}

	function resolveMappedValue(entry: BasesEntry, frontmatter: Record<string, unknown> | undefined, propertyId: BasesPropertyId | null, fallbackKey: string): string | null {
		if (!propertyId) return (fallbackKey && scalarToString(frontmatter?.[fallbackKey]).trim()) || null;

		const text = formatBasesValue(entry.getValue(propertyId)).trim();

		return text && text.toLowerCase() !== "null" ? text : null;
	}

	function formatBasesValue(value: unknown): string {
		if (typeof value !== "object" || value === null) return scalarToString(value);
		if (value instanceof Date) return value.toISOString();

		const toText = (value as { toString?: () => string }).toString;

		return typeof toText === "function" && toText !== Object.prototype.toString ? toText.call(value) : "";
	}
