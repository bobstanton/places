import type { App, MarkdownPostProcessorContext } from "obsidian";
import type { ParsedCodeBlock } from 'places/core';
import { MapRefreshService } from "./MapRefreshService";
import { BlockParameterScopes, createBlockParameterTransform, parameterStripSettings } from "./ParameterScopes";
import { readNoteProperties } from "./NoteProperties";
import type { ParameterScope } from "vaultquery/api";

export interface AppliedBlockParameters {
  parameterScope?: ParameterScope;
  renderStrip: () => void;
}

const REFRESH_DELAY_MS = 250;

export class BlockParameterSupport {
  constructor(private app: App, private scopes: BlockParameterScopes) {}

  async apply(parsedBlock: ParsedCodeBlock, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<AppliedBlockParameters | null> {
    const settings = parsedBlock.settings;
    let transformErrors: string[] = [];
    const transform = createBlockParameterTransform(
      resolved => this.scopes.scopeFor(el, ctx, resolved, { delayMs: REFRESH_DELAY_MS, onChange: () => { void MapRefreshService.getInstance().refreshBlockForElement(el); } }),
      errors => { transformErrors = errors; },
      () => readNoteProperties(this.app, ctx.sourcePath),
    );
    const transformed = await transform(settings);
    const { parameterSignature, parameterScope } = transformed;

    parsedBlock.settings = transformed.settings;

    if (parameterSignature === '' && !parameterScope && transformErrors.length === 0) return null;

    return {
      parameterScope,
      renderStrip: () => this.scopes.renderStrip(el, el, {
        ...parameterStripSettings(settings, 'above'),
        declared: settings.queryParameters !== undefined,
        errors: transformErrors,
      }),
    };
  }
}
