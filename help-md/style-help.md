---
id: style-help
title: Places Styling Help
---

# Places styling help

Apply custom styles to marker icons and labels.

## Marker renderers

The default renderer uses native symbols. Experimental `tiled` draws local vector tiles on supported maps. Set a positive `clusterThreshold` to cluster tiled markers. Both use native styling. Choose `html` for custom CSS. `iconStyles` and `labelStyles` apply across renderers.

| Mechanism                                                                       | Native markers (default)            | HTML markers                                              |
| ------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------- |
| `iconStyles`/`labelStyles` structured properties                                | Yes, translated to GL expressions   | Yes                                                       |
| `iconStyles` badges, halos, zoom sizing (`content:`, `drop-shadow`, `@z` stops) | Yes, composited into the icon image | Yes, generated `::before` classes and `--map-zoom` curves |
| `iconStyles`/`labelStyles` arbitrary CSS, classes                               | No                                  | Yes                                                       |
| `css:` targeting `.places-marker*`                                              | No                                  | Yes                                                       |
| `css:` targeting popups, legends, containers, controls                          | Yes                                 | Yes                                                       |

## Style rule syntax

Each rule uses `condition => declarations`. An empty condition applies to every marker. For example, `=> color: #1459bc;` in `labelStyles` gives every label a blue base color. A later conditional rule can adjust its saturation.

Declarations are written in CSS syntax. Native markers apply the translated subset listed under `iconStyles` and `labelStyles` Properties; HTML markers accept any CSS.

Each declaration must end with a semicolon (;), even if it's the only one.

| Operator                | Description                                         | Example                                                           |
| ----------------------- | --------------------------------------------------- | ----------------------------------------------------------------- |
| (none)                  | Unconditional - applies to all                      | `=> color: #ffffff`                                               |
| <                       | Less than                                           | `Rating < 20 => opacity: 0.4`                                     |
| >                       | Greater than                                        | `Rating > 80 => filter: drop-shadow(0 0 4px gold)`                |
| <=                      | Less than or equal                                  | `Priority <= 3 => border: 2px solid red`                          |
| >=                      | Greater than or equal                               | `Stars >= 4 => background: gold`                                  |
| ==                      | Equals (strings or numbers)                         | `Type == "restaurant" => color: orange`                           |
| !=                      | Not equals                                          | `Type != "cafe" => opacity: 0.7`                                  |
| (truthy)                | Property exists and is truthy                       | `Favorite => filter: hue-rotate(45deg)`                           |
| !                       | Inverts any condition                               | `!isLinked => opacity: 0.5`                                       |
| IN / NOT IN             | A value occurs in a list / is absent from it        | `Type IN ["cafe", "bar"] => color: orange`                        |
| CONTAINS / CONTAINS ANY | A list contains at least one candidate              | `amenities CONTAINS "parking" => color: green`                    |
| CONTAINS ALL            | A list contains every candidate                     | `amenities CONTAINS ALL ["parking", "restrooms"] => color: green` |
| IS NULL / IS NOT NULL   | Test for a missing or null value / a recorded value | `rating IS NOT NULL => color: blue`                               |
| AND                     | Both conditions must be true                        | `Rating > 80 AND tag:favorite => border: 2px solid gold`          |
| OR                      | Either condition can be true                        | `tag:restaurant OR tag:cafe => color: #e67e22`                    |

Bare names read case-insensitive frontmatter, query or marker fields. Quote literal text (`Type == "restaurant"`). Use `Type == preferred_type` to compare fields, `tag:restaurant` to test a tag and `debug: parameters` to list fields.

Use parentheses to group conditions. `Favorite AND (tag:cafe OR tag:park)` requires a favorite in either category. `!(tag:cafe OR tag:park)` excludes both. Within a group, comparisons and membership tests bind before `AND`, and `AND` binds before `OR`.

`IS NULL` matches missing and null values. `false`, `0`, empty strings and empty lists satisfy `IS NOT NULL`. On either side, `coalesce(...)` returns the first non-null value or null. In `today().month IN coalesce(closed_months, winter_closure_months, [])`, an empty first list means open all year.

`IN` matches whole YAML list or JSON array elements. Literal lists accept `["cafe", "park"]` or `"cafe", "park"`. `CONTAINS` defaults to `CONTAINS ANY`. Use `CONTAINS ALL` to require every value.

For a recurring closure, set `closed_months: [10, 11, 12, 1, 2, 3]` on the place note. Enter this rule under both **Default icon styles** and **Default label styles**:

~~~text
today().month IN closed_months => filter: saturate(50%);
~~~

`today().month` is the device's local calendar month (January = 1). Linked-note maps and Bases read the list from frontmatter. On a query map, `SELECT * FROM places` supplies the list when VaultQuery exposes `closed_months` as a column. Use `debug: parameters` to inspect the fields the marker received. A missing or empty list produces no match. Native and HTML markers support numeric and percentage saturation. Gray text keeps its color, and opacity stays the same.

On the right side, `{PropertyName}` interpolates that place's value into the declaration.

A rule can continue its declarations across following lines when the rules are written as a YAML text block (`|`). A line containing `=>` starts a new rule.

~~~places
iconStyles: |
  Favorite =>
    font-size: 200%;
    opacity: 0.5;
  Interest Level == "High" =>
    font-size: 175%;
    opacity: 0.33;
~~~

### Comparing Places rules with MapLibre

Rules apply to each note or query row. See [MapLibre expressions](https://maplibre.org/maplibre-style-spec/expressions/) and [symbol layers](https://maplibre.org/maplibre-style-spec/layers/#symbol) for native rendering.

| Task                       | Places                                                                                  | MapLibre equivalent or difference                                                                                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Compare fields or literals | `rating >= minimum`, `category == "cafe"`                                               | `[">=", ["get", "rating"], ["get", "minimum"]]`. MapLibre uses typed operands. Places compares numeric text with numbers and uses numeric ordering.                                  |
| Combine tests              | `A AND B`, `A OR B`, `!A`                                                               | `all`, `any`, `!` take boolean expressions. Places groups tests with parentheses and gives `AND` precedence over `OR`. MapLibre nests expressions.                                   |
| Check a field              | `Favorite` tests truthiness. `Favorite IS NOT NULL` also accepts false and zero.        | `["has", "Favorite"]` tests whether the key exists. A present false value passes that test.                                                                                          |
| Choose a fallback          | `coalesce(rating, default_rating, 0)`                                                   | `["coalesce", ["get", "rating"], ["get", "default_rating"], 0]` also takes the first non-null value.                                                                                 |
| Check membership           | `category IN ["cafe", "park"]`                                                          | `["in", ["get", "category"], ["literal", ["cafe", "park"]]]`. MapLibre also supports substring searches. Places compares whole values and accepts array fields encoded as JSON text. |
| Choose styles              | Every matching rule contributes declarations. The last declaration for a property wins. | MapLibre assigns an expression to each paint or layout property. Its `case` returns the first matching branch.                                                                       |
| Size by zoom               | `font-size: 75% @z10, 150% @z15;` on an icon                                            | A zoom-based `interpolate` on `icon-size` gives a comparable result. Places also has per-marker and per-label zoom bounds.                                                           |

Places conditions support tags, parameters and the device's local `today().month`. Native emoji markers support badges, backing shapes and saturation adjustments.

Per-rule declarations exclude `text-font`, `text-anchor` and collision placement.

### Precedence and merging

Rules apply in this order, each overriding the last:

1. Default `iconStyles`/`labelStyles` rules from Places settings
2. Code block or Bases `iconStyles`/`labelStyles` rules
3. Query `iconStyles`/`labelStyles` columns
4. Note `iconStyles`/`labelStyles` properties

Within one source, every matching rule merges and the **last one wins per property**. Put the general rule first and the sharper thresholds after it.

### Default icon and label styles

Global style rules live in Places settings under Default icon styles and Default label styles.

Maps showing only the containing note's location ignore global `min-zoom` and `max-zoom` declarations. Block zoom rules and other default styles still apply.

### CSS class assignment

- `condition => .class-name`
- `condition => .class1 .class2`

~~~places
markerRenderer: html
css: |
  .star-overlay::before {
    content: "⭐";
    position: absolute;
    font-size: 200%;
    opacity: 0.5;
    z-index: -1;
  }
iconStyles: Favorite => .star-overlay
~~~

Class rules start with a dot. One line can attach a class while the next writes declarations directly; both kinds of rule can share one block. Classes require HTML markers: the native renderer creates no element to attach them to.

## Icon styles

Use iconStyles to apply conditional styling to icons based on frontmatter properties:

~~~places
iconStyles:
  - Rating > 80 => font-size: 150%; filter: drop-shadow(0 0 4px gold)
  - Defunct => opacity: 0.4
~~~

### Native symbol markers

On the default native renderer, these icon properties are translated to GL layer properties or baked into the marker's style image:

| Property                                                                                                 | Native translation                         | Example                                                                   |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------- |
| `opacity`                                                                                                | `icon-opacity`                             | `opacity: 0.25;`                                                          |
| `font-size` (percentage)                                                                                 | `icon-size`                                | `font-size: 200%;`                                                        |
| `font-size` with zoom stops                                                                              | Zoom-interpolated `icon-size`              | `font-size: 25% @z7, 87.5% @z15;`                                         |
| `content` (+ `content-size`, `content-opacity`, `content-order`, `content-offset-x`, `content-offset-y`) | Badge glyph composited into the icon image | `content: "🚫"; content-opacity: 0.75;`                                   |
| `filter: saturate(...)`                                                                                  | Saturation of the rendered icon            | `filter: saturate(50%);`                                                  |
| `filter: drop-shadow(...)`                                                                               | Halo baked into the icon image             | `filter: drop-shadow(0 0 8px white);`                                     |
| `text-shadow`                                                                                            | Halo baked into the icon image             | `text-shadow: 0 0 3px black;`                                             |
| `background-color`, `border`, `border-radius`                                                            | Backing box baked into the icon image      | `background-color: #2563eb; border: 2px solid white; border-radius: 50%;` |
| `min-zoom` / `max-zoom`                                                                                  | Zoom filter on the symbol layer            | `min-zoom: 13;`                                                           |
| `display: none` / `opacity: 0`                                                                           | Marker excluded                            | `display: none;`                                                          |
| `z-index`                                                                                                | Label priority (`symbol-sort-key`)         | `z-index: 100;`                                                           |

`iconImage` accepts a vault path, absolute path, URL or template such as `{this.path}`. Both renderers crop the picture to a borderless square and keep the glyph until the picture loads. Use `iconImageStyles` for a separate `background-color`, `border` or `border-radius`. Set `border-radius: 50%` for a circle.

Both renderers draw the backing box behind the glyph, with the border inside the box. The box scales with the glyph at any `font-size`. `filter: drop-shadow` and `text-shadow` apply to the glyph.

~~~places
iconStyles:
  - => background-color: #2563eb; border: 2px solid white; border-radius: 50%
  - Rating > 80 => background-color: gold
~~~

Other icon CSS (`transform`, animations, `calc()` values) requires `markerRenderer: html`:

~~~places
markerRenderer: html
iconStyles:
  - Rating => opacity: calc({Rating}/100)
  - Priority > 3 => transform: scale(1.2)
  - Visits => filter: saturate(calc({Visits}*25%))
~~~

### Icon decorations

Set `content` in `iconStyles` to add a badge. Defaults are `content-size: 100%` of icon size, `content-opacity: 1` and `content-order: behind`. Use `front` to draw above the icon. `content-offset-x` and `content-offset-y` accept pixels or percentages of badge size. Size interpolates linearly between `@z` stops.

~~~places
dataview: FROM "Places"
iconStyles:
  - Favorite => content: "⭐"; content-size: 200%; content-opacity: 0.5
  - Featured => content: "✨"; content-offset-x: -100%; content-order: front
  - Defunct => content: "🚫"; content-opacity: 0.75; content-order: front
  - isLinked => filter: drop-shadow(0 0 8px white); font-size: 200%
  - Defunct => font-size: 25% @z7, 87.5% @z15
~~~

## Label style properties

### HTML labels

Any CSS property is supported:

- `color, font-size, opacity`
- `font-weight, font-style, text-decoration`
- `text-shadow, background, border`
- ...

### Native text layers

Only these properties are translated:

| CSS property            | MapLibre property             | Example                           |
| ----------------------- | ----------------------------- | --------------------------------- |
| `filter: saturate(...)` | Saturation of the label color | `filter: saturate(50%);`          |
| `color`                 | `text-color`                  | `color: #ffffff;`                 |
| `font-size`             | `text-size`                   | `font-size: 16px;`                |
| `opacity`               | `text-opacity`                | `opacity: 0.7;`                   |
| `text-shadow`           | `text-halo-color/width/blur`  | `text-shadow: 1px 1px 2px black;` |
| `text-transform`        | `text-transform`              | `text-transform: uppercase;`      |
| `letter-spacing`        | `text-letter-spacing`         | `letter-spacing: 1px;`            |
| `text-align`            | `text-justify`                | `text-align: center;`             |
| `max-width`             | `text-max-width`              | `max-width: 8em;`                 |
| `z-index`               | `symbol-sort-key`             | `z-index: 10;`                    |

**Default label halo.** Labels have a subtle white halo. Changing the text color, size, spacing, alignment, width or case removes it. A CSS class or custom shadow also replaces the default halo. Opacity, saturation, zoom limits and stacking order keep it. Use `text-shadow` to set your own halo.

**Halo width** follows `text-shadow` offsets, or the blur radius when both offsets are zero. Blur controls softness. Use `2px 2px 0 black` for a crisp outline or `0 0 3px black` for a glow.

Native labels ignore `font-weight`, `font-style`, `text-decoration`, `background`, and `border` (the GL engine selects weight and style from its font glyph stack, not from CSS), and `line-height` cannot vary per label.

### Light labels for dark backgrounds

~~~places
style: dark
labelStyles:
  - => color: #ffffff; text-shadow: 0 0 1px black
~~~

## Stacking and label priority

When labels collide, the map keeps only some of them. Add `z-index` in `iconStyles` or `labelStyles` to set priority. If both icon and label rules set it for the same marker, the label rule wins.

~~~places
labelStyles:
  - isLinked => z-index: 100
~~~

Here, linked notes win tight collisions. They also draw above lower-priority markers.

## Zoom visibility

Use `min-zoom` and `max-zoom` to hide matching markers or labels outside a zoom range.

The rule is chosen when the map renders. Visibility updates at integer zoom levels while zooming. Both renderers support it: native markers use a native zoom filter, while HTML markers use zoom-bucket classes.

~~~places
iconStyles:
  - Rating < 4 => min-zoom: 13
labelStyles:
  - Rating < 4 => min-zoom: 13
~~~

The same zoom fields work in the code block, as query columns, or as individual note properties:

~~~yaml
---
Location: 41.408, -75.662
Rating: 3
markerMinZoom: 13
labelMinZoom: 13
trackMinZoom: 10
overlayMaxZoom: 14
---

~~~

Set `MinZoom` and `MaxZoom` separately for `marker`, `label`, `track` and `overlay`, for example `markerMinZoom`. Each bound follows query, note, then block priority. Style rules can narrow the range.

## Coloring markers

A `color:` rule in `iconStyles` tints the marker glyph. Its conditions read the same per-place data as everything else. The color can vary by whatever a query returns:

~~~places
query: SELECT name, location, '➤' icon, wind_speed_10m_max speed FROM weather_daily
iconStyles:
  - speed => color: #38bdf8
  - speed > 10 => color: #ea580c
  - speed > 20 => color: #dc2626
~~~

`color:` applies to text-presentation glyphs: arrows like `➤`, dingbats, geometric shapes like `▲` and `●`. Color emoji such as 🌡️ are bitmap glyphs and ignore `color:` in both renderers. An uncolored text glyph draws solid black, which is heavy at larger icon sizes.

## Rotating markers

`iconRotation` turns each marker icon. Degrees run clockwise from true north, matching compass bearings, `wind_direction_10m`, and solar azimuths. A bearing column can drive it directly.

A plain number rotates every marker the same way:

~~~places
iconRotation: 45
places:
  - Location: 41.408, -75.662
    Name: Rotated arrow
    icon: ➤
~~~

A template rotates each marker by its own data. It resolves against the same per-place context as `labelTemplate`. Any column a query returns is available:

~~~places
query: SELECT name, location, wind_direction_10m FROM weather_hourly
iconRotation: {this.wind_direction_10m}
~~~

At `iconRotation: 0`, `➤` points east. Subtract 90 degrees from a north-based bearing in the template.

~~~places
iconRotation: {(this.wind_direction_10m + 270) % 360}
~~~

The same expression handles the other common adjustment: wind direction is reported as the direction the wind comes *from*. `{(this.wind_direction_10m + 180) % 360}` points the arrow the way the wind is blowing.

Values outside 0-359 wrap. A template that does not resolve to a number leaves that marker unrotated and reports it under the block.

## Label templates

`labelTemplate` rewrites marker labels.

~~~places
labelTemplate: {h.before(this.name, '(')}
dataview: FROM "Places"
~~~

The template resolves against the place:

| Placeholder                                 | Description                                                                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `{this.name}`                               | The place name                                                                                                                          |
| `{this.title}`, `{this.filename}`           | The filename without its extension                                                                                                      |
| `{this.frontmatter.title}`                  | The title property from frontmatter                                                                                                     |
| `{this.path}`                               | The full vault path                                                                                                                     |
| `{this.icon}`                               | The marker icon                                                                                                                         |
| `{this.latitude}`, `{this.longitude}`       | Coordinates                                                                                                                             |
| `{this.tags}`                               | The note's tags                                                                                                                         |
| `{this.Rating}`, `{this['Elevation Gain']}` | Any frontmatter property or query column, by display name, lowercase, or spaces-as-underscores form; bracket form for names with spaces |

Available helper functions (h.):

- `h.before(text, delim)` - Text before delimiter (`h.before("Alfredos Pizza Cafe, Scranton", ",")` returns `Alfredos Pizza Cafe`)
- `h.after(text, delim)` - Text after delimiter
- `h.beforeLast(text, delim)` - Text before last occurrence of delimiter
- `h.afterLast(text, delim)` - Text after last occurrence
- `h.replace(text, search, replacement)` - Replace all occurrences
- `h.regexReplace(text, pattern, replacement)` - Regex replace
- `h.truncate(text, length, suffix)` - Truncate with suffix (default: 200, "...")
- `h.lower(text)`, `h.upper(text)`, `h.capitalize(text)`, `h.trim(text)`

Choose one template for each block:

~~~places
# Remove city suffix ("Dunder Mifflin (Scranton)" -> "Dunder Mifflin")
labelTemplate: {h.before(this.name, '(')}
~~~

~~~places
# Remove prefix ("Park - Trail" -> "Trail")
labelTemplate: {h.afterLast(this.name, ' - ')}
~~~

~~~places
# JavaScript expression
labelTemplate: {this.name.split(',')[0].trim()}
~~~

## Raw CSS

Use `css` for selectors, animations and pseudo-elements. Marker selectors and data attributes require `markerRenderer: html` (default on {{dynamic:mapCapability:htmlMarkers}}). Use `iconStyles` with `content` for native badges. CSS applies to popups, legends, containers and controls on every renderer. Use Obsidian CSS snippets for vault-wide rules.

### CSS classes

- `.places-marker` - The marker container (holds icon + label)
- `.places-marker-icon` - The icon (emoji)
- `.places-marker-label` - The label (text), where labels are HTML ({{dynamic:mapCapability:htmlLabels}}); elsewhere use `labelStyles`

### Data attributes

Properties are automatically added as data attributes on HTML marker elements, enabling CSS selector targeting.

~~~html
<!-- Generated HTML for a marker -->
<div class="places-marker"
     data-rating="85"
     data-favorite="true"
     data-type="restaurant"
     data-tag-food="true"
     data-tag-visited="true">
  ...
</div>
~~~

Names arrive kebab-cased: `Interest Level` becomes `data-interest-level`. Tags become data-tag-{tagname} attributes (e.g., tags: [food, visited] -> data-tag-food="true" data-tag-visited="true").

**Where data attributes come from:**
- **Dataview queries**: All frontmatter properties from the source note
- **VaultQuery SQL**: Selected data columns plus metadata from the referenced note. Query values win for ordinary data; query setting columns override note presentation properties. Serialized overlay data and note content are excluded from metadata. Both `places` and `places_tracks` expose all indexed scalar properties
- **Frontmatter (no query)**: All properties from the note's frontmatter

~~~places
markerRenderer: html
dataview: FROM "Places"
css: |
  /* Add explosion effect behind high-interest markers with zoom-responsive sizing */
  .places-marker[data-interest-level="High"] .places-marker-icon::before {
    content: '💥';
    position: absolute;
    transform: translate(-5%, 0%);
    font-size: calc(var(--places-icon-font-size) * (1.5 + 0.25 * clamp(0, (var(--map-zoom) - 8) * 10000 + 1, 1)));
    opacity: 0.33;
    z-index: -1;
  }
~~~

That rule adds a large, faded 💥 behind markers whose `Interest Level` is "High". The size jumps at zoom 8. Below it the badge renders at 150%, at and above it 175%.

`position: absolute` is safe on `::before` and `::after`; the warning is about positioning `.places-marker` itself, the container the map engine anchors to a coordinate. Move that and the icon drifts.

### Zoom-dependent styling

Every map container gets `--map-zoom`, an integer such as 6, 11, or 14, updated during zoom animations. Combine it with `calc()` and `clamp()` when marker size should respond to zoom.

~~~places
markerRenderer: html
css: |
  .places-marker[data-rating="0 - Avoid"] .places-marker-icon,
  .places-marker[data-defunct="true"] .places-marker-icon {
    /* Scale from 25% to 50% of --places-icon-font-size between z7 and z10 */
    font-size: calc(var(--places-icon-font-size) * clamp(0.25, calc(var(--map-zoom) * 0.0833 - 0.3333), 0.5));
  }

  /* ::before: 25% at z7 -> 87.5% at z15 */
  .places-marker[data-rating="0 - Avoid"] .places-marker-icon::before,
  .places-marker[data-defunct="true"] .places-marker-icon::before {
    content: "🚫";
    position: absolute;
    font-size: calc(var(--places-icon-font-size) * clamp(0.25, calc(var(--map-zoom) * 0.078125 - 0.296875), 0.875));
    opacity: 0.75;
  }
~~~

| Effect                     | Formula                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| Linear scaling             | `calc(var(--places-icon-font-size) * clamp(min, calc(var(--map-zoom) * slope - offset), max))`         |
| Step function at zoom 8    | `calc(value * (1.5 + 0.25 * clamp(0, (var(--map-zoom) - 8) * 10000 + 1, 1)))`                          |
| Gentle scaling (80-150%)   | `calc(var(--places-icon-font-size) * clamp(0.8, calc(var(--map-zoom) * 0.0875 - 0.35), 1.5))`          |
| Compact scaling (25-87.5%) | `calc(var(--places-icon-font-size) * clamp(0.25, calc(var(--map-zoom) * 0.078125 - 0.296875), 0.875))` |

## Note and query overrides

Use dotted names such as `track.colorBy` and `track.defaultVisibility` directly as frontmatter properties or SQL aliases. Nest settings in code blocks.

**Query rows > note properties > code block > templates > global defaults**. Missing or null values inherit. Supported settings retain explicit `false`, `0` and empty strings. Style rules append in block, note and query order. The last matching declaration wins.

~~~yaml
---
Location: 41.408, -75.662
Rating: 95
track.colorBy: elevation
track.defaultVisibility: visible
track.style: "4 solid red"
iconStyles:
  - '=> opacity: 0.8; font-size: 150%'
labelStyles:
  - '=> color: purple; text-shadow: 0 0 2px black'
popup.content.renderer: knap
popup.content.options.templateFile: Templates/Rating.knap.md
---
~~~

A query can supply different settings per row using ordinary expressions and quoted aliases:

~~~places
query: |
  SELECT path, title, location, icon, overlay_source, overlay_cache,
         'grade' AS "track.colorBy",
         CASE WHEN rating >= 4 THEN 'visible' ELSE 'hidden' END AS "track.defaultVisibility",
         'knap' AS "popup.content.renderer",
         'Templates/Rating.knap.md' AS "popup.content.options.templateFile"
  FROM places_tracks
track:
  colorBy: none
  defaultVisibility: hidden
~~~

See `places-query-help` for indexed column names and for returning per-place templates without resolving their placeholders before SQL runs.

`places` and `places_tracks` include indexed properties. Selecting `path` loads note metadata and presentation settings. Select location or overlay geometry and any required icon explicitly. Rows without paths can also supply settings.

| Setting                                                                               | Description                                                                                | Examples                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `track.colorBy`                                                                       | Metric used to color track segments                                                        | `none`, `elevation`, `grade`, `speed`, `pace`               |
| `track.defaultVisibility`                                                             | Initial track visibility                                                                   | `visible`, `hidden`                                         |
| `track.style`                                                                         | Track width, dashes, color, opacity, and optional outline style; unspecified parts inherit |                                                             |
| `track.outline`                                                                       | Show or hide the track outline                                                             |                                                             |
| `track.labels.visibility`                                                             | Positions for labels along a track                                                         | `all`, `none`, or a selection of `start`, `midpoint`, `end` |
| `track.labels.start`, `track.labels.midpoint`, `track.labels.end`                     | Individual path-label templates                                                            | `""` - hide this label                                      |
| `labelTemplate`                                                                       | Marker label template                                                                      |                                                             |
| `iconRotation`                                                                        | Clockwise degrees or a per-place template                                                  |                                                             |
| `iconImage`                                                                           | Picture drawn as the marker: a vault path, a URL, or a per-place template                  |                                                             |
| `iconImageStyles`                                                                     | Conditional rules framing that picture; the same syntax as `iconStyles`                    |                                                             |
| `iconStyles`, `labelStyles`                                                           | The same conditional rule lists used by the code block                                     |                                                             |
| `popup.content`                                                                       | Content of the popup body                                                                  | `note` - include the note body<br>`none` - hide the body    |
| `popup.content.renderer`, `popup.content.options.templateFile`                        | Popup renderer and external template file                                                  |                                                             |
| `popup.content.0.renderer`, `popup.content.0.options.templateFile`, `popup.content.1` | Ordered sections using numeric positions                                                   | `popup.content.1: note`                                     |
| `markerMinZoom`, `markerMaxZoom`                                                      | Marker icon zoom limits                                                                    |                                                             |
| `labelMinZoom`, `labelMaxZoom`                                                        | Marker label zoom limits                                                                   |                                                             |
| `trackMinZoom`, `trackMaxZoom`                                                        | Track zoom limits                                                                          |                                                             |
| `overlayMinZoom`, `overlayMaxZoom`                                                    | Embedded-overlay zoom limits; also constrain note tracks                                   |                                                             |

For a custom popup, save `Rating: {{ rating }}` in `Templates/Rating.knap.md` and select the `knap` renderer. For multiple sections, use separate properties:

~~~yaml
popup.content.0.renderer: knap
popup.content.0.options.templateFile: Templates/Rating.knap.md
popup.content.1: note
~~~

A note or a `places:` entry also accepts the nested `popup:` form the code block uses. Setting it together with `popup.content` properties is an error:

~~~places
places:
  - Location: 41.408, -75.662
    Name: Dunder Mifflin Scranton
    phone: 570-555-0100
    popup:
      content:
        - renderer: knap
          options:
            templateFile: Templates/Front desk.knap.md
~~~

Save `**Front desk:** {{ phone }}` in `Templates/Front desk.knap.md`. Use one section or numbered sections. Missing or null sections are omitted. `iconStyles` and `labelStyles` accept note lists, newline-separated query text or numbered properties such as `iconStyles.0`.

Popup overrides use place and query data. Note sections require a linked note. Knap templates also support rows without notes. Invalid settings report an error and retain the marker.

Providers, dimensions, camera, clustering, search, query controls, terrain, legend, routes, heatmaps, track details, arrows and grade/speed averaging apply map-wide. `showLabels: false` hides even note-defined labels.

### Renderer options

Each renderer section accepts `options`:

~~~yaml
popup:
  content:
    renderer: image.preview
    options:
      fields: [captured, camera_model]
~~~

The same paths apply to note properties and query columns:

~~~sql
'image.preview' AS "popup.content.renderer",
'captured, camera_model' AS "popup.content.options.fields"
~~~

An option-only override retains the inherited renderer and content list:

~~~sql
'camera_model' AS "popup.content.options.fields"
~~~

`popup.content.1.options.fields` targets the second section. Options merge by key. Lists replace. Null or missing options inherit. An option-only override requires an inherited renderer at that position. At the same level, use either option overrides or replacement content. Explicit content replaces all sections and options. `popup.content: none` clears the body.

`image.preview` accepts `options.fields` as a list or comma-separated text. Fields appear in order; missing values are omitted. Omission retains the default metadata. `[]` in YAML or an empty SQL string hides all metadata while retaining the image. Supported image fields include `description`, `captured`, `captured_local`, `camera_make`, `camera_model`, `lens_model`, `iso`, `exposure_time`, `exposure_time_text`, `f_number`, `focal_length`, and `focal_length_35mm`. Other selected columns display as labeled values.

## Highlighting linked notes

SQL computed columns can style markers by whether they are linked from the current note.

~~~places
height: 500px
radius: 15mi from 41.408, -75.662
query: SELECT p.*,
  CASE WHEN p.path IN ({this.outgoingLinks}) THEN 'true' ELSE 'false' END AS isLinked
  FROM places p
  WHERE p.path IN ({this.outgoingLinks})
    OR p.path LIKE '90 - Locations/%'
iconStyles:
  - isLinked => filter: drop-shadow(1px 0 0 #FFF) drop-shadow(-1px 0 0 #FFF) drop-shadow(0 1px 0 #FFF) drop-shadow(0 -1px 0 #FFF) drop-shadow(0 0 8px rgba(0, 0, 0, 0.8)); font-size: 200%; z-index: 100
  - !isLinked => opacity: 0.5
labelStyles:
  - !isLinked => opacity: 0.5
~~~

The `CASE WHEN` creates an `isLinked` column that is `'true'` for notes linked from the current file and `'false'` otherwise. `{this.outgoingLinks}` expands to a list of file paths linked from the current note.

## Track styling

Use the `track.style` note property or query column, or the nested `track.style` setting in the code block. It controls line width, dashes, color, opacity, and an optional outline.

### Track style syntax

Separate the line and optional outline styles with a semicolon:

`weight style color [opacity]; outline-weight outline-style outline-color [outline-opacity]`

- `weight` is the line width in pixels and must be positive.
- `style` is `solid` or `dashed`.
- `color` accepts CSS names such as `red` and 3/4/6/8-digit hex values such as `#e63946`.
- `opacity` ranges from `0` (transparent) to `1` (opaque). If omitted, it keeps the imported value or defaults to `0.9` for the line and `1` for the outline.
- Unspecified style parts inherit from less specific settings or the imported geometry. Leaving out the semicolon preserves the inherited outline policy. Use `track.outline: false` to disable it. The line and outline can use different dash styles.

Color names and `solid`/`dashed` ignore capitalization. Invalid values produce an error.

~~~yaml
track.style: '4 solid #e63946 0.9; 8 solid #000000 0.5'

~~~

### Track coloring modes

Use `track.colorBy` to automatically color tracks based on data:

| Mode        | Description                                                       |
| ----------- | ----------------------------------------------------------------- |
| `none`      | Single color (dashed by default)                                  |
| `elevation` | Color by absolute elevation (blue=low to white=high)              |
| `grade`     | Color by terrain steepness (blue=downhill, gray=flat, red=uphill) |
| `speed`     | Averaged over `speedWindow`                                       |
| `pace`      | Minutes per mile or kilometer, averaged over `speedWindow`        |

~~~places
track:
  colorBy: grade
  gradeWindow: 100ft
~~~

The `track.colorBy` note property overrides block coloring when the query omits it:

~~~yaml
---
track.colorBy: elevation
---

~~~

`track.gradeWindow` sets the rolling grade distance (default `100ft`). Increase it for smoother grades. Maps accept distances such as `50m` or `0.1mi`. Charts use top-level `gradeWindow` and also accept durations such as `10min`.

`track.speedWindow` averages speed and pace over a distance or time, defaulting to `200m`. A time window such as `30s` limits how much of a stop contributes to the average. Charts use the root `speedWindow:` setting.
