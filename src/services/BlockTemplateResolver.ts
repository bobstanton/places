import { collectTemplateNames, mergeBlockTemplates, optsOutOfDefaultTemplate, type ParsedCodeBlock } from 'places/core';
import type { ConfigWarning } from 'places-shared/settings';
import type { TemplateNoteService } from './TemplateNoteService';

export class TemplateNotFoundError extends Error {
  constructor(public readonly missingReferences: readonly string[]) {
    super(missingReferences.length === 1
      ? `No template found for "${missingReferences[0]}".`
      : `No template found for: ${missingReferences.join(', ')}.`);
    this.name = 'TemplateNotFoundError';
  }
}

export function templateInputs(settings: Record<string, unknown>, defaultTemplate = '') {
  const usesDefault = !optsOutOfDefaultTemplate(settings);
  return { usesDefault, vaultDefault: usesDefault ? defaultTemplate.trim() : '', references: collectTemplateNames(settings) };
}

export async function applyBlockTemplates(parsedBlock: ParsedCodeBlock, sourcePath: string, templateNotes: Pick<TemplateNoteService, 'readBody'> | undefined, defaultTemplate = ''): Promise<ConfigWarning[]> {
  const { references, vaultDefault } = templateInputs(parsedBlock.settings, defaultTemplate);

  if (references.length === 0 && !vaultDefault) {
    mergeBlockTemplates(parsedBlock, []);

    return [];
  }

  const warnings: ConfigWarning[] = [];
  const bodies: string[] = [];
  let defaultBody: string | undefined;

  if (vaultDefault) {
    defaultBody = await templateNotes?.readBody(vaultDefault, sourcePath);

    if (defaultBody === undefined) {
      warnings.push({
        path: 'defaultTemplate',
        message: `The default template ${vaultDefault} was not found. Check the note exists and holds a places-template block, or clear the setting.`,
      });
    }
  }

  const missing: string[] = [];

  for (const reference of references) {
    const body = await templateNotes?.readBody(reference, sourcePath);

    if (body === undefined) missing.push(reference);
    else bodies.push(body);
  }

  if (missing.length > 0) {
    throw new TemplateNotFoundError(missing);
  }

  warnings.push(...mergeBlockTemplates(parsedBlock, bodies, defaultBody).map(reference => ({
    path: 'fromTemplate',
    message: `Places ignored the nested fromTemplate reference ${reference}. Move its keys into this template or the block.`,
  })));

  return warnings;
}
