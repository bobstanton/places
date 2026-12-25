import { markerRuleArrow, STYLE_RULE_KEYS } from 'places-shared/settings';

export async function resolveMarkerRuleText(
  value: string, key: string, namespace: 'parameter' | 'note',
  resolveText: (text: string) => Promise<string>, resolveLiteral: (text: string) => Promise<string>,
): Promise<string> {
  if (key !== 'markerFilter' && !STYLE_RULE_KEYS.has(key)) return resolveText(value);
  const lines = [];

  for (const line of value.split('\n')) {
    const arrow = key === 'markerFilter' ? line.length : markerRuleArrow(line);

    if (arrow < 0) {
      lines.push(await resolveText(line));
      continue;
    }

    const condition = line.slice(0, arrow);
    const parts: string[] = [];
    let start = 0;
    const fragments = /\{(?:parameter|note)(?:\.|\[)(?:[^{}]|\{[^{}]*\})*\}|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;

    for (const match of condition.matchAll(fragments)) {
      const token = match[0];

      if (!token.includes('{' + namespace + '.') && !token.includes('{' + namespace + '[')) continue;
      let prefix = condition.slice(start, match.index);

      if (token.startsWith('{')) {
        prefix = prefix.replace(/\btag:$/i, 'tag IN ');
        parts.push(prefix, await resolveLiteral(token));
      } else {
        const content = token.slice(1, -1).replace(/\\(["'\\])/g, '$1');

        parts.push(prefix, JSON.stringify(await resolveText(content)));
      }

      start = match.index + token.length;
    }

    parts.push(await resolveLiteral(condition.slice(start)), await resolveText(line.slice(arrow)));
    lines.push(parts.join(''));
  }

  return lines.join('\n');
}
