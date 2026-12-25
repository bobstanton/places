import type { BlockSyntaxError } from "places-shared/settings";
import { CodeBlockRegistry } from "../services/CodeBlockRegistry";

export function blockSyntaxErrorOptions(blockType: string, error: BlockSyntaxError) {
  const validKeys = CodeBlockRegistry.instance.getValidKeys(blockType);
  const unknownKeyNote = error.key && validKeys && !validKeys.has(error.key)
    ? ` "${error.key}" is not a ${blockType} setting.`
    : '';

  return { icon: "⚠️", title: "Block Syntax Error", message: error.message + unknownKeyNote };
}
