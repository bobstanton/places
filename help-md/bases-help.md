---
id: bases-help
title: Places Bases View Help
---

## Settings

### Map

| Setting                  | Description                                                                              | Examples                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Map provider             | Source of the base map                                                                   | **Default** - inherit the template or global provider<br>{{dynamic:mapProviderNames}}                                    |
| Style                    | Map theme saved for each provider                                                        | `streets`<br>Custom - enter a supported style ID                                                                         |
| Height                   | Map height for embedded Bases views. The main Bases panel always fills available space   | **calc(100vh - 200px)**                                                                                                  |
| Initial zoom             | Zoom applied on load in place of framing the matched notes                               | 12, 14.5                                                                                                                 |
| Initial center           | Center applied on load in place of framing the matched notes                             | 41.408, -75.662                                                                                                          |
| Minimum zoom             | Zoom level the map cannot go below                                                       | 3                                                                                                                        |
| Show labels              | Display text labels on markers                                                           | Toggle (default: on)                                                                                                     |
| Map controls             | Choose which buttons appear on the map                                                   | Inherit, Show, Hide                                                                                                      |
| Marker renderer          | How the map draws markers                                                                | **native** - symbols drawn by the map engine<br>`tiled` - local vector tiles on supported maps, with optional clustering<br>`html` - markers that support custom CSS |
| Cluster threshold        | Minimum point count for clustering on this map                                           | `0` - disable clustering<br>`100` - cluster at 100 points<br>Omitted - use the device threshold unless tiled                          |
| Cluster appearance       | How the map displays clustered points                                                    | **circles** - show counts<br>`heatmap` - show density                                                                    |
| Cluster GeoJSON overlays | Include eligible GeoJSON overlay points in clustering                                    | Toggle                                                                                                                   |
| POI discovery            | Click map features (trails, restaurants) to create notes. Requires vector tile providers | Toggle (default follows global setting; per-view override allowed)                                                       |
| Enable pitch/tilt        | Allow 3D perspective view. Right-click drag to tilt and rotate                           | Toggle (default: off)                                                                                                    |
| Map diagnostics          | When to inspect map details                                                              | **Off**, Context menu - inspect a location on demand, Live overlay - update as the map moves                             |
| Heatmap layer            | Render the matched notes as a density heatmap instead of individual markers              | Toggle (default: off)                                                                                                    |
| Heatmap color scheme     | Gradient for the heatmap layer: a preset name or a custom comma-separated hex list.      | **plasma**, pastel, viridis, inferno, magma, heat, traffic, yellow-to-red, blues, or `#ffffcc,#fd8d3c,#e31a1c`           |

### Terrain

| Setting              | Description                                                                                                                  | Examples                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Terrain provider     | Provides shaded relief and elevation colors. Enable pitch/tilt for 3D terrain.                                               | {{dynamic:terrainProviderNames}}, or a tile URL |
| Exaggeration         | Vertical exaggeration of the 3D surface. A constant factor, or a zoom curve of `@z` stops. Stored as `terrain.exaggeration`. | **1.4**, 2, `1 @z6, 2.5 @z13`                   |
| Color relief opacity | Elevation-tint opacity, 0-1. Stored as `terrain.colorRelief.opacity`                                                         | **0.4**, 0 (off)                                |

Hillshade tuning and the elevation color ramp are configured per code block. For complete terrain documentation: `places-terrain-help`

### Tracks

| Setting                  | Description                                                                              | Examples                                |
| ------------------------ | ---------------------------------------------------------------------------------------- | --------------------------------------- |
| Color tracks by          | Metric coloring each route segment. Stored as `track.colorBy`.                           | **none**, elevation, grade, speed, pace |
| Direction arrows         | Direction arrow scale on tracks. Stored as `track.directionArrows`.                      | **1**, 0 (off), 0.5, 2                  |
| Default track visibility | Which tracks appear when the map opens                                                   | **hidden** - click a marker to reveal its track<br>`visible` - show all tracks and include them when fitting the map |
| Grade window             | Rolling grade distance (`track.gradeWindow`)                                             | **100ft**                               |
| Track outline            | Contrasting border around track lines                                                    | Toggle (default: off)                   |
| Color legend             | Where to show the track color legend. Rendered only when coloring by elevation or grade. | **hidden**, top, bottom                 |
| Track labels             | Positions for labels along a track                                                       | **all**, none, start, midpoint, end     |
| Track start label        | Template for the start label                                                             | `{this.title}`                          |
| Track midpoint label     | Template for the midpoint label                                                          | `{h.round(this.Distance)}`              |
| Track end label          | Template for the end label                                                               | Finish                                  |

### Overlays

| Setting  | Description                                                                                                                                                  | Examples                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Overlays | Expanded list of overlays. An entry can be a GeoJSON, GPX, or CSV file, a track note, a georeferenced image, or a vector tile source, as a vault path or URL | `- path: 02 - Overlays/scranton-neighborhoods.geojson` |

For complete overlay documentation: `places-overlay-help`

### Styling

| Setting        | Description                                                                             | Examples                     |
| -------------- | --------------------------------------------------------------------------------------- | ---------------------------- |
| Icon styles    | Conditional icon styling rules, appended to the global icon styles                      | tag:hiking => opacity: 0.5   |
| Label styles   | Conditional label styling rules, appended to the global label styles                    | tag:favorite => color: gold  |
| Label template | Template for marker labels                                                              | {this.title} ({this.Rating})<br>Omitted - use the global label template |
| Icon rotation  | Template rotating each marker by its own data. Resolves to degrees clockwise from north | {this.bearing}               |

For complete styling documentation: `places-style-help`

### Property mappings

Property mappings specify which Base property each Places field reads from. Each is a property picker that accepts a frontmatter property, a file property, or a **formula** column for a computed value.

| Setting           | Description                                                  | Examples     |
| ----------------- | ------------------------------------------------------------ | ------------ |
| Location property | Note property containing map coordinates                     | **Location** |
| Title property    | Note property containing the marker name                     | Title<br>Empty - use the filename |
| Icon property     | Property containing the marker emoji/icon                    | **icon**     |

Formula columns are supported because Places reads values through the Base property system. The value a formula produces is read as text and must parse as a coordinate pair.

For separate latitude and longitude properties, create a `coords` formula returning `latitude, longitude` text and map it to Location. Unchanged mappings read matching frontmatter keys such as `Location` and `icon`.

Track overlays are different. They always come from the `Overlay Source` and `Overlay Cache` frontmatter properties; those names are fixed.

For per-note display options, use individual frontmatter properties with the same setting names as query columns, such as `track.defaultVisibility`, `iconStyles`, and `labelStyles`. See `places-style-help` for the complete inventory and precedence.

## Places block features not available in Bases views

Map tools including the track builder, directions, isochrones, and radius filtering are configured per code block and have no Bases view equivalent.
