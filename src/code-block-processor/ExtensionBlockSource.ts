import { CodeBlockReader, type ExtensionBlockInput } from 'places-shared/settings';

export function parseExtensionBlock(source: string, format: 'yaml' | 'yaml-template' = 'yaml', colonTextKeys?: readonly string[]): ExtensionBlockInput {
  const separator = format === 'yaml-template' ? /^---[ \t]*\r?$/m.exec(source) : null;
  const yaml = separator ? source.slice(0, separator.index) : source;

  return {
    source,
    settings: new CodeBlockReader(yaml, { colonTextKeys }),
    template: separator ? source.slice(separator.index + separator[0].length).replace(/^\r?\n/, '') : undefined,
  };
}
