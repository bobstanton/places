---
id: bases-help
title: Places Bases View Help
---

## Settings

### Map

| Setting | Description | Examples |
| --- | --- | --- |
| Use default template | Apply the vault’s default template first | **On** |
| From template | Apply named templates in order before view overrides | `[[Day]], [[Trails]]` |
| Map provider | Base map source | **Default** inherits the template or global provider<br>{{dynamic:mapProviderNames}} |
| Style | Theme saved for each provider | `streets`, Custom |
| Custom style | Style ID for the Custom option | `outdoors` |
| Height | Height of an embedded view. The main panel fills the available space. | **calc(100vh - 200px)** |
| Initial center | Starting coordinates in latitude, longitude order | 41.408, -75.662 |
| Initial zoom | Starting zoom level | 12, 14.5 |
| Minimum zoom | Lower zoom limit | 3 |
| Map diagnostics | Inspect a location on demand or as the map moves | **Off**, Context menu, Live overlay |

### Map controls

Choose Show or Hide for each button. A blank selection follows the template or global setting.

- Current location
- Find marker
- Search places
- Overlay actions
- Copy or export
- Refresh

### Markers

| Setting | Description | Examples |
| --- | --- | --- |
| Marker renderer | Map symbols, local vector tiles on supported maps, or HTML markers with custom CSS | **native**, tiled, html |
| Marker icon rules | Assign icons by tag, name or note path | `tag:^pizza$ => 🍕` |
| Waypoint icons | Assign icons by waypoint name, symbol or type | `Trailhead => 🥾` |
| Icon styles | Append conditional rules to global icon styles | `tag:hiking => opacity: 0.5` |
| Icon rotation | Degrees clockwise from north | `{this.bearing}` |

### Labels

| Setting | Description | Examples |
| --- | --- | --- |
| Show labels | Display marker and track labels | **On** |
| Marker label template | Text for each marker | `{this.title} ({this.Rating})` |
| Label styles | Append conditional rules to global label styles | `tag:favorite => color: gold` |
| Track label positions | Select which track label templates appear | **all**, none, start, midpoint, end |
| Track start label | Text at the start | `{this.title}` |
| Track midpoint label | Text at the midpoint | `{h.round(this.Distance)}` |
| Track end label | Text at the end | Finish |

For per-note overrides and rule precedence, see `places-style-help`.

### Clustering and heatmaps

| Setting | Description | Examples |
| --- | --- | --- |
| Cluster threshold | Minimum point count for clustering. Tiled markers require an explicit positive threshold. | 0 disables clustering, 100 clusters at 100 points |
| Cluster GeoJSON overlays | Include eligible GeoJSON overlay points in clusters | On |
| Cluster appearance | Show counts or point density | **circles**, heatmap |
| Heatmap layer | Render matched notes as a density map | **Off** |
| Heatmap color scheme | Shared gradient available for the heatmap layer or heatmap clusters | **plasma**, pastel, viridis, inferno, magma, heat, traffic, yellow-to-red, blues, or `#ffffcc,#fd8d3c,#e31a1c` |

### Map layers

| Setting | Description | Examples |
| --- | --- | --- |
| Overlays | Vault paths or URLs for GeoJSON, GPX, CSV, track notes, georeferenced images or vector tiles | `- path: 02 - Overlays/scranton-neighborhoods.geojson` |
| POI discovery | Create notes from features on vector maps | Inherits the global setting |
| POI filter patterns | Hide matching points of interest | `category:church` |
| Vector map label renames | Replace names on vector maps | `Mount McKinley => Denali` |

See `places-overlay-help` for overlay options.

### Terrain and perspective

| Setting | Description | Examples |
| --- | --- | --- |
| Allow map tilt | Right-drag to tilt and rotate the map | **Off** |
| Terrain provider | Elevation source for relief and 3D terrain | {{dynamic:terrainProviderNames}}, Custom |
| Terrain tile URL | Tile source for the Custom provider | `https://example.org/{z}/{x}/{y}.png` |
| Exaggeration | Vertical scale as a constant or zoom curve | **1.4**, `1 @z6, 2.5 @z13` |
| Color relief opacity | Elevation tint from 0 to 1 | **0.4**, 0 disables the tint |

See `places-terrain-help` for hillshade and elevation color options.

### Tracks

| Setting | Description | Examples |
| --- | --- | --- |
| Default track visibility | Reveal tracks on marker click or show all tracks in the initial map extent | **hidden**, visible |
| Color tracks by | Metric for segment colors | **none**, elevation, grade, speed, pace |
| Grade window | Rolling distance for grade coloring | **100ft** |
| Color legend | Legend position for elevation or grade coloring | **hidden**, top, bottom |
| Direction arrows | Arrow scale | **1**, 0 disables arrows, 0.5, 2 |
| Track outline | Contrasting border around track lines | **Off** |

Per-note overrides use query column names such as `track.defaultVisibility`, `iconStyles` and `labelStyles`.

### Property mappings

Select a note property, file property or formula column for each field.

| Setting | Description | Examples |
| --- | --- | --- |
| Location property | Coordinates in latitude, longitude order | **Location** |
| Title property | Marker name. An empty selection uses the filename. | Title |
| Icon property | Marker icon or emoji | **icon** |

For separate latitude and longitude properties, map Location property to a formula that returns `latitude, longitude` as text.

Track overlays use the `Overlay Source` and `Overlay Cache` frontmatter properties.
