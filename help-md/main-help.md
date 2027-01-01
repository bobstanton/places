---
id: main-help
title: Places Help
---

# Places help

![[snippets/add-places-methods.md]]

Indent with spaces, tabs, or both. Tabs advance to the next two-column stop. Align fields within each list item. Tabs inside values and literal text stay intact.

{{dynamic:mapProviders}}

## Map view

**Toggle map view** switches between the note and the map at the cursor, or the first map if the cursor is elsewhere.

Set `name` on a `places` or `places-heatmap` block to label it in Map view. The fallback order is preceding heading, provider or heatmap strategy, then numbered label.

## Map controls

Tap the map to toggle controls. Panning preserves their visibility.

Override **Settings > Places > Maps > Map controls** per button. Omitted buttons inherit template or vault settings.

```places
mapControls:
  currentLocation: true
  findMarker: true
  searchPlaces: true
  overlayActions: true
  export: false
  refresh: true
```

**Current location** requires location access. **Find marker** searches markers and named waypoints on loaded tracks. Waypoint results include the track name. **Search places** finds new places in the map area. Overlay actions and export appear when available.

## Initial view

Under **Settings > Places > Maps > Map defaults**, set **Initial center** (latitude, longitude) and **Initial zoom** for empty maps. The defaults are New York City and zoom 10.

Saved views take precedence. A block can override `initialCenter` and `initialZoom` independently. With both omitted, maps fit the available data.

**Places and notes > Place search > Default search area** limits place searches. Enter west, south, east, north in decimal degrees, such as `-75.68, 41.39, -75.64, 41.42`. Leave blank for unrestricted searches.

## ⚙️ Settings

| Setting                  | Description                                                                                                                                                                                                                                                                  | Examples                                                                                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| name                     | Label in the Map view selector.                                                                                                                                                                                                                                              | `Hiking trails`                                                                                                                                                                                                                                         |
| mapProvider              | Source of the base map                                                                                                                                                                                                                                                       | {{dynamic:mapProviderNames}}<br>Omitted - use the configured provider, then the first available provider                                                                                                                                                |
| style                    | Base map theme. Available styles vary by provider                                                                                                                                                                                                                            | streets, satellite, dark, `https://tile.openstreetmap.org/{z}/{x}/{y}.png`<br>Raster tile URLs supported by {{dynamic:mapCapability:rasterStyleUrl}}                                                                                                    |
| height                   | Container height. calc() sizes relative to the viewport                                                                                                                                                                                                                      | `400px`                                                                                                                                                                                                                                                 |
| width                    | Total block width including the legend and information panel                                                                                                                                                                                                                 | **100%** - full note width<br>`100vw` - full window width                                                                                                                                                                                               |
| basemap                  | Local PMTiles background map. See `places-overlay-help`. |
| projection               | Map shape at low zoom                                                                                                                                                                                                                                                        | **auto** - follow the map style<br>`mercator` - keep the map flat at every zoom level to avoid flashes during the transition near zoom 6<br>`globe` - show the Earth as a globe at low zoom                                                             |
| initialZoom              | Initial map zoom level                                                                                                                                                                                                                                                       | **auto** - fit the available data                                                                                                                                                                                                                       |
| initialCenter            | Initial map center as lat, lng                                                                                                                                                                                                                                               | 41.408, -75.662                                                                                                                                                                                                                                         |
| minZoom                  | Minimum map zoom level                                                                                                                                                                                                                                                       | `0`                                                                                                                                                                                                                                                     |
| query                    | SQL query to find notes with locations. See `places-query-help`                                                                                                                                                                                                              | SELECT * FROM places                                                                                                                                                                                                                                    |
| dataview                 | Filter notes by their fields before mapping them                                                                                                                                                                                                                             | `FROM "90 - Locations" WHERE Location`                                                                                                                                                                                                                  |
| places                   | A YAML list of linked notes/files and manual place mappings                                                                                                                                                                                                                  | `places:`<br>`  - "[[Alfredos Pizza Cafe]]"`<br>`  - "[[Poor Richards]]"`                                                                                                                                                                               |
| radius                   | Only show places within this distance. Center: inline `from lat, lng`, or the `location` setting, or the note's frontmatter Location (in that order)                                                                                                                         | `50 from 41.408, -75.662`                                                                                                                                                                                                                               |
| location                 | Center for the radius filter without an inline center                                                                                                                                                                                                                        | 41.408, -75.662<br>Omitted - use the note’s `Location` property                                                                                                                                                                                         |
| fromTemplate             | Apply template note settings as defaults. One name or a list; later templates override earlier, and block keys override all                                                                                                                                                  | `fromTemplate:`<br>`  - "[[Base Map Template]]"`<br>`  - "[[Marker Styles#Category]]"`                                                                                                                                                                  |
| useDefaultTemplate       | Apply the vault template before explicit templates and block settings                                                                                                                                                                                                        | **true** - apply<br>`false` - skip                                                                                                                                                                                                                      |
| showLabels               | Display text labels next to markers                                                                                                                                                                                                                                          | **true**                                                                                                                                                                                                                                                |
| mapControls              | Choose which buttons appear on the map                                                                                                                                                                                                                                       | See Map controls                                                                                                                                                                                                                                        |
| labelTemplate            | Transform how labels display using placeholders and helper functions. See `places-style-help`                                                                                                                                                                                | `{this.filename}`                                                                                                                                                                                                                                       |
| iconImageStyles          | Rules for picture marker borders, backgrounds and corner rounding in `iconStyles` syntax                                                                                                                                                                                     | `iconImageStyles:`<br>`  - => border: 2px solid white`<br>Omitted - square pictures without borders                                                                                                                                                     |
| iconImage                | Picture drawn as the marker, in place of the icon glyph. A vault path, an absolute path outside the vault, a URL, or a per-place template. Cropped to fill a square marker; framed by an `iconImageStyles` `border` / `border-radius`. Also accepts note and query overrides | `{this.path}`                                                                                                                                                                                                                                           |
| iconImageDetail          | Pixel ratio for picture markers                                                                                                                                                                                                                                              | **standard** - 1x, `sharp` - 2x, `maximum` - 3x                                                                                                                                                                                                         |
| iconRotation             | Clockwise rotation in degrees or a per-place template. Also accepts note and query overrides. See `places-style-help`                                                                                                                                                        | `45`                                                                                                                                                                                                                                                    |
| markerFilter             | Show only markers matching a condition (icon and label together). Either operand can read a field, literal, or parameter; a list keeps a place matching any rule. See `places-queryparameters-help`                                                                          | `rating >= 4`                                                                                                                                                                                                                                           |
| markerRenderer           | How the map draws markers                                                                                                                                                                                                                                                    | **native** - symbols drawn by the map engine<br>`tiled` - local vector tiles on supported maps, with optional clustering<br>`html` - markers that support custom CSS                                                                                                                                |
| popup                    | Marker popup body sections. See `places-overlay-help`                                                                                                                                                                                                                        | `popup:`<br>`  content:`<br>`    - renderer: knap`<br>`      options:`<br>`        templateFile: 99 - Templates/Place Details.knap.md`<br>`    - note`<br>`    - renderer: environment.weather-summary`                                                 |
| markerMinZoom            | Minimum zoom for marker icons. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                                  | `5`                                                                                                                                                                                                                                                     |
| markerMaxZoom            | Maximum zoom for marker icons. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                                  | `18`                                                                                                                                                                                                                                                    |
| labelMinZoom             | Minimum zoom for marker labels. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                                 | `5`                                                                                                                                                                                                                                                     |
| labelMaxZoom             | Maximum zoom for marker labels. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                                 | `18`                                                                                                                                                                                                                                                    |
| trackMinZoom             | Minimum zoom for tracks. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                                        | `5`                                                                                                                                                                                                                                                     |
| trackMaxZoom             | Maximum zoom for tracks. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                                        | `18`                                                                                                                                                                                                                                                    |
| overlayMinZoom           | Minimum zoom for embedded overlays. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                             | `5`                                                                                                                                                                                                                                                     |
| overlayMaxZoom           | Maximum zoom for embedded overlays. This bound can also be a note property or query column. See `places-style-help`. Range 0-24.                                                                                                                                             | `18`                                                                                                                                                                                                                                                    |
| clusterThreshold         | Minimum point count for clustering on this map                                                                                                                                                                                                                               | `0` - disable clustering<br>`100` - cluster at 100 points<br>Omitted - use the device threshold                                                                                                                                                         |
| clusterGeoJsonOverlays   | Include point features from GeoJSON overlays in clustering for this map                                                                                                                                                                                                      | **true**                                                                                                                                                                                                                                                |
| clusterStyle             | How the map displays clustered points                                                                                                                                                                                                                                        | **circles** - show counts<br>`heatmap` - show density and click to inspect nearby places                                                                                                                                                                |
| heatmapColorScheme       | Gradient for `clusterStyle: heatmap`. Accepts preset names or comma-separated hex colors.                                                                                                                                                                                    | **plasma**, pastel, viridis, inferno, magma, heat, traffic, yellow-to-red, blues                                                                                                                                                                        |
| iconStyles               | Style icons conditionally with `condition => css-properties` rules. See `places-style-help`                                                                                                                                                                                  | `iconStyles:`<br>`  - Rating < 20 => opacity: 0.4`                                                                                                                                                                                                      |
| labelStyles              | Style labels conditionally with `condition => css-properties` rules. See `places-style-help`                                                                                                                                                                                 | `labelStyles:`<br>`  - Type == "restaurant" => color: orange`                                                                                                                                                                                           |
| css                      | Custom CSS. Marker selectors require HTML markers. See `places-style-help`                                                                                                                                                                                                   | `'.places-marker-icon { opacity: 0.7; }'`<br>HTML markers by default on {{dynamic:mapCapability:htmlMarkers}}                                                                                                                                           |
| track                    | Track display, styling, labels, direction arrows, details, and shared selection parameters. See `places-overlay-help`                                                                                                                                                        | `track:`<br>`  colorBy: grade`<br>`  defaultVisibility: visible`<br>`  details: panel`                                                                                                                                                                  |
| legend                   | Placement of the color scale                                                                                                                                                                                                                                                 | **hidden** - omit the scale<br>`top` - above the block<br>`bottom` - below the block                                                                                                                                                                    |
| overlays                 | Layers to display over the map. See `places-overlay-help`                                                                                                                                                                                                                    | `overlays:`<br>`  - path: 02 - Overlays/scranton-neighborhoods.geojson`<br>`    minZoom: 9`<br>`    maxZoom: 12`                                                                                                                                        |
| directions               | Generate routed paths between notes, coordinates, or query results. Each route takes `waypoints` or `query`. See `places-directions-help`                                                                                                                                    | `directions:`<br>`  - mode: drive`<br>`    routes:`<br>`      - waypoints:`<br>`          - "[[Dunder Mifflin Scranton]]"`<br>`          - "[[Alfredos Pizza Cafe]]"`                                                                                   |
| isochrones               | Generate reachable-area overlays around centers. See `places-isochrones-help`                                                                                                                                                                                                | `isochrones:`<br>`  - mode: walk`<br>`    ranges:`<br>`      - 10 min`<br>`      - 5 km`<br>`    centers:`<br>`      - "[[Dunder Mifflin Scranton]]"`<br>`      - "{this}"`                                                                             |
| routeProvider            | Routing service for directions and isochrones                                                                                                                                                                                                                                | {{dynamic:routeProviderNames}}                                                                                                                                                                                                                          |
| routeLabels             | Which route distances and durations to label. See `places-directions-help`                                                                                                                                                                                                                          | **total** - one label for the entire route<br>`legs` - one between each pair of stops<br>`both` - label the route and its legs<br>`none` - hide route and leg labels                                                                                    |
| routeLabelTemplate       | Template for generated route labels. See `places-directions-help`                                                                                                                                                                                                            | `{this.distance_text} - {this.duration_text}`                                                                                                                                                                                                           |
| legLabelTemplate         | Template for labels between direction stops. See `places-directions-help`                                                                                                                                                                                                    | `{this.from_name} to {this.to_name}`                                                                                                                                                                                                                    |
| waypointLabelTemplate    | Text beside route and GPX waypoints                                                                                                                                                                                                                                          | {this.name}<br>`""` - hide labels                                                                                                                                                                                                                       |
| queryParameters          | Interactive block settings. See `places-queryparameters-help` for controls and layout                                                                                                                                                                                        | `queryParameters:`<br>`  - name: limit`<br>`    type: int`<br>`    min: 1`<br>`    max: 40`                                                                                                                                                             |
| queryParametersPosition  | Placement of parameter controls                                                                                                                                                                                                                                              | **below** - under the block<br>`above` - before the block<br>`floating` - over the block with a collapse toggle                                                                                                                                         |
| queryParametersLayout    | Arrangement of parameter controls                                                                                                                                                                                                                                            | **horizontal** - in a row<br>`vertical` - one per line                                                                                                                                                                                                  |
| queryParametersCollapsed | Start with parameters hidden. Map view and floating strips always have a toggle. In notes, set this to show the toggle above or below the map.                                                                                                                               | **false**                                                                                                                                                                                                                                               |
| selection                | Bind selected items, points, or this map's viewport to query parameters. See `places-queryparameters-help`                                                                                                                                                                   | `selection:`<br>`  itemParameter: selected`<br>`  viewportParameter: view`                                                                                                                                                                              |
| tools                    | Interactive map tools. See the help for each tool                                                                                                                                                                                                                            | `tools:`<br>`  playback:`<br>`    track: "[[Lake Scranton Weekend Run]]"`<br>`    camera: follow`                                                                                                                                                       |
| poiFilterPatterns        | Hide matching points of interest on vector maps                                                                                                                                                                                                                              | `poiFilterPatterns: [category:church]`                                                                                                                                                                                                                  |
| vectorLabelRenames       | Replace names on vector maps                                                                                                                                                                                                                                                 | `vectorLabelRenames: [Mount McKinley => Denali]`                                                                                                                                                                                                        |
| markerIconRules          | Assign icons by tag, name or note path                                                                                                                                                                                                                                       | `markerIconRules: [tag:^pizza$ => 🍕]`                                                                                                                                                                                                                  |
| waypointIconMappings     | Assign icons by waypoint name, symbol or type                                                                                                                                                                                                                                | `waypointIconMappings: [Trailhead => 🥾]`                                                                                                                                                                                                               |
| poiDiscovery             | Click map features (trails, restaurants, and other points of interest) to create notes. Requires vector tiles                                                                                                                                                                | **true**                                                                                                                                                                                                                                                |
| pitch                    | Enable 3D perspective. Right-click drag tilts and rotates the map                                                                                                                                                                                                            | **false**                                                                                                                                                                                                                                               |
| terrain                  | Elevation and shaded relief. See `places-terrain-help`                                                                                                                                                                                                                       | `terrain:`<br>`  provider: maptiler`<br>`  exaggeration: 2`<br>`  hillshade:`<br>`    intensity: 0.8`<br>For 3D terrain, set `pitch: true` and `terrain.provider`<br>Supported by {{dynamic:mapCapability:terrain}}                                     |
| showHelpWithEmptyMap     | When a block resolves to no places, the empty map still shows; this controls the help text below it. Overrides the global setting                                                                                                                                            | **true**                                                                                                                                                                                                                                                |
| debug                    | Diagnostics to display. Separate modes with commas                                                                                                                                                                                                                           | **false** - off<br>`context` - add **Inspect map here** to the map menu<br>`true` - show a live overlay<br>`settings` - show how settings resolved<br>`parameters` - trace values, substitutions and marker filters and inspect fields in marker popups |

Under **Markers and labels > Marker clustering**, set the device threshold to `0` to disable clustering. Under **Cache and storage**, set the device tile cache duration to `0` to disable tile caching.

`debug: settings` lists ignored optional settings with their paths and values. Missing required inputs, conflicts and invalid values still produce errors.

## Inspect a map location

With `debug: context`, right-click or long-press a location and choose **Inspect map here** for coordinates, map state, counts and timings. Expand vector features to inspect properties and label renames.

Reopen the snapshot to refresh it. Use `debug: context, settings` to include the settings table or `debug: true` for a live overlay.

## Vector map label renames

**POI discovery > Vector map label renames** changes only vector basemap text. Rules use loaded tiles without additional requests.

Enter one rule per line. Names match in full, ignoring case. Separate alternatives with `|`. To restrict a rule to an area, add latitude, longitude and radius (`m`, `km` or `mi`). Click a label with the debug overlay active to inspect its fields and matching rule.

```text
Long Pond|Long Lake @43.65,-71.50,5km => Local Lake
Long Pond @43.65,-71.50,3km @44.12,-71.72,2mi => Long Lake
Long Pond @bbox(43.60,-71.55,43.70,-71.45) => Local Lake
```

A rule can match any of its areas. A bounding box uses south, west, north, east. Allow room for different label positions and for lines split across tiles.

Use one `*` at the start or end of a name. In a replacement, `*` inserts the matched text with its original capitalization.

```text
Mount * => Mt. *
Saint * => St. *
* National Forest => * NF
* National Park => * NP
* State Park => * SP
* International Airport => * Intl Airport
* Wildlife Management Area => * WMA
* National Wildlife Refuge => * NWR
```

Area rules precede general rules. Within each group, exact names precede wildcards. The first match at equal priority wins. Replacements run once. Use `Mount Washington @44.2706,-71.3033,2km => $original` for an exception.

Blank lines and lines starting with `#` are ignored. Clear the field to disable all renames. Reset to default restores the four rules for Denali, the Gulf of Mexico, Santiago Peak and San Bernardino National Forest.

## 📏 Filtering by radius

`radius` filters results from `query`, `dataview`, `places` or frontmatter Location.

~~~places
query: SELECT * FROM places WHERE path LIKE '%Scranton%'
radius: "2 from Downtown Scranton: 41.408, -75.662"
~~~

A bare distance uses the configured units. Append `mi`, `km`, `m`, `ft`, or `yd` to specify a unit.

Use `or` to include places near any of several points:

~~~places
query: SELECT * FROM places WHERE path LIKE '%Scranton%'
radius: 15mi from 41.408, -75.662 or 41.573, -75.501 or 40.986, -75.195
~~~

Inline `from` overrides the `location` setting or frontmatter Location.

## 📄 Map templates

Add a `places-template` block to a note such as `Base Map Template`.

~~~places-template
height: 500px
query: SELECT * FROM places_simple
~~~

Reference the template with `fromTemplate`. This map inherits the query and overrides the height.

~~~places
fromTemplate: [[Base Map Template]]
height: 600px
~~~

Reference a heading with `[[Marker Styles#Category]]`. Later templates override earlier ones. Block settings take precedence.

Style rules, icon mappings, POI filters and vector label renames combine across the vault, templates and map block. Local rules take priority on conflicts. An empty list (`[]`) clears inherited rules. Place notes can also supply marker styles and icon mappings. Vector label renames and POI filters apply to the entire map.

Use a multiline value to copy rules between a block and Settings.

```yaml
markerIconRules: |
  tag:^pizza$ => 🍕
  name:Rail Trail => 🚲
waypointIconMappings: |
  Trailhead => 🥾
  Parking => 🅿️
```

## Overlapping markers

Click a marker icon or label to toggle its track. Clicking a track line, polygon or polygon marker opens the popup without changing visibility. Closing the popup preserves visibility.

Overlapping markers open a paged selector. Each page reveals its hidden track until the page changes. Previously visible tracks stay visible. Opening the item list preserves visibility.

## Map loading

GL maps retry temporary tile failures in the background and when connectivity returns.

Offline maps retain local tracks and cached tiles, including expired tiles while the host is unavailable.

## 🔌 Provider plugins

Each provider is a separate plugin. The table lists installed and configured providers.

{{dynamic:providerCapabilities}}

- **Maps**: markers, tracks, overlays.
- **Geocoding**: name search and reverse geocoding.
- **Elevation**: track and route profiles for `places-elevation` blocks.
- **Directions**: route lines between waypoints. Choose the service with `routeProvider`, or set `provider` inside one group.
- **Isochrones**: reachable-area GeoJSON around centers. Service selection matches directions.
- **Snap**: road-network cleanup for GPS tracks.
- **Track matching**: road and trail names matched to a recorded track.

## 🎯 Commands

{{dynamic:commands}}

## 📦 Available code blocks

Use a help page name as the code block language. Entries without a corresponding block cover individual `places` settings.

{{dynamic:codeBlocks}}

## New place content templates

In settings, set **New place content template** to a vault template file such as `Templates/New Place Knap.knap.md`. Its contents are a [Knap](https://knap.md/) template, applied when creating a place from search, a map point of interest, or the map context menu, and when importing or exporting a track, route, or overlay creates a note.

~~~knap
---
status: planned
---
# {{ title | escape_md }}

{% if address %}
{{ address | escape_md }}
{% endif %}

## Visit notes

```places
height: 300px
```
~~~

### Template data

Templates receive creation data and the resolved note name and path. Branch on `kind` or a value such as `track`.

| Variable                                                       | Value supplied                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                                                         | Creation source: `place` for a search result, `poi` for a map point of interest, `location` for map coordinates, `import` for an imported file, `track` for an exported or drawn track, or `route-overlay` for an exported route or isochrone.                                                                                                                       |
| `name`                                                         | Search, point-of-interest, or imported track name; the final note name for a coordinate-only request or an unnamed import.                                                                                                                                                                                                                                           |
| `title`                                                        | Final filename without `.md`, including any duplicate suffix.                                                                                                                                                                                                                                                                                                        |
| `path`                                                         | Destination vault path, including `.md`.                                                                                                                                                                                                                                                                                                                             |
| `latitude`, `longitude`                                        | Creation coordinates as numbers in degrees; the first point of an import. Absent for a waypoints-only import note.                                                                                                                                                                                                                                                   |
| `date`                                                         | Creation time as an ISO timestamp in UTC.                                                                                                                                                                                                                                                                                                                            |
| `tags`                                                         | Generated note tags after filtering; an empty array when absent.                                                                                                                                                                                                                                                                                                     |
| `properties`                                                   | Generated frontmatter before template properties are merged, including `properties.Location` and any generated address, tags, or icon.                                                                                                                                                                                                                               |
| `place`                                                        | Original creation request with `latitude` and `longitude` added. Search tags under `place.tags` retain their unfiltered values.                                                                                                                                                                                                                                      |
| `sourcePath`                                                   | Originating note path, when supplied.                                                                                                                                                                                                                                                                                                                                |
| `lat`, `lng`                                                   | Original numeric coordinates for search and point-of-interest requests.                                                                                                                                                                                                                                                                                              |
| `coordinate`                                                   | Original `{ latitude, longitude }` object for coordinate-only requests.                                                                                                                                                                                                                                                                                              |
| `address`, `website`, `city`, `state`, `postalCode`, `country` | Search-result fields, when supplied by the search provider.                                                                                                                                                                                                                                                                                                          |
| `class`, `subclass`, `geometry`                                | Point-of-interest category, optional subcategory, and optional geometry.                                                                                                                                                                                                                                                                                             |
| `sourceId`, `summary`, `source`                                | Search-result source identifier, plain-text description, and the name of the source it came from.                                                                                                                                                                                                                                                                    |
| `overlayKind`                                                  | `directions` or `isochrone`, for an exported route overlay.                                                                                                                                                                                                                                                                                                          |
| `format`, `description`                                        | Imported file format (`gpx`, `fit`, `geojson`, or `csv`) and the file's description, when present.                                                                                                                                                                                                                                                                   |
| `track`                                                        | Present when an imported or exported track has a measured path. Holds `distanceKm`, `totalPoints`, `waypointCount`, `hasElevation`, `hasTime`, and, when recorded, `elevationGainMeters`, `elevationLossMeters`, `minElevationMeters`, `maxElevationMeters`, `durationSeconds`, `averageSpeedKph`, `maxSpeedKph`, `averagePaceMinPerKm`, `startTime`, and `endTime`. |

Include an elevation chart only for tracks with elevation data.

~~~knap
{% if track %}
```places
height: 400px
```
{% if track.hasElevation %}
```places-chart
chartType: elevation
```
{% endif %}
{% endif %}
~~~
