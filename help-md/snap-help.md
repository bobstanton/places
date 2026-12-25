---
id: snap-help
title: Places Snap Help
---

# Places snap help

Match track points to nearby roads and compare the result with the original.

{{dynamic:snapProviders}}

## Basic usage

~~~places-snap
track: [[Morning Run - Monday]]
~~~

Omit `track` to use the current note's overlay. Dashed gray shows the original track and solid green the snapped track. Points without a road inside the radius stay in place.

## Settings

Block settings override `fromTemplate` entries, which override the vault template. Template queries, overlays and routes are ignored.

| Setting            | Description                                                                                          | Examples                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| track              | Track note or file to snap                                                                           | `[[Morning Run - Monday]]`<br>Omitted - the current note                                                                                 |
| provider           | Snap service to use                                                                                  | autocomplete suggests installed snap providers<br>Omitted - the first available provider with snap support                               |
| mode               | Travel mode used to select eligible ways                                                             | **drive** - roads only<br>`walk`, `bike` - include footpaths, tracks and cycleways                                                       |
| radius             | Search radius around each point. A bare number uses the units setting; an explicit unit overrides it | `300m`<br>Omitted - use the provider radius                                                                                              |
| costing            | Cost model overriding the travel mode                                                                | `truck`<br>{{dynamic:snapCapability:costing}}                                                                                            |
| costingOptions     | Options for the effective cost model, passed through verbatim.                                       | `costingOptions:`<br>`  walkway_factor: 0.5`<br>{{dynamic:snapCapability:costingOptions}}                                                |
| timestamps         | Use recorded times to constrain the match                                                            | **true** when the track has times                                                                                                        |
| shapeMatch         | Strategy for matching a trace to the network                                                         | **map_snap** - snap points to the road network<br>`edge_walk` - follow a trace already on the network<br>`walk_or_snap` - try following the trace before snapping<br>{{dynamic:snapCapability:shapeMatch}} |
| tidy               | Collapse near-duplicate and stationary points before matching.                                       | **false**<br>{{dynamic:snapCapability:tidy}}                                                                                             |
| exclude            | Road classes to avoid during matching                                                                | `motorway` - controlled-access highways<br>`toll` - roads with fees<br>`ferry` - crossings by boat<br>{{dynamic:snapCapability:exclude}} |
| traceOptions       | Options tuning the matcher itself, passed through verbatim.                                          | `traceOptions:`<br>`  search_radius: 35`<br>{{dynamic:snapCapability:traceOptions}}                                                      |
| wayDetails         | Report the named ways and surfaces the match ran along.                                              | **false**<br>{{dynamic:snapCapability:wayDetails}}                                                                                       |
| fromTemplate       | Inherit map appearance from one or more template notes. Later templates take precedence.             | `[[Base Map Template]]`                                                                                                                  |
| useDefaultTemplate | Apply the vault template before explicit templates and block settings                                | **true** - apply<br>`false` - skip                                                                                                       |
| terrain            | Configure elevation, hillshade and color relief as in a Places map.                                  |                                                                                                                                          |
| pitch              | Allow tilting the map.                                                                               | `false`                                                                                                                                  |
| initialCenter      | Initial map center as latitude, longitude.                                                           | `41.408, -75.662`                                                                                                                        |
| projection         | Map shape at low zoom                                                                                | **auto** - follow the map style<br>`mercator` - keep the map flat at every zoom level<br>`globe` - show the Earth as a globe at low zoom |
| initialZoom        | Initial map zoom level.                                                                              | `auto` - fit the available data                                                                                                          |
| minZoom            | Minimum map zoom level.                                                                              | `0`                                                                                                                                      |
| mapProvider        | Source of the base map                                                                               | {{dynamic:mapProviderNames}}<br>Omitted - use the configured provider                                                                    |
| height             | Preview map height                                                                                   | **400px**                                                                                                                                |
| width              | Total block width including the legend and information panel                                         | **100%** - full note width<br>`100vw` - full window width                                                                                |
| poiDiscovery       | Enable clicking base-map POIs on the preview map                                                     | **false**                                                                                                                                |
| style              | Map style (provider-specific)                                                                        | `streets`                                                                                                                                |
| queryParameters    | Interactive block settings. See `places-queryparameters-help` for controls and layout                | `queryParameters:`<br>`  - name: limit`<br>`    type: int`<br>`    default: 10`                                                          |

## Costing

Costing options pass unchanged to the provider.

~~~places-snap
track: [[Morning Run - Monday]]
mode: walk
costingOptions:
  walkway_factor: 0.5
  driveway_factor: 5
~~~
