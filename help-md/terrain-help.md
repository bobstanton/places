---
id: terrain-help
title: 3D Terrain & Relief Help
---

# 3D terrain & relief

Render maps with 3D elevation, shaded relief (hillshade), and color relief (elevation tint). 

{{dynamic:terrainProviders}}

## Basic usage

~~~places
pitch: true
terrain:
  provider: maptiler
  exaggeration: 2
  hillshade:
    intensity: 0.8
    method: igor
    direction: 315
  colorRelief:
    opacity: 0.4
~~~

`provider` names an installed terrain provider, or a tile URL with `{z}/{x}/{y}` for any Terrarium-encoded elevation tileset. End the URL with `#mapbox` for a Terrain-RGB tileset.

| Setting        | Description                                                                                | Examples                                               |
| -------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| provider       | Elevation source for hillshade, color relief and 3D terrain                                | {{dynamic:terrainProviderNames}}                       |
| reliefProvider | Elevation source for hillshade and color relief on a flat map                              | {{dynamic:terrainProviderNames}}                       |
| exaggeration   | Vertical exaggeration of the 3D surface. A constant factor, or a zoom curve of `@z` stops. | **1.4**, 2, `1 @z6, 2.5 @z13`                          |
| hillshade      | Shaded-relief layer, a nested block of the settings below                                  | `hillshade:`<br>`  intensity: 0.8`<br>`  method: igor` |
| colorRelief    | Elevation-tint layer, a nested block of the settings below                                 | `colorRelief:`<br>`  opacity: 0.4`                     |

### hillshade settings

With 3D terrain or a vault default template, basemap hillshade takes precedence. Maps without hillshade use the template settings.

To replace the basemap's shading, set `terrain.reliefProvider` or `terrain.hillshade` in the map or a named template. Set `terrain.hillshade.intensity` to `0` there to hide all hillshade. Elevation colors are controlled separately.

| Setting        | Description                              | Examples                                              |
| -------------- | ---------------------------------------- | ----------------------------------------------------- |
| intensity      | Shaded-relief strength, 0-1              | **0.5** when terrain is on, 0 (off)                   |
| method         | How to shade slopes                      | **standard** - light from one direction<br>`basic` - simple slope shading<br>`combined` - blend slope and aspect<br>`igor` - soft, low-contrast shading<br>`multidirectional` - light from several directions |
| direction      | Light-source direction, degrees (0-359). | 335, 90                                               |
| shadowColor    | Color for shadowed slopes.               | `#223344`                                             |
| highlightColor | Color for lit slopes.                    | `#fff8e0`                                             |
| accentColor    | Color for steep accents.                 | `#554433`                                             |

### colorRelief settings

| Setting | Description                                                                                                                                                           | Examples                            |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| opacity | Elevation-tint opacity, 0-1                                                                                                                                           | **0.4** when terrain is on, 0 (off) |
| colors  | Color gradient by elevation                                                                                                                                           | **hypsometric** - green lowlands to white peaks<br>`viridis` - purple through green to yellow<br>`spectral` - blue through yellow to red<br>`grayscale` - shades of gray<br>A custom list of elevation and color stops |

## Relief without the 3D surface

Hillshade and color relief also render in 2D. Specify relief settings alone to use the map provider's elevation model when available. Set `intensity` or `opacity` to `0` to disable a layer.

~~~places
terrain:
  hillshade:
    intensity: 0.8
  colorRelief:
    opacity: 0
~~~

On a map provider that publishes no DEM, `reliefProvider` names one for the relief layers alone. It accepts the same values as `provider` and leaves the map flat:

~~~places
terrain:
  reliefProvider: maptiler
  hillshade:
    intensity: 0.8
~~~

With `pitch: true`, setting it alongside `provider` draws the 3D surface from one DEM and the relief layers from another.

Color relief draws below hillshade: shaded slopes read over the elevation tint. Both layers sit beneath roads and labels.

## Elevation color ramp

`colorRelief.colors` sets the tint by elevation. Use a named preset: **hypsometric** (default green to brown to snow), **viridis**, **spectral**, or **grayscale**:

~~~places
terrain:
  colorRelief:
    colors: viridis
~~~

Custom stops (meters to color) are interpolated between:

~~~places
terrain:
  colorRelief:
    colors:
      - 0: "#2b83ba"
      - 1000: "#ffffbf"
      - 3000: "#d7191c"
~~~


## Local elevation tiles

Use a raster PMTiles elevation archive with its documented encoding and tile width. Set `encoding` to `terrarium` or `mapbox` and override `tileSize` with `256` or `512` if needed. Places reads the declared size or checks the first image. Set `pitch: true` to tilt the map and draw the terrain in 3D. Elevation tiles must cover the area in view.

~~~places
basemap: Maps/imagery.pmtiles
initialCenter: 47.265, 11.4
initialZoom: 8
pitch: true
terrain:
  provider: Maps/terrain.pmtiles
  encoding: terrarium
  tileSize: 512
  exaggeration: 1.4
~~~
