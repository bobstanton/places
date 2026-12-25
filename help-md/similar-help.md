---
id: similar-help
title: Places Similar Tracks Help
---

# Places similar tracks help

Find tracks that follow the current route or pass near a location.

## Basic usage

~~~places-similar
maxResults: 5
minSimilarity: 70
~~~

## Settings

| Setting          | Description                                                                           | Examples                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| minSimilarity    | Minimum end-to-end route similarity (0-100)                                           | **70** (or 0.7), 50, 85, 90                                                                 |
| minOverlap       | Minimum shared route percentage (0-100)                                               | `50`                                                                                        |
| tolerance        | Maximum deviation in degrees for Frechet similarity                                   | **0.01** (~1.1km), 0.05 (~5.5km), 0.1 (~11km)                                               |
| overlapTolerance | Maximum separation in meters for overlapping points                                   | **50**                                                                                      |
| maxResults       | Maximum number of tracks                                                              | **unlimited**, 5, 10, 20                                                                    |
| radius           | Search radius. Accepts mi, km, m, ft, or yd. A bare number uses the configured units. | `2`                                                                                         |
| location         | Center point for point-based search                                                   | `41.408, -75.662`                                                                           |
| showPersonalBest | Highlight the fastest completion with a trophy icon                                   | **false**                                                                                   |
| showSpeedTime    | Add columns showing average speed and total duration                                  | **false**                                                                                   |
| autorefresh      | Re-render when the vault index changes                                                | **true**                                                                                    |
| queryParameters  | Interactive block settings. See `places-queryparameters-help` for controls and layout | `queryParameters:`<br>`  - name: limit`<br>`    type: int`<br>`    min: 1`<br>`    max: 40` |

## Matching method

### Search modes

- Two or more track points in the current note select route comparison. Points can come from an overlay or manual coordinates in a `places` block.
- An explicit `location` or `radius` with a `from` coordinate selects nearby tracks. A note with only a `Location` property uses that point.

### Track similarity

Discrete Frechet distance compares both travel directions. Candidate tracks need overlapping geographic bounds and lengths within 20%.

Tracks that diverge beyond `tolerance` can score 0% even with a shared start.

The radius defaults to the current note's `Distance` property, or 1 km when the property is absent.

Each track needs at least two GPS points. `minSimilarity` accepts percentages (`70`) or decimals (`0.7`).

## Examples

### Find very similar tracks

~~~places-similar
maxResults: 3
minSimilarity: 85
~~~

### Find tracks near a location

~~~places-similar
location: "Downtown Scranton: 41.408, -75.662"
radius: 5
maxResults: 10
~~~

Location values accept either `latitude, longitude` or `Name: latitude, longitude`.

### Show performance metrics

~~~places-similar
showSpeedTime: true
showPersonalBest: true
minSimilarity: 50
~~~

### Find tracks that share a common section

~~~places-similar
minSimilarity: 10
tolerance: 0.1
~~~

For more matches, lower `minSimilarity` or increase `tolerance`.
