import { EditableFileView, type TFile, type WorkspaceLeaf } from 'obsidian';
import { SourceFileView } from 'obsidian-file-view';
import { FileLoad, FilePane, type AcceptsExtension } from 'obsidian-file-view/pane';
import { xml } from '@codemirror/lang-xml';
import { json } from '@codemirror/lang-json';
import { mapPaneOptions } from './MapFilePane';
import { convertOverlaySourceToGeoJson, convertTrackDocumentToGeoJson, decodeFitMessages, FitParser, type FitMessage } from 'places/core';
import { getErrorMessage } from 'places-shared/utils';
import { readTrackFileContent } from '../services/TrackFileReader';
import { TrackFileMap } from './TrackFileMap';
import { createSourceEditor } from 'obsidian-file-view/editor';
import { decodedFitSource } from './TrackSource';

export class TrackTextFileView extends SourceFileView {
  static readonly type = 'places-track-text';
  private readonly map: TrackFileMap;

  constructor(leaf: WorkspaceLeaf, override readonly canAcceptExtension: AcceptsExtension) {
    super(leaf, mapPaneOptions);
    this.map = new TrackFileMap(this.pane.host, this.app);
  }

  getViewType(): string { return TrackTextFileView.type; }

  protected override language() {
    return this.file?.extension.toLowerCase() === 'gpx' ? xml() : json();
  }

  protected override clearPreview(): void { this.map.clear(); }

  protected renderPreview(source: string): void {
    if (!this.file) return;
    try {
      const format = this.file.extension.toLowerCase() === 'gpx' ? 'gpx' : 'geojson';
      const { geojson } = convertOverlaySourceToGeoJson(source, format, { deferTrackData: true });

      if (!geojson.features.length) throw new Error('No geographic features found.');
      this.map.show(this.file, geojson);
    } catch (error) {
      this.addEditSourceButton(this.map.error(getErrorMessage(error)));
    }
  }
}

export class FitFileView extends EditableFileView {
  static readonly type = 'places-fit';
  private readonly pane: FilePane;
  private messages: FitMessage[] = [];
  private readonly trackLoad: FileLoad;
  private readonly map: TrackFileMap;

  constructor(leaf: WorkspaceLeaf, override readonly canAcceptExtension: AcceptsExtension) {
    super(leaf);
    this.pane = new FilePane(this, { ...mapPaneOptions, sourceTitle: 'Show decoded data' }, () => this.toggle());
    this.map = new TrackFileMap(this.pane.host, this.app);
    this.trackLoad = new FileLoad(this, {
      title: 'Reload track',
      load: (file, signal) => this.loadTrack(file, signal),
      reset: reloading => {
        this.map.clear();
        this.pane.reset(reloading);
        this.messages = [];
      },
      error: error => this.map.error(getErrorMessage(error)),
    });
  }

  getViewType(): string { return FitFileView.type; }

  override onLoadFile(file: TFile): Promise<void> {
    return this.trackLoad.open(file);
  }

  private async loadTrack(file: TFile, signal: AbortSignal): Promise<void> {
    const data = await readTrackFileContent(this.app, file);

    if (signal.aborted || typeof data === 'string') return;
    this.messages = decodeFitMessages(data);
    const model = FitParser.modelFromMessages(this.messages);
    const { geojson } = convertTrackDocumentToGeoJson(model, { deferTrackData: true });

    if (geojson.features.length) this.map.show(file, geojson);
    else this.map.error('No GPS positions in this file.');
    if (this.pane.shouldRestoreSource || !geojson.features.length) this.toggle();
  }

  private toggle(): void {
    if (!this.messages.length) return;
    this.pane.editor ??= createSourceEditor(this.pane.source, { content: decodedFitSource(this.messages), language: json() });
    this.pane.showSource(!this.pane.editing);
  }

  override onUnloadFile(): Promise<void> {
    this.trackLoad.clear();

    return Promise.resolve();
  }
}
