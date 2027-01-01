---
id: overlay-help
title: Places Overlays and Tracks Help
---

# Places overlays and tracks help

## Basic usage

~~~places
overlays:
  - path: 02 - Overlays/scranton-neighborhoods.geojson
height: 600px
dataview: FROM "Scranton" WHERE location
~~~

## Settings

| Setting               | Description                                                                                                                       | Examples                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| path                  | Geodata file (`.geojson`, `.gpx`, `.fit`, `.csv`), track note, or image file, as a note path or URL                               | 02 - Overlays/scranton-neighborhoods.geojson                                                                                           |
| labelTemplate         | Label template resolved against overlay features                                                                                  | {this.name}                                                                                                                            |
| waypointLabelTemplate | Text beside GPX waypoints                                                                                                         | `'Stop: {this.name}'`<br>`""` - hide labels                                                                                            |
| popup                 | Popup body sections for a clicked feature; a vector tile overlay's features answer clicks only with one                           | `popup:`<br>`  content:`<br>`    - renderer: knap`<br>`      options:`<br>`        templateFile: 99 - Templates/Place Details.knap.md` |
| hoverStyle            | Style overrides for the feature under the pointer. Uses the same keys as `style`                                                  |                                                                                                                                        |
| minZoom               | Minimum map zoom where the overlay is visible                                                                                     | 9                                                                                                                                      |
| maxZoom               | Maximum map zoom where the overlay is visible                                                                                     | 12                                                                                                                                     |
| bounds                | West, south, east, north (longitude first)                                                                                        | -75.663,41.408,-75.662,41.409                                                                                                          |
| corners               | Marks the entry as an image overlay; four-corner georeference (rotated/skewed) as nwLat,nwLng,neLat,neLng,seLat,seLng,swLat,swLng | 41.409,-75.663,41.409,-75.662,41.408,-75.662,41.408,-75.663                                                                            |
| opacity               | Image entries: image opacity, 0-1                                                                                                 | 0.8                                                                                                                                    |
| visible               | Whether to draw this entry                                                                                                        | **true** - draw, `false` - skip<br>{parameter.showTrails}                                                                              |
| preset                | An overlay an installed extension supplies, in place of `tiles`, `url`, or `path`                                                 | {{dynamic:overlayPresetNames}}                                                                                                         |
| parameters            | Selections for the named preset. See its provider help for accepted keys and values                                               | `parameters:`<br>`  period: 24h`                                                                                                       |
| cache                 | Cache lifetime for a preset with parameters                                                                                       | **true** - use the default lifetime<br>`false` - bypass the cache<br>`1h` - one hour                                                   |

Vector tile entries take `tiles` or a TileJSON `url`, plus `sourceLayer` (or `sourceLayers`), `layerType`, `filter`, `bounds`, and the style, label, and icon fields. 

### Multiple overlays

~~~places
overlays:
  - path: 02 - Overlays/scranton-neighborhoods.geojson
  - path: https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson
~~~

### Zoom-specific overlays

Add `minZoom` and `maxZoom` options after the overlay path to swap datasets as the map zoom changes.

~~~places
overlays:
  - path: https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson
    maxZoom: 8
  - path: 02 - Overlays/scranton-neighborhoods.geojson
    minZoom: 9
~~~

### Interactive overlay visibility

`visible:` takes `{parameter.*}` placeholders: query parameter controls show and hide overlays. See the "Parameters in other settings" section of `places-queryparameters-help` for the toggle-per-overlay and multiselect examples.

### Overlay label templates

Add `labelTemplate` after a geodata overlay path to draw labels from feature properties.

The template belongs to that overlay only. `{this.propertyName}` reads simple names; anything with spaces or punctuation needs bracket access, as in `{this['district name']}`.

~~~places
overlays:
  - path: 02 - Overlays/scranton-neighborhoods.geojson
    labelTemplate: "{this.Name}"
    minZoom: 10
~~~

Labels are placed at the feature's point, line midpoint, or polygon center, and they respect the map's `showLabels` setting.

GeoJSON features with `geometry: null` have no location to draw or label. They remain in the loaded data and do not prevent the other features from rendering.

For GPX files and notes containing GPX data, embedded `<wpt>` waypoints are labeled with their name by
default. Use `waypointLabelTemplate` to customize that label; it applies only to `<wpt>` waypoints, not
the track line. The template resolves against each waypoint:

| Placeholder                                                                           | Description                            |
| ------------------------------------------------------------------------------------- | -------------------------------------- |
| `{this.name}`                                                                         | The waypoint's `<name>`                |
| `{this.description}`, `{this.symbol}`, `{this.type}`, `{this.comment}`, `{this.link}` | The matching GPX elements              |
| `{this.elevation}`, `{this.time}`                                                     | The waypoint's elevation and timestamp |
| `{this.role}`                                                                         | Always `waypoint` here                 |

An explicitly empty template hides the waypoint labels. This is the same
`waypointLabelTemplate` key used by directions route endpoints and the global setting of the same name.
One global template styles waypoints everywhere; the per-overlay value overrides it.

~~~places
overlays:
  - path: 91 - Random Routes for Heatmaps/Morning Run - Monday.md
    waypointLabelTemplate: "Stop: {this.name}"
~~~

If the same overlay also has `labelTemplate`, GPX waypoints use `waypointLabelTemplate` while the
general template applies to its other features.

### Waypoint icons

Places settings includes **Waypoint icons**. Each line maps an exact waypoint name, symbol, or type to an emoji, ignoring capitalization and surrounding whitespace:

~~~text
Overlook => 👀
Trailhead => 🥾
Waterfall => 🌊
~~~

Prefix a mapping with `name:`, `sym:` or `type:` to restrict the match. Priority is symbol mapping, literal symbol emoji, type mapping, then name mapping. Later mappings replace earlier ones for the same field and value.

### Popup content

Use `popup.content` to choose and order the body sections:

~~~places
popup:
  content:
    - renderer: knap
      options:
        templateFile: 99 - Templates/Place Details.knap.md
    - note
    - renderer: environment.weather-summary
~~~

Popups default to the note body without embedded maps (`note`). Use `renderer: knap` for an external Markdown template, `image.preview` for `image_files` photos or an installed extension renderer. Set `content: none` for the header alone.

Query columns override note properties, then block settings. See `places-style-help` for dotted names such as `popup.content.renderer` and `popup.content.options.templateFile`.

### Knap popup templates

Use the built-in `knap` renderer for Markdown with conditions, loops, and [Knap filters](https://knap.md/filters):

~~~places
popup:
  content:
    - renderer: knap
      options:
        templateFile: 99 - Templates/Place Details.knap.md
~~~

A popup template can use the clicked place's name, address, and tags:

~~~markdown
### {{ name | escape_md }}
{% if frontmatter.Address %}
{{ frontmatter.Address | escape_md }}
{% endif %}
{% if tags %}
{{ tags | wikilink | join:", " }}
{% endif %}
~~~

`templateFile` references a file in the vault (`.knap.md`, `.md`, or `.knap`). Markdown template notes also support quoted wikilinks. Places reads the file when opening the popup.

#### Place-marker data

Place-marker popups pass the following variables to the template. Query-backed markers also include their query row.

| Variable                  | Value supplied                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `name`                    | Displayed marker name, after label-template processing.                                                                       |
| `originalName`            | Name before label-template processing; defaults to `name`.                                                                    |
| `title`, `filename`       | Linked filename without `.md`; defaults to `name` for a place without a file.                                                 |
| `path`                    | Linked vault file path, including its extension; empty when no file is linked.                                                |
| `icon`                    | Marker icon text.                                                                                                             |
| `latitude`, `longitude`   | Marker coordinates as numbers in degrees.                                                                                     |
| `tags`                    | Array of place tags; empty when no tags are present.                                                                          |
| `frontmatter`             | Place metadata with its original keys, such as `frontmatter.Address` and `frontmatter.Favorite`; an empty object when absent. |
| `row`                     | Original query row with its column names; an empty object for a place without a query row.                                    |
| Metadata and query fields | Also available at the top level under their original names and generated aliases, such as `Address` and `address`.            |

Built-in variables in the table take precedence over metadata and query fields with the same name. For other exact-name conflicts, metadata takes precedence over query columns. `frontmatter` and `row` retain the original values.

`Last Visited` adds aliases `last visited` and `last_visited`. Lowercase, underscored or hyphenated keys also gain title-case aliases, such as `Rating Value` for `rating_value`. Query aliases fill unused names first.

#### Overlay-feature data

Overlay properties retain their spelling without aliases. Reserved variables `properties`, `geometry`, `feature`, `source` and a supplied `index` take precedence over same-named properties.

| Variable               | Value supplied                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Feature property names | Clicked feature properties at the top level, preserving their original names; for example, `Name` and `Population`. |
| `properties`           | Complete feature properties object, preserving keys that conflict with other template variables.                    |
| `geometry`             | Feature geometry, including `geometry.type` and `geometry.coordinates`; may be null.                                |
| `feature`              | Complete clicked GeoJSON feature, including `feature.id` when present.                                              |
| `source`               | Overlay source identifier supplied with the popup; empty when none is supplied.                                     |
| `index`                | Feature index supplied with the popup, when available; otherwise the feature property named `index`, if present.    |
| `role`                 | Feature property when present; otherwise `waypoint` for a GPX waypoint, or empty.                                   |
| `role_label`           | Feature property when present; otherwise empty. Generated route endpoints supply labels such as `Start` and `End`.  |

Missing values display as empty text. Invalid templates restore the default body. Links and embeds resolve from the popup's Markdown source path. Actions and interactive renderers stay separate. Knap filters cannot use regex searches.

Installed popup renderers:

{{dynamic:popupRenderers}}

Geodata and vector tile overlays accept the same setting on an individual entry. The template receives the clicked feature:

~~~places
overlays:
  - path: 02 - Overlays/scranton-neighborhoods.geojson
    popup:
      content:
        - renderer: knap
          options:
            templateFile: Templates/Neighborhood.knap.md
~~~

Save `Templates/Neighborhood.knap.md` with:

~~~markdown
### {{ Name | escape_md }}
**Population:** {{ Population }}
**Geometry:** {{ geometry.type }}
~~~

Omit a geodata overlay's `popup` to keep its existing feature details. A `note` section renders the source when the overlay is backed by a vault note. A vector tile overlay without a `popup` draws for context only: its features answer no clicks.

### External GeoJSON URLs

~~~places
overlays:
  - path: https://data.cityofnewyork.us/api/geospatial/arq3-7z49?method=export&format=GeoJSON
height: 500px
~~~

## GeoJSON styling properties

Places reads the following styling properties from each GeoJSON feature:

| Property           | Geometry      | Description                                                             |
| ------------------ | ------------- | ----------------------------------------------------------------------- |
| `stroke`           | Line, Polygon | Line color (hex, rgb, or name): "#e63946", "red"                        |
| `stroke-width`     | Line, Polygon | Line thickness in pixels: 3, 5, 10                                      |
| `stroke-opacity`   | Line, Polygon | Line transparency (0-1): 0.8                                            |
| `stroke-dasharray` | Line          | Dash and gap lengths in pixels: `"5,10"` or `"5 10"`; empty means solid |
| `fill`             | Polygon       | Fill color: "#2a9d8f", "rgba(0,100,200,0.5)"                            |
| `fill-opacity`     | Polygon       | Fill transparency (0-1): 0.3                                            |
| `marker-color`     | Point         | Marker color: "#ff0000"                                                 |
| `marker-size`      | Point         | Marker size: "small", "medium", "large"                                 |
| `marker-symbol`    | Point         | Icon symbol name (provider-specific)                                    |

MapLibre uses the first line's dash pattern for an entire track or GeoJSON overlay. Use separate overlays for different dash patterns. In GeoJSON, dash lengths are in pixels; overlay `style.dashArray` uses multiples of line width.

### Example: styled LineString

~~~json
{
  "type": "Feature",
  "geometry": {
    "type": "LineString",
    "coordinates": [[-73.99, 40.73], [-73.98, 40.74], [-73.97, 40.75]]
  },
  "properties": {
    "stroke": "#e63946",
    "stroke-width": 4,
    "stroke-opacity": 0.9,
    "stroke-dasharray": "10,5"
  }
}
~~~

### Example: styled Polygon with fill

~~~json
{
  "type": "Feature",
  "geometry": {
    "type": "Polygon",
    "coordinates": [[
      [-73.99, 40.73], [-73.98, 40.73],
      [-73.98, 40.74], [-73.99, 40.74], [-73.99, 40.73]
    ]]
  },
  "properties": {
    "stroke": "#1d3557",
    "stroke-width": 2,
    "stroke-opacity": 1,
    "fill": "#a8dadc",
    "fill-opacity": 0.4
  }
}
~~~

### Example: complete styled file

Save as a .geojson file in the vault:

~~~json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": { "type": "LineString", "coordinates": [ [-75.662, 41.408], [-75.661, 41.409] ] },
      "properties": {
        "name": "Morning Run",
        "stroke": "#e63946",
        "stroke-width": 4,
        "stroke-opacity": 0.8
      }
    },
    {
      "type": "Feature",
      "geometry": { "type": "Polygon", "coordinates": [ [ [-75.662, 41.408], [-75.660, 41.408], [-75.660, 41.410], [-75.662, 41.408] ] ] },
      "properties": {
        "name": "Park Boundary",
        "stroke": "#2a9d8f",
        "stroke-width": 2,
        "fill": "#2a9d8f",
        "fill-opacity": 0.2
      }
    }
  ]
}
~~~

- Exported heatmap analysis files include styling automatically

## Image overlays

An `overlays:` entry with `bounds` or `corners` places a georeferenced image on the map.

### Axis-aligned rectangle (4 coordinates)

`bounds` uses `west,south,east,north` (longitude first).

~~~places
overlays:
  - path: 02 - Overlays/scranton-1889-usgs-topo.jpg
    bounds: -75.75,41.25,-75.5,41.5
    style:
      opacity: 0.8
~~~

### Rotated/skewed image (8 coordinates)

Needs a map provider that places images by corners: {{dynamic:mapCapability:imageCorners}}. `corners` uses `nwLat,nwLng,neLat,neLng,seLat,seLng,swLat,swLng`.

Corners specified clockwise from northwest.

~~~places
overlays:
  - path: 02 - Overlays/scranton-1889-usgs-topo.jpg
    corners: 41.5,-75.75,41.5,-75.5,41.25,-75.5,41.25,-75.75
    style:
      opacity: 0.7
~~~

Paths may be vault-relative, external URLs (http/https), or data URLs. Set an optional 0-1 opacity under a nested `style:` node.

## Offline maps

Use a vault archive as the background with a provider that supports local PMTiles. The background loads from the vault. Online overlays and other services still require their own connections.

~~~places
basemap: Maps/World.pmtiles
~~~

Choose **Basemap** in the archive viewer to use the archive without an online background. Choose **Overlay** to see it over the provider map. The viewer remembers this choice on this device. Copied blocks use `basemap: none` with an overlay when layer selection or raster settings need to be preserved.

Raster archives supply the background images. Vector archives have basic polygon, line and point styling. For a custom background, add `style: Maps/World.json`. Use a version 8 style document with one matching source. Places connects that source to the archive and ignores its original address. Use relative vault paths for glyphs and sprites, stored beside the style or in its subfolders. Remote asset addresses are rejected.

A vector overlay can use its own JSON document. Set `style` on the overlay instead of specifying individual layers. Define the filters, source layers, layer order, paint and layout in the document. Overlay styles share the map's fonts and sprites and must omit background layers and asset declarations.

~~~places
overlays:
  - path: Maps/World.pmtiles
    style: Maps/Countries.json
~~~

## Vector tile overlays

For ordinary vector tiles, specify a tile URL template or TileJSON `url` and choose `sourceLayer` or `sourceLayers`. Set `tileJson: true` for TileJSON `tiles` addresses without a `.json` suffix. Supported providers include {{dynamic:mapCapability:vectorTileOverlays}}.

Open a `.pmtiles` file in the vault to preview its map. Expand **Archive details** to see bounds, zoom levels, physical source layers and attribution. Use the copy icon beside a source layer to copy its name. **Layers** appears for multiple datasets. Toggle individual datasets or **All layers** without moving the map. **Copy map block** includes the visible datasets and current map position.

For image archives, choose **Raster** or **Hillshade**, adjust tile size and opacity, and choose the elevation encoding for hillshade. Copying the map block includes these settings. Check the archive publisher's documentation for the elevation encoding. The viewer reads one image if tile dimensions are missing from metadata.

Choose **Show archive data**. Available sections depend on the archive.

- **Metadata** and **Header** show the archive settings. In v3 archives, edit metadata or change `centerLat`, `centerLon` and `centerZoom`. Select **Save** or press Ctrl+S (Cmd+S on macOS).
- **Layers** lists the layers in one MVT or MLT tile. **Features** shows one layer at a time in tile coordinates.
- **Images** previews individual raster tiles.
- **Tiles** lists tile addresses, offsets and sizes. Enter `z/x/y` to inspect one tile.

Select **Copy or export** on a map. Choose **Save as PMTiles** for points, tracks and areas. Export all loaded features or clip them to the current map bounds. Turn on **Save to vault** to choose a vault path.

By default, exports store points in `places`, lines in `tracks` and polygons in `areas`. **Group points by** creates up to 64 point layers from a field such as category. Missing values go in `places`. The grouping field is included in the archive. Dense layers can span several physical parts that appear together in **Layers**.

**Additional fields** preserves selected text, numbers and booleans from query results or feature properties. Review the fields before sharing an archive. Track links and image thumbnails are optional. PMTiles uses tiled geometry, so keep the original data for editing.

**Line color** uses saved samples. Set `colorField` to `stroke-none`, `stroke-grade`, `stroke-elevation`, `stroke-speed` or `stroke-pace`. A linked track selects a chart point in the same note and channel. The chart requires the original track. Viewport queries export only loaded results. Exports exclude tile overlays and basemaps.

### Basic usage

A vector overlay is visible only where the tileset has features at the current zoom. With no places to frame the map, `initialCenter` and `initialZoom` position it over that data:

~~~places
initialCenter: 41.408, -75.662
initialZoom: 13
overlays:
  - url: https://tiles.openfreemap.org/planet
    sourceLayer: transportation
    layerType: line
    style:
      color: "#d9480f"
      width: 2
    minZoom: 9
    maxZoom: 15
    bounds: -76.0,41.0,-75.4,41.6
~~~

`bounds` restricts the source to tiles overlapping the `west,south,east,north` box. The rendered edge follows tile boundaries rather than the exact coordinates.

### Local archives

Set `path` to the archive's vault path. A path alone displays all datasets with automatic styling. A remote archive uses `url` and requires a server that supports byte ranges.

~~~places
overlays:
  - path: Maps/parks.pmtiles
~~~

Use `sourceLayer` for one dataset or `sourceLayers` for several. If the archive has multiple datasets, select the intended layers when applying a style or filter. A single dataset is selected automatically. In the following example, the archive contains several datasets and the map only shows roads.

~~~places
initialCenter: 41.408, -75.662
initialZoom: 13
overlays:
  - path: Maps/scranton.pmtiles
    sourceLayer: roads
    layerType: line
    style:
      color: "#d9480f"
      width: 2
~~~

Raster archives display as images automatically. To adjust transparency, use `style.opacity`. Use `tileSize: 512` for 512-pixel imagery when the archive omits its tile size. Use hillshade only with elevation tiles. Set `encoding` to `terrarium` or `mapbox` to match the elevation data when the archive omits its encoding.

~~~places
overlays:
  - path: Maps/Aerial.pmtiles
    layerType: raster
    style:
      opacity: 0.7
  - path: Maps/Elevation.pmtiles
    layerType: hillshade
    encoding: terrarium
~~~

Use `layerType: heatmap` for point density. Use `fill` for polygons or `fill-extrusion` for buildings, with `heightField` naming a height in meters. The default height field is `height`.

~~~places
overlays:
  - path: Maps/parks.pmtiles
    sourceLayer: campsites
    layerType: heatmap
    style:
      circleRadius: 24
~~~

Use `sourceLayers` to share a style across several source layers.

~~~places
overlays:
  - url: https://tiles.openfreemap.org/planet
    sourceLayers:
      - transportation
      - waterway
    layerType: line
    style:
      color: "#ff1744"
      width: 3
~~~

### Finding the layers in a tileset

TileJSON `vector_layers` supplies `sourceLayer` suggestions with field counts and zoom ranges, plus `filter` suggestions with property types. Use `debug: true` to inspect layers and clicked feature properties.

Without `vector_layers`, completion shows a format hint.

TileJSON `url` supplies zoom limits, attribution and versioned tile paths. Above maximum zoom, Places enlarges the last available tiles. Raw `tiles` templates omit this metadata.

Vector features support `line`, `fill`, `circle`, `symbol`, `heatmap` and `fill-extrusion`. Ordinary tile templates default to `line`. Under `style`, set `color`, `opacity`, `width`, `dashArray`, `fillColor`, `fillOpacity`, `circleRadius`, `strokeColor`, `strokeWidth`, `strokeOpacity` and text or icon options. `dashArray` alternates dash and gap lengths in line widths. With `width: 3`, `dashArray: "2,5"` gives 6-pixel dashes and 15-pixel gaps.

### Zoom-scaled styling

`width`, `opacity` and `textSize` interpolate linearly between `@z` stops and clamp outside the range.

~~~places
initialCenter: 41.408, -75.662
initialZoom: 12
overlays:
  - url: https://tiles.openstreetmap.us/vector/contours-feet.json
    sourceLayer: contours
    layerType: line
    filter: idx == 1
    style:
      color: "#8a5a2a"
      width: 1 @z10, 2.5 @z14
~~~

### Filtering features

`filter` accepts a MapLibre expression as a YAML array or a string of comparisons joined by `AND`. Compare properties to literals with `==`, `!=`, `>`, `<`, `>=` or `<=`. A bare name tests whether the property exists. Several overlays can filter the same layer.

~~~places
initialCenter: 41.408, -75.662
initialZoom: 12
overlays:
  - url: https://tiles.openstreetmap.us/vector/contours-feet.json
    sourceLayer: contours
    layerType: line
    filter: idx == 1
    style:
      color: "#a06a3a"
      width: 1.4
  - url: https://tiles.openstreetmap.us/vector/contours-feet.json
    sourceLayer: contours
    layerType: line
    filter: idx != 1 AND ele >= 1500
    style:
      color: "#c8a878"
      width: 0.6
~~~

A MapLibre filter expression supports operators the shorthand omits, including `in`, `any`, `!`, and `within` (which matches point and line features). An array value is passed to the layer unchanged, and MapLibre reports an invalid expression below the map.

~~~places
initialCenter: 41.408, -75.662
initialZoom: 13
overlays:
  - url: https://tiles.openfreemap.org/planet
    sourceLayer: transportation
    layerType: line
    filter: ["==", ["get", "class"], "motorway"]
    style:
      color: "#d9480f"
      width: 2
~~~

### Labels (symbol layers)

`layerType: symbol` labels features with `textField` (a feature property). Labels follow line geometry by default (`symbolPlacement: line`), which suits contours. Style with `textSize`, `textColor`, `textHaloColor`, and `textHaloWidth`.

~~~places
initialCenter: 41.408, -75.662
initialZoom: 12
overlays:
  - url: https://tiles.openstreetmap.us/vector/contours-feet.json
    sourceLayer: contours
    layerType: symbol
    filter: idx == 1
    textField: ele
    style:
      textSize: 11
      textColor: "#7a5a3a"
      textHaloColor: "#ffffff"
      textHaloWidth: 1
~~~

Symbol labels require the map style to provide fonts (glyphs); most vector styles do, but a raster-only base map may show no text.

### Icons (symbol layers)

Use `iconField: icon` to draw the emoji stored in each feature's `icon` property. Add `textField: name` to show names beside the icons where space permits. The archive must contain the selected property.

Symbols require `textField`, `iconField` or `icon`. Combine `icon` and `textField` for labeled icons. `style.iconSize` scales the sprite from its original size (`1`). Bare icon names use the basemap sprite. For external sprites, set `sprite` to the base URL without `.json` or `.png`. Supported providers: {{dynamic:mapCapability:externalSprites}}. Others omit the external icon.

~~~places
initialCenter: 41.408, -75.662
initialZoom: 13
overlays:
  - url: https://tiles.openstreetmap.us/vector/trails.json
    sourceLayer: trail_poi
    layerType: symbol
    symbolPlacement: point
    sprite: https://maputnik.github.io/osm-liberty/sprites/osm-liberty
    icon: information
~~~

### Overlay presets

Set `preset` to the name supplied by an installed extension. Put the preset's search area, time, or product selection under `parameters`. Keep `visible`, `minZoom`, `maxZoom`, `style`, and `popup` on the overlay entry. Presets with a `parameters` mapping also accept `cache` on the entry.

~~~places
overlays:
  - preset: <preset name>
~~~

Select vector layers with `sourceLayer` or `sourceLayers`. A feature must match both the preset filter and your `filter`. Set `textField` to replace the label on symbol layers with a feature property. Use `style` and `hoverStyle` to change individual settings. For raster imagery, use `style.opacity`.

~~~places
overlays:
  - preset: peaks-openfreemap
    filter: ele >= 1000
    textField: name
    style:
      textColor: "#7c3aed"
~~~

Installed overlay presets

{{dynamic:overlayPresets}}

A preset's features that open a popup appear in the map's click stack along with markers and tracks under the same point.

### Provider tilesets

Vector presets read the API key from provider settings. Layers appear at or above their minimum zoom.

### Combining overlay types

Combine images, vector tiles and geodata in one `overlays:` list. Image and vector tile bounds both use longitude first.

~~~places
overlays:
  - path: 02 - Overlays/scranton-neighborhoods.geojson
  - path: 02 - Overlays/scranton-1889-usgs-topo.jpg
    bounds: -75.75,41.25,-75.5,41.5
    style:
      opacity: 0.7
  - url: https://tiles.openfreemap.org/planet
    sourceLayer: transportation
    layerType: line
    style:
      color: "#d9480f"
      width: 2
~~~

### Interactive alignment tool

Use `places-image-align-help` to learn about the interactive image alignment tool. It requires a map provider with alignment support (installed: {{dynamic:imageAlignmentProviderNames}}).

## Generated route and isochrone overlays

`directions` and `isochrones` generate GeoJSON route and reachable-area overlays from an installed route provider. See `places-directions-help` and `places-isochrones-help` for the full guides, including traffic-aware routing and provider selection.

## Track coloring

Color tracks by elevation, grade, speed, or pace. Tracks without the selected data appear as plain lines.

Cached GPX imports preserve full coordinate precision. To update existing caches from `Overlay Source`, use **Rebuild overlay cache** for one note or **Rebuild all overlay caches** for the vault.

Speed and pace use each track's range for the blue-to-red scale, with faster sections at the red end. `speedWindow` sets the averaging distance or time.

MapLibre maps mark segment endpoints and show direction arrows at detailed zooms. Clicking a trail opens its details and selects it for Places Utilities playback unless `track` is fixed.

Set `track.details: panel` to show those details in a fixed map panel instead of a popup. The panel follows the playback position while playing, scrubbing, or dragging. The default is `popup`.

| Setting             | Description                                                                                             | Examples                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `colorBy`           | Metric used to color track segments                                                                     | **none** - one color, dashed by default<br>elevation, grade, speed, pace                  |
| `style`             | Width, solid/dashed, color, opacity; optional outline after a semicolon. Unspecified components inherit | `"4 solid red; 8 solid black 0.3"`                                                        |
| `gradeWindow`       | Rolling grade distance                                                                                  | **100ft**<br>Larger intervals smooth the profile                                          |
| `defaultVisibility` | Initial track visibility                                                                                | `visible`, `hidden`<br>Omitted - show a single unclustered track and hide multiple tracks |
| `directionArrows`   | Scale of arrows along the track                                                                         | **1**, `0` - hide arrows                                                                  |
| `speedWindow`       | Distance or time for averaging speed and pace                                                           | **200m**                                                                                  |
| `outline`           | Border around track lines                                                                               | `true` - always draw a border<br>`false` - hide the border<br>Omitted - outline tracks colored by a measurement |
| `details`           | Clicked-point details presentation.                                                                     | **popup**, panel                                                                          |
| `labels`            | Labels for the start, midpoint, and end of a track                                           | `labels:`<br>`  visibility: all`                                                          |

Nest block options under `track`. See `places-style-help` for per-place note properties and query columns such as `track.colorBy`, `track.style`, `track.defaultVisibility`, `track.outline` and `track.labels.visibility`.

### Grade-colored tracks

~~~places
track:
  colorBy: grade
  gradeWindow: 100ft
height: 400px
~~~

### Show all tracks by default

~~~places
track:
  defaultVisibility: visible
dataview: FROM "91 - Random Routes for Heatmaps"
  WHERE "Overlay Source"
~~~

All tracks from the query will be visible on initial map load. Click markers to toggle individual tracks on/off.

A drawn track is itself a click target: clicking opens its place popup and leaves the line visible. 

## Track labels

Track overlays (from `Overlay Source` or `Overlay Cache`) can show text labels at the **start**, **midpoint**, and **end** of the line. Labels appear while their track is visible and hide when they would overlap.

Labels are templates resolved against the **track note's frontmatter**, using the same engine as VaultQuery. Frontmatter keys are top-level. A key with a space needs bracket form:

- `{this.Distance}` -> the note's `Distance` frontmatter (used verbatim, e.g. `1.30 mi`)
- `{this['Elevation Gain']}` -> the note's `Elevation Gain` frontmatter
- built-ins like `{this.title}`, `{this.tags}`, and helpers like `{h.wikilink(this.path)}` are also supported
- `{h.round(this.Distance)}` rounds a number to at most 2 decimals, keeping any unit (e.g. `3.7476` -> `3.75`, `6.38 mi` -> `6.38 mi`)

Continuous tracks use frontmatter values. Separate segments get individual labels with segment distance, available elevation figures, `{this.Segment}` and `{this['Segment Count']}`. Note-wide time and speed fields stay blank.

Set `track.labels.visibility` to `all`, `none` or a comma-separated list of `start`, `midpoint` (`mid` or `middle`) and `end`. Each `track.labels` template inherits independently. An empty template disables that label. Use dotted names in queries and note properties.

## Importing tracks

Drag and drop GPX/FIT/GeoJSON/CSV files to the folder tree or use the `Import track data` command.

To copy files into the vault without creating track notes, hold **Option on macOS** or **Ctrl on Windows/Linux** while dropping them onto a folder in the file explorer. Dropping an external file into a note with this shortcut creates a link to the original file.
