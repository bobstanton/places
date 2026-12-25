import { AbstractInputSuggest, TextComponent, setIcon, setTooltip } from 'obsidian';
import type { App } from 'obsidian';
import { parseNamedCoordinate } from 'places-shared/geo';
import { scalarToString } from 'places-shared/utils';
import { renderCustomParameter } from './CustomParameterControl';
import type { IVaultQueryAPI, ParameterControlContext, ParameterControlExtension, ParameterDefinition, ParameterKeyExtension, ParameterTypeExtension, ParameterValue } from 'vaultquery/api';

const PLAYABLE_CONTROLS = new Set(['slider', 'dropdown', 'segmented', 'custom']);
const DEFAULT_PLAY_INTERVAL_MS = 1000;
const MIN_PLAY_INTERVAL_MS = 100;

const playing = new Set<string>();

function coerceLocation(raw: unknown): string | undefined {
  const coordinate = parseNamedCoordinate(raw);

  if (!coordinate) return undefined;
  const formatted = `${coordinate.latitude}, ${coordinate.longitude}`;

  return coordinate.name ? `${coordinate.name}: ${formatted}` : formatted;
}

class OptionSuggest extends AbstractInputSuggest<string> {
  constructor(app: App, input: HTMLInputElement, private readonly options: readonly string[]) {
    super(app, input);
  }

  protected getSuggestions(query: string): string[] {
    const needle = query.trim().toLocaleLowerCase();

    if (!needle) return [...this.options];
    const matches = this.options.filter(option => option.toLocaleLowerCase().includes(needle));

    return matches.sort((left, right) => Number(right.toLocaleLowerCase().startsWith(needle)) - Number(left.toLocaleLowerCase().startsWith(needle)));
  }

  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
}

function renderLocation(item: HTMLElement, context: ParameterControlContext): (value: ParameterValue) => void {
  const text = new TextComponent(item).setValue(scalarToString(context.getValue())).onChange(value => context.report(value));

  text.inputEl.addClass('vaultquery-param-input');
  text.inputEl.placeholder = 'Name: latitude, longitude';

  return value => { text.setValue(scalarToString(value)); };
}

function renderStops(app: App, item: HTMLElement, context: ParameterControlContext): (value: ParameterValue) => void {
  const definition = context.definition;

  item.querySelector('.vaultquery-param-label')?.remove();
  const fieldset = item.createEl('fieldset', { cls: 'places-param-stop-fieldset' });

  fieldset.createEl('legend', { cls: 'places-param-stop-legend', text: definition.label });
  const column = fieldset.createDiv({ cls: 'places-param-stop-rows' });
  const rows = column.createDiv({ cls: 'places-param-stop-list' });
  const defaultStops = Array.isArray(definition.defaultValue) ? definition.defaultValue.map(String) : [];

  const collect = (): string[] => Array.from(rows.querySelectorAll('input')).map(input => input.value.trim()).filter(Boolean);
  const report = (): void => context.report(collect());

  const updateRowSemantics = (): void => {
    Array.from(rows.querySelectorAll<HTMLElement>('.places-param-stop-row')).forEach((row, index) => {
      const positionLabel = `Stop ${index + 1}`;
      const input = row.querySelector<HTMLInputElement>('input');
      const value = input?.value.trim();

      row.querySelector<HTMLElement>('.places-param-stop-marker')?.setText(String(index + 1));
      input?.setAttribute('aria-label', positionLabel);
      row.querySelector<HTMLButtonElement>('.places-param-stop-button')?.setAttribute('aria-label', `Remove ${positionLabel.toLowerCase()}${value ? `: ${value}` : ''}`);
    });
  };

  const addRow = (value: string): void => {
    const row = rows.createDiv({ cls: 'places-param-stop-row' });

    row.createSpan({ cls: 'places-param-stop-marker', attr: { 'aria-hidden': 'true' } });
    const text = new TextComponent(row).setValue(value).onChange(() => {
      updateRowSemantics();
      report();
    });

    text.inputEl.addClass('vaultquery-param-input');

    if (definition.options?.length) {
      const suggest = new OptionSuggest(app, text.inputEl, definition.options);

      suggest.onSelect(selected => {
        text.setValue(selected);
        report();
        suggest.close();
      });
    }

    const remove = row.createEl('button', { cls: 'clickable-icon places-param-stop-button', attr: { type: 'button' } });

    setIcon(remove, 'trash-2');
    setTooltip(remove, 'Remove stop', { placement: 'top' });
    remove.addEventListener('click', () => {
      row.remove();
      ensureRow();
      updateRowSemantics();
      report();
    });
    updateRowSemantics();
  };

  const ensureRow = (): void => {
    if (rows.childElementCount === 0) addRow('');
  };

  const draw = (value: ParameterValue): void => {
    rows.empty();
    for (const stop of Array.isArray(value) ? value : []) addRow(stop);
    ensureRow();
    updateRowSemantics();
  };

  draw(context.getValue());

  const actions = column.createDiv({ cls: 'places-param-stop-actions' });
  const add = actions.createEl('button', { cls: 'places-param-stop-add', attr: { type: 'button', 'aria-label': 'Add stop' } });

  setIcon(add, 'plus');
  add.createSpan({ text: 'Add stop' });
  add.addEventListener('click', () => {
    addRow('');
    const inputs = rows.querySelectorAll('input');

    inputs[inputs.length - 1]?.focus();
  });

  const reset = actions.createEl('button', { cls: 'places-param-stop-reset', attr: { type: 'button', 'aria-label': 'Reset stops to defaults' } });

  setIcon(reset, 'rotate-ccw');
  reset.createSpan({ text: 'Reset stops' });
  setTooltip(reset, 'Reset stops to defaults', { placement: 'top' });
  reset.addEventListener('click', () => {
    draw(defaultStops);
    context.report(defaultStops);
  });

  return draw;
}

export function advancePlayValue(definition: ParameterDefinition, current: ParameterValue): ParameterValue {
  if (definition.control === 'slider' || (definition.control === 'custom' && !definition.options?.length)) {
    const min = definition.min ?? 0;
    const max = definition.max ?? 100;
    const step = definition.step ?? 1;
    const next = (typeof current === 'number' ? current : min) + step;

    if (next > max + 1e-9) return min;

    return Number(next.toFixed(Math.max(0, (String(step).split('.')[1] ?? '').length)));
  }

  const cycle = definition.options ?? [];

  if (cycle.length === 0) return current;

  return cycle[(cycle.indexOf(scalarToString(current)) + 1) % cycle.length];
}

function decoratePlay(item: HTMLElement, context: ParameterControlContext): void {
  const definition = context.definition;
  const interval = typeof definition.extra.play === 'number' ? definition.extra.play : DEFAULT_PLAY_INTERVAL_MS;
  const label = `Play or pause ${definition.label}`;
  const button = item.createEl('button', { cls: 'clickable-icon places-param-play', attr: { type: 'button', 'aria-label': label } });
  let timer: number | null = null;

  const stop = (): void => {
    if (timer === null) return;
    window.clearInterval(timer);
    timer = null;
    setIcon(button, 'play');
    button.removeClass('is-active');
  };

  const start = (): void => {
    if (timer !== null) return;
    setIcon(button, 'pause');
    button.addClass('is-active');
    timer = window.setInterval(() => {
      if (button.isConnected) context.report(advancePlayValue(definition, context.getValue()));
    }, interval);
  };

  setIcon(button, 'play');
  setTooltip(button, label, { placement: 'top' });
  button.addEventListener('click', () => {
    if (timer === null) {
      playing.add(context.key);
      start();
    } else {
      playing.delete(context.key);
      stop();
    }
  });

  if (playing.has(context.key)) start();
  context.register(stop);
}

function scriptKey(key: 'render' | 'mount', description: string, apply: string): ParameterKeyExtension {
  return {
    key,
    description,
    apply,
    parse: (raw, draft) => {
      if (draft.control !== 'custom') return { error: `${key} needs control: custom.` };

      return typeof raw === 'string' && raw.trim() ? { value: raw } : { error: `${key} must be a script.` };
    },
  };
}

function markerKey(key: string, info: Omit<ParameterKeyExtension, 'key' | 'parse'>, parse: (raw: unknown) => unknown): ParameterKeyExtension {
  return {
    key,
    ...info,
    parse: (raw, draft) => {
      if (draft.type !== 'location' && draft.control !== 'stops') return { error: `${key} needs a location type or control: stops.` };
      const value = parse(raw);

      return value === undefined ? { error: `${key} has an invalid value.` } : { value };
    },
  };
}

const LOCATION_TYPE: ParameterTypeExtension = {
  type: 'location',
  controls: ['location'],
  defaultControl: () => 'location',
  coerce: raw => coerceLocation(raw),
  emptyValue: () => '',
};

export function createParameterControls(app: App): ParameterControlExtension[] {
  return [
    { control: 'location', types: ['location'], render: renderLocation },
    {
      control: 'stops',
      types: ['list'],
      freeEntry: true,
      coerce: raw => Array.isArray(raw) ? raw.map(item => Array.isArray(item) ? coerceLocation(item) ?? '' : scalarToString(item).trim()).filter(Boolean) : undefined,
      render: (item, context) => renderStops(app, item, context),
    },
    {
      control: 'custom',
      validate: definition => typeof definition.extra.render === 'string' ? undefined : "control: custom needs a render script returning the control's HTML.",
      render: renderCustomParameter,
    },
  ];
}

export const PARAMETER_KEYS: readonly ParameterKeyExtension[] = [
  scriptKey('render', 'control: custom only. JavaScript returning HTML for the control', 'render: |\n  return '),
  scriptKey('mount', 'control: custom only. JavaScript run after each render; may return a cleanup function', 'mount: |\n  '),
  {
    key: 'play',
    description: 'Interval between automatic advances in milliseconds',
    examples: ['true', '2000'],
    choiceDetails: { true: 'Advance every second', '2000': 'Advance every two seconds' },
    parse: (raw, draft) => {
      if (raw === false) return { value: undefined };
      const interval = raw === true ? DEFAULT_PLAY_INTERVAL_MS : typeof raw === 'number' ? raw : Number.NaN;

      if (!(interval >= MIN_PLAY_INTERVAL_MS)) return { error: `play must be true or an interval in milliseconds (${MIN_PLAY_INTERVAL_MS} or more).` };
      if (!PLAYABLE_CONTROLS.has(draft.control)) return { error: 'play requires a slider, dropdown, segmented, or custom control.' };

      return { value: interval };
    },
    decorate: decoratePlay,
  },
  markerKey('showOnMap', { description: 'Show the current location, or each stops entry, as a map marker', choices: ['true', 'false'] }, raw => typeof raw === 'boolean' ? raw : undefined),
  markerKey('icon', { description: 'Marker icon used for every value; declaring it enables map markers', examples: ['🎯'] }, raw => typeof raw === 'string' && raw.trim() ? raw.trim() : undefined),
  markerKey('icons', { description: 'Positional marker icons for a stops list; declaring the list enables map markers', apply: 'icons:\n  - ', examples: ['[1️⃣, 2️⃣, 🏁]'] }, raw => Array.isArray(raw) ? raw.map(entry => scalarToString(entry).trim()) : undefined),
];

export class ParameterExtensionRegistration {
  private api: IVaultQueryAPI | null = null;
  private unregister: Array<() => void> = [];

  constructor(private readonly app: App) {}

  sync(api: IVaultQueryAPI | null): void {
    if (api === this.api) return;
    this.dispose();
    this.api = api;
    if (!api) return;

    this.unregister = [
      api.parameters.registerType(LOCATION_TYPE),
      ...createParameterControls(this.app).map(control => api.parameters.registerControl(control)),
      ...PARAMETER_KEYS.map(key => api.parameters.registerKey(key)),
    ];
  }

  dispose(): void {
    this.unregister.forEach(unregister => unregister());
    this.unregister = [];
    this.api = null;
  }
}
