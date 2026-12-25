import { templateInputs } from './BlockTemplateResolver';
import { App, TFile } from "obsidian";
import { extractTemplateBlock, parseTemplateReference, type TemplateReference } from 'places/core';
export { extractTemplateBlock, parseTemplateReference, TEMPLATE_BLOCK_LANGUAGE } from "places/core";
export type { TemplateReference } from "places/core";

// A template is a `places-template` block in a note, referenced by link.
//
// There is no template folder. A link identifies a note wherever it lives, and
// `#heading` names one template in a note that holds several - both resolved
// with Obsidian's own link semantics rather than a parallel lookup scheme.
//
// Bodies are cached per note and dropped when the note changes, because a
// template is read on every render of every block that references it.
export class TemplateNoteService {
  private readonly bodies = new Map<string, { mtime: number; markdown: string }>();

  constructor(private readonly app: App) {}

  // Forget one note's cached content, or all of it when no path is given.
  invalidate(path?: string): void {
    if (path === undefined) this.bodies.clear();
    else this.bodies.delete(path);
  }

  private readonly subscriptions = new Map<object, { matches: (path?: string, name?: string) => boolean; refresh: () => void }>();
  revision = 0;

  watch(owner: object, settings: Record<string, unknown>, sourcePath: string, defaultTemplate: string | undefined, refresh: () => void): () => void {
    const { references, vaultDefault, usesDefault } = templateInputs(settings, defaultTemplate);
    const links = [...references, vaultDefault].filter(Boolean).flatMap(raw => {
      const reference = parseTemplateReference(raw);
      return reference ? [reference] : [];
    });
    const resolve = (reference: TemplateReference) => this.resolveFile(reference, sourcePath)?.path;
    const paths = links.map(resolve);
    const names = links.map(link => link.linkpath.split('/').pop()?.replace(/\.md$/iu, '').toLowerCase());
    const matches = (path?: string, name?: string) => path === undefined ? usesDefault
      : paths.includes(path) || (names.includes(name) && links.some(link => resolve(link) === path));
    const subscription = { matches, refresh };

    this.subscriptions.set(owner, subscription);
    return () => {
      if (this.subscriptions.get(owner) === subscription) this.subscriptions.delete(owner);
    };
  }

  changed(path?: string): void {
    if (path && !path.toLowerCase().endsWith('.md')) return;
    const name = path?.split('/').pop()?.slice(0, -3).toLowerCase();
    const affected = [...this.subscriptions.values()].filter(entry => entry.matches(path, name));

    if (!path || this.bodies.has(path) || affected.length) this.revision++;
    if (path) this.invalidate(path);
    for (const entry of affected) entry.refresh();
  }

  // The note a reference resolves to, relative to the note holding the block.
  resolveFile(reference: TemplateReference, sourcePath: string): TFile | undefined {
    return this.app.metadataCache.getFirstLinkpathDest(reference.linkpath, sourcePath) ?? undefined;
  }

  // The template body a reference resolves to, or undefined when the note does
  // not exist or holds no matching `places-template` block.
  async readBody(raw: string, sourcePath: string): Promise<string | undefined> {
    const reference = parseTemplateReference(raw);

    if (!reference) return undefined;

    const file = this.resolveFile(reference, sourcePath);

    if (!file) return undefined;

    const mtime = file.stat.mtime;
    const cached = this.bodies.get(file.path);
    const markdown = cached && cached.mtime === mtime
      ? cached.markdown
      : await this.app.vault.cachedRead(file);

    if (file.stat.mtime === mtime) this.bodies.set(file.path, { mtime, markdown });

    return extractTemplateBlock(markdown, reference.heading);
  }
}
