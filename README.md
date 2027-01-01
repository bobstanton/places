# Places

Manage points of interest, GPX and GeoJSON data in Obsidian notes and visualize them on maps.

See the [sandbox](https://sandbox.places.md/) for interactive examples, configuration options, and usage details.

![Scranton](images/Scranton.png)

## Places ecosystem

Rendering a map requires at least one plugin with the map capability.

| Plugin                                                                                   | Map | Search | Directions | Isochrones | Elevation | Terrain | Snap | Track match |
| ---------------------------------------------------------------------------------------- | :-: | :----: | :--------: | :--------: | :-------: | :-----: | :--: | :---------: |
| [places-environment](https://community.obsidian.md/plugins/places-environment)           |     |        |            |            |           | yes     |      |             |
| [places-geoapify](https://community.obsidian.md/plugins/places-geoapify)                 | yes | yes    | yes        | yes        | yes       |         | yes  | yes         |
| [places-graphhopper](https://community.obsidian.md/plugins/places-graphhopper)           |     | yes    | yes        | yes        | yes       |         | yes  | yes         |
| [places-here](https://community.obsidian.md/plugins/places-here)                         | yes | yes    | yes        | yes        |           |         | yes  |             |
| [places-leaflet](https://community.obsidian.md/plugins/places-leaflet)                   | yes |        |            |            |           |         |      |             |
| [places-mapbox](https://community.obsidian.md/plugins/places-mapbox)                     | yes | yes    | yes        | yes        | yes       | yes     | yes  | yes         |
| [places-maptiler](https://community.obsidian.md/plugins/places-maptiler)                 | yes | yes    | yes        |            | yes       | yes     |      |             |
| [places-maptoolkit](https://community.obsidian.md/plugins/places-maptoolkit)             | yes | yes    | yes        | yes        | yes       | yes     | yes  | yes         |
| [places-nominatim](https://community.obsidian.md/plugins/places-nominatim)               |     | yes    |            |            |           |         |      |             |
| [places-openfreemap](https://community.obsidian.md/plugins/places-openfreemap)           | yes |        |            |            |           |         |      |             |
| [places-openrouteservice](https://community.obsidian.md/plugins/places-openrouteservice) |     | yes    | yes        | yes        | yes       |         | yes  |             |
| [places-overture](https://community.obsidian.md/plugins/places-overture)                 |     | yes    |            |            |           |         |      |             |
| [places-photon](https://community.obsidian.md/plugins/places-photon)                     |     | yes    |            |            |           |         |      |             |
| [places-protomaps](https://community.obsidian.md/plugins/places-protomaps)               | yes |        |            |            |           |         |      |             |
| [places-radar](https://community.obsidian.md/plugins/places-radar)                       | yes | yes    | yes        |            |           |         | yes  |             |
| [places-stadia](https://community.obsidian.md/plugins/places-stadia)                     | yes | yes    | yes        | yes        | yes       | yes     | yes  | yes         |
| [places-thunderforest](https://community.obsidian.md/plugins/places-thunderforest)       | yes |        |            |            |           |         |      |             |
| [places-utilities](https://community.obsidian.md/plugins/places-utilities)               |     |        |            |            |           |         |      |             |
| [places-valhalla](https://community.obsidian.md/plugins/places-valhalla)                 |     |        | yes        | yes        | yes       |         | yes  | yes         |
| [places-versatiles](https://community.obsidian.md/plugins/places-versatiles)             | yes | yes    |            |            | yes       | yes     |      |             |
| [places-wikipedia](https://github.com/bobstanton/places-wikipedia)                       |     |        |            |            |           |         |      |             |

## Network requests

| Service                   | When                                                    | Purpose and data sent                                                          |
| ------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| GitHub (`api.github.com`) | Startup                                                 | Checks for a newer release. **Check for new releases** turns this request off. |
| Configured tile server    | Loading a vector tile overlay                           | Fetches tile source metadata.                                                  |
| Configured image host     | Loading a remote image overlay                          | Fetches the image.                                                             |
| Configured file host      | Loading a remote GPX, GeoJSON, CSV, or polyline overlay | Fetches overlay data.                                                          |

## Background tasks

| Task                     | Schedule                      | Purpose                                                                    |
| ------------------------ | ----------------------------- | -------------------------------------------------------------------------- |
| Map restore check        | Every 2 seconds               | Restores map surfaces that lost their WebGL context                        |
| Heatmap analysis         | While a heatmap block renders | Calculates overlapping track coverage                                      |
| Query parameter playback | While a parameter is playing  | Advances an animated query parameter at the interval the parameter defines |


## Dependencies

| Library                                                                      | Purpose                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------ |
| [Chart.js](https://github.com/chartjs/Chart.js)                              | Elevation, speed, and pace charts                            |
| [fastest-levenshtein](https://github.com/ka-weihe/fastest-levenshtein)       | String distance for track similarity and name matching       |
| [obsidian-debug-logger](https://github.com/bobstanton/obsidian-debug-logger) | Centralized debug logging                                    |
| [placeholder-resolver](https://github.com/bobstanton/placeholder-resolver)   | Resolves placeholders in label and note templates            |
| [places-shared](https://github.com/bobstanton/places-shared)                 | Shared map, overlay, routing, and utility code               |
| [zstd-wasm](https://github.com/bokuweb/zstd-wasm)                            | Zstandard compression for overlay data stored in frontmatter |


### Optional integrations

| Plugin                                                         | Purpose                                           |
| -------------------------------------------------------------- | ------------------------------------------------- |
| [VaultQuery](https://community.obsidian.md/plugins/vaultquery) | SQL queries over vault notes as a map data source |
| [Dataview](https://github.com/blacksmithgu/obsidian-dataview)  | Dataview queries as a map data source             |
