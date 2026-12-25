import { renderMapSurfaceError, type ErrorWithHelpOptions } from "places-shared/utils";
import PlacesPlugin from "../main";

export function missingQueryPluginError(plugin: 'dataview' | 'vaultquery'): ErrorWithHelpOptions {
  const name = plugin === 'dataview' ? 'Dataview' : 'VaultQuery';

  return {
    icon: "🔌",
    title: `${name} query`,
    message: `Places could not access the ${name} API.`,
    className: `${plugin}-error`,
  };
}

// Describes a missing map provider; callers that can enumerate installed providers list them below the error.
export function missingMapProviderError(providerName: string): ErrorWithHelpOptions {
  return {
    icon: "🗺️",
    title: "Map Provider Not Found",
    message: `The requested map provider "${providerName}" could not be found.`,
    className: "provider-error",
  };
}

export function renderMissingMapProvider(mapContainer: HTMLElement, providerName: string): void {
  renderMapSurfaceError(mapContainer, missingMapProviderError(providerName));

  const providers = PlacesPlugin.getAllMapProviders();
  const section = mapContainer.createDiv({ cls: "places-help-section" });

  renderInstalledMapProviders(section, providers);
  if (providers.length > 0) section.createEl("p", { text: "Update the map provider setting to use an available provider." });

  const help = mapContainer.createDiv({ cls: "places-help-reference" }).createEl("p");

  help.appendText("For complete documentation, use: ");
  help.createEl("code", { text: "```places-help```" });
}

export function renderInstalledMapProviders(section: HTMLElement, providers: readonly string[]): void {
  if (providers.length > 0) {
    section.createEl("h3", { text: "Available map providers" });
    const list = section.createEl("ul");

    for (const provider of providers) list.createEl("li", { text: provider });

    return;
  }

  const heading = section.createEl("h3");

  heading.appendText("No map providers registered. ");
  heading.createEl("a", { text: "Browse Places plugins", href: "https://obsidian.md/plugins?search=places" });
}
