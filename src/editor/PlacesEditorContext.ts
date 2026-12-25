import { scanYamlStructure, type YamlLine, type YamlScope } from "places-shared/settings";
import { StateField, type EditorState, type Text } from '@codemirror/state';
import { fenceMarker, pairFences, isPlacesCodeBlock, type FenceMarker } from 'places/core';

export interface PlacesFence {
  language: string;
  startLine: number;
  endLine: number;
  closed: boolean;
  prefix: string;
}

function indexFences(doc: Text, markers = new Map<number, FenceMarker>(), first = 1, last = doc.lines) {
  for (let line = first; line <= last; line++) {
    const marker = fenceMarker(doc.line(line).text);

    if (marker) markers.set(line - 1, marker);
  }

  return markers;
}

export const placesFenceIndex = StateField.define<Map<number, FenceMarker>>({
  create: state => indexFences(state.doc),
  update(previous, transaction) {
    if (!transaction.docChanged) return previous;
    const before = transaction.startState.doc;
    const after = transaction.newDoc;
    const markers = new Map<number, FenceMarker>();

    for (const [index, marker] of previous) {
      const pos = transaction.changes.mapPos(before.line(index + 1).from, 1);

      markers.set(after.lineAt(pos).number - 1, marker);
    }
    transaction.changes.iterChangedRanges((_a, _b, from, to) => {
      const first = after.lineAt(from).number;
      const last = after.lineAt(to).number;

      for (let line = first; line <= last; line++) markers.delete(line - 1);
      indexFences(after, markers, first, last);
    });

    return new Map([...markers].sort(([a], [b]) => a - b));
  },
});

export function getYamlEmptyKey(trimmedLine: string): string | null {
  return trimmedLine.match(/^([A-Za-z][\w.-]*)\s*:\s*(?:#.*)?$/u)?.[1] ?? null;
}

export function getPlacesFenceAtLine(state: EditorState, lineNumber: number): PlacesFence | null {
  const markers = state.field(placesFenceIndex, false) ?? indexFences(state.doc);

  for (const fence of pairFences(markers, state.doc.lines)) {
    if (lineNumber <= fence.start + 1) break;
    if (lineNumber > fence.end || !isPlacesCodeBlock(fence.language)) continue;

    return {
      language: fence.language, startLine: fence.start + 1, endLine: Math.min(fence.end + 1, state.doc.lines),
      closed: fence.end < state.doc.lines, prefix: fence.prefix,
    };
  }

  return null;
}

export function getPlacesFenceAtPos(state: EditorState, pos: number): PlacesFence | null {
  return getPlacesFenceAtLine(state, state.doc.lineAt(pos).number);
}

export function getPreviousMeaningfulLine(state: EditorState, fence: PlacesFence, lineNumber: number): { text: string; from: number; lineNumber: number } | null {
  for (let currentLine = lineNumber - 1; currentLine > fence.startLine; currentLine--) {
    const line = state.doc.line(currentLine);
    const trimmed = line.text.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    return { text: line.text, from: line.from, lineNumber: currentLine };
  }

  return null;
}

const structures = new WeakMap<EditorState["doc"], Map<number, YamlLine[]>>();

export function getPlacesYamlLine(state: EditorState, fence: PlacesFence, lineNumber: number): YamlLine {
  let blocks = structures.get(state.doc);

  if (!blocks) structures.set(state.doc, blocks = new Map<number, YamlLine[]>());
  let lines = blocks.get(fence.startLine);

  if (!lines) {
    const last = fence.closed ? fence.endLine - 1 : fence.endLine;

    lines = scanYamlStructure(Array.from({ length: last - fence.startLine }, (_, index) => {
      const text = state.doc.line(fence.startLine + index + 1).text;

      return text.startsWith(fence.prefix) ? ' '.repeat(fence.prefix.length) + text.slice(fence.prefix.length) : text;
    }));
    blocks.set(fence.startLine, lines);
  }

  return lines[lineNumber - fence.startLine - 1];
}

export function getListParentKey(state: EditorState, fence: PlacesFence, lineNumber: number): string | null {
  return getPlacesYamlLine(state, fence, lineNumber)?.scope.path.split('.').slice(-1)[0] || null;
}

export function yamlScopeValues(scope: YamlScope, inherit = false): Map<string, string> {
  const values = inherit && scope.parent ? yamlScopeValues(scope.parent, true) : new Map<string, string>();

  for (const [key, field] of scope.fields) {
    const value = field.value.trim().replace(/\s+#.*$/u, '').replace(/^['"]|['"]$/gu, '');

    if (value) values.set(key, value);
  }

  return values;
}
