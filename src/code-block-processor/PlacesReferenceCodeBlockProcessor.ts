import { renderSettingsTable } from "places-shared/obsidian/ui";
import { CodeBlockRegistry } from "../services/CodeBlockRegistry";
import { exampleProvider } from "../services/ProviderExamples";
import type { ProviderCapability } from "places-shared/services";

export class PlacesReferenceCodeBlockProcessor {
  constructor(private installedProviders: (capability: ProviderCapability) => readonly string[], private registry: CodeBlockRegistry = CodeBlockRegistry.instance) {}

  processReferenceCodeBlock(el: HTMLElement): void {
    const container = el.createDiv({ cls: "places-reference-container" });
    const definitions = this.registry.getAllDefinitions();

    definitions.forEach(blockDef => {
      const section = container.createDiv({ cls: "places-reference-section" });

      const header = section.createEl("h3");

      header.createEl("code", { text: blockDef.type });
      header.appendText(` - ${blockDef.description}`);

      renderSettingsTable(section, blockDef.parameters, capability => exampleProvider(capability, this.installedProviders(capability)));
    });
  }
}
