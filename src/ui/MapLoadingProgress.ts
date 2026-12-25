import { MarkdownRenderChild } from 'obsidian';
import { beginLoading, MAP_LOADING, type LoadingHandle } from 'places-shared/obsidian/ui';
import type { PreparePhase } from '../services/PlacesRenderPreparer';

type LoadingPhase = PreparePhase | { kind: 'map' } | { kind: 'analyzing' } | { kind: 'waiting-for-provider'; tableName: string };
type Counts = { current: number; total: number };
const numbers = new Intl.NumberFormat();

export class MapLoadingProgress extends MarkdownRenderChild {
  private static readonly active = new WeakMap<HTMLElement, MapLoadingProgress>();
  private readonly loading: LoadingHandle;
  private timer?: number;
  private phase: LoadingPhase = { kind: 'map' };
  private removed = false;

  static clear(container: HTMLElement): void {
    MapLoadingProgress.active.get(container)?.remove();
  }

  constructor(container: HTMLElement, private readonly readIndexProgress?: () => Counts | undefined) {
    super(container);
    MapLoadingProgress.clear(container);
    MapLoadingProgress.active.set(container, this);
    this.loading = beginLoading(container, MAP_LOADING);
  }

  setPhase(phase: LoadingPhase): void {
    if (this.removed) return;
    const win = this.containerEl.ownerDocument.defaultView;

    if (phase.kind === 'waiting-for-index' && this.readIndexProgress) {
      this.timer ??= win?.setInterval(() => this.update(), 250);
    } else if (this.timer !== undefined) {
      win?.clearInterval(this.timer);
      this.timer = undefined;
    }
    this.phase = phase;
    this.update();
  }

  private update(): void {
    let progress: Counts | undefined;
    let label: string;
    let unit = '';

    switch (this.phase.kind) {
      case 'map':
        this.loading.setProgress(undefined, MAP_LOADING.status);
        return;
      case 'controls':
        label = 'Loading controls';
        break;
      case 'waiting-for-index':
        progress = this.readIndexProgress?.();
        label = progress ? 'VaultQuery indexing' : 'Waiting for VaultQuery';
        unit = ' files';
        break;
      case 'waiting-for-provider':
        label = `Waiting for provider table ${this.phase.tableName}`;
        break;
      case 'querying':
        label = 'Loading places';
        break;
      case 'reading-entries':
        label = 'Reading place entries';
        progress = this.phase.progress;
        break;
      case 'analyzing':
        label = 'Analyzing tracks';
        break;
      case 'building':
        label = 'Preparing markers';
        progress = this.phase.progress;
        break;
    }

    if (progress && Number.isFinite(progress.current) && Number.isFinite(progress.total) && progress.total > 0) {
      const current = Math.max(0, Math.min(progress.current, progress.total));

      label += ', ' + numbers.format(current) + ' / ' + numbers.format(progress.total) + unit;
    } else {
      progress = undefined;
      label += this.phase.kind === 'querying' && this.phase.ready
        ? ', ' + numbers.format(this.phase.ready) + ' ready' : '...';
    }

    this.loading.setProgress(progress, label);
  }

  override onunload(): void { this.remove(); }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    if (this.timer !== undefined) this.containerEl.ownerDocument.defaultView?.clearInterval(this.timer);
    this.loading.remove();
    MapLoadingProgress.active.delete(this.containerEl);
  }
}
