import { Notice, setIcon } from 'obsidian';
import { copyToClipboard } from 'places-shared/utils';

export function createArchiveProperties(bar: HTMLElement) {
  const panel = bar.createDiv('metadata-container is-collapsed');
  const row = panel.createDiv('places-archive-row');
  const heading = row.createDiv({ cls: 'metadata-properties-heading', attr: { role: 'button', tabindex: '0', 'aria-expanded': 'false' } });
  const chevron = heading.createDiv({ cls: 'collapse-indicator collapse-icon is-collapsed', attr: { 'aria-hidden': 'true' } });

  setIcon(chevron, 'right-triangle');
  heading.createDiv({ cls: 'metadata-properties-title', text: 'Archive details' });
  const content = panel.createDiv('metadata-content');
  const properties = content.createDiv('metadata-properties');

  content.hidden = true;
  heading.addEventListener('click', () => {
    content.hidden = !content.hidden;
    heading.setAttribute('aria-expanded', String(!content.hidden));
    panel.toggleClass('is-collapsed', content.hidden);
    chevron.toggleClass('is-collapsed', content.hidden);
  });
  heading.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    heading.click();
  });

  function detail(label: string, value: string | number | string[]): void {
    const property = properties.createDiv({ cls: 'metadata-property', attr: { 'data-property-key': label } });
    const key = property.createDiv('metadata-property-key');
    const icon = key.createSpan('metadata-property-icon');
    const type = Array.isArray(value) ? 'multitext' : typeof value === 'number' ? 'number' : 'text';

    setIcon(icon, type === 'multitext' ? 'list' : type === 'number' ? 'binary' : 'text');
    const name = key.createEl('input', { cls: 'metadata-property-key-input', type: 'text', attr: { tabindex: '-1', 'aria-label': label } });

    name.value = label;
    name.readOnly = true;
    const field = property.createDiv({ cls: 'metadata-property-value', attr: { 'data-property-type': type } });

    if (Array.isArray(value)) {
      const list = field.createDiv('multi-select-container');

      for (const text of value) {
        const pill = list.createDiv('multi-select-pill');

        pill.createDiv({ cls: 'multi-select-pill-content', text });
        const copy = pill.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Copy ' + text } });

        setIcon(copy, 'copy');
        copy.addEventListener('click', () => void copyToClipboard(text, 'Copied to clipboard.').catch(() => new Notice('Could not copy to clipboard.')));
      }
    } else if (typeof value === 'number') {
      const input = field.createEl('input', { cls: 'metadata-input metadata-input-number', type: 'text', attr: { 'aria-label': label } });

      input.value = value.toLocaleString();
      input.readOnly = true;
    } else {
      field.createDiv({ cls: 'metadata-input-longtext', text: value });
    }
    panel.dataset.propertyCount = String(properties.childElementCount);
  }

  return { row, detail };
}

export function createLayerPicker(row: HTMLElement, visible: Set<string>, update: () => void): void {
  const button = row.createEl('button', { text: 'Source layers' });
  const list = row.createDiv({ cls: 'places-archive-picker', attr: { popover: 'auto', role: 'group', 'aria-label': 'Source layers' } });

  button.popoverTargetElement = list;
  list.addEventListener('beforetoggle', () => {
    const bounds = button.getBoundingClientRect();

    list.style.setProperty('--picker-right', bounds.right + 'px');
    list.style.setProperty('--picker-top', bounds.bottom + 'px');
  });

  function checkbox(name: string): HTMLInputElement {
    const label = list.createEl('label');
    const input = label.createEl('input', { type: 'checkbox' });

    input.checked = true;
    label.createSpan({ text: name });
    return input;
  }

  const all = checkbox('All layers');
  const inputs = Array.from(visible, id => ({ id, input: checkbox(id) }));

  list.addEventListener('change', event => {
    visible.clear();
    for (const { id, input } of inputs) {
      if (event.target === all) input.checked = all.checked;
      if (input.checked) visible.add(id);
    }
    all.checked = visible.size === inputs.length;
    all.indeterminate = visible.size > 0 && !all.checked;
    update();
  });
}
