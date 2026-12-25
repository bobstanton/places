export function queryReadsTables(tables: readonly string[], resolved: ReadonlySet<string> | undefined): boolean {
  if (tables.length === 0 || !resolved) return true;

  return tables.some(table => resolved.has(table.toLowerCase()));
}

export function relationKeys(relations: Iterable<string>): Set<string> {
  return new Set(Array.from(relations, relation => relation.toLowerCase()));
}

export function parameterOptionQueries(declarations: unknown): string[] {
  const queries = new Set<string>();

  const entries: unknown[] = Array.isArray(declarations) ? declarations : [declarations];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !('optionsQuery' in entry) || typeof entry.optionsQuery !== 'string') continue;
    const query = entry.optionsQuery.trim();

    if (query) queries.add(query);
  }

  return [...queries];
}
