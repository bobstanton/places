import { watchParameterLayout } from '../ui/MapViewLayout';
import { MarkdownRenderChild, parseYaml } from 'obsidian';
import type { Component, MarkdownPostProcessorContext } from 'obsidian';
import { buildParameterSignature, buildQueryParameterMapMarkers, resolveSettingsParameters, settingsUseParameters } from 'places/core';
import type { QueryParameterMapMarker } from 'places/core';
import { syncCodeBlockLayout } from 'places-shared/obsidian/ui';
import { isRecord } from 'places-shared/utils';
import { parseBooleanOptional, type MapContextAction } from 'places-shared/settings';
import { buildNoteSignature, resolveSettingsNoteProperties, settingsUseNoteProperties } from './NoteProperties';
import { parameterOptionQueries } from './QueryTableScope';
import { positionFloatingPanel } from 'places-shared/ui';
import type { ParameterChange, ParameterScope, ParameterScopeRequest } from 'vaultquery/api';

export function writePointParameter(scope: ParameterScope | undefined, name: string, latitude: number, longitude: number, origin?: object): void {
  if (!scope) return;
  const value = `${latitude}, ${longitude}`;

  if (scope.values([name])[name] !== value) scope.set({ [name]: value }, { origin });
}

export type ParameterScopeOpener = (request: ParameterScopeRequest) => Promise<ParameterScope>;
export type ParameterStripPosition = 'above' | 'below' | 'floating';

export interface MapParameterContext extends MarkdownPostProcessorContext {
  noteViewAction?: MapContextAction;
  onMapParameters?: (values: Record<string, unknown>, shared: Record<string, unknown>) => void;
  parameterBlocks?: readonly { source: string; line: number }[];
}

export interface BlockScopeOptions {
  onChange: (change: ParameterChange) => void;
  delayMs: number;
  bindings?: Record<string, Record<string, unknown>>;
  always?: boolean;
  order?: number;
}

export interface ParameterStripOptions {
  position: ParameterStripPosition;
  declared: boolean;
  layout?: 'horizontal' | 'vertical';
  collapsed?: boolean;
  anchor?: HTMLElement;
  errors?: readonly string[];
}

interface BlockScopeEntry {
  signature: string;
  sourcePath: string;
  owner: Component;
  scope: Promise<ParameterScope | null>;
  resolved?: ParameterScope;
  noteScopes: ParameterScope[];
  strip?: { slot: HTMLElement; host: HTMLElement; signature: string; dispose(): void };
}

export function parameterStripSettings(settings: Record<string, unknown>, position: ParameterStripPosition): Pick<ParameterStripOptions, 'position' | 'layout' | 'collapsed'> {
  const written = typeof settings.queryParametersPosition === 'string' ? settings.queryParametersPosition.trim().toLowerCase() : '';
  const vertical = typeof settings.queryParametersLayout === 'string' && settings.queryParametersLayout.trim().toLowerCase() === 'vertical';

  return {
    position: written === 'top' ? 'above' : written === 'above' || written === 'below' || written === 'floating' ? written : position,
    layout: vertical ? 'vertical' : 'horizontal',
    collapsed: parseBooleanOptional(settings.queryParametersCollapsed),
  };
}

export function canLoadOptionsWithMap(settings: Record<string, unknown>, ctx?: MapParameterContext): boolean {
  return (Boolean(ctx?.parameterBlocks?.length) || parameterOptionQueries(settings.queryParameters).length > 0)
    && !settingsUseNoteProperties(settings)
    && !settingsUseParameters({ ...settings, query: undefined, queryParameters: undefined });
}

export function reserveMapControls(host: HTMLElement, settings: Record<string, unknown>, fallback: ParameterStripPosition, ctx?: MapParameterContext): (() => void) | undefined {
  const options = parameterStripSettings(settings, fallback);

  if (options.position !== 'above' || (!ctx?.parameterBlocks?.length && !parameterOptionQueries(settings.queryParameters).length)) return;
  const slot = createDiv({ cls: 'places-query-params places-query-params-above places-params-loading' });

  slot.setAttribute('aria-hidden', 'true');
  placeSlot(host, slot, options);

  return () => {
    slot.remove();
    syncCodeBlockLayout(host);
  };
}

export function blockUsesParameters(settings: Record<string, unknown>): boolean {
  return settings.queryParameters !== undefined || settingsUseParameters(settings);
}

export class BlockParameterScopes {
  private readonly entries = new WeakMap<HTMLElement, BlockScopeEntry>();

  constructor(private readonly open: ParameterScopeOpener) {}

  scopeFor(el: HTMLElement, ctx: MapParameterContext, settings: Record<string, unknown>, options: BlockScopeOptions): Promise<ParameterScope | null> {
    const blocks = ctx.parameterBlocks;

    if (!blocks?.length && !options.always && !blockUsesParameters(settings)) {
      this.close(el);

      return Promise.resolve(null);
    }

    const signature = JSON.stringify([settings.queryParameters, blocks]);
    const existing = this.entries.get(el);

    if (existing && existing.signature === signature && existing.sourcePath === ctx.sourcePath) return existing.scope;
    this.close(el);
    const owner = new MarkdownRenderChild(el);

    ctx.addChild(owner);

    let disposed = false;
    const noteScopes: ParameterScope[] = [];
    const openScopes = async () => {
      for (const { source, line } of blocks ?? []) {
        const parsed: unknown = parseYaml(source);

        if (!isRecord(parsed) || parsed.queryParameters === undefined) throw new Error(`Declare a queryParameters list at line ${line + 1}.`);
        noteScopes.push(await this.open({ sourcePath: ctx.sourcePath, owner, declarations: parsed.queryParameters, noteScoped: true, order: line, bindings: options.bindings }));
        if (disposed) return null;
      }

      return this.open({
        sourcePath: ctx.sourcePath, owner, order: options.order, bindings: options.bindings,
        declarations: settings.queryParameters ?? (blocks?.length ? [] : undefined),
      });
    };

    const entry: BlockScopeEntry = {
      noteScopes,
      signature,
      sourcePath: ctx.sourcePath,
      owner,
      scope: openScopes().then(scope => {
        if (disposed || !scope) return null;
        entry.resolved = scope;
        const publish = () => ctx.onMapParameters?.(scope.values(), Object.fromEntries(noteScopes.flatMap(note => Object.entries(note.values()))));

        publish();
        owner.register(scope.onChange(change => {
          publish();
          options.onChange(change);
        }, { delayMs: options.delayMs }));

        return scope;
      }),
    };

    owner.register(() => {
      disposed = true;
      entry.strip?.dispose();
      if (this.entries.get(el) === entry) this.entries.delete(el);
    });

    this.entries.set(el, entry);
    entry.scope.catch(() => owner.unload());

    return entry.scope;
  }

  peek(el: HTMLElement): ParameterScope | undefined {
    return this.entries.get(el)?.resolved;
  }

  optionScopes(el: HTMLElement): ParameterScope[] {
    const entry = this.entries.get(el);

    return entry?.resolved ? [...entry.noteScopes, entry.resolved] : [];
  }

  close(el: HTMLElement): void {
    this.entries.get(el)?.owner.unload();
  }

  renderStrip(el: HTMLElement, host: HTMLElement, options: ParameterStripOptions): void {
    const entry = this.entries.get(el);
    const scope = entry?.resolved;
    const signature = JSON.stringify({ ...options, anchor: undefined });

    if (entry?.strip && scope && entry.strip.host === host && entry.strip.signature === signature) {
      placeSlot(host, entry.strip.slot, options);

      return;
    }

    entry?.strip?.dispose();
    if (!entry || !scope) return;
    const strip = drawParameterStrip(scope, host, entry.noteScopes.length ? {
      ...options, declared: true, errors: [...(options.errors ?? []), ...entry.noteScopes.flatMap(s => s.errors)],
    } : options);

    if (!strip) return;

    entry.strip = {
      ...strip,
      host,
      signature,
      dispose: () => {
        strip.dispose();
        if (entry.strip?.slot === strip.slot) entry.strip = undefined;
      },
    };
  }
}

export function drawParameterStrip(scope: ParameterScope, host: HTMLElement, options: ParameterStripOptions): { slot: HTMLElement; dispose(): void } | undefined {
  if (!options.declared && !scope.errors.length && !options.errors?.length) return undefined;

  const slot = createDiv({ cls: `places-query-params places-query-params-${options.position}` });

  slot.dataset.ignoreSwipe = 'true';
  const mapView = host.closest('.places-note-map-view') !== null;
  const showToggle = options.position === 'floating' || mapView;
  const rendered = scope.renderControls(slot, {
    ...(mapView && { includeNote: true }),
    layout: options.layout,
    collapsed: options.collapsed ?? (showToggle ? false : undefined),
  });

  for (const error of options.errors ?? []) slot.createDiv({ cls: 'places-param-error', text: error });
  placeSlot(host, slot, options);
  const stopLayout = watchParameterLayout(slot);
  const stopFloating = options.position === 'floating' ? positionFloatingPanel(host, slot) : undefined;

  return {
    slot,
    dispose: () => {
      stopLayout();
      stopFloating?.();
      rendered.dispose();
      slot.remove();
      syncCodeBlockLayout(host, undefined, slot);
    },
  };
}

function placeSlot(host: HTMLElement, slot: HTMLElement, options: Pick<ParameterStripOptions, 'position' | 'anchor'>): void {
  if (options.position === 'above') host.insertBefore(slot, options.anchor ?? host.firstChild);
  else if (options.position === 'below' && options.anchor) host.insertBefore(slot, options.anchor.nextSibling);
  else host.appendChild(slot);
  syncCodeBlockLayout(host);
}

export interface BlockParameterTransformResult {
  settings: Record<string, unknown>;
  parameterSignature: string;
  parameterScope?: ParameterScope;
  parameterErrors?: string[];
  parameterMarkers?: QueryParameterMapMarker[];
}

export type BlockParameterTransform = (settings: Record<string, unknown>) => Promise<BlockParameterTransformResult>;

export function createBlockParameterTransform(scopeFor: (settings: Record<string, unknown>) => Promise<ParameterScope | null>, onErrors?: (errors: string[]) => void, readNoteProperties?: () => Record<string, unknown>): BlockParameterTransform {
  return async settings => {
    const note = readNoteProperties && settingsUseNoteProperties(settings) ? await resolveSettingsNoteProperties(settings, readNoteProperties()) : undefined;
    const noteSettings = note?.settings ?? settings;
    const noteErrors = note?.errors ?? [];
    const noteSignature = note ? `\u0001note:${buildNoteSignature(note.used)}` : '';
    const scope = await scopeFor(noteSettings);

    if (!scope) {
      if (noteErrors.length) onErrors?.(noteErrors);

      return { settings: noteSettings, parameterSignature: noteSignature, parameterErrors: noteErrors };
    }

    const values = scope.values();
    const resolved = await resolveSettingsParameters(noteSettings, values);
    const errors = [...noteErrors, ...resolved.errors];

    if (errors.length) onErrors?.(errors);

    return {
      settings: resolved.settings,
      parameterScope: scope,
      parameterErrors: [...scope.errors, ...errors],
      parameterMarkers: buildQueryParameterMapMarkers(scope.definitions, values),
      parameterSignature: `${buildParameterSignature(values)}${noteSignature}`,
    };
  };
}
