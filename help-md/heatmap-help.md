---
id: heatmap-help
title: Places Heatmap Help
---

# Places heatmap help

Generate heatmaps from note's overlays, render as point clouds, or opacity stacks, or compute shared corridors.

## Basic usage

~~~places-heatmap
gridSize: 100
minFrequency: 2
strategy: track-corridor
~~~

Select **Copy or export** to copy or save GeoJSON or GPX. Density clouds also support PMTiles.

## Settings

The map inherits the vault default template, then any templates listed in `fromTemplate`. Settings in this block take precedence. Templates affect the map's appearance only. Queries, overlays and routes in a template are ignored.

| Setting            | Description                                                                                              | Examples                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| strategy           | How to combine overlapping tracks                                                                        | **track-corridor** - emphasize shared paths<br>`opacity-stacking` - darken repeated paths<br>`density-cloud` - shade grid cells by track count |
| dataview           | Filter notes by their fields before mapping them                                                         | `FROM "90 - Locations" WHERE Location`                                                                                                   |
| gridSize           | Spatial resolution for overlap detection                                                                 | **100**<br>Smaller cells improve precision. Larger cells render faster.                                                                  |
| minFrequency       | Minimum number of passes required to show a segment                                                      | **2**<br>Higher thresholds hide less traveled segments                                                                                   |
| maxSegments        | Maximum number of rendered segments; accepts a positive integer                                          | **100**                                                                                                                                  |
| colorScheme        | Preset name OR a custom comma-separated list of hex colors interpolated low-to-high.                     | **yellow-to-red** (routes), **plasma** (density), pastel, viridis, inferno, magma, blues, or `#ffffcc, #fd8d3c, #e31a1c`                 |
| lineWidth          | Track line width in pixels; used by track-corridor and opacity-stacking                                  | **3**                                                                                                                                    |
| lineStyle          | Line pattern in multiples of line width                                                                  | **solid** - continuous<br>`dashed` - standard dashes<br>`"2,5"`, `"2 5"` - dash and gap lengths                                          |
| lineOpacity        | Fixed line opacity, instead of opacity stacking                                                          | 0.4, 0.8                                                                                                                                 |
| minOpacity         | Baseline visibility for low-overlap areas (opacity-stacking only)                                        | **0.01**                                                                                                                                 |
| maxOpacity         | Peak visibility where routes overlap most (opacity-stacking only)                                        | **1.0**                                                                                                                                  |
| legendLocation     | Where to display the color legend.                                                                       | **hidden** - omit the panel<br>`top` - above the map<br>`bottom` - below the map                                                         |
| infoLocation       | Where to display analysis statistics.                                                                    | **hidden** - omit the panel<br>`top` - above the map<br>`bottom` - below the map                                                         |
| poiDiscovery       | Enable clicking base-map POIs on the heatmap                                                             | **false**                                                                                                                                |
| autorefresh        | Re-render when the vault index changes                                                                   | **true**                                                                                                                                 |
| queryParameters    | Interactive block settings. See `places-queryparameters-help` for controls and layout                    | `queryParameters:`<br>`  - name: limit`<br>`    type: int`<br>`    min: 1`<br>`    max: 40`                                              |
| fromTemplate       | Inherit map appearance from one or more template notes. Later templates take precedence.                 | `[[Base Map Template]]`                                                                                                                  |
| useDefaultTemplate | Apply the vault template before explicit templates and block settings                                    | **true** - apply<br>`false` - skip                                                                                                       |
| terrain            | Configure elevation, hillshade and color relief as in a Places map.                                      |                                                                                                                                          |
| pitch              | Allow tilting the map.                                                                                   | `false`                                                                                                                                  |
| mapControls        | Which buttons appear on the heatmap                                                                      | `export` - copy or download data<br>`refresh` - reload the map<br>Set each button to `true` to show it or `false` to hide it             |
| name               | Label in the Map view selector.                                                                          | `Hiking trails`                                                                                                                          |
| mapProvider        | Source of the base map                                                                                   | {{dynamic:mapProviderNames}}                                                                                                             |
| style              | Base map theme. Available styles vary by provider                                                        | satellite, streets, terrain, outdoors                                                                                                    |
| initialCenter      | Initial map center as lat,lng                                                                            | 41.408, -75.662                                                                                                                          |
| projection         | Map shape at low zoom                                                                                    | **auto** - follow the map style<br>`mercator` - keep the map flat at every zoom level<br>`globe` - show the Earth as a globe at low zoom |
| initialZoom        | Initial map zoom level                                                                                   | `auto` - fit the available data                                                                                                          |
| minZoom            | Minimum map zoom level                                                                                   | `0`                                                                                                                                      |
| height             | Container height. Use calc() for responsive sizing                                                       | **calc(100vh - 200px)**                                                                                                                  |
| width              | Total block width including the legend and information panel                                             | **100%** - full note width<br>`100vw` - full window width                                                                                |

## Analysis strategies

| Strategy         | Description                                                                    |
| ---------------- | ------------------------------------------------------------------------------ |
| track-corridor   | Draws shared routes, colored by how often they were traveled.                  |
| opacity-stacking | Draws each track as a translucent line; overlapping tracks accumulate opacity. |
| density-cloud    | Shows frequently traveled areas as a colored cloud.                            |

## Color schemes

Density shading adjusts with zoom and stays fixed while panning. All palettes share the same density scale and opacity.

| Preset                            | Colors, low to high                 |
| --------------------------------- | ----------------------------------- |
| **plasma** (density default)      | Purple, magenta, orange, yellow     |
| pastel                            | Purple, cyan, green, yellow, pink   |
| viridis                           | Purple, blue, green, yellow         |
| inferno                           | Black, purple, red, orange, yellow  |
| magma                             | Black, purple, pink, cream          |
| **yellow-to-red** (route default) | Light yellow, orange, red, dark red |
| blues                             | Light blue, dark blue, navy         |
| heat                              | Blue, pale blue, orange, red        |
| traffic                           | Green, yellow, orange, red          |

### Custom colors

Provide a comma-separated list of hex colors. They become the gradient stops from lowest to highest frequency, and the plugin interpolates between them. `#rgb` and `#rrggbb` are both accepted.

~~~places-heatmap
strategy: track-corridor
colorScheme: "#ffffcc, #41b6c4, #225ea8, #081d58"
minFrequency: 2
legendLocation: bottom
~~~

A two-color list gives a low-to-high fade:

~~~places-heatmap
strategy: track-corridor
colorScheme: "#e0e0e0, #d7191c"
~~~

`track-corridor` colors segments by frequency. `density-cloud` uses a gradient with the lowest stop fading to transparent. `opacity-stacking` uses the highest color and varies opacity with overlap.

## Examples

### Common routes

~~~places-heatmap
strategy: track-corridor
colorScheme: yellow-to-red
minFrequency: 3
legendLocation: bottom
~~~

### Filter by folder

~~~places-heatmap
dataview: FROM "Scranton"
  WHERE "Overlay Source"
strategy: track-corridor
legendLocation: bottom
infoLocation: bottom
~~~

### Density cloud

~~~places-heatmap
strategy: density-cloud
gridSize: 100
colorScheme: blues
~~~

### Opacity stacking

~~~places-heatmap
strategy: opacity-stacking
maxSegments: 200
minOpacity: 0.01
maxOpacity: 1.0
~~~
