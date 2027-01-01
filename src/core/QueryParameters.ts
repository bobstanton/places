import { resolveMarkerRuleText } from './MarkerRuleText';
import { PlaceholderResolver, SimpleContextProvider } from 'placeholder-resolver/core';
import { isRecord, scalarToString } from 'places-shared/utils';
import type { ParameterDefinition } from 'vaultquery/provider-types';

export interface QueryParameterMapMarker {
  parameterName: string;
  label: string;
  token: string;
  icon: string;
  index: number;
}

const PARAMETER_HELPERS_NAMESPACE = '__placesParameterHelpers';

export function containsParameterPlaceholder(value: string): boolean {
  return value.includes('{parameter.') || value.includes('{parameter[');
}

export function buildQueryParameterMapMarkers(definitions: readonly ParameterDefinition[], values: Readonly<Record<string, unknown>>): QueryParameterMapMarker[] {
  const markers: QueryParameterMapMarker[] = [];

  for (const definition of definitions) {
    const icon = typeof definition.extra.icon === 'string' ? definition.extra.icon : undefined;
    const icons = Array.isArray(definition.extra.icons) ? definition.extra.icons.map(entry => scalarToString(entry)) : undefined;
    const showOnMap = definition.extra.showOnMap ?? Boolean(icon || icons?.length);

    if (!showOnMap) continue;
    const value = values[definition.name] ?? definition.defaultValue;
    const tokens = (Array.isArray(value) ? value : [value]).map(entry => scalarToString(entry).trim()).filter(Boolean);

    tokens.forEach((token, index) => markers.push({ parameterName: definition.name, label: definition.label, token, icon: icons?.[index] ?? icon ?? '', index }));
  }

  return markers;
}

export async function resolveSettingsParameters(settings: Record<string, unknown>, values: Readonly<Record<string, unknown>>): Promise<{ settings: Record<string, unknown>; errors: string[] }> {
  const context: Record<string, unknown> = { ...values };
  const resolver = new PlaceholderResolver(new SimpleContextProvider(context), {
    prefix: 'parameter',
    helpersName: PARAMETER_HELPERS_NAMESPACE,
    formatArray: items => items.map(item => scalarToString(item)).join(', '),
  });

  const literalResolver = new PlaceholderResolver(new SimpleContextProvider(context), {
    prefix: 'parameter',
    helpersName: PARAMETER_HELPERS_NAMESPACE,
    escapeValue: value => JSON.stringify(value),
    formatArray: items => JSON.stringify(items),
  });
  return resolveSettingsPlaceholders(settings, {
    prefix: 'parameter', resolver, literalResolver,
    contains: containsParameterPlaceholder,
    skip: (key, root) => key === 'query' || (root && key === 'queryParameters'),
    expand: item => expandListItem(item, context),
    missing: 'no such parameter is declared',
  });
}

export async function resolveSettingsPlaceholders(settings: Record<string, unknown>, options: {
  prefix: 'parameter' | 'note';
  resolver: PlaceholderResolver;
  literalResolver: PlaceholderResolver;
  contains: (value: string) => boolean;
  skip: (key: string, root: boolean) => boolean;
  expand?: (item: string) => string[] | undefined;
  rootText?: (key: string, value: string) => string;
  track?: (value: string) => void;
  missing: string;
}) {
  const errors: string[] = [];

  async function resolveValue(value: unknown, key: string, path: string): Promise<unknown> {
    if (typeof value === 'string') {
      if (!options.contains(value)) return value;
      options.track?.(value);
      const resolve = async (text: string, formatter: PlaceholderResolver) => {
        const result = await formatter.resolveWithDetails(text);

        for (const diagnostic of result.diagnostics) {
          errors.push(diagnostic.kind === 'unresolved-placeholder'
            ? `The ${path} setting references ${diagnostic.placeholder} but ${options.missing}.`
            : `Failed to resolve ${diagnostic.placeholder} in ${path}: ${diagnostic.message ?? 'unknown error'}`);
        }

        return result.result;
      };

      return resolveMarkerRuleText(value, key, options.prefix, text => resolve(text, options.resolver), text => resolve(text, options.literalResolver));
    }

    if (Array.isArray(value)) {
      const items: unknown[] = [];

      for (const item of value) {
        const entries = typeof item === 'string' ? options.expand?.(item) : undefined;

        for (const entry of entries ?? [item]) items.push(await resolveValue(entry, key, path));
      }

      return items;
    }

    return isRecord(value) && !(value instanceof Date) ? resolveRecord(value, path) : value;
  }

  async function resolveRecord(record: Record<string, unknown>, parent?: string) {
    const resolved: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(record)) {
      const value = !parent && typeof entry === 'string' && options.rootText ? options.rootText(key, entry) : entry;

      resolved[key] = options.skip(key, parent === undefined) ? entry : await resolveValue(value, key, parent ? `${parent}.${key}` : key);
    }

    return resolved;
  }

  return { settings: await resolveRecord(settings), errors };
}

const WHOLE_ITEM_PLACEHOLDER_PATTERN = /^\{parameter\.([A-Za-z_]\w*)\}$/;

function expandListItem(item: string, context: Record<string, unknown>): string[] | undefined {
  const match = item.trim().match(WHOLE_ITEM_PLACEHOLDER_PATTERN);

  if (!match) return undefined;
  const value = context[match[1]];

  return Array.isArray(value) ? value.map(entry => scalarToString(entry)) : undefined;
}

export function settingsUseParameters(value: unknown): boolean {
  if (typeof value === 'string') return containsParameterPlaceholder(value);
  if (Array.isArray(value)) return value.some(settingsUseParameters);
  if (value && typeof value === 'object' && !(value instanceof Date)) return Object.values(value).some(settingsUseParameters);

  return false;
}

export function buildParameterSignature(values: Readonly<Record<string, unknown>>): string {
  return Object.keys(values).sort().map(name => `${name}=${JSON.stringify(values[name])}`).join('\u0001');
}
