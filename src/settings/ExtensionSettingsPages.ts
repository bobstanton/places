import type { SettingDefinitionGroup, SettingDefinitionItem, SettingDefinitionPage, SettingGroupItem } from 'obsidian';
import { getIcon } from 'obsidian';
import type { ExtensionSettingsGroup } from "places-shared/obsidian/services";

declare global {
  interface HTMLElementTagNameMap {
    'places-provider-icon': HTMLElement;
  }
}

export const EXTENSION_KEY_PREFIX = 'extension:';

export interface ExtensionSettingsPageEntry {
  category: 'provider' | 'feature';
  page: SettingDefinitionPage;
}

export function parseExtensionKey(key: string): { plugin: string; localKey: string } {
  const rest = key.slice(EXTENSION_KEY_PREFIX.length);
  const separator = rest.indexOf(':');

  return { plugin: rest.slice(0, separator), localKey: rest.slice(separator + 1) };
}

function namespaceGroupItem(plugin: string, item: SettingGroupItem): SettingGroupItem {
  if ('control' in item && item.control) {
    return { ...item, control: { ...item.control, key: `${EXTENSION_KEY_PREFIX}${plugin}:${item.control.key}` } };
  }

  if ('type' in item && item.type === 'page' && item.items) {
    return { ...item, items: item.items.map(child => namespaceExtensionItem(plugin, child)) };
  }

  return item;
}

function isSettingGroup(item: SettingDefinitionItem): item is SettingDefinitionGroup {
  return 'type' in item && (item.type === 'group' || item.type === 'list');
}

export function namespaceExtensionItem(plugin: string, item: SettingDefinitionItem): SettingDefinitionItem {
  if (isSettingGroup(item)) {
    return { ...item, cls: [item.cls, 'places-settings-group'].filter(Boolean).join(' '), items: item.items?.map(child => namespaceGroupItem(plugin, child)) };
  }

  return namespaceGroupItem(plugin, item);
}

function extensionPageItems(plugin: string, items: readonly SettingDefinitionItem[]): SettingDefinitionItem[] {
  const rows = items.map(item => namespaceExtensionItem(plugin, item));

  if (rows.length && rows.every((row): row is SettingGroupItem => !isSettingGroup(row))) {
    return [{ type: 'group', cls: 'places-settings-group', items: rows }];
  }

  return rows;
}

function pageDescription(plugin: string, group: ExtensionSettingsGroup): ExtensionSettingsGroup['desc'] {
  if (group.category === 'feature') return group.desc;
  const icon = getIcon(group.icon ?? `places-${plugin}`) ?? getIcon(plugin) ?? getIcon('map-pin');

  if (!icon) return group.desc;

  const fragment = createFragment();

  icon.classList.add('places-provider-setting-icon');
  icon.setAttribute('aria-hidden', 'true');
  const win = icon.ownerDocument.defaultView;
  const tag = 'places-provider-icon';

  if (win?.customElements && !win.customElements.get(tag)) {
    win.customElements.define(tag, class extends win.HTMLElement {
      private info?: Element | null;
      private description?: Element | null;

      connectedCallback(): void {
        this.info = this.closest('.setting-item-info');
        this.description = this.closest('.setting-item-description');
        this.info?.classList.add('places-provider-info');
        this.description?.classList.toggle('places-icon-only', this.matches(':only-child'));
      }

      disconnectedCallback(): void {
        this.info?.classList.remove('places-provider-info');
        this.description?.classList.remove('places-icon-only');
      }
    });
  }
  fragment.createEl(tag).append(icon);

  if (group.desc) {
    const description = fragment.createSpan();

    description.append(typeof group.desc === 'string' ? group.desc : group.desc.cloneNode(true));
  }

  return fragment;
}

export function buildExtensionSettingsPages(groups: Readonly<Record<string, ExtensionSettingsGroup>>): ExtensionSettingsPageEntry[] {
  return Object.entries(groups)
    .sort(([, a], [, b]) => a.heading.localeCompare(b.heading))
    .map(([plugin, group]) => ({
      category: group.category ?? 'provider',
      page: {
        type: 'page',
        name: group.heading,
        desc: pageDescription(plugin, group),
        displayValue: group.displayValue,
        status: group.status,
        items: extensionPageItems(plugin, group.items),
      },
    }));
}
