import type { BasesDropdownOption, BasesTextOption, BasesViewConfig } from 'obsidian';
import { isRecord } from 'places-shared/utils';

export type ViewConfig = Pick<BasesViewConfig, 'get'>;
export interface ViewProviders {
  maps: readonly string[];
  terrain: readonly string[];
  styles: (provider: string) => readonly string[];
}

const CUSTOM = '__places_custom__';
const DEFAULT = '__places_default__';

function readOption(config: ViewConfig, path: string): unknown {
  const direct = config.get(path);

  if (direct != null || !path.includes('.')) return direct;
  const [root, ...segments] = path.split('.');

  return segments.reduce<unknown>((value, segment) => isRecord(value) ? value[segment] : undefined, config.get(root));
}

function styleKey(provider: string): string {
  return 'style:' + provider;
}

export function providerStyle(config: ViewConfig, provider: string): unknown {
  const selection = config.get(styleKey(provider));

  if (selection === CUSTOM) return config.get('customStyle:' + provider) ?? '';
  if (selection === DEFAULT) return '';

  return selection;
}

export function readMapOption(config: ViewConfig, path: string): unknown {
  const value = readOption(config, path);

  return path === 'terrain.provider' && value === CUSTOM ? config.get('customTerrainUrl') : value;
}

export function viewControls(config: ViewConfig) {
  const text = (displayName: string, key: string, defaultValue?: string): BasesTextOption => ({
    displayName, type: 'text', key, placeholder: '',
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
  });

  const dropdown = (displayName: string, key: string, values: readonly string[], fallback = ''): BasesDropdownOption => {
    const current = readOption(config, key);
    const choices = new Set(values);

    if (fallback) choices.add(fallback);
    if (typeof current === 'string' && current && current !== DEFAULT) choices.add(current);
    const options = Object.fromEntries([...choices].map(value => [value, value]));

    return { displayName, type: 'dropdown', key, default: fallback, options: { [fallback ? DEFAULT : '']: 'Default', ...options } };
  };

  const withCustom = (option: BasesDropdownOption, label: string, key: string) => {
    option.options[CUSTOM] = 'Custom';

    return [option, {
      ...text(label, key),
      shouldHide: () => option.shouldHide?.() || readOption(config, option.key) !== CUSTOM,
    }];
  };

  const style = (provider: string, choices: readonly string[], selected: () => string) => {
    const shared = config.get('style');
    const option = dropdown('Style', styleKey(provider), choices, typeof shared === 'string' ? shared : '');

    option.shouldHide = () => selected() !== provider;

    return withCustom(option, 'Custom style', 'customStyle:' + provider);
  };

  return { text, dropdown, style, withCustom };
}
