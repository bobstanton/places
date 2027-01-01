import { MAP_RULE_DESCRIPTIONS } from "./settings/MapRuleDescriptions";
import { FILE_VIEWERS } from './views/FileViewers';
import { parsePlaceSearchExclusions } from 'places-shared/services';
import { formatSearchAreaText, parseSearchAreaText, readSearchArea } from './modals/PlaceSearchArea';
import { getErrorMessage, scalarToString, isOneOf } from "places-shared/utils";
import { parseCoordinate } from "places-shared/geo";
import { MAP_CONTROLS, DEFAULT_SETTINGS, DEFAULT_SPEED_WINDOW, parseInitialZoom, parseMetricWindow } from "places-shared/settings";
import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { releaseCheckSetting } from "obsidian-update-notice";
import type { TextComponent, TextAreaComponent, SettingDefinitionItem, SettingDefinitionPage as ObsidianSettingPage, SettingGroupItem } from "obsidian";
import { TileCache } from "places-shared/obsidian/map";
import { clearStoredPictures, getStoredPictureStats, isPOIFilterPattern, parseVectorLabelRenames } from "places-shared/map";
import { openLocalFile } from "places-shared/obsidian/utils";
import { parseTagFilterPatterns } from "places/core";
import type { IPlacesPluginSettings } from "places-shared/settings";
import { isSettingKey, LINE_LIST_KEYS } from "./settings/SettingKeys";
import type { PlacesSettingKey } from "./settings/SettingKeys";
import { API_USAGE_SERVICES, clearProviderQuotas, providerQuotas } from "places-shared/services";
import { type PlaceProviderExport, type ExtensionSettingsGroup } from "places-shared/obsidian/services";
import * as PlacesStatsCalculator from "./places-services/PlacesStatsCalculator";
import { type OriginSummary, type ServiceSummary } from "./places-services/PlacesStatsCalculator";
import PlacesPlugin from "./main";
import { EXTENSION_KEY_PREFIX, buildExtensionSettingsPages, parseExtensionKey } from "./settings/ExtensionSettingsPages";
import { normalizeExtensionSettingValue } from './settings/ExtensionSettingsValues';
import { TemplateReferenceSuggest } from "./settings/TemplateReferenceSuggest";
import { KnapTemplateFileSuggest } from "./settings/KnapTemplateFileSuggest";
import { TrackFileMap } from './views/TrackFileMap';

// Control keys of the form `tileCacheProvider:<name>` toggle one provider's tile-cache opt-out.
const TILE_PROVIDER_KEY_PREFIX = "tileCacheProvider:";

type SettingDefinitionPage = ObsidianSettingPage & { displayValue?: string | (() => string) };

function isSettingValue<K extends PlacesSettingKey>(key: K, value: unknown): value is IPlacesPluginSettings[K] {
  const current: unknown = DEFAULT_SETTINGS[key];

  return typeof value === typeof current && Array.isArray(value) === Array.isArray(current) && (value === null) === (current === null);
}

function writeSetting<K extends PlacesSettingKey>(settings: IPlacesPluginSettings, key: K, value: IPlacesPluginSettings[K]): void {
  settings[key] = value;
}

const ORIGIN_PAGE_SIZE = 50;

export class PlacesSettingsTab extends PluginSettingTab {
  constructor(app: App, private plugin: PlacesPlugin, private extensionSettingsGroups: Record<string, ExtensionSettingsGroup>) {
    super(app, plugin);
  }

  override getControlValue(key: string): unknown {
    if (key.startsWith(EXTENSION_KEY_PREFIX)) {
      const { plugin, localKey } = parseExtensionKey(key);
      const group = this.extensionSettingsGroups[plugin];

      if (group?.getValue) return group.getValue(localKey) ?? "";

      return PlacesPlugin.settings.extensionSettings[plugin]?.[localKey] ?? "";
    }

    if (key.startsWith(TILE_PROVIDER_KEY_PREFIX)) {
      const providerName = key.slice(TILE_PROVIDER_KEY_PREFIX.length);
      const provider = this.plugin.getRegisteredProviders()
        .find(candidate => candidate.name.toLowerCase() === providerName);

      if (provider?.features?.tileCache !== true) return false;

      return PlacesPlugin.settings.tileCacheEnabledProviders[providerName] !== false;
    }

    const settings = PlacesPlugin.settings;

    if (isOneOf(LINE_LIST_KEYS, key)) {
      return settings[key].join("\n");
    }

    if (key === "initialCenter") return settings.initialCenter.join(", ");
    if (key === "defaultSearchArea") return formatSearchAreaText(readSearchArea(settings[key]));

    if (key === "overlayCompressionLevel") {
      return String(settings[key]);
    }

    return isSettingKey(key) ? settings[key] : undefined;
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    if (key.startsWith(EXTENSION_KEY_PREFIX)) {
      const { plugin, localKey } = parseExtensionKey(key);
      const group = this.extensionSettingsGroups[plugin];
      const normalizedValue = normalizeExtensionSettingValue(localKey, value);

      if (group?.setValue) {
        await group.setValue(localKey, normalizedValue);
      } else {
        (PlacesPlugin.settings.extensionSettings[plugin] ??= {})[localKey] = scalarToString(normalizedValue);
      }

      await PlacesPlugin.saveSettings();
      if (group?.reloadOn?.includes(localKey)) {
        const cleared = (localKey === 'apiKey' || localKey === 'accessToken') && normalizedValue === '';

        if (['apiKey', 'accessToken', 'baseUrl'].includes(localKey)) clearProviderQuotas(plugin.replace(/^places-/, ''));
        await this.plugin.scheduleExtensionReload(plugin, cleared);
      }
      if (group?.updateOn?.includes(localKey)) this.update();

      return;
    }

    if (key.startsWith(TILE_PROVIDER_KEY_PREFIX)) {
      PlacesPlugin.settings.tileCacheEnabledProviders[key.slice(TILE_PROVIDER_KEY_PREFIX.length)] = value === true;
      PlacesPlugin.configureTileCache();
      await PlacesPlugin.saveSettings();

      return;
    }

    const settings = PlacesPlugin.settings;

    switch (key) {
      case "initialCenter": {
        const point = parseCoordinate(value);

        if (point) settings.initialCenter = [point.latitude, point.longitude];
        else if (value === "") settings.initialCenter = DEFAULT_SETTINGS.initialCenter;
        else return;
        break;
      }
      case "initialZoom": {
        const zoom = value === "" ? DEFAULT_SETTINGS.initialZoom : parseInitialZoom(value);

        if (zoom === undefined) return;
        settings.initialZoom = zoom;
        break;
      }
      case "defaultSearchArea": {
        const area = typeof value === "string" ? parseSearchAreaText(value) : readSearchArea(value);

        if (!area && value !== null && !(typeof value === "string" && !value.trim())) return;
        settings[key] = area ?? null;
        break;
      }
      case "placeSearchExclusions":
      case "vectorLabelRenames":
        settings[key] = String(value).trim() ? String(value).split("\n") : [];
        break;
      case "poiFilterPatterns":
      case "markerIconRules":
      case "waypointIconMappings":
        settings[key] = String(value).split("\n").map(line => line.trimEnd()).filter(line => line.trim().length > 0);
        break;
      case "newPlaceTagFilterPatterns":
        settings[key] = parseTagFilterPatterns(String(value));
        break;
      case "speedWindow":
      case "gradeWindow":
        settings[key] = String(value).trim() || DEFAULT_SETTINGS[key];
        break;
      case "clusterThresholdDesktop":
      case "clusterThresholdMobile":
        settings[key] = Math.max(0, Math.trunc(Number(value) || 0));
        break;
      case "tileCacheDurationHoursDesktop":
      case "tileCacheDurationHoursMobile":
        settings[key] = Math.min(999, Math.max(0, Math.trunc(Number(value) || 0)));
        break;
      case "overlayCacheMaxSizeMBDesktop":
      case "overlayCacheMaxSizeMBMobile":
      case "tileCacheMaxSizeMBDesktop":
      case "tileCacheMaxSizeMBMobile":
        settings[key] = Math.max(1, Math.trunc(Number(value)) || DEFAULT_SETTINGS[key]);
        break;
      case "overlayCompressionLevel":
        settings[key] = Number(value);
        break;
      default:
        if (isSettingKey(key) && isSettingValue(key, value)) writeSetting(settings, key, value);
    }

    await PlacesPlugin.saveSettings();

    if (key === 'defaultTemplate') PlacesPlugin.templateNotes?.changed();
    if (key === 'defaultMapProvider') TrackFileMap.refreshAll();

    if (key === "speedWindow" || key === "gradeWindow") {
      PlacesPlugin.applyMetricWindowSettings();
    }

    if (key === "units") {
      this.plugin.scheduleAllExtensionReloads();
    }

    if (key.startsWith("overlayCache")) {
      PlacesPlugin.configureOverlayDecodeCache();
    }

    if (key.startsWith("tileCache")) {
      PlacesPlugin.configureTileCache();
      this.update();
    }
  }

  public override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      this.generalPage(),
      this.placesAndNotesPage(),
      this.mapsPage(),
      this.markersAndLabelsPage(),
      this.tracksAndImportsPage(),
      this.extensionsPage(),
      this.cacheAndStoragePage(),
    ];
  }

  private generalPage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "General",
      desc: "Units, update checks and diagnostics.",
      displayValue: () => PlacesPlugin.settings.units === "metric" ? "Metric" : "Imperial",
      items: [
        { type: "group", cls: "places-settings-group", items: [
          {
            name: "Unit system",
            control: {
              type: "dropdown",
              key: "units",
              options: { imperial: "Imperial (miles, mph, feet)", metric: "Metric (kilometers, kph, meters)" },
            },
          },
          releaseCheckSetting(this.plugin),
        ] },
        ...this.groupWhenUseful("Diagnostics", [...this.debugItems(), this.apiUsagePage()]),
      ],
    };
  }

  private placesAndNotesPage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "Places and notes",
      desc: "Place searches, note names and templates.",
      items: [
        ...this.groupWhenUseful("Place search", [
          {
            name: "Default search area",
            desc: "Limit searches to a region. Enter west, south, east and north in decimal degrees.",
            render: setting => this.renderTextSetting(setting, "defaultSearchArea", value =>
              value.trim() && !parseSearchAreaText(value) ? "Enter four bounds in west, south, east, north order." : undefined),
          },
          {
            name: "Place search exclusions",
            desc: "Hide matching places from search results.",
            render: setting => this.renderTextAreaSetting(setting, "placeSearchExclusions", 10, value => {
              const { invalid } = parsePlaceSearchExclusions(value.split("\n"));

              if (invalid.length) return "Invalid search rules: " + invalid.join(", ");
            }),
          },
        ]),
        ...this.groupWhenUseful("Note creation", this.placeNoteItems()),
      ],
    };
  }

  private mapsPage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "Maps",
      desc: "Map defaults, controls and vector map features.",
      displayValue: () => {
        const provider = PlacesPlugin.settings.defaultMapProvider;

        return provider ? this.providerDisplayName(provider) : "First available";
      },
      items: [
        ...this.groupWhenUseful("Map defaults", this.mapDefaultItems()),
        ...this.groupWhenUseful("Map controls", MAP_CONTROLS.map(({ label, setting, description }) => ({
          name: label,
          desc: description + ".",
          control: { type: "toggle", key: setting },
        }))),
        ...this.groupWhenUseful("Vector maps", this.vectorMapItems()),
      ],
    };
  }

  private markersAndLabelsPage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "Markers and labels",
      desc: "Icons, labels and marker clustering.",
      items: [
        ...this.groupWhenUseful("Icons", this.iconItems()),
        ...this.groupWhenUseful("Labels", this.labelItems()),
        ...this.groupWhenUseful("Marker clustering", this.clusteringItems()),
      ],
    };
  }

  private tracksAndImportsPage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "Tracks and imports",
      desc: "Track measurements, file viewers and imports.",
      items: [
        ...this.groupWhenUseful("Track measurements", this.measurementItems()),
        ...this.groupWhenUseful("File viewers", [
          { name: "", desc: "Open these files on a map in Places. Reload the plugin to apply changes. Import settings are independent." },
          ...FILE_VIEWERS.map(({ name, key }) => ({ name, control: { type: "toggle" as const, key } })),
        ]),
        ...this.groupWhenUseful("Import behavior", this.fileImportItems()),
      ],
    };
  }

  private extensionsPage(): SettingDefinitionPage {
    const extensionCount = Object.keys(this.extensionSettingsGroups).length;
    const pages = this.extensionItems();
    const providerPages = pages.filter(({ category }) => category === "provider").map(({ page }) => page);
    const featurePages = pages.filter(({ category }) => category === "feature").map(({ page }) => page);
    const items: SettingDefinitionItem[] = [];

    items.push(...this.groupWhenUseful("Providers", providerPages));
    items.push(...this.groupWhenUseful("Feature extensions", featurePages));
    if (items.length === 0) items.push({ name: "", desc: "No configurable Places extensions are installed." });

    return {
      type: "page",
      name: "Extensions",
      desc: "Configure installed Places providers and feature extensions.",
      displayValue: extensionCount === 1 ? "1 configurable extension" : `${extensionCount} configurable extensions`,
      items,
    };
  }

  private cacheAndStoragePage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "Cache and storage",
      desc: "Map tiles, thumbnails, track memory and overlay storage.",
      displayValue: () => this.tileCacheSummary(),
      items: [
        ...this.groupWhenUseful("Desktop tile cache", this.tileCacheItems("Desktop")),
        ...this.groupWhenUseful("Mobile tile cache", this.tileCacheItems("Mobile")),
        ...this.groupWhenUseful("Tile caching by provider", this.tileCacheProviderItems()),
        ...this.groupWhenUseful("Decoded track cache", this.decodedTrackCacheItems()),
        ...this.groupWhenUseful("Overlay storage", this.overlayStorageItems()),
        ...this.groupWhenUseful("Clear cached data", [this.cachedTilesItem(), this.markerThumbnailsItem()]),
      ],
    };
  }

  private groupWhenUseful(heading: string, items: SettingGroupItem[]): SettingDefinitionItem[] {
    if (items.length <= 1) return items;

    return [{ type: "group", heading, cls: "places-settings-group", items }];
  }

  private placeNoteItems(): SettingGroupItem[] {
    return [
      {
        name: "Place note name format",
        desc: "Use place fields such as {this.name}, {this.city}, {this.state} and {this.yyyymmdd}. {this.originalName} is the current note name.",
        render: setting => this.renderTextSetting(setting, "noteNameFormat"),
      },
      {
        name: "Track note name format",
        desc: "For GPX, FIT and recorded tracks. Accepts {this.name}, {this.filename}, {this.yyyymmdd}, {this.state} and {this.activity}.",
        render: setting => this.renderTextSetting(setting, "gpxNoteNameFormat"),
      },
      {
        name: "New place content template",
        desc: "Set the initial content of new place notes.",
        render: (setting: Setting) => this.renderNewPlaceTemplate(setting),
      },
      this.textAreaItem("newPlaceTagFilterPatterns", "New place tag filters", "Exclude tags when creating or updating place notes.", 6),
    ];
  }

  private mapDefaultItems(): SettingGroupItem[] {
    const installedProviders = PlacesPlugin.getAllMapProviders().sort((a, b) => a.localeCompare(b));
    const providerOptions: Record<string, string> = { "": "First available" };

    for (const provider of installedProviders) {
      providerOptions[provider] = this.providerDisplayName(provider);
    }

    return [
      {
        name: "Default map provider",
        desc: "Provider used when a map or template omits mapProvider.",
        control: { type: "dropdown", key: "defaultMapProvider", options: providerOptions, defaultValue: DEFAULT_SETTINGS.defaultMapProvider },
      },
      {
        name: "Default template",
        desc: "Apply common settings to map blocks, Bases maps and file views.",
        render: (setting: Setting) => this.renderDefaultTemplate(setting),
      },
      {
        name: "Initial center",
        desc: "Latitude, longitude in decimal degrees for empty maps.",
        control: {
          type: "text", key: "initialCenter",
          validate: value => value && !parseCoordinate(value) ? "Enter latitude, longitude." : undefined,
        },
      },
      {
        name: "Initial zoom",
        desc: "Zoom level for empty maps.",
        control: { type: "number", key: "initialZoom", min: 0, max: 24 },
      },
      {
        name: "Show help with empty map",
        desc: "Show place-creation help below maps with no results.",
        control: { type: "toggle", key: "showHelpWithEmptyMap" },
      },
    ];
  }

  private renderNewPlaceTemplate(setting: Setting): () => void {
    let suggest: KnapTemplateFileSuggest | undefined;

    setting.addText(text => {
      const save = this.bindResettableText(setting, "newPlaceTemplate", text);

      suggest = new KnapTemplateFileSuggest(this.app, text.inputEl);
      suggest.onSelect(value => {
        text.setValue(value);
        save(value);
        suggest?.close();
      });
    });

    return () => suggest?.close();
  }

  private renderDefaultTemplate(setting: Setting): () => void {
    let suggest: TemplateReferenceSuggest | undefined;

    setting.addText(text => {
      const save = this.bindResettableText(setting, "defaultTemplate", text);

      suggest = new TemplateReferenceSuggest(this.app, text.inputEl);
      suggest.onSelect(value => {
        text.setValue(value);
        text.inputEl.setSelectionRange(value.length - 2, value.length - 2);
        save(value);
        suggest?.close();
      });
    });

    return () => suggest?.close();
  }

  private measurementItems(): SettingGroupItem[] {
    const metricWindowValidator = (defaultValue: string) => (value: string): string | void => {
      const effective = value.trim() || defaultValue;

      try {
        parseMetricWindow(effective, DEFAULT_SPEED_WINDOW);
      } catch (error) {
        return getErrorMessage(error);
      }
    };

    return [
      {
        name: "Speed window",
        desc: "Distance or time span used to average speed and pace.",
        control: { type: "text", key: "speedWindow", validate: metricWindowValidator(DEFAULT_SETTINGS.speedWindow) },
      },
      {
        name: "Grade window",
        desc: "Rolling-grade window. Map blocks require a distance; charts also accept time.",
        control: { type: "text", key: "gradeWindow", validate: metricWindowValidator(DEFAULT_SETTINGS.gradeWindow) },
      },
    ];
  }

  private textAreaItem(key: PlacesSettingKey, name: string, desc: string, rows: number): SettingGroupItem {
    return { name, desc, render: setting => this.renderTextAreaSetting(setting, key, rows) };
  }

  private labelItems(): SettingGroupItem[] {
    return [
      this.textAreaItem("defaultLabelTemplate", "Default label template", "Control the text beside place markers.", 1),
      this.textAreaItem("defaultRouteLabelTemplate", "Default route label template", "Control the text along routes.", 1),
      this.textAreaItem("waypointLabelTemplate", "Waypoint label template", "Control the text beside waypoints.", 1),
      this.textAreaItem("pathStartLabelTemplate", "Track start label", "Label the beginning of a track.", 1),
      this.textAreaItem("pathMidpointLabelTemplate", "Track midpoint label", "Label the midpoint of a track.", 1),
      this.textAreaItem("pathEndLabelTemplate", "Track end label", "Label the end of a track.", 1),
      this.textAreaItem("defaultLabelStyles", "Default label styles", MAP_RULE_DESCRIPTIONS.labelStyles, 6),
    ];
  }

  private iconItems(): SettingGroupItem[] {
    return [
      {
        name: "Default marker icon",
        desc: "Display this icon when no other icon is available.",
        render: setting => this.renderTextSetting(setting, "defaultMarkerIcon"),
      },
      this.textAreaItem("markerIconRules", "Default marker icon rules", MAP_RULE_DESCRIPTIONS.markerIconRules, 8),
      this.textAreaItem("waypointIconMappings", "Waypoint icons", MAP_RULE_DESCRIPTIONS.waypointIconMappings, 8),
      this.textAreaItem("defaultIconStyles", "Default icon styles", MAP_RULE_DESCRIPTIONS.iconStyles, 6),
    ];
  }

  private vectorMapItems(): SettingGroupItem[] {
    return [
      {
        name: "POI discovery",
        desc: "Select points of interest on vector maps to view details.",
        control: { type: "toggle", key: "poiDiscovery" },
      },
      {
        name: "POI filter patterns",
        desc: MAP_RULE_DESCRIPTIONS.poiFilterPatterns,
        render: setting => this.renderTextAreaSetting(setting, "poiFilterPatterns", 4, value => {
          const invalid = value.split("\n").map(line => line.trim()).filter(line => line && !isPOIFilterPattern(line));

          if (invalid.length) return `Use category values separated by |. Unsupported rules: ${invalid.join(", ")}`;
        }),
      },
      {
        name: "Vector map label renames",
        desc: MAP_RULE_DESCRIPTIONS.vectorLabelRenames,
        render: setting => this.renderTextAreaSetting(setting, "vectorLabelRenames", 7,
          value => parseVectorLabelRenames(value.split("\n")).error),
      },
    ];
  }

  private bindResettableText(
    setting: Setting,
    key: PlacesSettingKey,
    text: TextComponent | TextAreaComponent,
    validate?: (value: string) => string | void,
  ): (value: string) => void {
    const validation = validate ? setting.controlEl.createDiv({ cls: "places-settings-validation places-settings-validation-error" }) : undefined;
    const check = (value: string): boolean => {
      if (!validate) return true;
      const error = validate(value) ?? "";

      text.inputEl.setCustomValidity(error);
      text.inputEl.setAttribute("aria-invalid", String(Boolean(error)));
      validation?.setText(error);

      return !error;
    };
    const initial = DEFAULT_SETTINGS[key];
    const defaultText = Array.isArray(initial) ? initial.join("\n") : scalarToString(initial);
    const current = scalarToString(this.getControlValue(key));
    let updateReset!: (value: string) => void;

    setting.setClass("places-setting-text");
    setting.settingEl.querySelectorAll(":scope > .places-settings-reset").forEach(button => button.remove());
    setting.addExtraButton(button => {
      updateReset = value => {
        const disabled = value === defaultText;

        button.setDisabled(disabled);
        button.extraSettingsEl.setAttribute("aria-disabled", String(disabled));
      };
      updateReset(current);
      button.setIcon("rotate-ccw").setTooltip("Reset to default");
      button.extraSettingsEl.addClass("places-settings-reset");
      setting.controlEl.before(button.extraSettingsEl);
      button.onClick(async () => {
        text.setValue(defaultText);
        check(defaultText);
        updateReset(defaultText);
        await this.setControlValue(key, defaultText);
      });
    });

    const save = (value: string): void => {
      updateReset(value);
      if (check(value)) void this.setControlValue(key, value);
    };

    text.setValue(current).onChange(save);
    check(current);

    return save;
  }

  private renderTextSetting(setting: Setting, key: PlacesSettingKey, validate?: (value: string) => string | void): void {
    setting.addText(text => { this.bindResettableText(setting, key, text, validate); });
  }

  private renderTextAreaSetting(setting: Setting, key: PlacesSettingKey, rows: number, validate?: (value: string) => string | void): void {
    setting.addTextArea(text => {
      text.inputEl.rows = rows;
      this.bindResettableText(setting, key, text, validate);
    });
  }

  private clusteringItems(): SettingGroupItem[] {
    return [
      {
        name: "Desktop clustering threshold",
        desc: "Minimum point count for clustering on desktop.",
        control: { type: "number", key: "clusterThresholdDesktop", min: 0 },
      },
      {
        name: "Mobile clustering threshold",
        desc: "Minimum point count for clustering on mobile.",
        control: { type: "number", key: "clusterThresholdMobile", min: 0 },
      },
      {
        name: "Cluster overlay points",
        desc: "Include GeoJSON overlay points when clustering markers.",
        control: { type: "toggle", key: "clusterGeoJsonOverlays" },
      },
      {
        name: "Cluster appearance",
        desc: "",
        control: {
          type: "dropdown",
          key: "clusterStyle",
          options: { circles: "Counted circles", heatmap: "Density heatmap" },
        },
      },
    ];
  }

  private fileImportItems(): SettingGroupItem[] {
    const mode = (format: string, key: PlacesSettingKey, options: Record<string, string> = { "single-note": "Import as a single note" }): SettingGroupItem => ({
      name: `${format} import mode`,
      desc: `How Places handles ${format} files dropped into notes.`,
      control: { type: "dropdown", key, options: { disabled: "Do nothing", ...options } },
    });

    return [
      mode("GPX", "gpxImportMode", { "single-note": "All tracks in one note", "one-per-track": "Each track as a separate note" }),
      mode("FIT", "fitImportMode"),
      mode("GeoJSON", "geoJsonImportMode", { "single-note": "All features in one note", "one-per-feature": "Each feature as a separate note" }),
      mode("CSV", "csvImportMode"),
      {
        name: "Drop on existing note",
        control: {
          type: "dropdown",
          key: "importDropOnNote",
          options: { "create-new": "Create new note", update: "Update existing note" },
        },
      },
    ];
  }

  private overlayStorageItems(): SettingGroupItem[] {
    const compressionOptions: Record<string, string> = {};

    for (let level = 1; level <= 19; level++) compressionOptions[String(level)] = String(level);

    return [
      {
        name: "Precompute overlay cache",
        desc: "Store render-ready GeoJSON with imported GPX, FIT, and CSV data.",
        control: { type: "toggle", key: "precomputeOverlayCache" },
      },
      {
        name: "Overlay compression level",
        desc: "Zstandard level used when writing overlay data. Higher levels take longer and use less space.",
        control: { type: "dropdown", key: "overlayCompressionLevel", options: compressionOptions },
      },
    ];
  }

  private extensionItems(): Array<{ category: "provider" | "feature"; page: SettingDefinitionPage }> {
    return buildExtensionSettingsPages(this.extensionSettingsGroups);
  }

  private tileCacheItems(platform: "Desktop" | "Mobile"): SettingGroupItem[] {
    const duration = `tileCacheDurationHours${platform}` as const;

    return [
      {
        name: "Cache duration",
        desc: `How long to keep cached tiles, in hours.`,
        control: { type: "number", key: duration, min: 0, max: 999 },
      },
      {
        name: "Cache size",
        desc: "Approximate rolling cache size in MB.",
        visible: () => PlacesPlugin.settings[duration] > 0,
        control: { type: "number", key: `tileCacheMaxSizeMB${platform}`, min: 1 },
      },
    ];
  }

  private decodedTrackCacheItems(): SettingGroupItem[] {
    return [
      {
        name: "Desktop memory limit",
        aliases: ["Decoded track cache"],
        desc: "Memory in MB for decoded track geometry. A map whose tracks exceed it decodes some of them again on every render.",
        control: { type: "number", key: "overlayCacheMaxSizeMBDesktop", min: 1 },
      },
      {
        name: "Mobile memory limit",
        aliases: ["Decoded track cache"],
        desc: "Memory in MB for decoded track geometry on mobile.",
        control: { type: "number", key: "overlayCacheMaxSizeMBMobile", min: 1 },
      },
    ];
  }

  private providerDisplayName(name: string): string {
    return this.extensionSettingsGroups[name.toLowerCase()]?.heading ?? name;
  }

  private tileCacheProviderItems(): SettingGroupItem[] {
    const providers = this.plugin.getRegisteredProviders()
      .filter(provider => provider.map)
      .sort((a, b) => a.name.localeCompare(b.name));

    if (providers.length === 0) {
      return [{
        name: "Tile caching by provider",
        desc: "No map providers are currently available.",
      }];
    }

    return providers.map(provider => this.tileCacheProviderItem(provider));
  }

  private cachedTilesItem(): SettingGroupItem {
    return {
      name: "Map tiles",
      aliases: ["Clear cache", "Cached tiles"],
      render: (setting: Setting) => this.renderCachedTiles(setting),
    };
  }

  private markerThumbnailsItem(): SettingGroupItem {
    return {
      name: "Marker thumbnails",
      aliases: ["Clear thumbnails", "Picture cache"],
      render: (setting: Setting) => this.renderMarkerThumbnails(setting),
    };
  }

  private renderMarkerThumbnails(setting: Setting): void {
    const updateStats = async (): Promise<void> => {
      try {
        const stats = await getStoredPictureStats();

        setting.setDesc(`${stats.count.toLocaleString()} thumbnails, ${(stats.sizeBytes / 1024 / 1024).toFixed(1)} MB. Shared across vaults on this device. Visible markers reload after clearing.`);
      } catch (error) {
        setting.setDesc(getErrorMessage(error));
      }
    };

    setting.setDesc("Loading thumbnail statistics...");
    void updateStats();
    setting.addButton(button => {
      button.setButtonText("Clear thumbnails");
      button.buttonEl.addClass("mod-warning");
      button.onClick(async () => {
        button.setDisabled(true);
        try {
          const cleared = await clearStoredPictures();

          new Notice(`Cleared ${cleared.toLocaleString()} marker thumbnails`);
          await updateStats();
        } catch (error) {
          new Notice(`Could not clear marker thumbnails. ${getErrorMessage(error)}`);
        } finally {
          button.setDisabled(false);
        }
      });
    });
  }

  private tileCacheSummary(): string {
    const desktop = PlacesPlugin.settings.tileCacheDurationHoursDesktop > 0;
    const mobile = PlacesPlugin.settings.tileCacheDurationHoursMobile > 0;

    if (desktop && mobile) return "Tiles on desktop and mobile";
    if (desktop) return "Tiles on desktop";
    if (mobile) return "Tiles on mobile";

    return "Tile caching off";
  }

  private tileCacheProviderItem(provider: PlaceProviderExport): SettingGroupItem {
    const providerName = provider.name.toLowerCase();
    const supportsTileCache = provider.features?.tileCache === true;

    return {
      name: this.providerDisplayName(provider.name),
      desc: supportsTileCache ? undefined : "Tile caching is not supported.",
      control: {
        type: "toggle",
        key: `${TILE_PROVIDER_KEY_PREFIX}${providerName}`,
        disabled: !supportsTileCache,
        ...(supportsTileCache ? {} : { defaultValue: false }),
      },
    };
  }

  private renderCachedTiles(setting: Setting): void {
    setting.setDesc("Loading cache statistics...");
    setting.addButton((button) => {
      button.setButtonText("Clear tiles");
      button.buttonEl.addClass("mod-warning");
      button.onClick(async () => {
        await TileCache.clear();
        setting.setDesc("The tile cache is empty.");
        button.setButtonText("Cache cleared!");
        new Notice("Places tile cache cleared");
        window.setTimeout(() => {
          button.setButtonText("Clear tiles");
        }, 2000);
      });
    });
    void TileCache.getStats().then((cacheStats) => {
      setting.setDesc(`${cacheStats.count} entries, ${Math.round(cacheStats.sizeBytes / 1024 / 1024 * 10) / 10} MB`);
    });
  }

  private debugItems(): SettingGroupItem[] {
    return [
      {
        name: "Console log level",
        desc: "Lowest severity written to the developer console.",
        control: {
          type: "dropdown",
          key: "consoleLogLevel",
          options: {
            none: "None",
            error: "Errors",
            warn: "Warnings and errors",
            info: "Info, warnings, and errors",
            debug: "Debug and above",
          },
        },
      },
    ];
  }

  private apiUsagePage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "API usage",
      desc: "Requests made to provider APIs.",
      displayValue: () => {
        const total = PlacesStatsCalculator.aggregate(this.serviceSummaries()).lifetime.totalCalls;

        return total === 1 ? "1 call" : `${total} calls`;
      },
      items: [
        {
          name: "API usage",
          searchable: false,
          render: (setting: Setting) => {
            setting.settingEl.empty();
            setting.settingEl.addClass("places-settings-stats-item");
            this.renderUsageStatistics(setting.settingEl);
          },
        },
      ],
    };
  }

  private serviceSummaries(): ServiceSummary[] {
    return PlacesStatsCalculator.summarizeServices(PlacesPlugin.settings.apiStats);
  }

  private renderUsageStatistics(containerEl: HTMLElement): void {
    containerEl.empty();
    const statsEl = containerEl.createDiv({ cls: "places-settings-stats" });
    const summaries = this.serviceSummaries();

    for (const quota of providerQuotas()) {
      const unit = quota.provider === "graphhopper" ? "credits" : "requests";
      const details = [];
      if (quota.remaining !== undefined) details.push(`${quota.remaining}${quota.limit === undefined ? "" : " of " + quota.limit} ${unit} left`);
      else if (quota.limit !== undefined) details.push(`Limit of ${quota.limit} ${unit}`);
      if (quota.cost !== undefined) details.push(`Last call used ${quota.cost} credits`);
      if (quota.reset) details.push(`Resets ${new Date(quota.reset).toLocaleString()}`);
      if (quota.retryAt && quota.retryAt > Date.now()) details.push(`Retry after ${new Date(quota.retryAt).toLocaleString()}`);
      details.push(`Checked ${new Date(quota.observed).toLocaleTimeString()}`);
      new Setting(statsEl).setName(`${this.titleCase(quota.provider)} · ${quota.operation}`).setDesc(details.join(" · "));
    }

    if (summaries.length === 0) {
      statsEl.createEl("p", {
        text: "No API calls have been made yet.",
        cls: "places-centered places-empty"
      });
    } else {
      this.addServiceTable(statsEl, summaries, summary => {
        containerEl.empty();
        new Setting(containerEl)
          .setName(`${this.titleCase(summary.provider)} - ${this.serviceTitle(summary)}`)
          .setHeading()
          .addButton(button => button.setButtonText("Back to API usage").onClick(() => this.renderUsageStatistics(containerEl)));
        this.renderServiceDetail(containerEl, summary);
      });
      this.addSummaryCards(statsEl, summaries);
    }

    new Setting(statsEl).setName("Reset API stats")
      .setDesc("Clear usage totals, daily history, and recorded note and block activity.")
      .addButton(button => button.setButtonText("Reset stats").setDestructive().onClick(async () => {
        button.setDisabled(true);

        try {
          await this.plugin.resetApiStats();
          clearProviderQuotas();
          this.renderUsageStatistics(containerEl);
          new Notice("API usage statistics reset");
        } catch (error) {
          new Notice(`Could not reset API stats: ${getErrorMessage(error)}`);
        } finally {
          button.setDisabled(false);
        }
      }));
  }

  private addSummaryCards(container: HTMLElement, summaries: ServiceSummary[]): void {
    const stats = PlacesStatsCalculator.aggregate(summaries);
    const statsGrid = container.createDiv({ cls: "places-stats-grid" });

    const successRate = stats.lifetime.totalCalls > 0
      ? Math.round((stats.lifetime.successfulCalls / stats.lifetime.totalCalls) * 100)
      : 0;

    this.addStatCard(statsGrid, "Total calls", stats.lifetime.totalCalls.toString());
    this.addStatCard(statsGrid, "Success rate", `${successRate}%`);
    this.addStatCard(statsGrid, "Avg response time", `${Math.round(stats.lifetime.averageTime)}ms`);
    this.addStatCard(statsGrid, "Cache hits", stats.lifetime.cacheHits.toString());
    this.addStatCard(statsGrid, "Today", stats.todayCalls.toString());
    this.addStatCard(statsGrid, "This month", stats.monthCalls.toString());

    if (stats.lastCall) {
      this.addStatCard(statsGrid, "Last call", new Date(stats.lastCall).toLocaleDateString());
    }
  }

  private addServiceTable(container: HTMLElement, summaries: ServiceSummary[], onSelect: (summary: ServiceSummary) => void): void {
    const tableContainer = container.createDiv({ cls: "places-service-table-container" });
    const table = tableContainer.createEl("table", { cls: "places-service-table places-api-usage-table" });

    const headerRow = table.createEl("thead").createEl("tr");

    for (const heading of ["Provider", "Service", "Calls", "Cache hits", "Failed", "Avg. time", "Today", "This week", "This month", "% of total"]) {
      headerRow.createEl("th", { text: heading });
    }

    const tbody = table.createEl("tbody");
    const totalCalls = summaries.reduce((sum, summary) => sum + summary.lifetime.totalCalls, 0);

    for (const summary of summaries) {
      const percentage = totalCalls > 0 ? Math.round((summary.lifetime.totalCalls / totalCalls) * 100) : 0;

      const row = tbody.createEl("tr", { cls: "places-service-row" });

      row.addEventListener("click", event => {
        event.preventDefault();
        onSelect(summary);
      });
      row.createEl("td").createEl("a", {
        text: this.titleCase(summary.provider), cls: "places-service-link", href: "#",
        attr: { "aria-label": `View ${this.titleCase(summary.provider)} - ${this.serviceTitle(summary)} usage` },
      });
      row.createEl("td", { text: this.serviceTitle(summary) });
      row.createEl("td", { text: summary.lifetime.totalCalls.toLocaleString() });
      row.createEl("td", { text: summary.lifetime.cacheHits.toLocaleString() });
      row.createEl("td", { text: summary.lifetime.failedCalls.toLocaleString() });
      row.createEl("td", { text: `${Math.round(summary.lifetime.averageTime)}ms` });
      row.createEl("td", { text: summary.todayCalls.toLocaleString() });
      row.createEl("td", { text: summary.weekCalls.toLocaleString() });
      row.createEl("td", { text: summary.monthCalls.toLocaleString() });
      row.createEl("td", { text: `${percentage}%` });
    }
  }

  private renderServiceDetail(container: HTMLElement, summary: ServiceSummary): void {
    const key = `${summary.provider}:${summary.service}`;

    this.addDailyHistory(container, summary);
    this.addOriginTable(container, "Notes", "Note", PlacesStatsCalculator.summarizeOrigins(PlacesPlugin.settings.apiOrigins, 'notes', key), true);
    this.addOriginTable(container, "Blocks", "Block", PlacesStatsCalculator.summarizeOrigins(PlacesPlugin.settings.apiOrigins, 'blocks', key), false);

    if (summary.service === API_USAGE_SERVICES.tiles) {
      container.createEl("p", {
        text: "Request counts for tiles, styles, sprites, and terrain include all maps using this provider.",
        cls: "places-setting-description",
      });
    }
  }

  private addDailyHistory(container: HTMLElement, summary: ServiceSummary): void {
    const days = PlacesStatsCalculator.summarizeDays(PlacesPlugin.settings.apiStats, `${summary.provider}:${summary.service}`);

    new Setting(container).setName("Recent days").setHeading();

    if (days.length === 0) {
      container.createEl("p", { text: "No data recorded", cls: "places-centered places-empty" });

      return;
    }

    const table = container.createDiv({ cls: "places-service-table-container" }).createEl("table", { cls: "places-service-table" });
    const headerRow = table.createEl("thead").createEl("tr");

    for (const heading of ["Day", "Calls", "Cache hits", "Failed", "Avg response time"]) {
      headerRow.createEl("th", { text: heading });
    }

    const tbody = table.createEl("tbody");

    for (const day of days) {
      const row = tbody.createEl("tr");

      row.createEl("td", { text: day.date });
      row.createEl("td", { text: day.totalCalls.toString() });
      row.createEl("td", { text: day.cacheHits.toString() });
      row.createEl("td", { text: day.failedCalls.toString() });
      row.createEl("td", { text: `${Math.round(day.averageTime)}ms` });
    }
  }

  private addOriginTable(container: HTMLElement, heading: string, columnName: string, origins: OriginSummary[], asLinks: boolean): void {
    if (origins.length === 0) return;
    new Setting(container).setName(heading).setHeading();

    const table = container.createDiv({ cls: "places-service-table-container" }).createEl("table", { cls: "places-service-table" });
    const headerRow = table.createEl("thead").createEl("tr");

    for (const columnHeading of [columnName, "Calls", "Cache hits", "Failed", "Last call"]) {
      headerRow.createEl("th", { text: columnHeading });
    }

    const tbody = table.createEl("tbody");

    const more = container.createEl("button");
    let offset = 0;
    const showMore = (): void => {
      const end = Math.min(offset + ORIGIN_PAGE_SIZE, origins.length);

      for (; offset < end; offset++) {
        const origin = origins[offset];
        const row = tbody.createEl("tr");
        const cell = row.createEl("td");

        if (asLinks) {
          const link = cell.createEl("a", { text: origin.key, href: "#", cls: "places-origin-link" });

          link.addEventListener("click", event => {
            event.preventDefault();
            openLocalFile(this.app, origin.key);
          });
        } else {
          cell.setText(origin.key);
        }

        row.createEl("td", { text: origin.calls.toString() });
        row.createEl("td", { text: origin.cacheHits.toString() });
        row.createEl("td", { text: origin.failedCalls.toString() });
        row.createEl("td", { text: origin.lastCall > 0 ? new Date(origin.lastCall).toLocaleDateString() : "" });
      }

      if (offset === origins.length) more.remove();
      else more.setText(`Show more (${offset} of ${origins.length})`);
    };

    more.addEventListener("click", showMore);
    showMore();
  }

  private serviceTitle(summary: ServiceSummary): string {
    return this.titleCase(summary.service.replace(/([a-z])([A-Z])/gu, '$1 $2').toLowerCase());
  }

  private titleCase(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  private addStatCard(container: HTMLElement, label: string, value: string): void {
    const card = container.createDiv({ cls: "places-stat-card" });

    card.createDiv({
      text: value,
      cls: "places-stat-value"
    });

    card.createDiv({
      text: label,
      cls: "places-stat-label"
    });
  }
}
