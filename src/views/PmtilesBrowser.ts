import { TileType } from 'pmtiles';
import type { InspectorLayer } from '../services/PmtilesInspector';
import { rasterFormats } from 'places-shared/obsidian/maplibre';
import { getErrorMessage, renderError } from 'places-shared/utils';
import { canDecodeTiles, PAGE_SIZE, tilePage, featurePage, tileAddressId, tileBytes, vectorLayers, type Archive, type Tile } from '../services/PmtilesInspector';

const sections = { metadata: 'Metadata', header: 'Header', features: 'Features', layers: 'Layers', images: 'Images', tiles: 'Tiles' };
export type ArchiveSection = keyof typeof sections;
type TileSection = Exclude<ArchiveSection, 'metadata' | 'header'>;
type Cursor = { kind: 'page'; index: number } | { kind: 'exact'; id: number };

export function isArchiveSection(value: string): value is ArchiveSection {
  return Object.prototype.hasOwnProperty.call(sections, value);
}

interface Options {
  archive: Archive;
  select: HTMLSelectElement;
  source: HTMLElement;
  status: HTMLElement;
  clearEditor(): void;
  display: (value: unknown) => void;
}

function dropdown(parent: HTMLElement, label: string): HTMLSelectElement {
  return parent.createEl('select', { cls: 'dropdown', attr: { 'aria-label': label } });
}

function addressOf({ z, x, y }: Tile): string {
  return `${z}/${x}/${y}`;
}

export class PmtilesBrowser {
  private controller?: AbortController;
  private url?: string;
  private readonly starts = [0];
  private retry?: () => void;
  private cursor: Cursor = { kind: 'page', index: 0 };
  private selection = 0;
  private readonly controls: HTMLElement;
  private readonly image: HTMLImageElement;

  constructor(private readonly options: Options) {
    const { archive, select, source } = options;

    this.controls = source.createDiv('ofv-toolbar places-archive-editor-bar');
    this.image = source.createEl('img', { cls: 'places-archive-preview' });
    this.image.addEventListener('error', () => {
      if (!this.image.hidden) this.error('Could not display this tile.');
    });
    this.reset();
    const { tileType } = archive.header;
    const add = (value: ArchiveSection) => select.createEl('option', { value, text: sections[value] });

    add('metadata');
    add('header');
    if (canDecodeTiles(archive)) {
      if (tileType === TileType.Mvt || tileType === TileType.Mlt) {
        add('features');
        add('layers');
      } else if (rasterFormats.has(tileType)) add('images');
    }
    add('tiles');
  }

  private error(message: string): void {
    this.options.status.empty();
    renderError(this.options.status, { title: 'Could not read tile', message, retry: this.retry });
  }

  private stop(): void {
    this.retry = undefined;
    this.controller?.abort();
    this.image.hidden = true;
    this.image.removeAttribute('src');
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  reset(): void {
    this.stop();
    this.controls.empty();
    this.controls.hidden = true;
    this.options.status.empty();
  }

  private run(task: (signal: AbortSignal) => Promise<void>): void {
    this.stop();
    this.options.clearEditor();
    this.options.status.setText('Reading tiles...');
    this.controller = new AbortController();
    const { signal } = this.controller;

    this.retry = () => { if (!signal.aborted) this.run(task); };
    void task(signal).catch(error => {
      if (!signal.aborted) this.error(getErrorMessage(error));
    });
  }

  show(section: TileSection): void {
    this.controls.hidden = false;
    this.controls.empty();
    const groups = dropdown(this.controls, 'Tile page');
    const address = this.controls.createEl('input', { placeholder: 'z/x/y', attr: { 'aria-label': 'Tile address', size: '14' } });

    groups.addEventListener('change', () => {
      this.cursor = { kind: 'page', index: Number(groups.value) };
      this.selection = 0;
      this.show(section);
    });
    address.addEventListener('keydown', event => {
      if (event.key === 'Enter') address.blur();
    });
    address.addEventListener('change', () => {
      try {
        const value = address.value.trim();

        this.cursor = value ? { kind: 'exact', id: tileAddressId(value) } : { kind: 'page', index: 0 };
        this.selection = 0;
        this.show(section);
      } catch (error) {
        this.error(getErrorMessage(error));
      }
    });
    this.run(signal => this.load(section, groups, address, signal));
  }

  private async load(section: TileSection, groups: HTMLSelectElement, address: HTMLInputElement, signal: AbortSignal): Promise<void> {
    const { cursor, starts, options } = this;
    const exact = cursor.kind === 'exact';
    const { rows, next } = await tilePage(options.archive, signal, exact ? cursor.id : starts[cursor.index], exact);

    signal.throwIfAborted();
    if (!exact && next !== undefined) starts[cursor.index + 1] = next;
    starts.forEach((_, i) => groups.createEl('option', { text: 'Tile page ' + (i + 1), value: String(i) }));
    if (exact) groups.createEl('option', { text: 'Selected tile', value: 'exact' });
    groups.value = exact ? 'exact' : String(cursor.index);
    groups.hidden = groups.length <= 1;
    address.hidden = section !== 'tiles' && starts.length === 1 && !exact;
    if (!rows.length) {
      options.status.setText(exact ? 'Tile not found.' : 'No tiles.');
      return;
    }
    if (exact) address.value = addressOf(rows[0]);
    options.status.empty();
    if (section === 'tiles') return options.display(rows);
    const tiles = dropdown(this.controls, 'Tile');
    const detail = this.controls.createDiv('places-archive-layer');

    for (const tile of rows) tiles.createEl('option', { text: addressOf(tile) });
    tiles.selectedIndex = this.selection;
    tiles.disabled = rows.length === 1;
    tiles.addEventListener('change', () => {
      this.selection = tiles.selectedIndex;
      detail.empty();
      this.run(current => this.displayTile(section, rows[this.selection], detail, current));
    });
    await this.displayTile(section, rows[this.selection], detail, signal);
  }

  private async displayTile(section: Exclude<TileSection, 'tiles'>, tile: Tile, detail: HTMLElement, signal: AbortSignal): Promise<void> {
    const { archive, display, status } = this.options;

    if (section === 'images') {
      const data = await tileBytes(archive, tile, signal);

      signal.throwIfAborted();
      status.empty();
      this.url = URL.createObjectURL(new Blob([data], { type: rasterFormats.get(archive.header.tileType)?.mime }));
      this.image.src = this.url;
      this.image.hidden = false;
      this.image.alt = 'Tile ' + addressOf(tile);
      return;
    }
    const layers = Object.values(await vectorLayers(archive, tile, signal));

    signal.throwIfAborted();
    status.empty();
    switch (section) {
      case 'layers': return display(layers.map(({ name, version, extent }) => ({ name, version, extent })));
      case 'features': return this.showFeatures(layers, detail);
      default: return section satisfies never;
    }
  }

  private showFeatures(layers: InspectorLayer[], detail: HTMLElement): void {
    if (!layers.length) return this.options.status.setText('No layers in this tile.');
    const picker = dropdown(detail, 'Layer');

    for (const layer of layers) picker.createEl('option', { text: layer.name });
    picker.hidden = layers.length === 1;
    const pages = dropdown(detail, 'Feature page');
    const showPage = () => {
      this.options.clearEditor();
      this.options.display(featurePage(layers[picker.selectedIndex], Number(pages.value)));
    };
    const showLayer = () => {
      const layer = layers[picker.selectedIndex];

      pages.empty();
      for (let i = 0; i < layer.length; i += PAGE_SIZE) {
        const end = Math.min(i + PAGE_SIZE, layer.length);

        pages.createEl('option', { text: `Page ${i / PAGE_SIZE + 1} (${i + 1}–${end})`, value: String(i) });
      }
      pages.hidden = pages.length <= 1;
      showPage();
    };

    pages.addEventListener('change', showPage);
    picker.addEventListener('change', showLayer);
    showLayer();
  }
}
