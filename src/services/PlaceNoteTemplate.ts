import { App, getFrontMatterInfo, normalizePath, parseYaml, type TFile } from 'obsidian';
import { readKnapTemplateFile } from "places-shared/obsidian/services";
import { assignFrontmatter, renderKnapTemplate, type KnapValueFilters, type TrackNoteFrontmatterInput } from "places-shared/services";
import type { GeocodedPlaceNoteRequest, LocationPlaceNoteRequest, PoiPlaceNoteRequest } from "places-shared/map";
import type { OverlayImportResult } from "places/core";
import { isRecord } from "places-shared/utils";

const DEFAULT_NOTE_TEMPLATE = [
  '{% if kind == "route-overlay" or kind == "track" %}',
  '```places',
  'height: 500px',
  '```',
  '{% endif %}{% if summary %}',
  '## Summary',
  '',
  '{{ summary | escape_text }}',
  '',
  '{% if website %}[Source{% if source %}: {{ source }}{% endif %}](<{{ website }}>){% endif %}',
  '{% endif %}',
].join('\n');

const NOTE_FILTERS: KnapValueFilters = {
  escape_text: value => typeof value === 'string' ? value.replace(/\\/g, '\\\\').replace(/([`*_{}[\]<>!#|])/g, '\\$1') : value,
};

type TrackTemplateInput = Pick<TrackNoteFrontmatterInput, 'distanceKm' | 'totalPoints' | 'elevationGainMeters' | 'elevationLossMeters' | 'minElevationMeters' | 'maxElevationMeters'
  | 'durationSeconds' | 'averageSpeedKph' | 'maxSpeedKph' | 'averagePaceMinPerKm' | 'startTime' | 'endTime'>;

interface RenderedNoteTemplate {
  body: string;
  properties: Record<string, unknown>;
}

export async function renderPlaceNoteTemplate(
  app: App,
  reference: string,
  request: PoiPlaceNoteRequest | LocationPlaceNoteRequest | GeocodedPlaceNoteRequest,
  note: { name: string; path: string },
  properties: Record<string, unknown>,
): Promise<RenderedNoteTemplate> {
  const coordinate = request.kind === 'location' ? request.coordinate : { latitude: request.lat, longitude: request.lng };

  return renderNoteTemplate(app, reference, request.sourcePath, {
    ...request,
    ...coordinate,
    name: request.kind === 'location' ? note.name : request.name,
    title: note.name,
    path: note.path,
    date: new Date().toISOString(),
    tags: properties.tags ?? [],
    place: { ...request, ...coordinate },
    properties,
  });
}

export async function createImportNote(app: App, reference: string, note: { name: string; path: string }, properties: Record<string, unknown>, result?: OverlayImportResult): Promise<TFile> {
  const template = await renderNoteTemplate(app, reference, undefined, importTemplateVariables(note, properties, result));
  const file = await app.vault.create(normalizePath(note.path), template.body);

  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    applyNoteProperties(frontmatter, template.properties, properties);
  });

  return file;
}

function importTemplateVariables(note: { name: string; path: string }, properties: Record<string, unknown>, result?: OverlayImportResult): Record<string, unknown> {
  return {
    kind: 'import',
    name: result?.name ?? note.name,
    title: note.name,
    path: note.path,
    date: new Date().toISOString(),
    tags: properties.tags ?? [],
    properties,
    ...(result ? {
      format: result.sourceFormat,
      latitude: result.startLatitude,
      longitude: result.startLongitude,
      description: result.description,
    } : {}),
    ...(result ? trackTemplateData(result, result.waypoints?.length) : {}),
  };
}

export function trackTemplateData(track: TrackTemplateInput, waypointCount = 0): { track?: Record<string, unknown> } {
  if (!(Number(track.distanceKm) > 0)) return {};

  return {
    track: {
      distanceKm: Number(track.distanceKm),
      totalPoints: track.totalPoints,
      hasElevation: track.minElevationMeters !== undefined,
      hasTime: track.startTime !== undefined,
      elevationGainMeters: track.elevationGainMeters,
      elevationLossMeters: track.elevationLossMeters,
      minElevationMeters: track.minElevationMeters,
      maxElevationMeters: track.maxElevationMeters,
      durationSeconds: track.durationSeconds,
      averageSpeedKph: track.averageSpeedKph,
      maxSpeedKph: track.maxSpeedKph,
      averagePaceMinPerKm: track.averagePaceMinPerKm,
      startTime: track.startTime?.toISOString(),
      endTime: track.endTime?.toISOString(),
      waypointCount,
    },
  };
}

export async function renderNoteTemplate(app: App, reference: string, sourcePath: string | undefined, variables: Record<string, unknown>): Promise<RenderedNoteTemplate> {
  const template = reference.trim() ? await readKnapTemplateFile(app, reference, sourcePath) : DEFAULT_NOTE_TEMPLATE;
  const rendered = await renderKnapTemplate(template, variables, NOTE_FILTERS);
  const info = getFrontMatterInfo(rendered);

  if (!info.exists) {
    if (/^\uFEFF?---\r?\n/.test(rendered)) throw new Error('Place template frontmatter is missing its closing --- delimiter.');

    return { body: rendered, properties: {} };
  }

  const parsed: unknown = parseYaml(info.frontmatter);

  if (parsed != null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
    throw new Error('Place template frontmatter must be a YAML mapping.');
  }

  return { body: rendered.slice(info.contentStart), properties: normalizeListProperties(isRecord(parsed) ? parsed : {}) };
}

const LIST_PROPERTIES = ['tags', 'aliases', 'cssclasses'] as const;

export function applyNoteProperties(frontmatter: Record<string, unknown>, template: Record<string, unknown>, generated: Record<string, unknown>): void {
  Object.assign(frontmatter, template);
  assignFrontmatter(frontmatter, generated);

  for (const key of LIST_PROPERTIES) {
    if (Array.isArray(template[key]) && Array.isArray(generated[key])) frontmatter[key] = [...new Set([...template[key] as unknown[], ...generated[key] as unknown[]])];
  }
}

function normalizeListProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(properties)) {
    const property = LIST_PROPERTIES.find(name => name === key.toLowerCase());
    const values = property && value != null ? listPropertyValues(value, property) : undefined;

    normalized[values ? property! : key] = values ?? value;
  }

  return normalized;
}

function listPropertyValues(value: unknown, property: typeof LIST_PROPERTIES[number]): string[] | undefined {
  let values: string[];

  if (typeof value === 'string') values = value.split(property === 'aliases' ? /[\n,]+/u : /[\s,]+/u);
  else if (typeof value === 'number' || typeof value === 'boolean') values = [String(value)];
  else if (Array.isArray(value) && value.every(item => item === null || typeof item !== 'object')) {
    values = value.filter(item => item != null).map(String);
    if (property === 'cssclasses') values = values.flatMap(item => item.split(/[\s,]+/u));
    if (property === 'tags') values = values.map(item => item.trim().replace(/\s*-\s*/gu, '-').replace(/\s+/gu, '-'));
  } else return undefined;

  return values.map(item => item.trim()).map(item => property === 'tags' ? item.replace(/^#+/u, '') : item).filter(Boolean);
}
