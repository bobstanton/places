import { App, MarkdownRenderChild, type MarkdownPostProcessorContext } from 'obsidian';
import { createLoadingIndicator, beginLoading, MAP_LOADING } from "places-shared/obsidian/ui";
import { createLiveCodeBlockContext } from './SourcePathRenames';

type Processor = (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void | Promise<void>;

class PendingBlock extends MarkdownRenderChild {
  constructor(el: HTMLElement, private readonly cancel: () => void) { super(el); }
  override onunload(): void { this.cancel(); }
}

export class CodeBlockStartup {
  private layoutReady: boolean;
  private metadataResolved = false;
  private disposed = false;
  private readonly pending = new Map<HTMLElement, { ctx: MarkdownPostProcessorContext; requireNote?: boolean; render: () => void; cancel: () => void }>();
  private readonly unsubscribe: Array<() => void> = [];

  constructor(private readonly app: App, private readonly onError: (error: unknown, el: HTMLElement) => void) {
    this.layoutReady = app.workspace.layoutReady;
    const created = app.vault.on('create', () => this.flush());
    this.unsubscribe.push(() => app.vault.offref(created));
    const changed = app.metadataCache.on('changed', () => this.flush());
    const resolved = app.metadataCache.on('resolved', () => {
      this.metadataResolved = true;
      this.flush();
    });

    this.unsubscribe.push(() => app.metadataCache.offref(changed), () => app.metadataCache.offref(resolved));
    app.workspace.onLayoutReady(() => {
      if (this.disposed) return;
      this.layoutReady = true;
      this.flush();
    });
  }

  process(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, handler: Processor, mode: 'block' | 'progressive-map' = 'block'): void | Promise<void> {
    if (this.disposed) return;
    this.pending.get(el)?.cancel();
    ctx = createLiveCodeBlockContext(this.app, ctx);

    const render = (): void | Promise<void> => {
      if (mode === 'block') return this.render(source, el, ctx, handler);

      void Promise.resolve(handler(source, el, ctx)).catch(error => this.onError(error, el));
    };

    if (this.canRender(ctx)) return render();

    const loading = mode === 'block' ? createLoadingIndicator(el) : beginLoading(el, MAP_LOADING);
    ctx.addChild(new PendingBlock(el, this.defer(el, ctx, render, loading)));
  }

  private defer(el: HTMLElement, ctx: MarkdownPostProcessorContext, render: () => void | Promise<void>,
    loading: { remove(): void } | undefined, requireNote = false): () => void {
    let active = true;
    let queued = false;
    const cancel = (): void => {
      active = false;
      if (this.pending.get(el) === entry) this.pending.delete(el);
      loading?.remove();
    };
    const entry = {
      ctx, requireNote, cancel,
      render: (): void => {
        if (queued) return;
        queued = true;
        loading?.remove();
        void Promise.resolve().then(() => {
          if (!active || this.disposed) return;
          this.pending.delete(el);

          return render();
        }).catch(error => this.onError(error, el));
      },
    };

    this.pending.set(el, entry);
    if (requireNote && this.canRender(ctx, true)) entry.render();

    return cancel;
  }

  private async render(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, handler: Processor): Promise<void> {
    const loading = beginLoading(el, { reserveSpace: true });

    ctx.addChild(new PendingBlock(el, loading.remove));

    try {
      await handler(source, el, ctx);
    } finally {
      loading.remove();
    }
  }

  waitForNote(el: HTMLElement, ctx: MarkdownPostProcessorContext, render: () => void): () => void {
    const loading = beginLoading(el, { reserveSpace: true, status: 'Waiting for note metadata...' });

    return this.defer(el, ctx, render, loading, true);
  }

  private canRender(ctx: MarkdownPostProcessorContext, requireNote = false): boolean {
    if (!this.layoutReady) return false;
    const file = this.app.vault.getFileByPath(ctx.sourcePath);

    if (this.metadataResolved) return true;
    if (!file) return !requireNote || this.app.metadataCache.getCache(ctx.sourcePath) != null;

    return this.app.metadataCache.getFileCache(file) != null;
  }

  private flush(): void {
    if (this.disposed) return;

    for (const entry of this.pending.values()) {
      if (this.canRender(entry.ctx, entry.requireNote)) entry.render();
    }
  }

  cleanup(): void {
    this.disposed = true;
    for (const entry of this.pending.values()) entry.cancel();
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
  }
}
