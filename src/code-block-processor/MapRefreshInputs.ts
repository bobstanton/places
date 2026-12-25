import { scanMarkdownFences, fenceBody } from 'places/core';
import { MarkdownPostProcessorContext } from "obsidian";
import { logger } from "places-shared/utils";
import type { RenderStalenessGuard } from 'places-shared/obsidian/ui';
import PlacesPlugin from '../main';
import { createRefreshContext, resolveCurrentSourcePath } from '../services/SourcePathRenames';

export interface MapRefreshRenderInputs {
  source: string;
  ctx: MarkdownPostProcessorContext;
}

export function watchBlockTemplates(el: HTMLElement, source: string, ctx: MarkdownPostProcessorContext,
  settings: Record<string, unknown>, guard: RenderStalenessGuard,
  render: (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => Promise<void>): void {
  const notes = PlacesPlugin.templateNotes;

  if (!notes) return;
  const inputs = createMapRefreshInputResolver(el, source, ctx);

  guard.register(notes.watch(el, settings, ctx.sourcePath, PlacesPlugin.settings.defaultTemplate, () => {
    if (guard.superseded) return;
    guard.supersede();
    const current = inputs(resolveCurrentSourcePath(ctx.sourcePath));

    void render(current.source, el, current.ctx).catch(error => logger.error('Template refresh failed', error));
  }));
}

// Builds a resolver that reconstructs the inputs Obsidian would hand a
// post-processor if it re-rendered the block right now. Refresh callbacks run
// outside Obsidian's render pipeline, and two inputs can be stale:
// - the block text: the note may have been edited without a re-render (e.g.
//   routine mobile editor saves);
// - ctx.sourcePath: Obsidian keeps the original context object alive with the
//   pre-rename path.
//
// The resolver owns the block's last-known source and line position; the
// refresh service only routes events and supplies the current source path.
export function createMapRefreshInputResolver(container: HTMLElement, initialSource: string, ctx: MarkdownPostProcessorContext, sectionLineStart?: number): (currentSourcePath: string) => MapRefreshRenderInputs {
  let source = initialSource;

  sectionLineStart ??= ctx.getSectionInfo(container)?.lineStart;

  return (currentSourcePath: string): MapRefreshRenderInputs => {
    source = resolveCurrentSource(container, ctx, source, sectionLineStart, currentSourcePath);

    return { source, ctx: createRefreshContext(ctx, currentSourcePath) };
  };
}

function resolveCurrentSource(container: HTMLElement, ctx: MarkdownPostProcessorContext, lastSource: string, sectionLineStart: number | undefined, currentSourcePath: string): string {
  const sectionInfo = ctx.getSectionInfo(container);

  if (
    sectionInfo?.lineStart !== undefined &&
    sectionLineStart !== undefined &&
    sectionInfo.lineStart !== sectionLineStart
  ) {
    logger.debug('map refresh ignored section text from different code block', {
      sourcePath: ctx.sourcePath,
      currentSourcePath,
      registeredLineStart: sectionLineStart,
      currentLineStart: sectionInfo.lineStart,
    });

    return lastSource;
  }

  if (!sectionInfo?.text) {
    return lastSource;
  }

  // sectionInfo.text is the full document, not the section.
  const lines = sectionInfo.text.split(/\r?\n/).slice(sectionInfo.lineStart, sectionInfo.lineEnd + 1);
  const fence = scanMarkdownFences(lines).find(({ language }) => /^places(?:-heatmap)?$/i.test(language));

  return fence && fence.end < lines.length ? fenceBody(lines, fence) : lastSource;
}
