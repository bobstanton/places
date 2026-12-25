import type { FeatureCollection } from 'geojson';
import { availableFields, prepareArchiveFields } from '../services/ArchiveFields';
import { includeThumbnails, picturePlaces } from '../services/ArchiveThumbnails';
import { openPmtilesWorker } from '../services/PmtilesWorker';
import { App, Modal, Notice, Setting, normalizePath } from 'obsidian';
import { downloadOrCopy, ensureVaultFolder, getAvailableVaultPath } from 'places-shared/obsidian/utils';
import type { MapViewState } from 'places-shared/services';
import { getErrorMessage, renderError } from 'places-shared/utils';
import type { ArchivePoint } from '../workers/MapArchive';
import { type AreaBounds, areaTileEstimate, validateZoomRange } from '../workers/PmtilesMessages';

interface ExportSource {
  name: string;
  path?: string;
  data: FeatureCollection;
  points: ArchivePoint[];
  camera?: MapViewState;
}

export class PmtilesExportModal extends Modal {
  private task?: AbortController;

  constructor(app: App, private readonly source: ExportSource) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle('Export to PMTiles');
    const source = this.source;
    const folder = source.path?.slice(0, source.path.lastIndexOf('/') + 1) ?? '';
    const filename = source.name + '.pmtiles';
    let path = getAvailableVaultPath(this.app, folder + filename);
    let saveToVault = false;
    let visible = false;
    let includePaths = false;
    let pictures = false;
    let request: ReturnType<typeof openPmtilesWorker>;
    let areaBounds: AreaBounds[] = [];
    let busy = false;
    let min = '9', max = '15';
    const content = this.contentEl;
    const bounds = source.camera?.bounds;
    const lines = { type: 'FeatureCollection' as const, features: source.data.features.filter(f => f.geometry.type !== 'Point') };
    const available = availableFields(source.points, lines);
    const extra = new Set<string>();
    let group = '';
    const count = content.createEl('p');
    const estimate = content.createEl('p');
    const updateEstimate = () => {
      const z = Number(max);
      const total = areaBounds.length && Number.isInteger(z) && z >= 0 && z <= 22 ? areaTileEstimate(areaBounds, z) : 0;

      estimate.hidden = !total;
      estimate.setText(`Area bounds cover about ${total.toLocaleString()} tiles at zoom ${z}.`);
    };
    const update = async () => {
      if (busy) return;
      this.task?.abort();
      this.task = new AbortController();
      const { signal } = this.task;

      count.setText('Preparing features...');
      status.empty();
      submit.setDisabled(true);
      try {
        request = openPmtilesWorker(signal);
        if (!request) throw new Error('Cannot start PMTiles export.');
        const data = prepareArchiveFields(source.points, lines, extra, group);
        const selected = pictures && visible && bounds ? data.points.filter(p => bounds.contains(p.latitude, p.longitude)) : data.points;
        const markers = pictures ? await includeThumbnails(this.app, selected, content, signal) : { points: selected };

        if (signal.aborted) return;
        const result = await request({ kind: 'prepare', data: data.lines, ...markers, includePaths, extra: [...extra],
          bounds: visible ? bounds?.getLngLatBounds() : undefined });

        if (signal.aborted || result.kind !== 'ready') return;
        const { points, tracks, areas } = result;
        const label = (n: number, name: string) => n.toLocaleString() + ' ' + name + (n === 1 ? '' : 's');

        count.setText([label(points, 'point'), label(tracks, 'track'), label(areas, 'area')].join(', '));
        areaBounds = result.areaBounds;
        updateEstimate();
        submit.setDisabled(!points && !tracks && !areas);
      } catch (error) {
        if (!signal.aborted) fail(getErrorMessage(error));
      }
    };

    if (bounds) new Setting(content).setName('Coverage').addDropdown(drop => drop.addOption('loaded', 'All loaded features')
      .addOption('bounds', 'Current map bounds').onChange(value => { visible = value === 'bounds'; void update(); }));
    if (available.group.length) new Setting(content).setName('Group points by').setDesc('Create a source layer for each distinct value and include the field in the export.').addDropdown(drop => {
      drop.addOption('', 'Single layer');
      for (const key of available.group) drop.addOption(key, key);
      drop.onChange(value => { group = value; void update(); });
    });
    if (available.extra.length) {
      const fields = content.createEl('details');

      fields.createEl('summary', { text: 'Additional fields' });
      for (const key of available.extra) new Setting(fields).setName(key).addToggle(toggle => toggle.setValue(false).onChange(value => {
        if (value) extra.add(key);
        else extra.delete(key);
        void update();
      }));
    }
    if (lines.features.some(feature => feature.properties?._placesTrackPath)) {
      new Setting(content).setName('Include note paths for chart linking').addToggle(toggle =>
        toggle.setValue(false).onChange(value => { includePaths = value; void update(); }));
    }
    if (source.points.some(point => picturePlaces.has(point))) {
      new Setting(content).setName('Include vault image thumbnails').addToggle(toggle =>
        toggle.setValue(false).onChange(value => { pictures = value; void update(); }));
    }
    new Setting(content).setName('Minimum zoom').addText(text => text.setValue(min).onChange(value => min = value));
    new Setting(content).setName('Maximum zoom').addText(text => text.setValue(max).onChange(value => { max = value; updateEstimate(); }));
    const destinationSetting = new Setting(content).setName('Save to vault');
    const pathSetting = new Setting(content).setName('Vault path').addText(text => text.setValue(path).onChange(value => path = value.trim()));

    pathSetting.settingEl.hide();
    destinationSetting.addToggle(toggle => toggle.setValue(false).onChange(value => {
      saveToVault = value;
      pathSetting.settingEl.toggle(value);
    }));
    const status = content.createEl('p');

    status.setAttribute('role', 'status');
    const fail = (message: string) => {
      status.empty();
      renderError(status, { title: 'Could not export archive', message });
    };
    const controls = Array.from(content.querySelectorAll('input, select, .checkbox-container'));
    const submit = new Setting(content);
    submit.addButton(button => button.setButtonText('Export').setCta().onClick(async () => {
      if (!request || !this.task || busy) return;
      const { signal } = this.task;
      const minZoom = min.trim() ? Number(min) : NaN, maxZoom = max.trim() ? Number(max) : NaN;

      try {
        validateZoomRange(minZoom, maxZoom);
      } catch (error) {
        return fail(getErrorMessage(error));
      }
      let destination: string | undefined;

      if (saveToVault) {
        if (!path || /(^|[\\/])\.\.?([\\/]|$)|^[/\\]|[:*?"<>|]/.test(path)) return fail('Enter a vault path.');
        destination = normalizePath(/\.pmtiles$/i.test(path) ? path : path + '.pmtiles');
        if (this.app.vault.getAbstractFileByPath(destination)) return fail('File already exists.');
      }
      busy = true;
      for (const control of controls) control.setAttribute('inert', '');
      button.setDisabled(true);
      try {
        const result = await request({ kind: 'export', minZoom, maxZoom, zoom: source.camera?.zoom ?? 12 },
          zoom => status.setText(`Building zoom ${zoom} of ${maxZoom}...`));

        if (signal.aborted || result.kind !== 'done') return;
        const data = result.buffer;

        status.setText('Saving archive...');
        if (destination) {
          await ensureVaultFolder(this.app, destination);
          signal.throwIfAborted();
          await this.app.vault.createBinary(destination, data);
          new Notice(`Saved ${destination}`);
        } else {
          await downloadOrCopy({ app: this.app, content: data, filename, mimeType: 'application/vnd.pmtiles' });
        }
        this.close();
      } catch (error) {
        if (!signal.aborted) fail(getErrorMessage(error));
      } finally {
        busy = false;
        for (const control of controls) control.removeAttribute('inert');
        button.setDisabled(false);
      }
    }));
    void update();
  }

  override onClose(): void {
    this.task?.abort();
    this.contentEl.empty();
  }
}
