import type { TFile } from 'obsidian';

const revisions = new WeakMap<TFile, number>();

export function overlayRevision(file: TFile): number {
  return revisions.get(file) ?? 0;
}

export function markOverlayChanged(file: TFile): void {
  revisions.set(file, overlayRevision(file) + 1);
}
