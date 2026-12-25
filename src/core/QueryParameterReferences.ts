import { referencedProperties } from 'placeholder-resolver/core';

const options = { bindings: { parameter: {} } };

export function queryUsesRoot(sql: string | undefined, root: string): boolean {
  if (!sql) return false;
  const names = referencedProperties(sql, root, options);

  return names === null || names.size > 0;
}

export function queryParameterReferences(value: unknown, names = new Set<string>(), declaredNames: Iterable<string> = []): Set<string> {
  if (typeof value === 'string') {
    for (const name of referencedProperties(value, 'parameter', options) ?? declaredNames) names.add(name);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) queryParameterReferences(child, names, declaredNames);
  }

  return names;
}

export function parametersForSql(sql: string | undefined, parameter?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!sql || !parameter) return undefined;
  const names = referencedProperties(sql, 'parameter', options);

  if (!names) return parameter;
  if (!names.size) return undefined;

  return Object.fromEntries([...names].filter(name => Object.prototype.hasOwnProperty.call(parameter, name)).map(name => [name, parameter[name]]));
}
