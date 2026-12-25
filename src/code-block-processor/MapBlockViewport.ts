import { scanMarkdownFences, fenceBody } from 'places/core';
import type { MarkdownPostProcessorContext, TFile } from 'obsidian';
import type { MapSourceContext } from 'places-shared/settings';
import { MapStateManager } from 'places-shared/map';
import { hashString36, nextSharedSequence, sharedRegistryValue } from 'places-shared/utils';

interface BlockPosition {
  signature: string;
  line: number;
}

interface ViewportBlock extends BlockPosition {
  id: string;
}

const notes = sharedRegistryValue(Symbol.for('places.map.viewport-blocks'), () => new WeakMap<TFile, ViewportBlock[]>());

export type NoteMapLanguage = 'places' | 'places-heatmap';

function signature(body: string, language: NoteMapLanguage): string {
  const hash = hashString36(body.trim().replace(/\r\n/g, '\n'));

  return language === 'places' ? hash : language + ':' + hash;
}

export interface NoteMapBlock extends BlockPosition {
  language: NoteMapLanguage;
  source: string;
  lineEnd: number;
}

export function mapBlocks(text: string, parameterBlocks?: { source: string; line: number }[]): NoteMapBlock[] {
  const lines = text.split(/\r?\n/);
  const blocks: NoteMapBlock[] = [];
  for (const fence of scanMarkdownFences(lines)) {
    const language = fence.language;

    if (language === 'vaultquery-parameters') {
      parameterBlocks?.push({ source: fenceBody(lines, fence), line: fence.start });
      continue;
    }
    if (language !== 'places' && language !== 'places-heatmap') continue;
    const source = fenceBody(lines, fence);

    blocks.push({ language, signature: signature(source, language), line: fence.start, lineEnd: Math.min(fence.end, lines.length - 1), source });
  }

  return blocks;
}

export function mapBlockSource(ctx: MarkdownPostProcessorContext, container: HTMLElement, source: string, file: TFile | null, language: NoteMapLanguage = 'places'): MapSourceContext {
  const section = ctx.getSectionInfo(container);
  const lineStart = section?.lineStart;
  const location = (viewportId?: string): MapSourceContext => ({ get path() { return ctx.sourcePath; }, lineStart, viewportId });

  if (!file) return location();
  const body = signature(source, language);
  const previous = notes.get(file) ?? [];
  const positions = section?.text ? mapBlocks(section.text) : [];
  const index = positions.findIndex(block => block.line === lineStart && block.signature === body);

  if (index < 0) {
    const matches = previous.filter(block => block.signature === body);
    const known = matches.find(block => block.line === lineStart) ?? (matches.length === 1 ? matches[0] : undefined);

    return location(known?.id);
  }

  const sameCount = previous.length === positions.length;
  const matched = positions.map((block, i) => sameCount && previous[i].signature === block.signature ? previous[i] : undefined);
  const used = new Set(matched);
  const remaining = new Map<string, ViewportBlock[]>();

  for (const block of previous) {
    if (used.has(block)) continue;
    const group = remaining.get(block.signature) ?? [];

    group.push(block);
    remaining.set(block.signature, group);
  }

  for (let i = 0; i < matched.length; i++) {
    matched[i] ??= remaining.get(positions[i].signature)?.shift();
    used.add(matched[i]);
  }

  const blocks = positions.map((block, i) => {
    const edited = sameCount && !used.has(previous[i]) ? previous[i] : undefined;
    const id = (matched[i] ?? edited)?.id ?? String(nextSharedSequence(Symbol.for('places.map.viewport-block-id')));

    return { line: block.line, signature: block.signature, id };
  });

  if (!notes.has(file)) {
    for (const block of blocks) {
      const old = MapStateManager.getSavedState({ path: ctx.sourcePath, lineStart: block.line });

      if (old) MapStateManager.saveState(MapStateManager.getStateKey({ path: ctx.sourcePath, viewportId: block.id }), old);
    }
  }

  notes.set(file, blocks);

  return location(blocks[index].id);
}
