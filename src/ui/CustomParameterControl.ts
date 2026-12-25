import { sanitizeHTMLToDom } from 'obsidian';
import { compileUserFunction } from 'placeholder-resolver/core';
import { getErrorMessage, logger, scalarToString } from "places-shared/utils";
import { resourceUrl } from "places-shared/obsidian/utils";
import type { ParameterControlContext, ParameterValue } from 'vaultquery/api';

// `control: custom` - a query parameter drawn by user JavaScript.
//
// - `render` returns the control's HTML. Required.
// - `mount` runs after each render and wires behavior imperatively. Optional.
//
// The markup `render` returns is wired declaratively: an element carrying
// `data-places-value` sets that value when clicked, and a form field carrying
// `data-places-input` reports its own value as it changes. Both go through the
// parameter's normal coercion: a custom control cannot put an out-of-range or
// wrongly typed value into block state.
//
// `mount` receives the live element plus `param.setValue`.

// Element attribute: clicking sets the parameter to this value.
const VALUE_ATTRIBUTE = 'data-places-value';
// Element attribute: this form field's own value is the parameter's value.
const INPUT_ATTRIBUTE = 'data-places-input';

// Helpers available to both scripts as `h`.
export interface CustomParameterHelpers {
  // HTML-escape a string.
  escape: (value: unknown) => string;
  // Tagged template that escapes every interpolation: h.html`<b>${name}</b>`.
  html: (strings: TemplateStringsArray, ...values: unknown[]) => string;
  // Integers from start (inclusive) to end (exclusive).
  range: (start: number, end: number) => number[];
  // Space-joins the keys whose value is truthy.
  classNames: (map: Record<string, unknown>) => string;
  // The attribute name that makes an element set a value on click.
  valueAttribute: string;
  // The attribute name that makes a form field report its own value.
  inputAttribute: string;
  resource: (path: unknown) => string;
}

// The `param` argument passed to both scripts.
export interface CustomParameterApi {
  readonly name: string;
  readonly type: string;
  readonly label: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly defaultValue: ParameterValue;
  // Reads live: `mount` handlers see updates.
  readonly value: ParameterValue;
  // Resolved options, from `options:` or `optionsQuery:`. Empty when neither applies.
  readonly options: readonly string[];
  // Report a new value. Coerced and clamped; an unusable value is ignored.
  //
  // The control re-renders by default, which replaces every node `render`
  // produced. Pass `{ redraw: false }` from a `mount` handler that is mid
  // interaction - a drag holds a reference to the element it started on, and
  // replacing that element would end the gesture. The handler then owns
  // showing the new value; `param.value` reflects it immediately either way.
  setValue: (raw: unknown, options?: { redraw?: boolean }) => void;
  // Register a teardown callback, run before the next mount and on dispose.
  onDispose: (cleanup: () => void) => void;
}

function escapeHtml(value: unknown): string {
  return scalarToString(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createHelpers(): CustomParameterHelpers {
  return {
    escape: escapeHtml,
    html: (strings, ...values) => strings.reduce<string>(
      (accumulator, chunk, index) => accumulator + chunk + (index < values.length ? escapeHtml(values[index]) : ''),
      '',
    ),
    range: (start, end) => {
      const result: number[] = [];

      for (let value = start; value < end; value++) result.push(value);

      return result;
    },
    classNames: map => Object.entries(map).filter(([, on]) => Boolean(on)).map(([name]) => name).join(' '),
    valueAttribute: VALUE_ATTRIBUTE,
    inputAttribute: INPUT_ATTRIBUTE,
    resource: path => resourceUrl(path),
  };
}

export function renderCustomParameter(item: HTMLElement, context: ParameterControlContext): (value: ParameterValue) => void {
  const definition = context.definition;
  const render = typeof definition.extra.render === 'string' ? definition.extra.render : '';
  const mount = typeof definition.extra.mount === 'string' ? definition.extra.mount : undefined;
  const report = (raw: unknown): ParameterValue => {
    context.report(raw);

    return context.getValue();
  };
  const host = item.createDiv({ cls: 'places-param-custom-host' });
  const helpers = createHelpers();

  let currentValue = context.getValue();
  let mountCleanups: Array<() => void> = [];

  const runMountCleanups = (): void => {
    for (const cleanup of mountCleanups) {
      try {
        cleanup();
      } catch (error) {
        logger.warn('Custom parameter cleanup failed', { parameter: definition.name, error });
      }
    }

    mountCleanups = [];
  };

  context.register(runMountCleanups);

  const api: CustomParameterApi = {
    name: definition.name,
    type: definition.type,
    label: definition.label,
    min: definition.min,
    max: definition.max,
    step: definition.step,
    defaultValue: definition.defaultValue,
    get value() {
      return currentValue;
    },
    get options() {
      return definition.options ?? [];
    },
    setValue: (raw, setOptions) => {
      const applied = report(raw);

      if (setOptions?.redraw === false) {
        currentValue = applied;

        return;
      }

      draw(applied);
    },
    onDispose: cleanup => mountCleanups.push(cleanup),
  };

  const showError = (error: unknown): void => {
    const message = getErrorMessage(error);

    host.replaceChildren();
    host.createDiv({ cls: 'places-param-error', text: `Parameter "${definition.name}": ${message}` });
    logger.warn('Custom parameter script failed', { parameter: definition.name, error });
  };

  const draw = (value: ParameterValue): void => {
    currentValue = value;
    runMountCleanups();

    try {
      const html = compileUserFunction(render, ['value', 'options', 'rows', 'param', 'h'])(value, definition.options ?? [], definition.rows ?? [], api, helpers);

      if (typeof html !== 'string') throw new Error('Template must return an HTML string');
      host.replaceChildren(sanitizeHTMLToDom(html));
    } catch (error) {
      showError(error);

      return;
    }

    if (!mount) return;

    try {
      const cleanup = compileUserFunction(mount, ['el', 'value', 'options', 'rows', 'param', 'h'])(host, value, definition.options ?? [], definition.rows ?? [], api, helpers);

      if (typeof cleanup === 'function') mountCleanups.push(() => { Reflect.apply(cleanup, undefined, []); });
    } catch (error) {
      showError(error);
    }
  };

  const onClick = (event: MouseEvent): void => {
    const path = event.composedPath();
    const target = Array.from(host.querySelectorAll<HTMLElement>(`[${VALUE_ATTRIBUTE}]`)).reverse().find(element => path.includes(element));

    if (!target) return;
    event.preventDefault();
    draw(report(target.getAttribute(VALUE_ATTRIBUTE)));
  };
  const onInput = (event: Event): void => {
    const field = Array.from(host.querySelectorAll<HTMLInputElement>(`[${INPUT_ATTRIBUTE}]`)).find(input => input === event.target);

    if (!field) return;

    report(field.type === 'checkbox' ? field.checked : field.value);
  };

  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);
  host.addEventListener('change', onInput);
  context.register(() => {
    host.removeEventListener('click', onClick);
    host.removeEventListener('input', onInput);
    host.removeEventListener('change', onInput);
    host.replaceChildren();
  });

  draw(currentValue);

  return draw;
}
