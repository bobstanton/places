import { AbstractInputSuggest } from 'obsidian';

export function isKnapTemplatePath(path: string): boolean {
  return /\.knap(\.md)?$/iu.test(path);
}

export class KnapTemplateFileSuggest extends AbstractInputSuggest<string> {
  protected getSuggestions(query: string): string[] {
    const needle = query.trim().replace(/^\[\[|\]\]$/gu, '').toLocaleLowerCase();

    return this.app.vault.getFiles()
      .filter(file => (file.extension === 'md' || file.extension === 'knap') && file.path.toLocaleLowerCase().includes(needle))
      .map(file => file.path)
      .sort((left, right) => Number(isKnapTemplatePath(right)) - Number(isKnapTemplatePath(left)) || left.localeCompare(right));
  }

  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
}
