import { completionStatus } from "@codemirror/autocomplete";
import { getIndentUnit, indentService, indentString, type IndentContext } from "@codemirror/language";
import { EditorSelection, Prec, type Extension } from "@codemirror/state";
import { keymap, type Command } from "@codemirror/view";
import { CodeBlockRegistry } from "../services/CodeBlockRegistry";
import { placesFenceIndex, getListParentKey, getPlacesFenceAtPos, getPlacesYamlLine, getPreviousMeaningfulLine, getYamlEmptyKey } from "./PlacesEditorContext";
import { getYamlColumn, MAP_RULE_KEYS } from "places-shared/settings";

const YAML_LIST_ITEM = /^(\s*)-(?:[ \t]+(.*)|$)/u;
const YAML_BLOCK_SCALAR_VALUE = /^[A-Za-z][\w-]*\s*:\s*[|>](?:[1-9][+-]?|[+-][1-9]?)?\s*$/u;

export function isYamlChildBlockKey(blockType: string, key: string): boolean {
  return MAP_RULE_KEYS.has(key) || CodeBlockRegistry.instance.hasChildBlockKeys(blockType, key);
}

function getPlacesIndent(context: IndentContext, pos: number): number | null | undefined {
  const fence = getPlacesFenceAtPos(context.state, pos);

  if (!fence) {
    return undefined;
  }

  const currentLine = context.lineAt(pos);
  const currentTrimmed = currentLine.text.trim();

  if (currentTrimmed) {
    return undefined;
  }

  const previous = getPreviousMeaningfulLine(context.state, fence, context.state.doc.lineAt(pos).number);

  if (!previous) {
    return undefined;
  }

  const previousTrimmed = previous.text.trim();
  const previousIndent = context.lineIndent(previous.from);
  const previousKey = getYamlEmptyKey(previousTrimmed);

  if (previousKey && isYamlChildBlockKey(fence.language, previousKey)) {
    return previousIndent + context.unit;
  }

  return previousIndent;
}

export const continuePlacesYamlList: Command = (view) => {
  const { state } = view;

  if (completionStatus(state) !== null) {
    return false;
  }

  const changes = state.changeByRange((range) => {
    if (!range.empty) {
      return { range };
    }

    const fence = getPlacesFenceAtPos(state, range.from);

    if (!fence) {
      return { range };
    }

    const line = state.doc.lineAt(range.from);
    const beforeCursor = line.text.slice(0, range.from - line.from);
    const prefix = beforeCursor.startsWith(fence.prefix) ? fence.prefix : '';
    const listItem = beforeCursor.slice(prefix.length).match(YAML_LIST_ITEM);

    if (!listItem) {
      return { range };
    }

    const indent = prefix + listItem[1];
    const contentBeforeCursor = (listItem[2] ?? "").trim();
    const afterCursor = line.text.slice(range.from - line.from);

    if (!afterCursor.trim() && YAML_BLOCK_SCALAR_VALUE.test(contentBeforeCursor)) {
      const insert = `\n${indent}${indentString(state, getIndentUnit(state))}`;

      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
    }

    if (!contentBeforeCursor && !afterCursor.trim()) {
      return {
        changes: { from: line.from, to: range.from, insert: indent },
        range: EditorSelection.cursor(line.from + indent.length),
      };
    }

    const yaml = getPlacesYamlLine(state, fence, line.number);
    const alignEntry = fence.language === 'places-image-align'
      && (yaml.scope.path === 'overlays' || yaml.scope.path === 'overlays.alignment.points');

    if (yaml.key && (alignEntry || getListParentKey(state, fence, line.number) === 'places')) {
      const keyColumn = getYamlColumn(line.text, yaml.keyOffset);
      const insert = `\n${indent}${' '.repeat(keyColumn - getYamlColumn(indent, indent.length))}`;

      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
    }

    const insert = `\n${indent}- `;

    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(range.from + insert.length),
    };
  });

  if (changes.changes.empty) {
    return false;
  }

  view.dispatch(state.update(changes, { userEvent: "input" }));

  return true;
};

export const placesIndentExtension: Extension = [
  placesFenceIndex,
  indentService.of(getPlacesIndent),
  Prec.highest(keymap.of([{ key: "Enter", run: continuePlacesYamlList }])),
];
