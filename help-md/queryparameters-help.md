---
id: queryparameters-help
title: Query Parameters Help
---

# Interactive query parameters

Use `{parameter.name}` in queries and block settings. Changing a control updates the affected data in place.

Query parameters require VaultQuery.

~~~places
height: 450px
query:
  SELECT * FROM places
  WHERE path LIKE '%Scranton%'
  LIMIT {parameter.limit}
queryParameters:
  - name: limit
    type: int
    control: slider
    min: 1
    max: 40
    default: 10
    label: Places shown
    width: 50%
~~~

## Parameter settings

| Setting          | Description                                                                                                                                                                                      | Examples                                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| name             | Required identifier for parameter references in queries and block settings                                                                                                                       | `limit`, `kind`<br>Reference with `{parameter.limit}`                                                                                                                                                                                                                                |
| type             | How to interpret the parameter input                                                                                                                                                             | **string** - text<br>`int` - whole number<br>`float` - decimal number<br>`date` - calendar day<br>`datetime` - date and time<br>`time` - time of day<br>`boolean` - on or off<br>`enum` - one choice<br>`list` - multiple choices<br>`location` - coordinate pair                    |
| control          | Input widget for the parameter                                                                                                                                                                   | slider, range, number, text, combobox, dropdown, segmented, toggle, date, datetime, time, multiselect, location, stops, custom<br>Omitted - numeric types with `min`/`max` get a slider, enums a dropdown, lists a multiselect, booleans a toggle, strings with `options` a combobox |
| default          | Initial parameter value                                                                                                                                                                          | `10`<br>`20, 60` or `[20, 60]` - range endpoints<br>`all` - select every list option                                                                                                                                                                                                 |
| min / max / step | Numeric bounds and step; `range: 0, 100` is shorthand for min and max                                                                                                                            | `0`                                                                                                                                                                                                                                                                                  |
| scale            | Spacing along the range slider                                                                                                                                                                   | **linear** - equal steps<br>`log` - equal ratios, with more room near the minimum                                                                                                                                                                                                    |
| showValue        | Whether a `range` control shows its min-max readout beside the slider                                                                                                                            | **true**                                                                                                                                                                                                                                                                             |
| width            | Space reserved for the parameter control                                                                                                                                                         | `240px` - input width (except toggles, segmented controls and multiselects)<br>`50%` - half the control strip for the entire parameter                                                                                                                                               |
| options          | Choices available in the control                                                                                                                                                                 | `options:`<br>`  - 🍕`<br>`  - 🍝`<br>Required choices for enums and lists, suggestions for comboboxes                                                                                                                                                                               |
| optionsQuery     | SQL whose first column supplies the options at render time, in query order; `{this.*}` is supported. On a range control it supplies the limits instead: the column's smallest and largest number | SELECT DISTINCT icon FROM places ORDER BY icon                                                                                                                                                                                                                                       |
| label            | Control caption                                                                                                                                                                                  | Places shown<br>Omitted - the name                                                                                                                                                                                                                                                   |
| play             | Interval between automatic advances in milliseconds. Sliders wrap at the maximum. Choice controls cycle through options                                                                          | `true` - advance every second<br>`500` - advance every half second                                                                                                                                                                                                                   |
| showOnMap        | For `location` or `control: stops`, show the current value as one or more map markers                                                                                                            | `true`                                                                                                                                                                                                                                                                               |
| icon             | Marker glyph for every value, or a positional list for stops. Declaring either also enables `showOnMap`; a referenced note's icon is used when neither is supplied                               | Default marker icon                                                                                                                                                                                                                                                                  |
| icons            | Positional marker glyphs for stops                                                                                                                                                               | `icons: [1️⃣, 2️⃣, 🏁]`                                                                                                                                                                                                                                                                |
| render / mount   | JavaScript for `control: custom`, described below                                                                                                                                                |                                                                                                                                                                                                                                                                                      |

## Range controls

`range` exposes `{parameter.name.min}` and `{parameter.name.max}`. Queries run at intervals during a drag and again on release.

~~~places
query:
  SELECT p.* FROM places p JOIN notes n ON n.path = p.path
  WHERE n.size BETWEEN {parameter.size.min} AND {parameter.size.max}
queryParameters:
  - name: size
    type: int
    control: range
    min: 0
    max: 10000
~~~

`optionsQuery` takes the smallest and largest numbers in its first column as limits. The default selection spans both limits. With `scale: log`, the first step above `min` occupies the same distance as each subsequent tenfold increase.

~~~places
query: |
  SELECT * FROM places
  WHERE convert_distance(distance, 'mi') BETWEEN {parameter.distance.min} AND {parameter.distance.max}
queryParameters:
  - name: distance
    type: float
    control: range
    scale: log
    step: 0.5
    label: Distance (mi)
    optionsQuery: SELECT convert_distance(distance, 'mi') FROM places
~~~

Changes to earlier parameters recalculate dependent limits and clamp the selection.

The readout uses the step's precision. Set `showValue: false` to hide it.

## List parameters

`list` formats as a quoted SQL sequence for `IN (...)`. It substitutes `NULL` when nothing is selected:

~~~places
query: SELECT * FROM places WHERE icon IN ({parameter.icons})
queryParameters:
  - name: icons
    type: list
    optionsQuery: SELECT DISTINCT icon FROM places ORDER BY icon
    default: [🍕]
~~~

`default: all` selects every option, including new results from a cascading `optionsQuery`.

~~~places
queryParameters:
  - name: icons
    type: list
    optionsQuery: SELECT DISTINCT icon FROM places ORDER BY icon
    default: all
~~~

## Map view placeholders

`query` and `optionsQuery` accept these numeric placeholders without a `queryParameters` declaration.

| Placeholder              | Value                                                      |
| ------------------------ | ---------------------------------------------------------- |
| `{map.zoom}`             | Current zoom, including fractional zoom levels             |
| `{map.center.latitude}`  | Camera center latitude in degrees                          |
| `{map.center.longitude}` | Camera center longitude in degrees, from -180 up to 180    |
| `{map.bearing}`          | Rotation clockwise from north in degrees, from 0 up to 360 |
| `{map.pitch}`            | Camera tilt in degrees; 0 looks straight down              |
| `{map.width}`            | Viewport width in CSS pixels                               |
| `{map.height}`           | Viewport height in CSS pixels                              |
| `{map.south}`            | Southern viewport bound in degrees                         |
| `{map.west}`             | Western viewport bound in degrees                          |
| `{map.north}`            | Northern viewport bound in degrees                         |
| `{map.east}`             | Eastern viewport bound in degrees                          |
| `{map.ready}`            | 1 when viewport bounds are available; otherwise 0          |

Queries refresh after the map settles when a referenced value changes. Refreshes preserve the camera.

Before the map exists, the bounds cover the whole world, `{map.ready}` is `0`, and the other values resolve to SQL `NULL`. Use `COALESCE({map.zoom}, 7)` to supply an initial fallback, or `{map.ready} = 1` to wait for a live viewport. Use numeric placeholders without SQL quotes.

Views crossing the antimeridian have west greater than east; match longitudes on either side of the date line in that case.

A range whose limits query includes viewport conditions recalculates its limits as the map moves.

### Buffered map queries

Use `{map.buffer.south}`, `{map.buffer.north}`, `{map.buffer.west}` and `{map.buffer.east}` to load nearby points before they come into view.

~~~places
initialCenter: 41.4086, -75.6624
initialZoom: 14
query: |
  SELECT name, location, tags
  FROM overture_view
  WHERE latitude BETWEEN {map.buffer.south} AND {map.buffer.north}
    AND longitude BETWEEN {map.buffer.west} AND {map.buffer.east}
~~~

Replace `overture_view` with the table name. The buffer extends 25% of the visible span on each side. It refreshes when the view leaves it or either span halves. All four bounds are SQL `NULL` until available.

Use exact bounds for visible counts. Other changing placeholders such as `{map.center.latitude}` still trigger refreshes.

For custom controls, persist clamped selections in `mount` with `param.setValue(..., { redraw: false })`.

Every map provider supplies these placeholders. A map that does not rotate or tilt reports bearing and pitch as `0`; maps that do: {{dynamic:mapCapability:rotation}}. Bounds describe a geographic rectangle; filtering note locations tests marker positions, not track intersections.

## Note properties

Use `{note.*}` to share frontmatter across blocks in one note.

~~~yaml
---
Location: 41.408, -75.662
StartDate: 2027-01-01
Days: 7
---
~~~

Reference the same coordinates in map, weather and tide blocks.

~~~places
height: 400px
radius: "10 mi from {note.Location}"
query: SELECT * FROM places
~~~

~~~places-weather
location: {note.Location}
startDate: {note.StartDate}
days: {note.Days}
mode: daily
~~~

In marker conditions, a standalone `{note.*}` preserves the property type, including lists. Text settings preserve written dates and join lists with commas. Missing properties remain visible with a diagnostic.

### Map names and styles

Use `name` for the Map view picker and `style` for the map provider's style. Both accept note properties and query parameters. Quote placeholders in YAML.

~~~places
name: "{note.title} - {parameter.theme}"
mapProvider: openfreemap
style: "{parameter.theme}"
queryParameters:
  - name: theme
    type: enum
    default: liberty
    options: [liberty, bright]
~~~

`{note.title}` defaults to the filename without its extension. `{note.name}` includes the extension. Frontmatter properties with these names take precedence.

### note versus this

Use `{note.*}` for note properties in settings. Top-level `name` and `style` also accept `{this.*}`.

| Placeholder                                                                                              | Resolved against                               |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `{note.*}`                                                                                               | the containing note's frontmatter, in settings |
| `{this.*}` in `query:` / `optionsQuery:`                                                                 | the current note, by VaultQuery                |
| `{this.*}` in `labelTemplate`, the other label templates, and per-place templates such as `iconRotation` | the place, feature, route, or waypoint         |

Use `{this.*}` in `query`, `optionsQuery`, `dataview` and `routes[].query`. SQL substitutions include quoting and escaping.

Editing a property re-renders the blocks that reference it.

## Parameters in other settings

`{parameter.*}` applies to all block settings. Standalone operands in marker conditions retain their type. Text settings receive `true` or `false` and comma-separated lists. Queries use SQL quoting.

Use `visible: {parameter.layers.includes("Trails")}` to control one layer from a multiselect.

~~~places
height: 450px
overlays:
  - path: {parameter.track}
queryParameters:
  - name: track
    type: enum
    optionsQuery: SELECT path FROM places WHERE path LIKE '%Morning Run%' ORDER BY path
    label: Track
~~~

Use a boolean parameter per overlay or a single multiselect for several overlays.

~~~places
queryParameters:
  - name: monday
    type: boolean
    default: true
    label: Monday
  - name: tuesday
    type: boolean
    default: true
    label: Tuesday
overlays:
  - path: 91 - Random Routes for Heatmaps/Morning Run - Monday.md
    visible: {parameter.monday}
  - path: 91 - Random Routes for Heatmaps/Morning Run - Tuesday.md
    visible: {parameter.tuesday}
~~~

## Stop lists

`control: stops` keeps a `list` in entry order and drops empty rows. `options` and `optionsQuery` provide suggestions only. **Reset stops** restores the latest declared `default`.

In `waypoints` or `centers`, a standalone YAML list placeholder expands to one item per stop. A stop can reference a scalar such as `{parameter.end}`, including a map-settable `location`. Nested list references join with commas.

~~~places
directions:
  - mode: drive
    routes:
      - waypoints:
          - {parameter.stops}
queryParameters:
  - name: stops
    type: list
    control: stops
    default: ["[[Dunder Mifflin Scranton]]", "[[Poor Richards]]"]
    optionsQuery: SELECT '[[' || title || ']]' FROM places ORDER BY title
    label: Stops
~~~

SQL preserves brackets in stops. Match wikilinks with `WHERE '[[' || title || ']]' IN ({parameter.stops})` or plain titles with `WHERE title IN ({parameter.stops})`.

## Cascading options

`optionsQuery` can reference earlier parameters. Changing one refreshes dependent options. An unavailable selection resets to the first option.

~~~places
query: SELECT * FROM places WHERE icon = '{parameter.icon}'
queryParameters:
  - name: folder
    type: enum
    optionsQuery: SELECT DISTINCT substr(path, 1, instr(path, '/') - 1) folder FROM places ORDER BY folder
  - name: icon
    type: enum
    optionsQuery: SELECT DISTINCT icon FROM places WHERE path LIKE '{parameter.folder}%' ORDER BY icon
~~~

## Location parameters

A `location` parameter holds a `latitude, longitude` value or a named coordinate in the form `Name: latitude, longitude`. The control is a text input, and the map's context menu gains a `Set <label> here` entry that writes the clicked coordinate. Names are preserved when the parameter is used as a direction waypoint or isochrone center.

~~~places
height: 450px
radius: 5 from {parameter.center}
query: SELECT * FROM places
queryParameters:
  - name: center
    type: location
    default: 41.408, -75.662
    label: Center
~~~

`showOnMap: true` displays the parameter's current location as a marker. `icon` sets its glyph and enables `showOnMap`. Brace placeholders in settings and list items do not require quotes.

~~~places
height: 450px
isochrones:
  - mode: drive
    centers:
      - {parameter.center}
    ranges:
      - 30 min
      - 60 min
queryParameters:
  - name: center
    type: location
    default: 41.408, -75.662
    label: Center
    icon: 🎯
~~~

For a `list` parameter using `control: stops`, `icon` applies to every stop and `icons` assigns glyphs positionally; missing entries fall back to the referenced note's icon and then the default marker icon.

## Selection as a parameter

**Select** writes the place or track path (name for manual places) to `selection.itemParameter`. `selection.pointParameter` stores the selected or playback coordinate. Both use shared note parameters. Set `selection.channel` for installed extensions.

~~~places
height: 450px
query: SELECT * FROM places WHERE path LIKE '%Scranton%'
selection:
  itemParameter: selected
  pointParameter: selectedPoint
  channel: primary
queryParameters:
  - name: selected
    type: string
    label: Selected place
  - name: selectedPoint
    type: location
    label: Selected point
~~~

### The map's viewport as parameters

Set `viewportParameter: view` under `selection` to publish `viewNorth`, `viewSouth`, `viewEast`, `viewWest` and `viewZoom` after each pan or zoom. Other blocks using `{parameter.viewNorth}` or another published value refresh when it changes.

~~~places
query: SELECT path, basename AS title, location, '📷' AS icon FROM image_files WHERE location IS NOT NULL
iconImage: "{this.path}"
selection:
  viewportParameter: view
~~~

Published values have no controls. An explicit declaration takes precedence. Use `{map.north}` and related placeholders within the publishing map.

## Note-scoped parameters

A `vaultquery-parameters` block declares parameters once for the whole note and renders their controls where it sits. Every parameter-consuming block in the note resolves them; block-local declarations shadow note-scoped ones by name. Changing a control re-renders the note's consuming blocks.

In Map view, note controls appear alongside the selected map's controls. If both declare the same name, only the map's control appears. Switching maps keeps the shared values.

~~~vaultquery-parameters
queryParameters:
  - name: days
    type: int
    control: slider
    min: 1
    max: 30
    default: 7
    label: Days
~~~

### Shared date ranges

Note-scoped `startDate` and `endDate` give weather, tide, solar, map, and extension blocks one date window.

~~~vaultquery-parameters
queryParameters:
  - name: startDate
    type: date
    default: 2026-07-01
    label: Start
  - name: endDate
    type: date
    default: 2026-07-07
    label: End
~~~

~~~places-weather
location: 41.408, -75.662
startDate: {parameter.startDate}
endDate: {parameter.endDate}
~~~

## Data blocks

`places-chart`, `places-heatmap`, `places-similar`, and `places-compare` blocks resolve `{parameter.*}` in their settings the same way and render their control strip above the content. Value changes re-render the block.

~~~places-chart
chartType: elevation
track1: {parameter.track}
queryParameters:
  - name: track
    type: enum
    optionsQuery: SELECT path FROM places WHERE path LIKE '%Scranton%' ORDER BY path
    label: Track
~~~

## Placement and behavior

`queryParametersPosition` places the controls `below` the map (default), `above` it, or `floating` on the map itself. Data blocks and blocks from installed extensions honor the same key, defaulting to `above`; having no map, they render a `floating` strip over their own content.

`queryParametersLayout: vertical` stacks the controls one per line instead of flowing them along a row. Labels share a minimum column to line the controls up; override it with `--vaultquery-param-label-width` in a CSS snippet or the block's `css:` setting.

Map view and floating controls always include a toggle. In notes, set `queryParametersCollapsed: false` to show it or `true` to start collapsed. Each map remembers its state for the session. Hidden controls retain their values and playing sliders stay active.

Controls and search panels shift down to clear fixed map buttons.

~~~places
height: 400px
queryParametersPosition: floating
queryParametersLayout: vertical
queryParametersCollapsed: true
query: SELECT * FROM places WHERE icon = '{parameter.icon}'
queryParameters:
  - name: icon
    type: enum
    optionsQuery: SELECT DISTINCT icon FROM places ORDER BY icon
    label: Icon
~~~

VaultQuery type-checks and clamps values before substitution. In the query, single quotes are escaped and booleans substitute as `1`/`0`. Control values persist for the session and reset to defaults after a reload.

Focused toggles accept Enter or Space. The switch updates immediately, even while an isochrone request is pending.

## Custom controls

`control: custom` draws a parameter with a JavaScript snippet. `render` returns the control's HTML and is the only required part. It runs when the control first appears and again whenever the value changes, including when something else changes it (a map click, a selection action, or the play button). It only ever has to draw the value it is given:

~~~yaml
queryParameters:
  - name: rating
    type: int
    control: custom
    min: 1
    max: 5
    default: 3
    render: |
      return h.range(1, param.max + 1).map(n =>
        `<button type="button" data-places-value="${n}"
                 class="${n <= value ? 'is-on' : ''}">★</button>`
      ).join('');
~~~

`render` receives four arguments:

| Argument  | What it is                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `value`   | The parameter's current value, already coerced to its type                                                                            |
| `options` | Resolved options, whether they came from `options` or from `optionsQuery`                                                             |
| `param`   | `name`, `type`, `label`, `min`, `max`, `step`, `defaultValue`, `value`, `options`, `setValue(raw, { redraw })`, `onDispose()`         |
| `h`       | Helpers: `escape` and `html` (see Escaping), `range(from, to)` for numeric option lists, `classNames(...)` joining truthy class names |

### Setting the value

Use these HTML attributes for built-in event handling.

- `data-places-value="..."`: clicking the element sets the parameter to that value
- `data-places-input`: the form field's own value becomes the parameter's value as it changes (a checkbox reports checked/unchecked)

Reported values go through the parameter's normal coercion. A value that cannot represent the declared type is ignored, and numbers are clamped to `min`/`max`; a custom control cannot put a bad value into the block.

### Escaping

Always escape interpolated text. `optionsQuery` values come from the vault. Treat them as untrusted:

~~~yaml
    render: |
      return options.map(o =>
        `<button type="button" data-places-value="${h.escape(o)}">${h.escape(o)}</button>`
      ).join('');
~~~

`h.html` is a tagged template that escapes every interpolation: ``h.html`<span>${label}</span>` ``.

### mount

For behavior markup cannot express (dragging, canvas, or mounting another library), add `mount`. It runs after each render, receives the live element as `el` plus the same `value`, `options`, `param`, and `h`, and may return a cleanup function:

~~~yaml
queryParameters:
  - name: angle
    type: int
    control: custom
    min: 0
    max: 360
    default: 90
    render: |
      return `<canvas width="60" height="60"></canvas>`;
    mount: |
      const canvas = el.querySelector('canvas');
      const draw = () => { /* paint the dial for param.value */ };
      const onMove = event => param.setValue(angleFromPointer(event));
      canvas.addEventListener('pointermove', onMove);
      draw();
      return () => canvas.removeEventListener('pointermove', onMove);
~~~

During a drag, `param.setValue()` normally replaces the control. Pass `{ redraw: false }` and update the display in the handler.

~~~js
param.setValue(next, { redraw: false });
handle.textContent = param.value;
~~~

External changes still trigger a redraw.

Cleanup runs before each redraw and on teardown.

### Query rows and image paths

`options` contains the first column of `optionsQuery`. A custom control can read additional columns, such as captions or dates, from `rows` in query order. Use `h.resource(path)` to display an image from the vault or another device folder.

Use `selection.viewportParameter` to keep a gallery in sync with the map.

~~~vaultquery-parameters
queryParameters:
  - name: photo
    control: custom
    optionsQuery: |
      SELECT path, basename AS title FROM image_files
      WHERE latitude BETWEEN {parameter.viewSouth} AND {parameter.viewNorth}
        AND longitude BETWEEN {parameter.viewWest} AND {parameter.viewEast}
      ORDER BY captured DESC LIMIT 200
    render: |
      return rows.map(row =>
        `<img class="photo-tile" src="${h.resource(row.path)}" title="${h.escape(row.title)}" ${h.valueAttribute}="${h.escape(row.path)}">`
      ).join('');
~~~

The selected photo path is available to `markerFilter` and queries.

### Notes

- A script error renders in place of the control, with the parameter name; the other controls stay interactive.
- `control: custom` must be declared; `render` is required with it, and both keys are rejected on any other control.
- Custom controls take part in `play`: with `options` they cycle, and with a numeric `min`/`max` they step like a slider.
- `rows` is kept for custom controls only; every other control reads `options`.

## Styling

Style the controls with a CSS snippet or the block's `css:` setting. Each control carries `vaultquery-param` classes plus `data-param-name`, `data-param-type`, and `data-param-control` attributes:

~~~css
.vaultquery-param[data-param-name="limit"] .vaultquery-param-label {
  color: var(--text-accent);
}
~~~

## Filtering markers

`markerFilter` hides both marker and label. Use an `iconStyles` condition without the style declaration. See `places-style-help` for operators and grouping. Multiselect parameters preserve commas and quotes within each value.

~~~places
query: SELECT * FROM places
markerFilter: tag IN {parameter.show}
queryParameters:
  - name: show
    type: list
    control: multiselect
    options: [hiking, cycling, paddling]
    default: all
~~~

A YAML list of rules keeps a place that matches any one of them. Conditions that must all hold go in one rule joined with `AND`:

~~~yaml
markerFilter: icon_label IN {parameter.icon} AND distance_mi >= {parameter.distance.min} AND distance_mi <= {parameter.distance.max}
~~~

Conditions read query columns, frontmatter, `name` and `icon`. Use `tag:<name>` for tags, `amenities CONTAINS "parking"` for list membership and SQL for substring searches. A default marker can have an empty `icon`. Give it a filterable label with `COALESCE(NULLIF(TRIM(icon), ''), 'No icon') AS icon_label`.

Filtering alone skips the query. Native symbols toggle marker and track visibility in place. HTML markers re-render without hidden places. Parameters used in other settings or the query trigger full preparation.

## Debugging parameters and filters

`debug: parameters` shows current values and options, settings before and after substitution, and match counts per rule. Use the field names shown in the panel.

Any debug mode adds **Debug: fields & filters** to marker popups with field values and rule results. Combine modes with `debug: true, parameters`.
