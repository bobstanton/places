---
id: compare-help
title: Places Compare Tracks Help
---

# Places compare tracks help

Compare route overlap, distance and elevation for two tracks.

## Basic usage

~~~places-compare
track1: [[Lake Scranton Weekend Run]]
track2: [[Fun Run Training Route]]
~~~

## Settings

Block settings override `fromTemplate` entries, which override the vault template. Template queries, overlays and routes are ignored.

| Setting            | Description                                                                              | Examples                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| track1             | Wiki-link to first track file (required)                                                 | `[[Lake Scranton Weekend Run]]`                                                                                                          |
| track2             | Wiki-link to second track file (required)                                                | `[[Steamtown Evening Run]]`                                                                                                              |
| tolerance          | Maximum point separation. Bare numbers use the configured units (meters or feet)         | **50**                                                                                                                                   |
| height             | Height of the mini-map                                                                   | **300px**                                                                                                                                |
| width              | Total block width including the legend and information panel                             | **100%** - full note width<br>`100vw` - full window width                                                                                |
| fromTemplate       | Inherit map appearance from one or more template notes. Later templates take precedence. | `[[Base Map Template]]`                                                                                                                  |
| useDefaultTemplate | Apply the vault template before explicit templates and block settings                    | **true** - apply<br>`false` - skip                                                                                                       |
| terrain            | Configure elevation, hillshade and color relief as in a Places map.                      |                                                                                                                                          |
| pitch              | Allow tilting the map.                                                                   | `false`                                                                                                                                  |
| initialCenter      | Initial map center as latitude, longitude.                                               | `41.408, -75.662`                                                                                                                        |
| projection         | Map shape at low zoom                                                                    | **auto** - follow the map style<br>`mercator` - keep the map flat at every zoom level<br>`globe` - show the Earth as a globe at low zoom |
| initialZoom        | Initial map zoom level.                                                                  | `auto` - fit the available data                                                                                                          |
| minZoom            | Minimum map zoom level.                                                                  | `0`                                                                                                                                      |
| mapProvider        | Source of the base map                                                                   | {{dynamic:mapProviderNames}}                                                                                                             |
| showMiniMap        | Show the comparison map                                                                  | **true**                                                                                                                                 |
| showMetrics        | Show the metrics tables                                                                  | **true**                                                                                                                                 |
| poiDiscovery       | Enable clicking base-map POIs on the mini-map                                            | **false**                                                                                                                                |
| autorefresh        | Re-render when the vault index changes                                                   | **true**                                                                                                                                 |
| queryParameters    | Interactive block settings. See `places-queryparameters-help` for controls and layout    | `queryParameters:`<br>`  - name: limit`<br>`    type: int`<br>`    min: 1`<br>`    max: 40`                                              |
| style              | Map style (provider-specific)                                                            | `streets`                                                                                                                                |

## Output sections

### Relationship badge

- **No Overlap** - No shared route
- **Partial Overlap** - Some shared sections
- **Continuation** - One track ends near the start of the other
- **Subset** - Most of one track lies within the other
- **Nearly Identical** - Over 90% overlap

### Mini-map

Track 1 appears in blue and track 2 in orange.

### Overlap analysis

Each percentage measures the share of one track within `tolerance` of the other. A short track can overlap most of its own length but cover little of a longer route. Shared distance estimates the common length.

### Track comparison

The table compares distance and available elevation gain and loss, including differences.

### Key points

Key points mark where routes split or rejoin and show the gap between continuing tracks.

## Comparison method

### Tolerance

Reduce `tolerance` for close matches. Increase it for parallel routes.

### Direction detection

Bearings of matched segments determine the direction. The majority determines **Same direction** or **Opposite directions**. Significant variation gives **Mixed directions**.

## Examples

### Compare with larger tolerance

~~~places-compare
track1: [[Poor Richards Run]]
track2: [[Steamtown Evening Run]]
tolerance: 100
height: 500px
~~~

### Compare without map

~~~places-compare
track1: [[Morning Run - Wednesday]]
track2: [[Morning Run - Thursday]]
showMiniMap: false
~~~
