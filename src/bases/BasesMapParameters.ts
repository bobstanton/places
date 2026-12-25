import { Component } from 'obsidian';
import type { IMapBlockProcessor } from 'places-shared/services';
import { mapConfigPaths } from 'places-shared/settings';
import { queryParameterReferences, resolveSettingsParameters } from 'places/core';
import { mapViewportBindings, queryUsesMapViewport, MapViewportBuffer, subscribeMapViewportQuery } from '../services/MapViewportQuery';
import { drawParameterStrip, parameterStripSettings } from '../services/ParameterScopes';
import type { ParameterScopeOpener, ParameterStripOptions } from '../services/ParameterScopes';
import type { ParameterScope } from 'vaultquery/api';

export const BASES_TEMPLATE_KEYS = ['fromTemplate', 'useDefaultTemplate', 'overlays', 'queryParameters',
  'queryParametersPosition', 'queryParametersLayout', 'queryParametersCollapsed'];

const REFRESH_DELAY_MS = 40;
const blockOnly = new Set(['query', 'dataview', 'places', 'radius', 'tools', 'directions', 'isochrones',
  'routeProvider', 'legLabelTemplate', 'routeLabels', 'selection']);
const mapKeys = new Set(['overlays', ...mapConfigPaths().map(path => path.split('.')[0]).filter(key => !blockOnly.has(key))]);

function basesMapParameters(raw: Record<string, unknown>): { settings: Record<string, unknown>; declarations: Array<Record<string, unknown>> } {
  const settings = Object.fromEntries(Object.entries(raw).filter(([key]) => mapKeys.has(key)));
  const entries: unknown[] = Array.isArray(raw.queryParameters) ? raw.queryParameters : [raw.queryParameters];
  const declarations = entries.filter((entry): entry is Record<string, unknown> =>
    !!entry && typeof entry === 'object' && 'name' in entry && typeof entry.name === 'string');
  const nameOf = (entry: Record<string, unknown>): string => String(entry.name).trim();
  const byName = new Map(declarations.map(entry => [nameOf(entry), entry]));
  const names = queryParameterReferences(settings, new Set(), byName.keys());

  for (const name of names) {
    const declaration = byName.get(name);

    queryParameterReferences(declaration?.optionsQuery, names, byName.keys());
    queryParameterReferences(declaration?.default, names, byName.keys());
  }

  return { settings, declarations: declarations.filter(entry => names.has(nameOf(entry))) };
}

interface BasesScope {
  signature: string;
  owner: Component;
  scope: ParameterScope;
  strip: Omit<ParameterStripOptions, 'anchor' | 'errors'>;
  errors: string[];
  mounted?: { slot: HTMLElement; dispose(): void };
}

export class BasesMapParameters {
  private current?: BasesScope;

  constructor(private readonly open: ParameterScopeOpener, private readonly parent: Component) {}

  clear(): void {
    if (this.current) this.parent.removeChild(this.current.owner);
    this.current = undefined;
  }

  async apply(raw: Record<string, unknown>, sourcePath: string, refresh: () => void): Promise<Record<string, unknown>> {
    const { settings, declarations } = basesMapParameters(raw);

    if (!declarations.length) {
      this.clear();

      return settings;
    }

    const strip = {
      ...parameterStripSettings(raw, 'below'),
      declared: true,
    };
    const signature = JSON.stringify([sourcePath, declarations, strip]);

    if (this.current?.signature !== signature) {
      this.clear();
      const owner = this.parent.addChild(new Component());
      const scope = await this.open({ sourcePath, owner, declarations });

      owner.register(scope.onChange(() => refresh(), { delayMs: REFRESH_DELAY_MS }));
      this.current = { signature, owner, scope, strip, errors: [] };
    }

    const current = this.current;
    const resolved = await resolveSettingsParameters(settings, current.scope.values());

    current.errors = resolved.errors;

    return resolved.settings;
  }

  mount(container: HTMLElement, map: HTMLElement, provider: IMapBlockProcessor | null): void {
    const current = this.current;

    if (!current || current.mounted) return;
    current.mounted = drawParameterStrip(current.scope, container, { ...current.strip, anchor: current.strip.position === 'floating' ? undefined : map, errors: current.errors });
    if (current.mounted) current.owner.register(() => current.mounted?.dispose());

    const queries = current.scope.definitions.map(definition => definition.optionsQuery ?? '').join('\n');
    const handle = queryUsesMapViewport(queries) ? provider?.getMapControlHandle?.(map) : undefined;

    if (!handle?.onBoundsChanged) return;
    const buffer = new MapViewportBuffer();

    current.scope.provideBindings('map', mapViewportBindings(buffer.read(handle)));
    current.owner.register(subscribeMapViewportQuery(queries, handle, view => current.scope.provideBindings('map', mapViewportBindings(view)), buffer));
  }
}
