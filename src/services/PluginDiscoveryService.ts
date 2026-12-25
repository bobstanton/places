import { App } from "obsidian";
import { IPlacePluginExtension } from "places-shared/obsidian/services";
import { isRecord } from "places-shared/utils";
import { installedPlugins } from "../ObsidianInternals";

export interface DiscoveredPlugin {
  pluginId: string;
  // Plugin id without the "places-" prefix ("places-mapbox" -> "mapbox").
  name: string;
  extension: IPlacePluginExtension;
  apiVersion: number | undefined;
}

function isPlacesExtension(value: unknown): value is IPlacePluginExtension {
  return isRecord(value) && typeof value.getPlaceExports === 'function';
}

export class PluginDiscoveryService {
  constructor(private app: App) {}

  discoverPlugins(): DiscoveredPlugin[] {
    return Object.entries(installedPlugins(this.app)).flatMap(([pluginId, extension]) => pluginId.startsWith('places-') && isPlacesExtension(extension)
      ? [{ pluginId, name: pluginId.slice('places-'.length), extension, apiVersion: extension.placesExtensionApiVersion }]
      : []);
  }
}
