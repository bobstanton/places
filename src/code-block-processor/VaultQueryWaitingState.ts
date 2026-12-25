import { MarkdownPostProcessorContext, MarkdownRenderChild } from "obsidian";
import { MapLoadingProgress } from "../ui/MapLoadingProgress";
import { MapRefreshService } from "../services/MapRefreshService";
import { createMapRefreshInputResolver } from "./MapRefreshInputs";

import { Utilities, type ErrorWithHelpOptions } from 'places-shared/utils';
import { VaultQueryPreparingError, VaultQueryValidationError } from '../services/VaultQueryService';
import { missingQueryPluginError } from '../services/MissingPluginError';

export function queryFailure(error: unknown): ErrorWithHelpOptions | VaultQueryPreparingError | undefined {
  if (error instanceof VaultQueryPreparingError) return error;
  if (Utilities.isDataviewUnavailableError(error)) return missingQueryPluginError('dataview');
  if (Utilities.isVaultQueryUnavailableError(error)) return missingQueryPluginError('vaultquery');
  if (error instanceof VaultQueryValidationError) {
    return { icon: '⚠️', title: 'Query Error', message: error.message, helpSections: error.helpSections };
  }
}

export function renderVaultQueryWaitingState(
  el: HTMLElement, source: string, ctx: MarkdownPostProcessorContext,
  reprocess: (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => Promise<void>,
  options: { providerWait?: VaultQueryPreparingError['providerWait']; preview?: HTMLElement; readIndexProgress?: () => { current: number; total: number } | undefined } = {},
): void {
  if (!options.preview) el.empty();
  const loading = new MapLoadingProgress(el, options.readIndexProgress);

  loading.setPhase(options.providerWait
    ? { kind: 'waiting-for-provider', tableName: options.providerWait.tableName }
    : { kind: 'waiting-for-index' });

  const refreshService = MapRefreshService.getInstance();
  const resolveRefreshInputs = createMapRefreshInputResolver(el, source, ctx);
  let retryTimer: number | null = null;
  let waiting = true;

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  ctx.addChild(new class extends MarkdownRenderChild {
    override onunload(): void {
      loading.remove();
      clearRetryTimer();
      if (!waiting) return;
      waiting = false;
      refreshService.unregisterMap(el);
    }
  }(el));

  const refreshNow = async (currentSourcePath = ctx.sourcePath): Promise<void> => {
    if (!waiting) return;
    waiting = false;
    clearRetryTimer();
    refreshService.unregisterMap(el);
    const inputs = resolveRefreshInputs(currentSourcePath);

    loading.remove();

    await reprocess(inputs.source, el, inputs.ctx);
  };

  refreshService.registerMap(el, {
    sourcePath: ctx.sourcePath,
    usesVaultQuery: true,
    usesDataview: false,
    refresh: refreshNow,
  });

  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void refreshService.refreshContainerNow(el);
  }, options.providerWait?.timeoutMs ?? 1500);
}
