import { beginLoading, MAP_LOADING } from 'places-shared/obsidian/ui';
import { watchNavigation } from 'obsidian-file-view/pane';
import { FileView, MarkdownRenderChild, MarkdownView, Notice, TFile, type App, type HeadingCache, type Menu, type Plugin, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { mapNoteProperties, resolveSettingsNoteProperties } from '../services/NoteProperties';
import { parseCodeBlock, resolveSettingsParameters } from 'places/core';
import { getErrorMessage, isRecord, nextSharedSequence, renderError } from 'places-shared/utils';
import type { MapParameterContext } from '../services/ParameterScopes';
import { mapBlocks, type NoteMapBlock } from '../code-block-processor/MapBlockViewport';

type RenderMap = (source: string, host: HTMLElement, ctx: MapParameterContext, language: NoteMapBlock['language']) => void | Promise<void>;
const viewType = 'places-note-map';
export const MAP_VIEW_LABEL = 'Map view';
const NOTE_VIEW_LABEL = 'Note view';
const returnPositions = new WeakMap<WorkspaceLeaf, { file: TFile; top: number }>();

export async function openNoteMap(app: App, path: string, line?: number, leaf = app.workspace.getLeaf(false)): Promise<void> {
  const file = app.vault.getFileByPath(path);

  if (!file) return;
  const view = leaf.view;
  let scrollTop: number | undefined;

  if (view instanceof MarkdownView && view.file === file) {
    if (view.getMode() === 'source') {
      line ??= view.editor.getCursor().line;
      scrollTop = view.editor.getScrollInfo().top;
    }

    await view.save();
  }
  const blocks = mapBlocks(await app.vault.cachedRead(file));
  const block = blocks.find(b => line !== undefined && b.line <= line && line <= b.lineEnd) ?? blocks[0];

  if (!block) {
    new Notice('This note has no places map.');

    return;
  }

  await leaf.setViewState({ type: viewType, active: true, state: { file: file.path, line: block.line, signature: block.signature } });
  if (scrollTop) returnPositions.set(leaf, { file, top: scrollTop });
}

export function registerNoteMapView(plugin: Plugin, render: RenderMap): void {
  const { app } = plugin;

  plugin.registerView(viewType, leaf => new NoteMapView(leaf, render));
  plugin.registerEvent(app.workspace.on('active-leaf-change', leaf => {
    if (!leaf || leaf.view instanceof NoteMapView) return;
    const position = returnPositions.get(leaf);

    if (!position) return;
    returnPositions.delete(leaf);
    const view = leaf.view;

    if (!(view instanceof MarkdownView) || view.file !== position.file || view.getMode() !== 'source') return;
    const win = view.contentEl.win;

    win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
      if (leaf.view === view && view.file === position.file) view.editor.scrollTo(null, position.top);
    }));
  }));
  plugin.addCommand({
    id: 'open-as-map',
    name: 'Toggle map view',
    checkCallback: checking => {
      const view = app.workspace.getActiveViewOfType(NoteMapView) ?? app.workspace.getActiveViewOfType(MarkdownView);

      if (!view?.file) return false;
      if (!checking) {
        if (view instanceof NoteMapView) void view.openNote();
        else void openNoteMap(app, view.file.path, undefined, view.leaf);
      }

      return true;
    },
  });
  plugin.registerEvent(app.workspace.on('file-menu', (menu, file, _source, leaf) => {
    if (!(file instanceof TFile) || file.extension !== 'md' || leaf?.view instanceof NoteMapView) return;
    if (!app.metadataCache.getFileCache(file)?.sections?.some(section => section.type === 'code')) return;
    const target = leaf?.view instanceof MarkdownView && leaf.view.file === file ? leaf : undefined;

    menu.addItem(item => item.setTitle(MAP_VIEW_LABEL).setIcon('map').onClick(() => openNoteMap(app, file.path, undefined, target)));
  }));
}

export function mapLabels(blocks: NoteMapBlock[], headings: HeadingCache[], names?: readonly (string | undefined)[]): string[] {
  const labels = blocks.map((block, index) => {
    const heading = headings.filter(h => h.position.start.line < block.line).pop()?.heading;

    try {
      const { name: raw, mapProvider: provider, strategy } = parseCodeBlock(block.source).settings;
      const name = names ? names[index] : raw;

      if (typeof name === 'string' && name.trim()) return name.trim();
      if (heading) return heading;

      if (block.language === 'places-heatmap') {
        return typeof strategy === 'string' && strategy.trim() ? `Heatmap · ${strategy.trim()}` : 'Heatmap';
      }

      return typeof provider === 'string' && provider.trim() ? provider.trim() : `Map ${index + 1}`;
    } catch {
      return heading || `Map ${index + 1}`;
    }
  });

  return labels.map((label, index) => labels.indexOf(label) === labels.lastIndexOf(label)
    ? label : `${label} (${index + 1})`);
}

async function pickerName(block: NoteMapBlock, properties: Record<string, unknown>, shared: Record<string, unknown>, local?: Record<string, unknown>): Promise<string | undefined> {
  try {
    const { name, queryParameters } = parseCodeBlock(block.source).settings;

    if (typeof name !== 'string' || !name.includes('{')) return typeof name === 'string' ? name : undefined;
    const { settings } = await resolveSettingsNoteProperties({ name, queryParameters }, properties);
    const defaults: Record<string, unknown> = {};

    if (Array.isArray(settings.queryParameters)) {
      for (const declaration of settings.queryParameters) {
        if (isRecord(declaration) && typeof declaration.name === 'string') defaults[declaration.name] = declaration.default;
      }
    }
    const result = await resolveSettingsParameters({ name: settings.name }, { ...shared, ...defaults, ...local });

    return !result.errors.length && typeof result.settings.name === 'string' ? result.settings.name : undefined;
  } catch {
    return undefined;
  }
}

export class NoteMapView extends FileView {
  private line = 0;
  private signature?: string;
  private owner?: MarkdownRenderChild;
  private text?: string;

  constructor(leaf: WorkspaceLeaf, private readonly render: RenderMap) {
    super(leaf);
    this.contentEl.addClass('places-file-view', 'places-note-map-view', 'ofv-view');
  }

  getViewType(): string { return viewType; }
  override getIcon(): string { return 'map'; }

  override onload(): void {
    super.onload();
    this.register(watchNavigation(this.contentEl));
    this.registerEvent(this.app.metadataCache.on('changed', (file, text) => {
      if (file === this.file && text !== this.text) this.showNote(file, text);
    }));
  }

  override getState(): Record<string, unknown> {
    return { ...super.getState(), line: this.line, signature: this.signature };
  }

  override async setState(state: Record<string, unknown>, result: ViewStateResult): Promise<void> {
    const line = typeof state.line === 'number' ? state.line : 0;
    const changed = this.line !== line && this.file?.path === state.file;

    this.line = line;
    this.signature = typeof state.signature === 'string' ? state.signature : undefined;
    await super.setState(state, result);
    if (changed && this.file && this.text !== undefined) this.showNote(this.file, this.text);
  }

  async openNote(): Promise<void> {
    if (this.file) await this.leaf.setViewState({ type: 'markdown', state: { file: this.file.path }, active: true });
  }

  override onPaneMenu(menu: Menu, source: string): void {
    menu.addItem(item => item.setTitle(NOTE_VIEW_LABEL).setIcon('file-text').onClick(() => this.openNote()));
    super.onPaneMenu(menu, source);
  }

  private reading?: ReturnType<typeof beginLoading>;

  override async onLoadFile(file: TFile): Promise<void> {
    this.reading?.remove();
    const loading = this.reading = beginLoading(this.contentEl, MAP_LOADING);

    try {
      const text = await this.app.vault.cachedRead(file);
      loading.remove();

      if (this.file === file && text !== this.text) this.showNote(file, text);
    } catch (error) {
      loading.remove();
      if (this.file === file && this.reading === loading) {
        const panel = renderError(this.contentEl, {
          title: 'Could not open map', message: getErrorMessage(error),
          retry: async () => {
            if (this.file !== file || this.reading !== loading) return;
            panel.remove();
            await this.onLoadFile(file);
          },
        });
      }
    }
  }

  override onUnloadFile(): Promise<void> {
    this.reading?.remove();
    this.clearBlock();
    this.text = undefined;
    this.contentEl.empty();

    return Promise.resolve();
  }

  private clearBlock(): void {
    if (!this.owner) return;
    this.removeChild(this.owner);
    this.owner.containerEl.remove();
    this.owner = undefined;
  }

  private showNote(file: TFile, text: string): void {
    this.clearBlock();
    this.contentEl.empty();
    this.text = text;
    const parameterBlocks: { source: string; line: number }[] = [];
    const blocks = mapBlocks(text, parameterBlocks);

    if (!blocks.length) {
      renderError(this.contentEl, { title: 'No map found', retryLabel: NOTE_VIEW_LABEL, retry: () => this.openNote(), message: 'Add a places or places-heatmap code block to this note.' });

      return;
    }

    const cache = this.app.metadataCache.getFileCache(file);
    const pane = this.contentEl.createDiv('places-file-map ofv-preview');
    const atLine = blocks.findIndex(block => block.line === this.line);
    const match = blocks.findIndex(block => block.signature === this.signature);
    const index = match >= 0 && blocks[atLine]?.signature !== this.signature ? match : Math.max(0, atLine);
    const picker = blocks.length > 1 ? pane.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Map' } }) : undefined;
    const local = new Map<NoteMapBlock, Record<string, unknown>>();
    let generation = 0;
    const updateLabels = async (shared: Record<string, unknown>) => {
      if (!picker) return;
      const current = ++generation;
      const properties = mapNoteProperties(file.path, this.app.metadataCache.getFileCache(file)?.frontmatter);
      const names = await Promise.all(blocks.map(block => pickerName(block, properties, shared, local.get(block))));

      if (generation !== current || pane.parentElement !== this.contentEl) return;
      mapLabels(blocks, cache?.headings ?? [], names).forEach((label, i) => {
        picker.options[i].textContent = label;
      });
    };
    const select = (block: NoteMapBlock) => {
      this.clearBlock();
      this.line = block.line;
      this.signature = block.signature;
      const host = pane.createDiv(`block-language-${block.language}`);
      const owner = this.addChild(new MarkdownRenderChild(host));

      this.owner = owner;
      void this.render(block.source, host, {
        docId: String(nextSharedSequence(Symbol.for('places.note-map.render'))),
        get sourcePath() { return file.path; },
        frontmatter: cache?.frontmatter,
        parameterBlocks,
        noteViewAction: { text: NOTE_VIEW_LABEL, icon: '📄', onClick: () => this.openNote() },
        onMapParameters: picker && ((values, shared) => {
          if (this.owner !== owner) return;
          local.set(block, Object.fromEntries(Object.entries(values).filter(([key]) => !(key in shared))));
          void updateLabels(shared);
        }),
        getSectionInfo: () => ({ text, lineStart: block.line, lineEnd: block.lineEnd }),
        addChild: child => owner.addChild(child),
      }, block.language);
    };

    if (picker) {
      mapLabels(blocks, cache?.headings ?? []).forEach(label => picker.createEl('option', { text: label }));
      void updateLabels({});
      picker.selectedIndex = index;
      picker.addEventListener('change', () => {
        select(blocks[picker.selectedIndex]);
        this.app.workspace.requestSaveLayout();
      });
    }
    select(blocks[index]);
  }
}
