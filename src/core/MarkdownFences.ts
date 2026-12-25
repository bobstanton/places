export interface FenceMarker {
  prefix: string;
  marker: string;
  info: string;
}

export interface MarkdownFence extends FenceMarker {
  language: string;
  start: number;
  end: number;
}

export function isPlacesCodeBlock(language: string): boolean {
  return language === 'places' || language.startsWith('places-');
}

export function fenceMarker(line: string): FenceMarker | undefined {
  const match = /^([ \t>]*)(`{3,}|~{3,})(.*)$/u.exec(line);

  return match ? { prefix: match[1], marker: match[2], info: match[3].trim() } : undefined;
}

export function pairFences(markers: Iterable<[number, FenceMarker]>, lineCount: number): MarkdownFence[] {
  const result: MarkdownFence[] = [];
  let opening: MarkdownFence | undefined;

  for (const [line, candidate] of markers) {
    if (!opening) {
      opening = { ...candidate, language: candidate.info.split(/\s+/, 1)[0], start: line, end: lineCount };
      result.push(opening);
    } else if (!candidate.info && candidate.marker.startsWith(opening.marker)) {
      opening.end = line;
      opening = undefined;
    }
  }

  return result;
}

export function scanMarkdownFences(lines: string[]): MarkdownFence[] {
  const markers: [number, FenceMarker][] = [];

  lines.forEach((line, index) => {
    const marker = fenceMarker(line);

    if (marker) markers.push([index, marker]);
  });

  return pairFences(markers, lines.length);
}

export function fenceBody(lines: string[], fence: MarkdownFence): string {
  return lines.slice(fence.start + 1, fence.end)
    .map(line => line.startsWith(fence.prefix) ? line.slice(fence.prefix.length) : line).join('\n');
}
