import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { EditorState } from "@codemirror/state";
import type { App } from "obsidian";
import { isYamlBlockScalarIndicator } from "places-shared/settings";
import { getVaultQueryAPI, type SqlCompletionItem } from "vaultquery/api";
import { getPlacesFenceAtPos, getPlacesYamlLine } from "./PlacesEditorContext";

const SQL_VALUE_KEYS = new Set(["query", "optionsQuery"]);

export interface SqlValueRange {
  from: number;
  to: number;
}

export function getSqlValueRange(state: EditorState, pos: number): SqlValueRange | null {
  const fence = getPlacesFenceAtPos(state, pos);

  if (!fence || fence.language.endsWith("-vaultquery")) return null;
  const firstLine = fence.startLine + 1;
  const lastLine = fence.closed ? fence.endLine - 1 : fence.endLine;
  const cursorLine = state.doc.lineAt(pos).number;

  if (cursorLine > lastLine) return null;
  const current = getPlacesYamlLine(state, fence, cursorLine);
  const headerLine = current.literal ? firstLine + current.literal.line : cursorLine;
  const header = getPlacesYamlLine(state, fence, headerLine);

  if (!header.key || header.colon < 0 || !SQL_VALUE_KEYS.has(header.key)) return null;
  const headerText = state.doc.line(headerLine);
  const inline = !isYamlBlockScalarIndicator(header.value);

  if (!inline && cursorLine === headerLine) return null;
  let from = headerText.to;
  let to = headerText.to;

  if (inline) {
    const value = headerText.text.slice(header.colon + 1);
    const lead = value.match(/^[ \t]*["']?/u)![0].length;

    from = headerText.from + header.colon + 1 + lead;
    if (from > to) from = to;
  }

  for (let number = headerLine + 1; number <= lastLine; number++) {
    const line = state.doc.line(number);
    const literal = getPlacesYamlLine(state, fence, number).literal;

    if (literal?.line !== headerLine - firstLine) {
      if (line.text.trim()) break;
      continue;
    }

    if (!inline && from === headerText.to) from = line.from;
    to = line.to;
  }

  return pos >= from && pos <= to ? { from, to } : null;
}

export function isSqlCompletionTrigger(state: EditorState, pos: number): boolean {
  return /[\s,(.]/u.test(state.sliceDoc(pos - 1, pos)) && getSqlValueRange(state, pos) !== null;
}

function toCompletion({ cursorOffset, ...item }: SqlCompletionItem): Completion {
  const insert = item.apply;

  return {
    ...item,
    apply: cursorOffset === undefined ? insert : (view, _completion, from, to) => {
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + cursorOffset },
        userEvent: "input.complete",
      });
    },
  };
}

export function placesSqlCompletionSource(app: App) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const range = getSqlValueRange(context.state, context.pos);
    const api = range && getVaultQueryAPI(app);

    if (!range || !api || !("getSqlCompletions" in api)) return null;

    const found = await api.getSqlCompletions({
      sql: context.state.sliceDoc(range.from, range.to),
      cursor: context.pos - range.from,
      explicit: context.explicit,
    });

    if (!found || context.aborted) return null;

    return {
      from: range.from + found.from,
      to: range.from + found.to,
      options: found.items.map(toCompletion),
      validFor: /^[\w.{}]*$/u,
    };
  };
}
