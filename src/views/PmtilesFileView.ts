import { TERRAIN_ENCODINGS } from 'places-shared/map';
import { editActions } from 'obsidian-file-view/actions';
import { BinaryFileView, type Draft } from 'obsidian-file-view/binary';
import { FileLoad, FilePane, type AcceptsExtension } from 'obsidian-file-view/pane';
import { json } from '@codemirror/lang-json';
import { Notice, stringifyYaml, type TFile, type WorkspaceLeaf } from 'obsidian';
import { archiveTileSize, rasterFormats, readVaultPmtiles, fileRevision } from 'places-shared/obsidian/maplibre';
import { renderError, getErrorMessage } from 'places-shared/utils';
import PlacesPlugin from '../main';
import { resolveMapInput, resolveMapSettings } from '../services/MapSettingsResolver';
import { cleanupMapContainer } from '../services/MapSurfaceCleanup';
import { buildMapSurfacePlan } from '../services/MapSurfacePlan';
import { renderMapSurface } from '../services/MapSurfaceRenderer';
import { TileType, Compression } from 'pmtiles';
import { isArchiveSection, type ArchiveSection, PmtilesBrowser } from './PmtilesBrowser';
import { type Archive } from '../services/PmtilesInspector';
import { parseArchiveMetadata, replaceArchiveMetadata, replaceArchiveCenter } from '../services/PmtilesMetadata';
import { mapPaneOptions } from './MapFilePane';
import { createSourceEditor } from 'obsidian-file-view/editor';
import { createArchiveProperties, createLayerPicker } from './ArchiveProperties';
import { EDITABLE } from '../workers/PmtilesHeader';
import { TRACK_COLOR_BY_MODES } from 'places-shared/track';
import { type ArchiveOptions, archiveCredits, logicalLayers, resolveArchiveOverlays } from '../services/PmtilesMap';
import { beginLoading, MAP_LOADING } from 'places-shared/obsidian/ui';
import { pmtilesVaultUrl } from 'places-shared/overlay';

const drafts = new WeakMap<TFile, Draft<ArchiveSection>>();

export class PmtilesFileView extends BinaryFileView<ArchiveSection> {
  static readonly type = 'places-pmtiles';
  private readonly pane: FilePane;
  private archive?: Archive;
  private readonly archiveLoad: FileLoad;
  private browser?: PmtilesBrowser;
  private section: ArchiveSection = 'metadata';
  private container?: HTMLElement;
  private copy?: () => Promise<void>;

  constructor(leaf: WorkspaceLeaf, override readonly canAcceptExtension: AcceptsExtension) {
    super(leaf);
    this.pane = new FilePane(this, { ...mapPaneOptions, sourceTitle: 'Show archive data' }, () => this.toggleSource());
    this.registerSave(() => this.pane.editing);
    this.addAction('copy', 'Copy map block', () => void this.copy?.().catch(error => new Notice(getErrorMessage(error))));
    this.archiveLoad = new FileLoad(this, {
      title: 'Reload archive',
      load: (file, signal) => this.loadArchive(file, signal),
      reset: reloading => this.clear(reloading),
      error: error => renderError(this.pane.host, { title: 'Could not open archive', message: getErrorMessage(error) }),
      canReload: () => {
        if (this.dirty) new Notice('Unsaved changes. Archive reload skipped.');
        return !this.dirty && !this.saving;
      },
    });
  }

  getViewType(): string { return PmtilesFileView.type; }
  override getIcon(): string { return 'map'; }

  override onload(): void {
    super.onload();
    this.registerEvent(this.app.vault.on('rename', file => {
      if (file === this.file) this.archiveLoad.reload();
    }));
  }

  private toggleSource(): void {
    if (!this.archive || this.saving) return;
    if (this.pane.editing && this.dirty) {
      new Notice('Save or cancel changes.');

      return;
    }
    if (this.pane.editing) {
      this.remember(this.section, this.pane.editor);
      this.browser?.reset();
      this.pane.reset();
      this.state = { kind: 'viewing' };
      this.browser = undefined;

      return;
    }
    this.createMetadataEditor(this.archive);
    this.pane.showSource(true);
  }

  private createMetadataEditor(archive: Archive): void {
    const source = this.pane.source;
    const bar = source.createDiv('ofv-toolbar places-archive-editor-bar');
    const select = bar.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Archive section' } });

    const status = bar.createSpan({ attr: { role: 'status' } });
    const actions = editActions(bar, 'Save');
    const { primary: save, cancel } = actions;
    const editing = (dirty: boolean) => { this.state = { kind: 'editing', dirty, save }; };

    editing(false);
    const clearEditor = () => {
      this.remember(this.section, this.pane.editor);
      this.pane.editor?.destroy();
      this.pane.editor = undefined;
    };
    const browser = this.browser = new PmtilesBrowser({ archive, select, status, source, clearEditor, display: value => {
      this.pane.editor = createSourceEditor(source, { content: JSON.stringify(value, (_: string, item: unknown) => typeof item === 'bigint' ? item.toString() : item, 2), language: json() });
    } });
    const file = this.openedFile;
    const draft = file && drafts.get(file);

    if (draft) this.section = draft.section;
    if (Array.from(select.options).some(option => option.value === this.section)) select.value = this.section;
    const editable = () => archive.header.specVersion === 3 && (select.value === 'header' ||
      (select.value === 'metadata' && archive.metadata.ok &&
      [Compression.Gzip, Compression.None].includes(archive.header.internalCompression)));
    const update = (conflict = false) => {
      select.disabled = this.dirty || this.saving;
      actions.group.hidden = !editable() && !this.dirty && !this.saving;
      actions.update(this.dirty && !this.saving, editable() && !conflict);
    };
    const show = () => {
      clearEditor();
      browser.reset();
      if (!isArchiveSection(select.value)) return;
      this.section = select.value;
      update();
      const header = select.value === 'header';

      if (this.section !== 'header' && this.section !== 'metadata') {
        browser.show(this.section);

        return;
      }
      const restore = draft?.section === this.section ? draft : undefined;

      if (!header && !archive.metadata.ok && !restore) {
        renderError(status, { title: 'Could not read metadata', message: archive.metadata.error });
        return;
      }
      const canonical = JSON.stringify(header ? archive.header : archive.metadata.ok ? archive.metadata.value : {}, null, 2);
      const saved = !restore && editable() ? this.snapshot(this.section, canonical, value => JSON.stringify(JSON.parse(value), null, 2)) : undefined;
      const text = saved?.text ?? canonical;
      const hint = header ? 'Editable fields: ' + EDITABLE.join(', ') : '';
      const conflict = restore && restore.revision !== this.revision;
      const changed = () => {
        editing(conflict || this.pane.editor?.state.sliceDoc() !== text);
        status.setText(conflict ? 'Archive changed. Copy edits before canceling.' : this.dirty ? 'Unsaved changes' : hint);
        update(conflict);
      };

      this.pane.editor = createSourceEditor(source, {
        content: restore?.text ?? text, onChange: editable() ? changed : undefined, language: json(), snapshot: saved,
      });
      if (restore) {
        if (file) drafts.delete(file);
        this.revision = restore.revision;
        changed();
      } else status.setText(editable() ? hint : 'Read-only');
    };

    select.addEventListener('change', show);
    cancel.addEventListener('click', () => {
      this.forget(this.section);
      editing(false);
      this.archiveLoad.reload();
    });
    save.addEventListener('click', () => {
      const file = this.file;
      const editor = this.pane.editor;

      if (!file || !editor || !this.dirty || this.saving) return;
      this.state = { kind: 'saving' };
      editor.dom.inert = true;
      update();
      status.setText('Saving...');
      void this.saveSection(file, archive, editor.state.sliceDoc()).then(() => {
        if (this.archive !== archive) return;
        editing(false);
        this.remember(this.section, editor);
        this.archiveLoad.reload();
      }).catch(error => {
        if (this.archive !== archive) return;
        editing(true);
        editor.dom.inert = false;
        status.empty();
        renderError(status, { title: 'Could not save archive', message: getErrorMessage(error) });
        update();
      });
    });
    show();
  }

  private async saveSection(file: TFile, archive: Archive, text: string): Promise<void> {
    const revision = this.revision;
    const metadata = this.section === 'header' ? undefined : parseArchiveMetadata(text, archive.header.tileType);
    if (file.stat.size >= 64 * 1024 * 1024) {
      const size = Math.ceil(file.stat.size / 1048576);

      new Notice(`Reading ${size} MiB${metadata ? ' and rebuilding the archive' : ''}.`);
    }
    await this.writeBinary(file, () => this.archive === archive && revision === fileRevision(file), data =>
      metadata ? replaceArchiveMetadata(data, archive.metadata.ok && archive.metadata.value, metadata)
        : replaceArchiveCenter(data, archive.header, text));
    const draft = drafts.get(file);

    if (draft?.text === text && draft.revision === revision) drafts.delete(file);
  }

  private clear(reloading: boolean): void {
    if (!reloading) this.forget();
    if ((this.dirty || this.saving) && this.openedFile && this.pane.editor) {
      drafts.set(this.openedFile, { section: this.section, revision: this.revision, text: this.pane.editor.state.sliceDoc() });
      new Notice('Archive draft kept in memory.');
    }
    this.openedFile = undefined;
    this.archive?.release();
    this.browser?.reset();
    this.browser = undefined;
    this.copy = undefined;
    if (this.container) cleanupMapContainer(this.container);
    this.container = undefined;
    this.archive = undefined;
    this.state = { kind: 'viewing' };
    this.pane.reset(reloading);
    this.pane.host.empty();
  }

  override onUnloadFile(): Promise<void> {
    this.archiveLoad.clear();

    return Promise.resolve();
  }

  override onLoadFile(file: TFile): Promise<void> {
    return this.archiveLoad.open(file);
  }

  private async loadArchive(file: TFile, signal: AbortSignal): Promise<void> {
    this.revision = fileRevision(file);
    this.openedFile = file;
    const loading = beginLoading(this.pane.host, MAP_LOADING);

    signal.addEventListener('abort', loading.remove, { once: true });
    const archive = await readVaultPmtiles(this.app, file.path).finally(() => {
      signal.removeEventListener('abort', loading.remove);
      loading.remove();
    });

    if (signal.aborted) return archive.release();
    this.archive = archive;
    this.showArchive(file, archive, signal);
    if (this.pane.shouldRestoreSource || (drafts.has(file) && !this.pane.editing)) this.toggleSource();
  }

  private showArchive(file: TFile, archive: Archive, signal: AbortSignal): void {
    const { header, layers, markerLayers, attribution } = archive;
    const mapProvider = [PlacesPlugin.resolveMapProvider(), ...PlacesPlugin.getAllMapProviders()]
      .find(id => PlacesPlugin.getMapProvider(id)?.getRendererCapabilities?.().localVectorTiles);

    const pane = this.pane.host;
    const bar = pane.createDiv('places-archive-bar');
    const { row, detail } = createArchiveProperties(bar);

    detail('Zoom', `${header.minZoom}–${header.maxZoom}`);
    detail('Tiles', header.numAddressedTiles);
    detail('Unique tiles', header.numTileContents);
    detail('Tile compression', Compression[header.tileCompression] ?? 'Unknown');
    detail('Directory compression', Compression[header.internalCompression] ?? 'Unknown');
    detail('Version', header.specVersion);
    detail('Size', `${file.stat.size.toLocaleString()} bytes`);
    detail('Bounds', `${header.minLon}, ${header.minLat}, ${header.maxLon}, ${header.maxLat}`);
    detail('Tile type', TileType[header.tileType] ?? String(header.tileType));
    if (layers.length) detail(layers.length === 1 ? 'Source layer' : 'Source layers', layers.map(l => l.id));
    const credits = archiveCredits(attribution);

    if (credits.length) detail('Attribution', credits.join('; '));
    if (!header.numAddressedTiles && !header.tileDataLength) {
      renderError(pane, { title: 'Empty archive', message: 'This archive contains no tiles.' });
      return;
    }
    if (!mapProvider) {
      renderError(pane, { title: 'Could not show map', message: 'No enabled map provider supports PMTiles.' });
      return;
    }
    const raster = rasterFormats.has(header.tileType);
    const visible = new Set(layers.map(layer => layer.id));
    const settings = { mapProvider, initialCenter: `${header.centerLat}, ${header.centerLon}`,
      initialZoom: Math.max(header.minZoom, Math.min(header.maxZoom, header.centerZoom)) };
    const display = row.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Archive display' } });
    display.createEl('option', { value: 'overlay', text: 'Overlay' });
    display.createEl('option', { value: 'basemap', text: 'Basemap' });
    const displayKey = 'places.pmtiles.display';
    if (this.app.loadLocalStorage(displayKey) === 'basemap') display.value = 'basemap';
    const colors = row.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Line color' } });

    colors.createEl('option', { value: '', text: 'Saved color' });
    for (const label of TRACK_COLOR_BY_MODES) {
      const key = 'stroke-' + label;

      if (layers.some(layer => layer.fields[key])) colors.createEl('option', { value: key, text: label === 'none' ? 'Single color' : label[0].toUpperCase() + label.slice(1) });
    }
    colors.hidden = colors.length <= 2;
    const handle = () => this.container && PlacesPlugin.getMapProvider(mapProvider)?.getMapControlHandle?.(this.container);
    const update = () => handle()?.setArchiveVisibility?.(visible, colors.value || undefined);

    colors.addEventListener('change', update);
    if (!raster && layers.length > 1) createLayerPicker(row, visible, update);
    const options: ArchiveOptions = {};
    const draw = async (): Promise<void> => {
      if (signal.aborted) return;
      this.copy = undefined;
      const camera = handle()?.getViewState?.();
      if (this.container) {
        cleanupMapContainer(this.container);
        this.container.remove();
      }
      const mapContainer = this.container = pane.createDiv('places-map-container');
      const isStale = () => signal.aborted || this.container !== mapContainer;

      try {
        const offline = display.value === 'basemap';
        const local = offline ? { ...settings, basemap: 'none' } : settings;
        const { blockPatch } = resolveMapInput({ settings: local });
        const resolved = resolveMapSettings({ providerName: mapProvider, rawBlockSettings: local, blockPatch, warnings: [], placeCount: 0 });
        const overlays = resolveArchiveOverlays(file.path, pmtilesVaultUrl(file.path), archive, options);
        const { plan } = buildMapSurfacePlan({
          surfaceKind: 'other', resolved,
          camera: camera ? { kind: 'explicit', center: [camera.center.longitude, camera.center.latitude], zoom: camera.zoom } : undefined,
          places: [], overlays, source: { path: file.path }, isStale,
          fullResolutionZoom: markerLayers.length > 1 ? header.minZoom + 2 : undefined,
        });
        await renderMapSurface({ host: pane, mapContainer, height: '100%', sourcePath: file.path,
          providerName: mapProvider, renderPlan: plan, onRerenderRequested: draw });

        if (isStale()) return;
        update();
        this.copy = async () => {
          if (layers.length && !visible.size) throw new Error('Select a layer before copying the map.');
          const view = handle()?.getViewState?.();
          const selected = layers.filter(l => visible.has(l.id)).map(l => l.id);
          const selection = selected.length === layers.length && !colors.value ? {}
            : selected.length === 1 && logicalLayers(archive).length === layers.length ? { sourceLayer: selected[0] } : { sourceLayers: selected };
          const simple = offline && selected.length === layers.length && !colors.value &&
            (!raster || (options.layerType === 'raster' && options.style?.opacity === 1 && options.tileSize === await archiveTileSize(archive)));
          const block = stringifyYaml({ ...local,
            ...(view ? { initialZoom: view.zoom, initialCenter: `${view.center.latitude}, ${view.center.longitude}` } : {}),
            ...(simple ? { basemap: file.path } : { overlays: [{ path: file.path, ...options, ...selection, ...(colors.value ? { colorField: colors.value } : {}) }] }),
          });
          const clipboard = this.contentEl.ownerDocument.defaultView?.navigator.clipboard;

          if (!clipboard) throw new Error('No clipboard access.');
          await clipboard.writeText('```places\n' + block + '\n```');
          new Notice('Map block copied.');
        };
      } catch (error) {
        if (!isStale()) renderError(mapContainer, { title: 'Could not show map', message: getErrorMessage(error) });
      }
    };

    display.addEventListener('change', () => {
      this.app.saveLocalStorage(displayKey, display.value);
      void draw();
    });
    if (!raster) return void draw();
    const select = (label: string, choices: string[]) => {
      const input = row.createEl('select', { cls: 'dropdown', attr: { 'aria-label': label, title: label } });

      for (const text of choices) input.createEl('option', { text, value: text.toLowerCase() });
      return input;
    };
    const mode = select('Rendering', ['Raster', 'Hillshade']);
    const encoding = select('Elevation encoding', TERRAIN_ENCODINGS.map(value => value[0].toUpperCase() + value.slice(1)));
    const size = select('Tile size', ['256', '512']);
    const opacity = row.createEl('input', { attr: { type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': 'Opacity', title: 'Opacity' } });
    const info = archive.metadata.ok ? archive.metadata.value : {};

    opacity.value = '1';
    opacity.addEventListener('input', () => {
      const value = Number(opacity.value);
      options.style = { opacity: value };
      handle()?.setArchiveOpacity?.(value);
    });
    encoding.hidden = true;
    encoding.value = TERRAIN_ENCODINGS.find(value => value === info.encoding) ?? TERRAIN_ENCODINGS[0];
    const refresh = () => {
      options.layerType = mode.value === 'hillshade' ? 'hillshade' : 'raster';
      encoding.hidden = options.layerType === 'raster';
      if (encoding.hidden) delete options.encoding;
      else options.encoding = encoding.value;
      options.tileSize = Number(size.value);
      options.style = { opacity: Number(opacity.value) };
      const control = handle();
      if (!control?.setArchiveRaster || !this.copy) return void draw();
      const [overlay] = resolveArchiveOverlays(file.path, pmtilesVaultUrl(file.path), archive, options);
      if (overlay.type === 'raster-tile') void control.setArchiveRaster(overlay).catch(error => new Notice(getErrorMessage(error)));
    };
    const setup = async () => {
      const pixels = await archiveTileSize(archive);
      if (signal.aborted) return;
      detail('Tile dimensions', pixels + ' × ' + pixels);
      size.value = String(pixels);
      for (const input of [mode, encoding, size]) input.addEventListener('change', refresh);
      refresh();
    };

    void setup().catch(error => {
      if (!signal.aborted) renderError(pane, { title: 'Could not read image size', message: getErrorMessage(error) });
    });
  }
}
