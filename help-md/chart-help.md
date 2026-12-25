---
id: chart-help
title: Places Chart Help
---

# Places chart help

Plot elevation, speed or pace against distance or time.

## Basic usage

~~~places-chart
chartType: elevation
height: calc(100vh - 200px)
fillArea: true
colorBy: grade
~~~

## Chart settings

| Setting         | Description                                                                           | Examples                                                                                    |
| --------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| chartType       | Metric and horizontal axis                                                            | **elevation** - altitude over distance<br>`elevation-grade` - altitude over distance colored by grade<br>`elevation-time` - altitude over time<br>`speed` - speed over distance<br>`speed-time` - speed over time<br>`pace` - pace over distance<br>`pace-time` - pace over time<br>`grade` - slope over distance |
| height          | Chart container height                                                                | **30vh**                                                                                    |
| width           | Total block width including the legend and information panel                          | **100%** - full note width<br>`100vw` - full window width                                   |
| title           | Heading above the chart                                                               | `"Elevation Profile"`<br>Omitted - no title                                                 |
| fillArea        | Shade the area under the line                                                         | **true**                                                                                    |
| colorBy         | Metric for fill colors                                                                | **none** - single fill color<br>`elevation` - color by altitude<br>`grade` - distinguish climbs from descents |
| gradeWindow     | Rolling grade interval                                                                | **100ft**<br>Larger intervals smooth the profile                                            |
| speedWindow     | Distance or time for averaging speed and pace                                         | **200m**                                                                                    |
| showGrid        | Display horizontal/vertical reference lines                                           | **true**                                                                                    |
| stats           | Statistics below the chart                                                            | `elevation` - ascent and descent<br>`time` - elapsed time<br>`speed` - average and maximum<br>`pace` - average pace<br>`distance` - total length<br>`points` - sample count |
| showPoints      | Mark each data point on the line                                                      | **false**                                                                                   |
| smoothing       | Smooth the line between points                                                        | **true**                                                                                    |
| legend          | Placement of the color scale                                                          | **hidden** - omit the scale<br>`top` - above the block<br>`bottom` - below the block        |
| position        | Coordinate to highlight on a single-track chart                                       | {parameter.selectedPoint}                                                                   |
| selection       | Typed selection channel shared with maps and other charts                             | `selection:`<br>`  channel: primary`                                                        |
| axisColor       | Axis line color                                                                       | **#666**                                                                                    |
| elevationColor  | Elevation line color                                                                  | **#2196F3**                                                                                 |
| speedColor      | Speed line color                                                                      | **#ff7f00**                                                                                 |
| paceColor       | Pace line color                                                                       | **#dc3545**                                                                                 |
| gradeColor      | Grade line color                                                                      | **#ff7f00**                                                                                 |
| fontSize        | Label font size in pixels                                                             | **12**                                                                                      |
| autorefresh     | Re-render when the vault index changes                                                | **true**                                                                                    |
| queryParameters | Interactive block settings. See `places-queryparameters-help` for controls and layout | `queryParameters:`<br>`  - name: limit`<br>`    type: int`<br>`    min: 1`<br>`    max: 40` |

## Available chart types

| Chart Type      | Description                                   |
| --------------- | --------------------------------------------- |
| elevation       | Elevation profile over distance               |
| elevation-grade | Combined elevation profile with grade overlay |
| elevation-time  | Elevation change over time                    |
| speed           | Speed variations over distance                |
| speed-time      | Speed variations over time                    |
| pace            | Pace (min/km or min/mi) over distance         |
| pace-time       | Pace variations over time                     |
| grade           | Grade/slope percentage over distance          |

## Fill coloring systems

### Grade coloring (`colorBy: grade`)

Grade uses nine bands over `gradeWindow` (default `100ft`). Charts accept distance or time (`30s`). Map `track.gradeWindow` accepts distance only.

- <= -25%: Very dark navy - Extreme descents
- -25% to -16%: Dark blue - Very steep descents
- -16% to -10%: Medium blue - Steep descents
- -10% to -3%: Light blue - Moderate descents
- -3% to +3%: Gray - Flat terrain
- +3% to +10%: Light orange - Moderate climbs
- +10% to +16%: Orange - Steep climbs
- +16% to +25%: Red-orange - Very steep climbs
- >= +25%: Dark red - Extreme climbs

~~~places-chart
chartType: elevation
fillArea: true
colorBy: grade
gradeWindow: 100ft
height: 350px
~~~

### Elevation coloring (`colorBy: elevation`)

Smooth gradient from blue (valleys) through green (lowlands) and brown (mountains) to white (peaks).

## Available statistics

- distance - Total distance covered
- elevation - Gain, loss, min, max, net elevation
- time - Start time, end time, duration
- speed - Average and max speed
- pace - Average and best pace
- points - Number of data points

Combine statistics with commas, for example `stats: elevation,time,speed`.

## Dual track charts

Use `track1` and `track2` to overlay elevation profiles and compare statistics.

~~~places-chart
track1: [[Morning Run - Monday]]
track2: [[Morning Run - Tuesday]]
height: 400px
fillArea: true
stats: distance,elevation,time
~~~

| Setting | Description                                         | Examples                    |
| ------- | --------------------------------------------------- | --------------------------- |
| track1  | Path to first track note (wiki-link or quoted path) | `[[Morning Run - Monday]]`  |
| track2  | Path to second track note                           | `[[Morning Run - Tuesday]]` |

### Series names

The legend uses the GPX track name, falling back to the note filename.
