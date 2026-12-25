import { cascadeRules, MAP_RULE_KEYS } from 'places-shared/settings';
import { isRecord } from 'places-shared/utils';
import { type ParsedCodeBlock, parseCodeBlock } from './settings/CodeBlockParser';

function mergeSettings(base: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const result = { ...base, ...next };

  for (const key of MAP_RULE_KEYS) {
    if (key in next) result[key] = cascadeRules(key, base[key], next[key]);
  }
  if (isRecord(base.mapControls) && isRecord(next.mapControls)) {
    result.mapControls = { ...base.mapControls, ...next.mapControls };
  }

  return result;
}

function stripMarkerKeys(settings: Record<string, unknown>): void {
  delete settings.fromTemplate;
  delete settings.useDefaultTemplate;
}

export function optsOutOfDefaultTemplate(settings: Record<string, unknown>): boolean {
  const value = settings.useDefaultTemplate;

  return value === false || String(value).trim().toLowerCase() === 'false';
}

function toNames(value: unknown, ignoreIncompleteWikiLinks: boolean): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(entry => toNames(entry, ignoreIncompleteWikiLinks));
  }

  if (typeof value === "string" || typeof value === "number") {
    return String(value).split(",").map(name => stripWikiLink(name, ignoreIncompleteWikiLinks)).filter(name => name.length > 0);
  }

  return [];
}

function stripWikiLink(value: string, ignoreIncompleteWikiLinks: boolean): string {
  const trimmed = value.trim();
  const link = trimmed.match(/^\[\[(.+?)\]\]$/u);

  if (link) return link[1].trim();
  if (ignoreIncompleteWikiLinks && (trimmed.startsWith('[') || trimmed.endsWith(']]'))) return '';

  return trimmed;
}

export function collectTemplateNames(settings: Record<string, unknown>, options: { ignoreIncompleteWikiLinks?: boolean } = {}): string[] {
  return toNames(settings.fromTemplate, options.ignoreIncompleteWikiLinks ?? false);
}

export function mergeBlockTemplates(parsedBlock: ParsedCodeBlock, templateBodies: readonly string[], defaultBody?: string): string[] {
  const blockOwnSettings = { ...parsedBlock.settings };

  stripMarkerKeys(blockOwnSettings);

  const ignoredChainedReferences: string[] = [];
  let cascaded: Record<string, unknown> = {};

  for (const [index, body] of [defaultBody, ...templateBodies].entries()) {
    if (body === undefined) continue;
    const parsed = parseCodeBlock(body);
    const settings = { ...parsed.settings };

    ignoredChainedReferences.push(...collectTemplateNames(settings));
    stripMarkerKeys(settings);
    if (settings.terrain !== undefined) parsedBlock.terrainFromDefaultTemplate = index === 0 && blockOwnSettings.terrain === undefined;
    cascaded = mergeSettings(cascaded, settings);
  }

  parsedBlock.settings = mergeSettings(cascaded, blockOwnSettings);

  return ignoredChainedReferences;
}
