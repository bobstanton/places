import { recordSourcePathRename, sourcePathStatePrefix } from './SourcePathRenames';
import type { SharedSelection } from 'places-shared/obsidian/services';

interface SelectionListener {
  sourcePath: string;
  channel: string;
  handler: (selection: SharedSelection | undefined) => void;
}

const selections = new Map<string, Map<string, SharedSelection>>();
const listeners = new Set<SelectionListener>();

const channelName = (channel: string | undefined): string => channel || 'primary';

export function getSharedSelection(sourcePath: string, channel?: string): SharedSelection | undefined {
  return selections.get(sourcePathStatePrefix(sourcePath))?.get(channelName(channel));
}

export function publishSharedSelection(sourcePath: string, selection: SharedSelection | undefined, channel?: string): void {
  const prefix = sourcePathStatePrefix(sourcePath);
  const name = channelName(channel);
  const record = selections.get(prefix) ?? new Map<string, SharedSelection>();

  if (selection) record.set(name, selection);
  else record.delete(name);
  if (record.size) selections.set(prefix, record);
  else selections.delete(prefix);

  for (const listener of [...listeners]) {
    if (listener.channel === name && sourcePathStatePrefix(listener.sourcePath) === prefix) listener.handler(selection);
  }
}

export function subscribeSharedSelection(sourcePath: string, handler: (selection: SharedSelection | undefined) => void, channel?: string): () => void {
  const listener = { sourcePath, channel: channelName(channel), handler };

  listeners.add(listener);

  return () => { listeners.delete(listener); };
}

export function migrateSourcePathState(oldPath: string, newPath: string): void {
  if (oldPath === newPath) return;
  const oldPrefix = sourcePathStatePrefix(oldPath);

  recordSourcePathRename(oldPath, newPath);
  const record = selections.get(oldPrefix);

  if (!record) return;
  const newPrefix = sourcePathStatePrefix(newPath);

  selections.delete(oldPrefix);
  selections.set(newPrefix, new Map([...record, ...selections.get(newPrefix) ?? []]));
}
