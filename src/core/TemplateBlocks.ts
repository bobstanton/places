import { scanMarkdownFences, fenceBody, type MarkdownFence } from './MarkdownFences';
export const TEMPLATE_BLOCK_LANGUAGE = "places-template";

export interface TemplateReference {
  linkpath: string;
  heading?: string;
}

export function parseTemplateReference(raw: string): TemplateReference | undefined {
  const inner = raw.trim().match(/^\[\[(.+?)\]\]$/u)?.[1] ?? raw.trim();
  const withoutAlias = inner.split("|")[0].trim();

  if (!withoutAlias) return undefined;

  const hashIndex = withoutAlias.indexOf("#");

  if (hashIndex < 0) return { linkpath: withoutAlias };

  const linkpath = withoutAlias.slice(0, hashIndex).trim();
  const heading = withoutAlias.slice(hashIndex + 1).trim();

  return linkpath ? { linkpath, heading: heading || undefined } : undefined;
}

export function extractTemplateBlock(markdown: string, heading?: string): string | undefined {
  const lines = markdown.split(/\r?\n/);
  const fences = scanMarkdownFences(lines);
  const [start, end] = heading ? headingRange(lines, heading, fences) : [0, lines.length];

  if (start < 0) return undefined;
  const block = fences.find(fence => fence.language === TEMPLATE_BLOCK_LANGUAGE && fence.start >= start && fence.start < end);

  return block && fenceBody(lines, block);
}

function headingRange(lines: string[], heading: string, fences: MarkdownFence[]): [number, number] {
  const wanted = heading.trim().toLowerCase();
  let level = 0;
  let start = -1;
  let next = 0;

  for (let index = 0; index < lines.length; index++) {
    if (index === fences[next]?.start) {
      index = fences[next++].end;
      continue;
    }

    const match = lines[index].match(/^(#{1,6})\s+(.*?)\s*$/u);

    if (!match) continue;

    if (start < 0) {
      if (match[2].toLowerCase() === wanted) {
        level = match[1].length;
        start = index + 1;
      }

      continue;
    }

    if (match[1].length <= level) return [start, index];
  }

  return [start, lines.length];
}
