import { TileJsonLayerIndex } from './TileJsonLayerIndex';
import { type Coordinate, viewportBounds } from 'places-shared/geo';
import { beginLoading, type LoadingHandle } from 'places-shared/obsidian/ui';
import { buildPopupContent, ensureMapSurfaceLifecycle } from 'places-shared/map';
import { DateParser } from 'places-shared/settings';
import type { MapContextAction } from 'places-shared/settings';
import { createMapRenderPlan, type MapRenderPlan } from 'places-shared/render';
import { isManagedOverlayPreset, supportsOverlay, type Overlay, type OverlayField, type OverlayMetadata, type OverlayOutput, type OverlayPreset, type OverlayPresetRequest, type OverlaySession, type OverlayViewport } from 'places-shared/overlay';
import type { IMapBlockProcessor, MapControlHandle } from 'places-shared/services';
import { createRetryButton, getErrorMessage, renderError } from 'places-shared/utils';

interface Entry {
  request: OverlayPresetRequest;
  key: string;
  session: OverlaySession;
  preset: import('places-shared/overlay').ManagedOverlayPreset;
  outputs: readonly OverlayOutput[];
  abort: AbortController;
  started: boolean;
  sequence: number;
  loadAbort?: AbortController;
  loading?: LoadingHandle;
  metadataAbort?: AbortController;
  metadataLegends?: boolean;
}

export interface SurfaceOverlayAction {
  key: string;
  label: string;
  icon: string;
  run(): Promise<void>;
}

function fieldText(field: OverlayField): string {
  const value = typeof field.value === 'number' ? field.value.toLocaleString(undefined, { maximumSignificantDigits: 8 }) : field.value;

  return `${field.label}: ${value}${field.unit ? ` ${field.unit}` : ''}${field.qualifier ? ` (${field.qualifier})` : ''}${field.observedAt ? ` - ${DateParser.formatDateTimeForDisplay(field.observedAt, true)}` : ''}`;
}

function coversPoint(overlay: Overlay, { latitude, longitude }: Coordinate, zoom: number): boolean {
  const range = overlay.zoom;

  if (range?.empty || zoom < (range?.minZoom ?? -Infinity) || zoom > (range?.maxZoom ?? Infinity) || overlay.style?.opacity === 0) return false;
  if (overlay.type === 'image' && overlay.bounds) {
    const { swLat, swLng, neLat, neLng } = overlay.bounds;

    return latitude >= swLat && latitude <= neLat && longitude >= swLng && longitude <= neLng;
  }
  if (overlay.type === 'raster-tile' && overlay.coverage) {
    const [west, south, east, north] = overlay.coverage;

    return latitude >= south && latitude <= north && longitude >= west && longitude <= east;
  }

  return true;
}

export class ManagedOverlayController {
  private readonly entries = new Map<string, Entry>();
  private basePlan: MapRenderPlan | null = null;
  private control: MapControlHandle | null = null;
  private unsubscribeViewport?: () => void;
  private readonly status: HTMLElement;
  private readonly legends: HTMLElement;
  private readonly metadata = new Map<string, OverlayMetadata>();
  private readonly issues = new Map<string, Map<string, OverlayMetadata & { retry?: () => void }>>();
  private disposed = false;
  private viewportQueued = false;
  private lastViewport = '';
  private inspection?: { entry: Entry; abort: AbortController; close?: () => void };
  private readonly ownActions = new WeakSet<MapContextAction>();
  private readonly onTileError = (event: HTMLElementEventMap['places-overlay-error']) => {
    const detail = event.detail;

    if (!detail) return;
    const entry = [...this.entries.values()].find(entry => detail.source.startsWith(`managed-overlay:${entry.request.id}:`));

    const id = entry?.request.id ?? detail.source;
    const channel = 'tile:' + detail.source;

    if (detail.cleared) {
      if (this.issues.get(id)?.has(channel)) {
        if (entry) this.showStatus(id, { status: 'ready' }, channel);
        else this.removeStatus(id);
      }
      return;
    }
    this.showStatus(id, { status: 'stale', message: detail.message }, channel, detail.retry);
  };

  constructor(private readonly options: { host: HTMLElement; mapContainer: HTMLElement; preset(id: string): OverlayPreset | undefined; provider(): IMapBlockProcessor | null; publish(plan: MapRenderPlan): void }) {
    this.status = options.host.createDiv({ cls: 'places-overlay-status' });
    this.legends = options.host.createDiv({ cls: 'places-overlay-legends' });
    this.legends.remove();
    options.mapContainer.addEventListener('places-overlay-error', this.onTileError);
  }

  prepare(plan: MapRenderPlan): MapRenderPlan {
    if (this.disposed) return plan;
    this.basePlan = plan;
    const requests = plan.runtime.overlayPresetRequests ?? [];
    const retained = new Set(requests.map(request => request.id));

    for (const [id, entry] of this.entries) {
      if (!retained.has(id)) { this.release(entry); this.entries.delete(id); this.removeStatus(id); }
    }

    for (const request of requests) {
      const key = JSON.stringify([request.preset, request.selection], (_key, value: unknown) => value === Infinity ? 'Infinity' : value);
      const previous = this.entries.get(request.id);
      const preset = this.options.preset(request.preset);

      if (previous && previous.key === key && previous.preset === preset && !(request.forceRefresh && request !== previous.request) && preset && isManagedOverlayPreset(preset)) {
        previous.request = request;
        continue;
      }

      if (previous) { this.release(previous); this.entries.delete(request.id); this.removeStatus(request.id); }

      try {
        if (!preset || !isManagedOverlayPreset(preset)) throw new Error(`Overlay preset "${request.preset}" is unavailable.`);
        const session = preset.create(request.selection);

        this.entries.set(request.id, { request, key, preset, session, outputs: session.initial, abort: new AbortController(), started: false, sequence: 0 });
        this.showStatus(request.id, { title: preset.description, status: session.load ? 'loading' : 'ready' });
      } catch (error) {
        this.showStatus(request.id, { title: request.preset, status: 'error', message: getErrorMessage(error) });
      }
    }

    const prepared = this.compose(plan);

    this.renderLegends();

    return prepared;
  }

  registryChanged(): void {
    if (this.disposed || !this.basePlan) return;
    this.options.publish(this.prepare(this.basePlan));
    const phase = ensureMapSurfaceLifecycle(this.options.mapContainer).getState().initialization;
    if (!phase || phase === 'ready') this.applied();
  }

  applied(): void {
    if (this.disposed) return;
    const handle = this.options.provider()?.getMapControlHandle?.(this.options.mapContainer) ?? null;

    if (handle !== this.control) {
      this.unsubscribeViewport?.();
      this.control = handle;
      this.unsubscribeViewport = handle?.onBoundsChanged?.(() => {
        if (this.viewportQueued) return;
        this.viewportQueued = true;
        queueMicrotask(() => {
          this.viewportQueued = false;
          const key = JSON.stringify(this.viewport());

          if (this.disposed || key === this.lastViewport) return;
          this.lastViewport = key;
          for (const entry of this.entries.values()) if (entry.session.viewportDependent) void this.load(entry, 'viewport');
        });
      });
    }

    for (const entry of this.entries.values()) {
      if (!entry.started) {
        entry.started = true;
        void this.load(entry, entry.request.forceRefresh ? 'refresh' : 'render');
      }

      const includeLegends = this.basePlan?.config.legend !== 'hidden';

      if (entry.session.metadata && entry.metadataLegends !== includeLegends) void this.loadMetadata(entry, includeLegends);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeViewport?.();
    this.inspection?.abort.abort();
    this.inspection?.close?.();
    this.options.mapContainer.removeEventListener('places-overlay-error', this.onTileError);
    for (const entry of this.entries.values()) this.release(entry);
    this.entries.clear();
    this.issues.clear();
    this.metadata.clear();
    this.status.remove();
    this.legends.remove();
  }

  private async loadMetadata(entry: Entry, includeLegends: boolean, refresh = false): Promise<void> {
    entry.metadataAbort?.abort();
    entry.metadataLegends = includeLegends;
    const abort = new AbortController();

    entry.metadataAbort = abort;
    const cancel = () => abort.abort();

    entry.abort.signal.addEventListener('abort', cancel, { once: true });

    try {
      const metadata = await entry.session.metadata!({ reason: refresh ? 'refresh' : 'render', signal: abort.signal, forceRefresh: refresh || Boolean(entry.request.forceRefresh), viewport: this.viewport(), includeLegends });

      if (!this.owns(entry) || abort.signal.aborted) return;
      this.showStatus(entry.request.id, metadata, 'metadata');
    } catch (error) {
      if (this.owns(entry) && !abort.signal.aborted) this.showStatus(entry.request.id, { status: 'error', message: getErrorMessage(error) }, 'metadata');
    } finally {
      entry.abort.signal.removeEventListener('abort', cancel);
    }
  }

  private viewport(): OverlayViewport | undefined {
    const view = this.control?.getViewState?.();

    if (!view?.bounds.isValid()) return undefined;
    const [[left, bottom], [right, top]] = view.bounds.getLngLatBounds();
    const { west, south, east, north } = viewportBounds(left, bottom, right, top);
    const bounds: Array<[number, number, number, number]> = east < west
      ? [[west, south, 180, north], [-180, south, east, north]]
      : [[west, south, east, north]];

    return { bounds, zoom: view.zoom };
  }

  actions(): SurfaceOverlayAction[] {
    if (this.disposed) return [];

    return [...this.entries.values()].flatMap(entry => (entry.session.actions ?? []).map(action => ({
      key: `${entry.request.id}:${action.id}`, label: action.label, icon: action.icon, run: () => this.load(entry, 'action', action.id),
    })));
  }

  private async load(entry: Entry, reason: 'render' | 'refresh' | 'viewport' | 'action', action?: string): Promise<void> {
    if (!entry.session.load || !this.owns(entry)) return;
    const viewport = this.viewport();

    if (entry.session.viewportDependent && !viewport) return;
    const sequence = ++entry.sequence;

    entry.loadAbort?.abort();
    const abort = new AbortController();

    entry.loadAbort = abort;
    const loading = entry.loading = reason === 'viewport' ? undefined : beginLoading(this.options.host);
    const cancel = () => { abort.abort(); loading?.remove(); };

    if (loading) abort.signal.addEventListener('abort', loading.remove, { once: true });

    entry.abort.signal.addEventListener('abort', cancel, { once: true });

    try {
      const result = await entry.session.load({ resolveTileJson: TileJsonLayerIndex.instance.resolve, reason, ...(action === undefined ? {} : { action }), viewport, signal: abort.signal, forceRefresh: reason === 'refresh' });

      if (!this.owns(entry) || sequence !== entry.sequence) return;
      if (result.outputs) entry.outputs = result.outputs;
      this.showStatus(entry.request.id, { status: 'ready', ...result.metadata });
      if (result.outputs && this.basePlan) this.options.publish(this.compose(this.basePlan, true));
    } catch (error) {
      if (!this.owns(entry) || sequence !== entry.sequence || entry.abort.signal.aborted) return;
      this.showStatus(entry.request.id, { title: entry.request.preset, status: entry.outputs.length ? 'stale' : 'error', message: getErrorMessage(error) });
    } finally {
      loading?.remove();
      if (entry.loading === loading) entry.loading = undefined;
      entry.abort.signal.removeEventListener('abort', cancel);
    }
  }

  private compose(plan: MapRenderPlan, preserveCamera = false): MapRenderPlan {
    for (const id of this.metadata.keys()) if (id.startsWith('raw-overlay:')) this.removeStatus(id);
    const provider = this.options.provider();

    if (!provider) return plan;
    const capabilities = provider.getOverlayCapabilities();
    const overlays: Overlay[] = plan.overlays.filter(overlay => !overlay.source.startsWith('managed-overlay:')).filter((overlay, index) => {
      if (supportsOverlay(capabilities, overlay)) return true;
      this.showStatus(`raw-overlay:${index}`, { status: 'unavailable', message: `This map provider cannot display ${overlay.type} overlays.` });

      return false;
    });

    if (!this.entries.size && overlays.length === plan.overlays.length) return plan;
    const actions = plan.runtime.contextMenuActions.filter(action => !this.ownActions.has(action));

    for (const entry of this.entries.values()) {
      const visible: Overlay[] = [];

      for (const output of entry.outputs) {
        const content = output.content;

        if (!supportsOverlay(capabilities, content)) {
          this.showStatus(entry.request.id, { status: 'unavailable', message: content.type === 'raster-tile' && content.colorRelief ? 'This overlay requires a MapLibre map.' : `This map provider cannot display ${content.type} overlays.` });
          continue;
        }

        const overlay = { ...content, source: `managed-overlay:${entry.request.id}:${output.id}`, boundsPolicy: output.boundsPolicy };

        if (entry.request.style) overlay.style = { ...overlay.style, ...entry.request.style };
        if (entry.request.zoom) overlay.zoom = { ...overlay.zoom, ...entry.request.zoom };
        if (overlay.type === 'geojson' && entry.request.popup) overlay.popup = entry.request.popup;
        overlays.push(overlay);
        if (entry.session.inspect) visible.push(overlay);
      }

      if (!entry.session.inspect) continue;
      const title = this.metadata.get(entry.request.id)?.title ?? entry.request.preset;
      const action: MapContextAction = {
        text: `Inspect ${title}`, icon: '🔎',
        onClick: coordinate => coordinate ? this.inspect(entry, coordinate) : undefined,
        inspection: {
          id: entry.request.id, title,
          visibleAt: (coordinate, zoom) => visible.some(overlay => coversPoint(overlay, coordinate, zoom)),
          render: (coordinate, refresh) => {
            const content = buildPopupContent({ name: title, isLink: false });

            void this.fillInspection(entry, coordinate, content, entry.abort.signal).then(() => {
              if (content.isConnected && this.owns(entry)) refresh();
            });

            return content;
          },
        },
      };

      this.ownActions.add(action);
      actions.push(action);
    }

    return createMapRenderPlan({ ...plan.runtime, contextMenuActions: actions, surfaceKind: plan.surfaceKind, dataState: plan.dataState, places: plan.places, config: plan.config, clusteringEnabled: plan.clusteringEnabled, overlays, camera: preserveCamera ? { kind: 'preserve' } : plan.camera });
  }

  private async inspect(entry: Entry, coordinate: Coordinate): Promise<void> {
    if (!this.owns(entry) || !entry.session.inspect || !this.control?.openOverlayPopup) return;
    this.inspection?.abort.abort();
    this.inspection?.close?.();
    const abort = new AbortController();
    const cancel = () => abort.abort();

    entry.abort.signal.addEventListener('abort', cancel, { once: true });
    const content = buildPopupContent({ name: this.metadata.get(entry.request.id)?.title ?? entry.request.preset, isLink: false });
    this.inspection = { entry, abort, close: this.control.openOverlayPopup(coordinate, content, cancel) };

    try {
      await this.fillInspection(entry, coordinate, content, abort.signal);
    } finally {
      entry.abort.signal.removeEventListener('abort', cancel);
    }
  }

  private async fillInspection(entry: Entry, coordinate: Coordinate, content: HTMLElement, signal: AbortSignal, forceRefresh = false): Promise<void> {
    if (!this.owns(entry) || !entry.session.inspect || signal.aborted) return;
    const body = content.createDiv();
    const retry = () => {
      body.remove();
      return this.fillInspection(entry, coordinate, content, signal, true);
    };
    const loading = beginLoading(body, { independent: true });

    signal.addEventListener('abort', loading.remove, { once: true });
    try {
      const result = await entry.session.inspect({ reason: forceRefresh ? 'refresh' : 'render', coordinate, signal, forceRefresh, viewport: this.viewport() });

      if (signal.aborted || !this.owns(entry)) return;
      body.replaceChildren();
      if (result.status !== 'value') body.createEl('p', { text: result.status === 'no-data' ? 'No data at this location.' : 'Data is unavailable at this location.' });
      if (result.status !== 'value' && result.status !== 'no-data') createRetryButton(body, retry);
      for (const field of result.fields) body.createEl('p', { text: fieldText(field) });
    } catch (error) {
      if (!signal.aborted) {
        body.replaceChildren();
        renderError(body, { title: 'Inspection unavailable', retry, message: getErrorMessage(error) });
      }
    } finally {
      signal.removeEventListener('abort', loading.remove);
      loading.remove();
    }
  }

  private owns(entry: Entry): boolean { return !this.disposed && this.entries.get(entry.request.id) === entry && !entry.abort.signal.aborted; }
  private release(entry: Entry): void {
    if (this.inspection?.entry === entry) { this.inspection.abort.abort(); this.inspection.close?.(); this.inspection = undefined; }
    entry.abort.abort(); entry.loadAbort?.abort(); entry.metadataAbort?.abort(); entry.loading?.remove(); entry.session.dispose?.();
  }
  private removeStatus(id: string): void {
    this.metadata.delete(id);
    this.issues.delete(id);
    this.removeStatusNode(id);
  }

  private removeStatusNode(id: string): void { for (const child of Array.from(this.status.children)) if (child.getAttribute('data-overlay-id') === id) child.remove(); }
  private showStatus(id: string, metadata: OverlayMetadata, channel = 'data', retry?: () => void): void {
    const previous = this.metadata.get(id);

    let issues = this.issues.get(id);

    if (metadata.status === 'error' || metadata.status === 'stale' || metadata.status === 'unavailable') {
      if (!issues) {
        issues = new Map();
        this.issues.set(id, issues);
      }

      issues.set(channel, { ...metadata, retry });
    } else {
      issues?.delete(channel);
    }

    metadata = { ...previous, ...metadata };
    this.removeStatusNode(id);
    this.metadata.set(id, metadata);
    if (this.disposed) return;
    const node = this.status.createDiv({ cls: 'places-overlay-metadata' });

    node.dataset.overlayId = id;

    const entry = this.entries.get(id);
    for (const [key, issue] of issues ?? []) {
      let retry: (() => void | Promise<void>) | undefined;

      if (issue.retry) {
        retry = () => {
          if (this.disposed || this.issues.get(id)?.get(key) !== issue) return;
          issue.retry?.();
          if (this.issues.get(id)?.get(key) === issue) this.showStatus(id, { status: 'ready' }, key);
        };
      } else if (key === 'metadata' && entry?.session.metadata) {
        retry = () => this.loadMetadata(entry, this.basePlan?.config.legend !== 'hidden', true);
      } else if (key === 'data' && issue.status !== 'unavailable') {
        if (entry?.session.load) retry = () => this.load(entry, 'refresh');
        else if (!entry) retry = () => this.registryChanged();
      }

      renderError(node, { title: issue.status === 'stale' ? 'Overlay is stale' : 'Overlay unavailable', message: issue.message, retry });
    }

    for (const field of metadata.fields ?? []) node.createEl('p', { text: fieldText(field) });

    if (!node.childNodes.length) node.remove();
    this.renderLegends();
  }

  private renderLegends(): void {
    this.legends.replaceChildren();
    const position = this.basePlan?.config.legend ?? 'hidden';

    if (this.disposed || position === 'hidden') {
      this.legends.remove();

      return;
    }

    for (const metadata of this.metadata.values()) {
      for (const legend of metadata.legends ?? []) {
        const legendNode = this.legends.createDiv({ cls: 'places-color-legend' });

        legendNode.createEl('strong', { text: `${legend.title}${legend.unit ? ` (${legend.unit})` : ''}` });
        if (legend.kind === 'image') { legendNode.createEl('img', { attr: { src: legend.url, alt: '' } }); legendNode.appendText(legend.label); continue; }
        const entries = legend.kind === 'numeric' ? legend.stops.map(stop => ({ label: String(stop.value), color: stop.color })) : legend.entries;

        if (legend.kind === 'ramp') {
          const scale = legendNode.createDiv({ cls: 'places-overlay-legend-scale' });
          const strip = scale.createDiv({ cls: 'places-overlay-legend-ramp' });

          for (const item of entries) {
            const swatch = strip.createSpan({ attr: { title: item.label } });

            if ('url' in item) swatch.createEl('img', { attr: { src: item.url, alt: item.label } });
            else swatch.style.backgroundColor = item.color;
          }

          const ticks = scale.createDiv({ cls: 'places-overlay-legend-ticks' });
          const count = Math.min(5, entries.length);

          for (let index = 0; index < count; index++) ticks.createSpan({ text: entries[Math.round(index * (entries.length - 1) / Math.max(1, count - 1))].label });
          continue;
        }

        for (const item of entries) {
          const row = legendNode.createSpan({ cls: 'places-overlay-legend-item' });

          if ('url' in item) row.createEl('img', { attr: { src: item.url, alt: '' } });
          else row.createSpan({ cls: 'places-overlay-legend-swatch' }).style.backgroundColor = item.color;
          row.appendText(item.label);
        }
      }
    }

    if (!this.legends.childNodes.length) this.legends.remove();
    else if (position === 'top') this.options.mapContainer.before(this.legends);
    else this.options.mapContainer.after(this.legends);
  }
}
